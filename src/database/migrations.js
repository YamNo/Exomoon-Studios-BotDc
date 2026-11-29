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

      CREATE TABLE IF NOT EXISTS scheduled_announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        created_by TEXT NOT NULL,
        schedule_type TEXT NOT NULL,
        schedule_expr TEXT NOT NULL,
        schedule_label TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        banner_url TEXT DEFAULT NULL,
        button_label TEXT DEFAULT NULL,
        button_url TEXT DEFAULT NULL,
        ping_type TEXT NOT NULL DEFAULT 'none',
        ping_role_id TEXT DEFAULT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at TEXT DEFAULT NULL,
        last_run_at TEXT DEFAULT NULL,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_soundboard_logs_guild_time
        ON soundboard_logs (guild_id, timestamp DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_voicekick_logs_guild_time
        ON voicekick_logs (guild_id, timestamp DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_moderation_logs_guild_time
        ON moderation_logs (guild_id, timestamp DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_scheduled_due
        ON scheduled_announcements (enabled, next_run_at);

      CREATE INDEX IF NOT EXISTS idx_scheduled_guild
        ON scheduled_announcements (guild_id, id DESC);
    `);

    ensureColumn(db, 'guild_settings', 'last_updated_by', 'TEXT DEFAULT NULL');
    ensureColumn(db, 'soundboard_logs', 'details', 'TEXT DEFAULT NULL');
  });

  migrate();
  logger.info('SQLite database migrations completed successfully.');
}

module.exports = {
  runMigrations,
};
