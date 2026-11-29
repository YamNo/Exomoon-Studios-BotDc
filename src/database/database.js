const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { config } = require('../config/config');
const logger = require('../utils/logger');
const { runMigrations } = require('./migrations');

class DatabaseService {
  /**
   * @param {string} [dbPath]
   */
  constructor(dbPath = config.database.path) {
    this.dbPath = dbPath;
    this.db = null;
    this.statements = {};
  }

  /**
   * Opens the SQLite connection and ensures schema migrations are applied.
   * @returns {DatabaseService}
   */
  init() {
    if (this.db) {
      return this;
    }

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new Database(this.dbPath);
    if (this.dbPath !== ':memory:') {
      this.db.pragma('journal_mode = WAL');
    }
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');

    runMigrations(this.db);
    this.#prepareStatements();

    logger.info(`SQLite database initialized at ${this.dbPath}`);
    return this;
  }

  /**
   * Ensures init() was called before any query.
   */
  #assertReady() {
    if (!this.db) {
      this.init();
    }
  }

  /**
   * Pre-compiles parameterized SQL statements.
   */
  #prepareStatements() {
    this.statements = {
      getGuildSettings: this.db.prepare(`
        SELECT guild_id, soundboard_enabled, last_updated_by, updated_at
        FROM guild_settings
        WHERE guild_id = ?
      `),
      insertDefaultGuildSettings: this.db.prepare(`
        INSERT OR IGNORE INTO guild_settings (
          guild_id, soundboard_enabled, public_soundboard_control,
          last_updated_by, updated_at
        ) VALUES (?, 1, 0, NULL, ?)
      `),
      upsertSoundboardStatus: this.db.prepare(`
        INSERT INTO guild_settings (
          guild_id, soundboard_enabled, public_soundboard_control,
          last_updated_by, updated_at
        ) VALUES (?, ?, 0, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          soundboard_enabled = excluded.soundboard_enabled,
          last_updated_by = excluded.last_updated_by,
          updated_at = excluded.updated_at
      `),
      insertSoundboardLog: this.db.prepare(`
        INSERT INTO soundboard_logs (guild_id, user_id, action, details, timestamp)
        VALUES (?, ?, ?, ?, ?)
      `),
      getLatestSoundboardLog: this.db.prepare(`
        SELECT id, guild_id, user_id, action, details, timestamp
        FROM soundboard_logs
        WHERE guild_id = ?
        ORDER BY id DESC
        LIMIT 1
      `),
      getSoundboardLogs: this.db.prepare(`
        SELECT id, guild_id, user_id, action, details, timestamp
        FROM soundboard_logs
        WHERE guild_id = ?
        ORDER BY id DESC
        LIMIT ?
      `),
      upsertVoiceChannelSetting: this.db.prepare(`
        INSERT INTO voice_settings (guild_id, channel_id, configuration, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(guild_id, channel_id) DO UPDATE SET
          configuration = excluded.configuration,
          updated_at = excluded.updated_at
      `),
      getVoiceChannelSetting: this.db.prepare(`
        SELECT guild_id, channel_id, configuration, updated_at
        FROM voice_settings
        WHERE guild_id = ? AND channel_id = ?
      `),
      insertVoiceKickLog: this.db.prepare(`
        INSERT INTO voicekick_logs (
          guild_id, moderator_id, target_id, channel_id, action, reason, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getVoiceKickLogs: this.db.prepare(`
        SELECT id, guild_id, moderator_id, target_id, channel_id, action, reason, timestamp
        FROM voicekick_logs
        WHERE guild_id = ?
        ORDER BY id DESC
        LIMIT ?
      `),
      insertModerationLog: this.db.prepare(`
        INSERT INTO moderation_logs (
          guild_id, moderator_id, target_id, channel_id, action, details, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getModerationLogs: this.db.prepare(`
        SELECT id, guild_id, moderator_id, target_id, channel_id, action, details, timestamp
        FROM moderation_logs
        WHERE guild_id = ?
        ORDER BY id DESC
        LIMIT ?
      `),
      insertScheduledAnnouncement: this.db.prepare(`
        INSERT INTO scheduled_announcements (
          guild_id, channel_id, created_by, schedule_type, schedule_expr,
          schedule_label, title, message, banner_url, button_label, button_url,
          ping_type, ping_role_id, enabled, next_run_at, last_run_at, run_count,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
      `),
      getScheduledAnnouncementById: this.db.prepare(`
        SELECT * FROM scheduled_announcements
        WHERE id = ? AND guild_id = ?
      `),
      getGuildScheduledAnnouncements: this.db.prepare(`
        SELECT * FROM scheduled_announcements
        WHERE guild_id = ?
        ORDER BY enabled DESC, id DESC
        LIMIT ?
      `),
      getDueScheduledAnnouncements: this.db.prepare(`
        SELECT * FROM scheduled_announcements
        WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
        ORDER BY next_run_at ASC
      `),
      updateScheduledRunState: this.db.prepare(`
        UPDATE scheduled_announcements
        SET enabled = ?,
            next_run_at = ?,
            last_run_at = ?,
            run_count = run_count + 1,
            updated_at = ?
        WHERE id = ?
      `),
      updateScheduledToggle: this.db.prepare(`
        UPDATE scheduled_announcements
        SET enabled = ?,
            next_run_at = ?,
            updated_at = ?
        WHERE id = ? AND guild_id = ?
      `),
      deleteScheduledAnnouncement: this.db.prepare(`
        DELETE FROM scheduled_announcements
        WHERE id = ? AND guild_id = ?
      `),
    };
  }

  /**
   * Returns guild settings, creating default guild settings if absent.
   * @param {string} guildId
   */
  getOrCreateGuildSettings(guildId) {
    this.#assertReady();
    const now = new Date().toISOString();
    this.statements.insertDefaultGuildSettings.run(guildId, now);
    const row = this.statements.getGuildSettings.get(guildId);
    return {
      guildId: row.guild_id,
      soundboardEnabled: Boolean(row.soundboard_enabled),
      lastUpdatedBy: row.last_updated_by || null,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Persists soundboard ON/OFF status and records an audit entry.
   * @param {{ guildId: string, enabled: boolean, userId: string, details?: object | null }} params
   */
  setSoundboardStatus({ guildId, enabled, userId, details = null }) {
    this.#assertReady();
    const now = new Date().toISOString();
    const action = enabled ? 'SOUNDBOARD_ON' : 'SOUNDBOARD_OFF';
    const serializedDetails = details ? JSON.stringify(details) : null;

    const tx = this.db.transaction(() => {
      this.statements.upsertSoundboardStatus.run(guildId, enabled ? 1 : 0, userId, now);
      this.statements.insertSoundboardLog.run(guildId, userId, action, serializedDetails, now);
    });
    tx();

    return this.getOrCreateGuildSettings(guildId);
  }

  /**
   * Logs an additional soundboard audit action without altering status.
   */
  logSoundboardAction({ guildId, userId, action, details = null }) {
    this.#assertReady();
    const now = new Date().toISOString();
    const serializedDetails = details ? JSON.stringify(details) : null;
    this.statements.insertSoundboardLog.run(guildId, userId, action, serializedDetails, now);
  }

  /**
   * Fetches the most recent soundboard audit log entry for a guild.
   * @param {string} guildId
   */
  getLatestSoundboardLog(guildId) {
    this.#assertReady();
    const row = this.statements.getLatestSoundboardLog.get(guildId);
    if (!row) return null;
    return {
      ...row,
      details: safeJsonParse(row.details),
    };
  }

  /**
   * Saves or merges configuration JSON for a specific voice channel.
   */
  setVoiceChannelConfig(guildId, channelId, partialConfig) {
    this.#assertReady();
    const existing = this.getVoiceChannelConfig(guildId, channelId);
    const merged = {
      ...(existing?.configuration || {}),
      ...partialConfig,
    };
    const now = new Date().toISOString();
    this.statements.upsertVoiceChannelSetting.run(
      guildId,
      channelId,
      JSON.stringify(merged),
      now
    );
    return {
      guildId,
      channelId,
      configuration: merged,
      updatedAt: now,
    };
  }

  /**
   * Gets configuration JSON for a specific voice channel.
   */
  getVoiceChannelConfig(guildId, channelId) {
    this.#assertReady();
    const row = this.statements.getVoiceChannelSetting.get(guildId, channelId);
    if (!row) return null;
    return {
      guildId: row.guild_id,
      channelId: row.channel_id,
      configuration: safeJsonParse(row.configuration) || {},
      updatedAt: row.updated_at,
    };
  }

  /**
   * Logs a Voice Kick All moderation action.
   */
  logVoiceAction({ guildId, moderatorId, targetId, channelId, action, reason = null }) {
    this.#assertReady();
    const now = new Date().toISOString();
    this.statements.insertVoiceKickLog.run(
      guildId,
      moderatorId,
      targetId,
      channelId,
      action,
      reason,
      now
    );
  }

  /**
   * Fetches recent Voice Kick All logs for a guild.
   * @param {string} guildId
   * @param {number} [limit]
   */
  getVoiceKickLogs(guildId, limit = 20) {
    this.#assertReady();
    return this.statements.getVoiceKickLogs.all(guildId, limit);
  }

  /**
   * Logs an admin moderation/utility action.
   */
  logModerationAction({
    guildId,
    moderatorId,
    targetId = null,
    channelId = null,
    action,
    details = null,
  }) {
    this.#assertReady();
    const now = new Date().toISOString();
    const serialized =
      details && typeof details !== 'string' ? JSON.stringify(details) : details;
    this.statements.insertModerationLog.run(
      guildId,
      moderatorId,
      targetId,
      channelId,
      action,
      serialized,
      now
    );
  }

  /**
   * Fetches recent admin moderation/utility logs for a guild.
   */
  getModerationLogs(guildId, limit = 20) {
    this.#assertReady();
    return this.statements.getModerationLogs.all(guildId, limit);
  }

  /**
   * Creates a new scheduled announcement/reminder record and returns it.
   */
  createScheduledAnnouncement(data) {
    this.#assertReady();
    const now = new Date().toISOString();
    const result = this.statements.insertScheduledAnnouncement.run(
      data.guildId,
      data.channelId,
      data.createdBy,
      data.scheduleType,
      data.scheduleExpr,
      data.scheduleLabel,
      data.title,
      data.message,
      data.bannerUrl || null,
      data.buttonLabel || null,
      data.buttonUrl || null,
      data.pingType || 'none',
      data.pingRoleId || null,
      data.enabled === false ? 0 : 1,
      data.nextRunAt || null,
      now,
      now
    );
    return this.getScheduledAnnouncementById(result.lastInsertRowid, data.guildId);
  }

  /**
   * Fetches a scheduled announcement by ID scoped to a guild.
   */
  getScheduledAnnouncementById(id, guildId) {
    this.#assertReady();
    return this.statements.getScheduledAnnouncementById.get(id, guildId) || null;
  }

  /**
   * Lists scheduled announcements for a guild.
   */
  getGuildScheduledAnnouncements(guildId, limit = 25) {
    this.#assertReady();
    return this.statements.getGuildScheduledAnnouncements.all(guildId, limit);
  }

  /**
   * Fetches all enabled announcements whose next_run_at is due.
   */
  getDueScheduledAnnouncements(nowIso = new Date().toISOString()) {
    this.#assertReady();
    return this.statements.getDueScheduledAnnouncements.all(nowIso);
  }

  /**
   * Updates run state after a scheduled announcement executes.
   */
  recordScheduledAnnouncementRun({ id, enabled, nextRunAt, lastRunAt }) {
    this.#assertReady();
    const now = new Date().toISOString();
    this.statements.updateScheduledRunState.run(
      enabled ? 1 : 0,
      nextRunAt,
      lastRunAt,
      now,
      id
    );
  }

  /**
   * Pauses or resumes a scheduled announcement.
   */
  toggleScheduledAnnouncement({ id, guildId, enabled, nextRunAt }) {
    this.#assertReady();
    const now = new Date().toISOString();
    const res = this.statements.updateScheduledToggle.run(
      enabled ? 1 : 0,
      nextRunAt,
      now,
      id,
      guildId
    );
    return res.changes > 0;
  }

  /**
   * Deletes a scheduled announcement.
   */
  deleteScheduledAnnouncement(id, guildId) {
    this.#assertReady();
    const res = this.statements.deleteScheduledAnnouncement.run(id, guildId);
    return res.changes > 0;
  }

  /**
   * Closes the SQLite database connection cleanly.
   */
  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.statements = {};
    }
  }
}

/**
 * Safely parses JSON without throwing on malformed payloads.
 * @param {string | null} raw
 */
function safeJsonParse(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const defaultDatabase = new DatabaseService();

module.exports = {
  DatabaseService,
  database: defaultDatabase,
};
