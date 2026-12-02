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
      insertStarboardMessage: this.db.prepare(`
        INSERT OR IGNORE INTO starboard_messages (
          source_message_id, source_channel_id, starboard_message_id,
          starboard_channel_id, guild_id, created_at
        ) VALUES (?, ?, NULL, ?, ?, ?)
      `),
      getStarboardMessage: this.db.prepare(`
        SELECT source_message_id, source_channel_id, starboard_message_id,
               starboard_channel_id, guild_id, created_at
        FROM starboard_messages
        WHERE source_message_id = ?
      `),
      updateStarboardMessage: this.db.prepare(`
        UPDATE starboard_messages
        SET starboard_message_id = ?
        WHERE source_message_id = ?
      `),
      deleteStarboardMessage: this.db.prepare(`
        DELETE FROM starboard_messages
        WHERE source_message_id = ?
      `),
      insertModmailTicket: this.db.prepare(`
        INSERT INTO modmail_tickets (
          guild_id, user_id, user_tag, channel_id, opener_message_id,
          status, created_at, closed_at, closed_by, closed_by_tag,
          close_reason, message_count
        ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, NULL, NULL, NULL, NULL, 0)
      `),
      getModmailTicketById: this.db.prepare(`
        SELECT * FROM modmail_tickets
        WHERE id = ?
      `),
      getOpenModmailTicketByUser: this.db.prepare(`
        SELECT * FROM modmail_tickets
        WHERE guild_id = ? AND user_id = ? AND status = 'OPEN'
        LIMIT 1
      `),
      getOpenModmailTicketByChannel: this.db.prepare(`
        SELECT * FROM modmail_tickets
        WHERE channel_id = ? AND status = 'OPEN'
        LIMIT 1
      `),
      updateModmailOpenerMessage: this.db.prepare(`
        UPDATE modmail_tickets
        SET opener_message_id = ?
        WHERE id = ?
      `),
      closeModmailTicketAtomic: this.db.prepare(`
        UPDATE modmail_tickets
        SET status = 'CLOSED',
            closed_at = ?,
            closed_by = ?,
            closed_by_tag = ?,
            close_reason = ?
        WHERE id = ? AND status = 'OPEN'
      `),
      insertModmailMessage: this.db.prepare(`
        INSERT OR IGNORE INTO modmail_messages (
          ticket_id, sender_type, sender_id, sender_tag,
          content, attachments_json, discord_message_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `),
      incrementModmailMessageCount: this.db.prepare(`
        UPDATE modmail_tickets
        SET message_count = message_count + 1
        WHERE id = ?
      `),
      getModmailMessagesByTicket: this.db.prepare(`
        SELECT * FROM modmail_messages
        WHERE ticket_id = ?
        ORDER BY id ASC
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

  reserveStarboardMessage({ sourceMessageId, sourceChannelId, starboardChannelId, guildId }) {
    this.#assertReady();
    const result = this.statements.insertStarboardMessage.run(
      sourceMessageId,
      sourceChannelId,
      starboardChannelId,
      guildId,
      new Date().toISOString()
    );
    return result.changes === 1;
  }

  getStarboardMessage(sourceMessageId) {
    this.#assertReady();
    return this.statements.getStarboardMessage.get(sourceMessageId) || null;
  }

  setStarboardMessageId(sourceMessageId, starboardMessageId) {
    this.#assertReady();
    return this.statements.updateStarboardMessage.run(starboardMessageId, sourceMessageId).changes > 0;
  }

  deleteStarboardMessage(sourceMessageId) {
    this.#assertReady();
    return this.statements.deleteStarboardMessage.run(sourceMessageId).changes > 0;
  }

  /**
   * Creates a new OPEN Modmail ticket record.
   * @param {{ guildId: string, userId: string, userTag: string, channelId: string, openerMessageId?: string | null, createdAt?: string }} data
   */
  createModmailTicket({
    guildId,
    userId,
    userTag,
    channelId,
    openerMessageId = null,
    createdAt = new Date().toISOString(),
  }) {
    this.#assertReady();
    const result = this.statements.insertModmailTicket.run(
      guildId,
      userId,
      userTag,
      channelId,
      openerMessageId,
      createdAt
    );
    return this.getModmailTicketById(Number(result.lastInsertRowid));
  }

  /**
   * Fetches a Modmail ticket by ID.
   * @param {number} ticketId
   */
  getModmailTicketById(ticketId) {
    this.#assertReady();
    return this.statements.getModmailTicketById.get(ticketId) || null;
  }

  /**
   * Fetches the active OPEN Modmail ticket for a user in a guild.
   * @param {string} guildId
   * @param {string} userId
   */
  getOpenModmailTicketByUser(guildId, userId) {
    this.#assertReady();
    return this.statements.getOpenModmailTicketByUser.get(guildId, userId) || null;
  }

  /**
   * Fetches the active OPEN Modmail ticket mapped to a Discord channel.
   * @param {string} channelId
   */
  getOpenModmailTicketByChannel(channelId) {
    this.#assertReady();
    return this.statements.getOpenModmailTicketByChannel.get(channelId) || null;
  }

  /**
   * Stores the opening message ID on an existing Modmail ticket.
   * @param {number} ticketId
   * @param {string} openerMessageId
   */
  setModmailOpenerMessageId(ticketId, openerMessageId) {
    this.#assertReady();
    const res = this.statements.updateModmailOpenerMessage.run(openerMessageId, ticketId);
    return res.changes > 0;
  }

  /**
   * Atomically transitions an OPEN Modmail ticket to CLOSED so it cannot be closed twice.
   * @param {{ ticketId: number, closedBy: string, closedByTag: string, closeReason?: string | null, closedAt?: string }} params
   * @returns {{ closed: boolean, ticket: object | null }}
   */
  closeModmailTicket({
    ticketId,
    closedBy,
    closedByTag,
    closeReason = null,
    closedAt = new Date().toISOString(),
  }) {
    this.#assertReady();
    const tx = this.db.transaction(() => {
      const res = this.statements.closeModmailTicketAtomic.run(
        closedAt,
        closedBy,
        closedByTag,
        closeReason,
        ticketId
      );
      const ticket = this.statements.getModmailTicketById.get(ticketId) || null;
      return {
        closed: res.changes === 1,
        ticket,
      };
    });
    return tx();
  }

  /**
   * Persists a Modmail conversation message and increments message_count atomically.
   * Deduplicates by discord_message_id when provided.
   * @param {{
   *   ticketId: number,
   *   senderType: 'MEMBER' | 'ADMIN',
   *   senderId: string,
   *   senderTag: string,
   *   content: string,
   *   attachments?: Array<{ name: string, url: string, size?: number }> | null,
   *   discordMessageId?: string | null,
   *   createdAt?: string
   * }} params
   */
  recordModmailMessage({
    ticketId,
    senderType,
    senderId,
    senderTag,
    content,
    attachments = null,
    discordMessageId = null,
    createdAt = new Date().toISOString(),
  }) {
    this.#assertReady();
    const serializedAttachments =
      Array.isArray(attachments) && attachments.length > 0
        ? JSON.stringify(attachments)
        : null;

    const tx = this.db.transaction(() => {
      const res = this.statements.insertModmailMessage.run(
        ticketId,
        senderType,
        senderId,
        senderTag,
        content,
        serializedAttachments,
        discordMessageId,
        createdAt
      );
      if (res.changes > 0) {
        this.statements.incrementModmailMessageCount.run(ticketId);
      }
      return {
        inserted: res.changes > 0,
        id: res.changes > 0 ? Number(res.lastInsertRowid) : null,
      };
    });

    return tx();
  }

  /**
   * Fetches chronological conversation messages for a Modmail ticket.
   * @param {number} ticketId
   */
  getModmailMessages(ticketId) {
    this.#assertReady();
    const rows = this.statements.getModmailMessagesByTicket.all(ticketId);
    return rows.map((row) => ({
      ...row,
      attachments: safeJsonParse(row.attachments_json) || [],
    }));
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
