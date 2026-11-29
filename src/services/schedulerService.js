const { config } = require('../config/config');
const { database } = require('../database/database');
const { permissionService } = require('./permissionService');
const { announceService } = require('./announceService');
const {
  parseScheduleInput,
  computeNextRunForRecord,
} = require('../utils/scheduler');
const { parseHttpUrl } = require('../utils/embeds');
const logger = require('../utils/logger');

class SchedulerService {
  /**
   * @param {{
   *   db?: import('../database/database').DatabaseService,
   *   permissions?: import('./permissionService').PermissionService,
   *   announcer?: import('./announceService').AnnounceService
   * }} [deps]
   */
  constructor(deps = {}) {
    this.db = deps.db || database;
    this.permissions = deps.permissions || permissionService;
    this.announcer = deps.announcer || announceService;
    this.client = null;
    this.timer = null;
    this.processingIds = new Set();
  }

  /**
   * Starts the background scheduler polling loop (checks every 15 seconds).
   * @param {import('discord.js').Client} client
   */
  start(client) {
    this.client = client;
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.processDueSchedules(this.client).catch((err) => {
        logger.error('Error in scheduler polling tick', {
          error: err.message,
          stack: err.stack,
        });
      });
    }, 15_000);
    this.timer.unref();

    // Run an initial check right away after startup
    this.processDueSchedules(this.client).catch((err) => {
      logger.error('Error in initial scheduler check', { error: err.message });
    });

    logger.info('Scheduled announcements worker started (15s interval).');
  }

  /**
   * Stops the background scheduler loop cleanly.
   */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.client = null;
  }

  /**
   * Validates and persists a new scheduled announcement.
   */
  async createSchedule({
    guild,
    targetChannel,
    moderator,
    scheduleInput,
    title,
    message,
    bannerUrl = null,
    buttonLabel = null,
    buttonUrl = null,
    pingType = 'none',
    pingRoleId = null,
  }) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      '`/remind`'
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const parsedSchedule = parseScheduleInput(scheduleInput);
    if (!parsedSchedule.ok) {
      return { ok: false, isAccessDenied: false, reason: parsedSchedule.reason };
    }

    const channelCheck = await this.announcer.validateTargetChannel(
      guild,
      targetChannel
    );
    if (!channelCheck.ok) {
      return { ok: false, isAccessDenied: false, reason: channelCheck.reason };
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const cleanMessage = typeof message === 'string' ? message.trim() : '';
    if (!cleanTitle || cleanTitle.length > 256) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Judul pengingat wajib diisi (maksimal 256 karakter).',
      };
    }
    if (!cleanMessage || cleanMessage.length > 3800) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Isi pesan wajib diisi (maksimal 3800 karakter).',
      };
    }

    let normalizedBanner = null;
    if (bannerUrl && String(bannerUrl).trim()) {
      normalizedBanner = parseHttpUrl(bannerUrl);
      if (!normalizedBanner) {
        return {
          ok: false,
          isAccessDenied: false,
          reason: 'URL Banner tidak valid. Harus diawali `http://` atau `https://`.',
        };
      }
    }

    let normalizedButtonUrl = null;
    if (buttonUrl && String(buttonUrl).trim()) {
      normalizedButtonUrl = parseHttpUrl(buttonUrl);
      if (!normalizedButtonUrl) {
        return {
          ok: false,
          isAccessDenied: false,
          reason: 'URL Tombol Link tidak valid. Harus diawali `http://` atau `https://`.',
        };
      }
    }

    const record = this.db.createScheduledAnnouncement({
      guildId: guild.id,
      channelId: targetChannel.id,
      createdBy: moderator.id,
      scheduleType: parsedSchedule.scheduleType,
      scheduleExpr: parsedSchedule.scheduleExpr,
      scheduleLabel: parsedSchedule.scheduleLabel,
      title: cleanTitle,
      message: cleanMessage,
      bannerUrl: normalizedBanner,
      buttonLabel: buttonLabel ? String(buttonLabel).trim().slice(0, 80) : null,
      buttonUrl: normalizedButtonUrl,
      pingType,
      pingRoleId,
      enabled: true,
      nextRunAt: parsedSchedule.nextRunAt.toISOString(),
    });

    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: String(record.id),
      channelId: targetChannel.id,
      action: 'REMIND_CREATE',
      details: {
        scheduleType: record.schedule_type,
        scheduleExpr: record.schedule_expr,
        title: record.title,
      },
    });

    return { ok: true, record };
  }

  /**
   * Lists scheduled announcements for a guild.
   */
  listSchedules(guild, moderator) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      '`/remind list`'
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }
    return {
      ok: true,
      schedules: this.db.getGuildScheduledAnnouncements(guild.id, 25),
    };
  }

  /**
   * Pauses or resumes a scheduled announcement by ID.
   */
  toggleSchedule({ guild, moderator, scheduleId }) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      '`/remind toggle`'
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const record = this.db.getScheduledAnnouncementById(scheduleId, guild.id);
    if (!record) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Jadwal dengan ID **#${scheduleId}** tidak ditemukan di server ini.`,
      };
    }

    const nextEnabled = !record.enabled;
    let nextRunAt = record.next_run_at;

    if (nextEnabled) {
      const computed = computeNextRunForRecord(record, new Date(), config.branding.timezone);
      if (!computed) {
        return {
          ok: false,
          isAccessDenied: false,
          reason:
            'Jadwal sekali jalan ini waktunya sudah lewat dan tidak dapat diaktifkan kembali. Buat jadwal baru dengan `/remind add`.',
        };
      }
      nextRunAt = computed.toISOString();
    }

    this.db.toggleScheduledAnnouncement({
      id: record.id,
      guildId: guild.id,
      enabled: nextEnabled,
      nextRunAt,
    });

    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: String(record.id),
      channelId: record.channel_id,
      action: nextEnabled ? 'REMIND_RESUME' : 'REMIND_PAUSE',
    });

    return {
      ok: true,
      record: this.db.getScheduledAnnouncementById(record.id, guild.id),
      enabled: nextEnabled,
    };
  }

  /**
   * Deletes a scheduled announcement by ID.
   */
  deleteSchedule({ guild, moderator, scheduleId }) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      '`/remind delete`'
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const record = this.db.getScheduledAnnouncementById(scheduleId, guild.id);
    if (!record) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Jadwal dengan ID **#${scheduleId}** tidak ditemukan di server ini.`,
      };
    }

    this.db.deleteScheduledAnnouncement(record.id, guild.id);
    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: String(record.id),
      channelId: record.channel_id,
      action: 'REMIND_DELETE',
      details: { title: record.title },
    });

    return { ok: true, deletedRecord: record };
  }

  /**
   * Manually triggers a scheduled announcement immediately (without altering recurring schedule).
   */
  async runScheduleNow({ guild, moderator, scheduleId }) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      '`/remind run`'
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const record = this.db.getScheduledAnnouncementById(scheduleId, guild.id);
    if (!record) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Jadwal dengan ID **#${scheduleId}** tidak ditemukan di server ini.`,
      };
    }

    const channel = await this.announcer.resolveGuildChannel(guild, record.channel_id);
    if (!channel) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Channel <#${record.channel_id}> tidak ditemukan di server ini.`,
      };
    }

    const res = await this.announcer.publishAnnouncement({
      guild,
      targetChannel: channel,
      moderator,
      title: record.title,
      message: record.message,
      bannerUrl: record.banner_url,
      buttonLabel: record.button_label,
      buttonUrl: record.button_url,
      pingType: record.ping_type,
      pingRoleId: record.ping_role_id,
      footerLabel: `Pengingat #${record.id} (Manual Test)`,
      auditAction: 'REMIND_MANUAL_RUN',
    });

    return res;
  }

  /**
   * Checks SQLite for due scheduled announcements and dispatches them safely.
   * @param {import('discord.js').Client} client
   */
  async processDueSchedules(client, now = new Date()) {
    if (!client) return 0;

    const dueRecords = this.db.getDueScheduledAnnouncements(now.toISOString());
    let dispatchedCount = 0;

    for (const record of dueRecords) {
      if (this.processingIds.has(record.id)) continue;
      this.processingIds.add(record.id);

      try {
        // Compute and persist next schedule state FIRST to prevent double-firing across ticks
        const isOneTime = record.schedule_type === 'once';
        const nextRunDate = isOneTime
          ? null
          : computeNextRunForRecord(record, now, config.branding.timezone);

        this.db.recordScheduledAnnouncementRun({
          id: record.id,
          enabled: !isOneTime && Boolean(nextRunDate),
          nextRunAt: nextRunDate ? nextRunDate.toISOString() : null,
          lastRunAt: now.toISOString(),
        });

        const guild =
          client.guilds?.cache?.get(record.guild_id) ||
          (typeof client.guilds?.fetch === 'function'
            ? await client.guilds.fetch(record.guild_id).catch(() => null)
            : null);

        if (!guild) {
          logger.warn('Skipping scheduled announcement: guild not accessible', {
            scheduleId: record.id,
            guildId: record.guild_id,
          });
          continue;
        }

        const channel = await this.announcer.resolveGuildChannel(
          guild,
          record.channel_id
        );
        if (!channel) {
          this.db.logModerationAction({
            guildId: guild.id,
            moderatorId: record.created_by,
            targetId: String(record.id),
            channelId: record.channel_id,
            action: 'REMIND_FAILED',
            details: { reason: 'Target channel not found' },
          });
          continue;
        }

        const res = await this.announcer.publishAnnouncement({
          guild,
          targetChannel: channel,
          moderator: null,
          title: record.title,
          message: record.message,
          bannerUrl: record.banner_url,
          buttonLabel: record.button_label,
          buttonUrl: record.button_url,
          pingType: record.ping_type,
          pingRoleId: record.ping_role_id,
          footerLabel: record.schedule_label,
        });

        if (res.ok) {
          dispatchedCount += 1;
          this.db.logModerationAction({
            guildId: guild.id,
            moderatorId: record.created_by,
            targetId: String(record.id),
            channelId: record.channel_id,
            action: 'REMIND_DISPATCHED',
            details: { title: record.title, messageId: res.messageId },
          });
        } else {
          this.db.logModerationAction({
            guildId: guild.id,
            moderatorId: record.created_by,
            targetId: String(record.id),
            channelId: record.channel_id,
            action: 'REMIND_FAILED',
            details: { reason: res.reason },
          });
        }
      } catch (error) {
        logger.error('Failed to dispatch scheduled announcement', {
          scheduleId: record.id,
          guildId: record.guild_id,
          error: error.message,
        });
      } finally {
        this.processingIds.delete(record.id);
      }
    }

    return dispatchedCount;
  }
}

const schedulerService = new SchedulerService();

module.exports = {
  SchedulerService,
  schedulerService,
};
