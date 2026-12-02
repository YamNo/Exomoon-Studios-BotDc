const logger = require('../utils/logger');

/**
 * Checks whether a column exists on a SQLite table.
 * @param {import('better-sqlite3').Database} db
 * @param {string} tableName
 * @param {string} columnName
 * @returns {boolean}
 */
function hasColumn(db, tableName, columnName) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return columns.some((col) => col.name === columnName);
}

/**
 * Safely adds a column to an existing table if it does not already exist.
 * @param {import('better-sqlite3').Database} db
 * @param {string} tableName
 * @param {string} columnName
 * @param {string} definition
 */
function ensureColumn(db, tableName, columnName, definition) {
  if (!hasColumn(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition};`);
  }
}

/**
 * Runs idempotent schema migrations for Exomoon Helps SQLite database.
 * @param {import('better-sqlite3').Database} db
 */
function runMigrations(db) {
  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS guild_settings (
        guild_id TEXT PRIMARY KEY,
        soundboard_enabled INTEGER NOT NULL DEFAULT 1,
        public_soundboard_control INTEGER NOT NULL DEFAULT 0,
        public_control_role_id TEXT DEFAULT NULL,
        public_control_cooldown_seconds INTEGER DEFAULT NULL,
        last_updated_by TEXT DEFAULT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS soundboard_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        details TEXT DEFAULT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS voice_settings (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        configuration TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, channel_id)
      );

      CREATE TABLE IF NOT EXISTS voicekick_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        moderator_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        action TEXT NOT NULL,
        reason TEXT DEFAULT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS moderation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        moderator_id TEXT NOT NULL,
        target_id TEXT DEFAULT NULL,
        channel_id TEXT DEFAULT NULL,
        action TEXT NOT NULL,
        details TEXT DEFAULT NULL,
        timestamp TEXT NOT NULL
      );

      DROP TABLE IF EXISTS scheduled_announcements;

      CREATE TABLE IF NOT EXISTS starboard_messages (
        source_message_id TEXT PRIMARY KEY,
        source_channel_id TEXT NOT NULL,
        starboard_message_id TEXT DEFAULT NULL,
        starboard_channel_id TEXT NOT NULL,
        guild_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS modmail_tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_tag TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        opener_message_id TEXT DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'OPEN',
        created_at TEXT NOT NULL,
        closed_at TEXT DEFAULT NULL,
        closed_by TEXT DEFAULT NULL,
        closed_by_tag TEXT DEFAULT NULL,
        close_reason TEXT DEFAULT NULL,
        message_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS modmail_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES modmail_tickets(id) ON DELETE CASCADE,
        sender_type TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_tag TEXT NOT NULL,
        content TEXT NOT NULL,
        attachments_json TEXT DEFAULT NULL,
        discord_message_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_soundboard_logs_guild_time
        ON soundboard_logs (guild_id, timestamp DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_voicekick_logs_guild_time
        ON voicekick_logs (guild_id, timestamp DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_moderation_logs_guild_time
        ON moderation_logs (guild_id, timestamp DESC, id DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_modmail_active_user
        ON modmail_tickets (guild_id, user_id)
        WHERE status = 'OPEN';

      CREATE UNIQUE INDEX IF NOT EXISTS idx_modmail_active_channel
        ON modmail_tickets (channel_id)
        WHERE status = 'OPEN';

      CREATE INDEX IF NOT EXISTS idx_modmail_tickets_status
        ON modmail_tickets (guild_id, status, id DESC);

      CREATE INDEX IF NOT EXISTS idx_modmail_messages_ticket
        ON modmail_messages (ticket_id, id ASC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_modmail_messages_unique_discord
        ON modmail_messages (ticket_id, discord_message_id)
        WHERE discord_message_id IS NOT NULL;
    `);

    ensureColumn(db, 'guild_settings', 'last_updated_by', 'TEXT DEFAULT NULL');
    ensureColumn(db, 'soundboard_logs', 'details', 'TEXT DEFAULT NULL');
    ensureColumn(db, 'modmail_tickets', 'opener_message_id', 'TEXT DEFAULT NULL');
    ensureColumn(db, 'modmail_tickets', 'close_reason', 'TEXT DEFAULT NULL');
  });

  migrate();
  logger.info('SQLite database migrations completed successfully.');
}

module.exports = {
  runMigrations,
};
