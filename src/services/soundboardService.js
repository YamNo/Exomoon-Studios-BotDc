const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { config } = require('../config/config');
const { database } = require('../database/database');
const { permissionService } = require('./permissionService');
const { executeWithRateLimitRetry, sleep } = require('../utils/cooldown');
const {
  isSoundboardVoiceChannel,
  checkMemberPermissions,
  sanitizeReason,
} = require('../utils/validators');
const { buildSoundboardAnnouncementPayload } = require('../utils/embeds');
const logger = require('../utils/logger');

/**
 * Formats a Discord REST error into a concise human-readable reason.
 * @param {unknown} error
 * @returns {string}
 */
function formatChannelError(error) {
  if (!error || typeof error !== 'object') return 'Unknown error';
  if (error.code === 50013) return 'Missing Permissions (Manage Permissions / UseSoundboard)';
  if (error.code === 50001) return 'Missing Access (View Channel)';
  return error.message || error.name || 'Failed to update channel overwrites';
}

class SoundboardService {
  /**
   * @param {{ db?: import('../database/database').DatabaseService, permissions?: import('./permissionService').PermissionService }} [deps]
   */
  constructor(deps = {}) {
    this.db = deps.db || database;
    this.permissions = deps.permissions || permissionService;
  }

  /**
   * Collects all GuildVoice channels managed by the bot in a guild.
   * @param {import('discord.js').Guild} guild
   * @returns {Promise<import('discord.js').VoiceChannel[]>}
   */
  async getGuildVoiceChannels(guild) {
    let channels = [...guild.channels.cache.values()].filter((ch) =>
      isSoundboardVoiceChannel(ch)
    );

    if (channels.length === 0 && typeof guild.channels.fetch === 'function') {
      const fetched = await guild.channels.fetch();
      channels = [...fetched.values()].filter((ch) => isSoundboardVoiceChannel(ch));
    }

    return channels.sort(
      (a, b) => (a.rawPosition ?? a.position ?? 0) - (b.rawPosition ?? b.position ?? 0)
    );
  }

  /**
   * Resolves the bot's GuildMember instance safely.
   * @param {import('discord.js').Guild} guild
   */
  async resolveBotMember(guild) {
    if (guild.members.me) return guild.members.me;
    if (typeof guild.members.fetchMe === 'function') {
      return guild.members.fetchMe();
    }
    if (guild.client?.user?.id && typeof guild.members.fetch === 'function') {
      return guild.members.fetch(guild.client.user.id);
    }
    return null;
  }

  /**
   * Sends Soundboard ON/OFF notification embed to the configured announcement channel.
   */
  async sendAnnouncement({
    guild,
    enabled,
    moderatorId,
    reason = null,
    succeededCount,
    totalChannels,
    scopedChannelId = null,
    updatedAt,
    channelId = config.soundboard.announceChannelId,
  }) {
    if (!channelId) {
      return { sent: false, channelId: null, reason: 'Announcement channel ID not configured' };
    }

    let channel = guild.channels.cache.get(channelId);
    if (!channel && typeof guild.channels.fetch === 'function') {
      channel = await guild.channels.fetch(channelId).catch(() => null);
    }

    if (!channel) {
      return {
        sent: false,
        channelId,
        reason: `Channel ${channelId} not found in this server`,
      };
    }

    if (
      typeof channel.isTextBased !== 'function' ||
      !channel.isTextBased() ||
      typeof channel.send !== 'function'
    ) {
      return {
        sent: false,
        channelId,
        reason: `Channel ${channelId} is not a text-based channel`,
      };
    }

    const botMember = await this.resolveBotMember(guild);
    const botCheck = checkMemberPermissions(
      botMember,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ],
      channel
    );
    if (!botCheck.allowed) {
      return {
        sent: false,
        channelId,
        reason: `Bot lacks permission(s) in <#${channelId}>: ${botCheck.missing.join(', ')}`,
      };
    }

    const payload = buildSoundboardAnnouncementPayload({
      guildName: guild.name,
      guildIcon:
        typeof guild.iconURL === 'function'
          ? guild.iconURL({ extension: 'png', size: 256 })
          : null,
      enabled,
      reason,
      succeededCount,
      totalChannels,
      scopedChannelId,
      updatedAt,
    });

    try {
      await executeWithRateLimitRetry(
        () => channel.send(payload),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: `SoundboardNotify(${channelId})` }
      );
      return { sent: true, channelId };
    } catch (error) {
      logger.warn('Failed to send Soundboard announcement embed', {
        guildId: guild.id,
        channelId,
        error: error.message,
      });
      return {
        sent: false,
        channelId,
        reason: error.message || 'Failed to send notification message',
      };
    }
  }

  /**
   * Enables or disables Soundboard across specified channel or all GuildVoice channels.
   * Preserves all unrelated permissions, Administrator roles, and bot permissions.
   */
  async setSoundboardState({
    guild,
    moderator,
    enabled,
    targetChannel = null,
    reason = null,
    announceChannelId = config.soundboard.announceChannelId,
  }) {
    const auth = this.permissions.canExecuteAdminCommand(
      guild,
      moderator,
      `\`/soundboard ${enabled ? 'on' : 'off'}\``
    );
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    if (targetChannel && !isSoundboardVoiceChannel(targetChannel)) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Selected channel must be a standard Voice Channel.',
      };
    }

    const channels = targetChannel
      ? [targetChannel]
      : await this.getGuildVoiceChannels(guild);

    if (channels.length === 0) {
      return {
        ok: true,
        totalChannels: 0,
        managedChannelsCount: 0,
        succeeded: [],
        failed: [],
        statusLabel: 'NO_CHANNELS',
        settings: this.db.getOrCreateGuildSettings(guild.id),
        accessSummary: this.buildAccessSummary(guild, enabled, []),
        announcement: null,
      };
    }

    const botMember = await this.resolveBotMember(guild);
    const everyoneRole = guild.roles?.everyone;
    if (!everyoneRole) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Could not resolve @everyone role for this guild.',
      };
    }

    const cleanReason =
      typeof reason === 'string' && reason.trim() ? sanitizeReason(reason) : null;
    const auditReason = sanitizeReason(
      cleanReason,
      `Exomoon Helps Soundboard ${enabled ? 'ON' : 'OFF'} by ${moderator.id}`
    );

    const succeeded = [];
    const failed = [];

    for (let i = 0; i < channels.length; i += 1) {
      const channel = channels[i];
      const botPerms = botMember ? channel.permissionsFor(botMember) : null;

      if (
        !botPerms ||
        !botPerms.has(PermissionFlagsBits.ViewChannel) ||
        !botPerms.has(PermissionFlagsBits.ManageRoles)
      ) {
        failed.push({
          channelId: channel.id,
          channelName: channel.name,
          reason: 'Bot lacks ViewChannel or ManagePermissions (ManageRoles) on this channel',
        });
        continue;
      }

      try {
        await executeWithRateLimitRetry(
          () =>
            channel.permissionOverwrites.edit(
              everyoneRole,
              { UseSoundboard: enabled ? true : false },
              { reason: auditReason }
            ),
          {
            maxRetries: config.voiceKick.kickAllMaxRetries,
            context: `Soundboard(${channel.id})`,
          }
        );

        this.db.setVoiceChannelConfig(guild.id, channel.id, {
          soundboardEnabled: enabled,
          soundboardSyncedAt: new Date().toISOString(),
          updatedBy: moderator.id,
        });

        succeeded.push({
          channelId: channel.id,
          channelName: channel.name,
        });
      } catch (error) {
        logger.warn('Failed to update Soundboard overwrite on channel', {
          guildId: guild.id,
          channelId: channel.id,
          channelName: channel.name,
          error: error.message,
        });

        failed.push({
          channelId: channel.id,
          channelName: channel.name,
          reason: formatChannelError(error),
        });
      }

      if (i < channels.length - 1) {
        await sleep(150);
      }
    }

    let settings;
    let statusLabel;
    let announcement = null;

    if (succeeded.length > 0) {
      settings = this.db.setSoundboardStatus({
        guildId: guild.id,
        enabled,
        userId: moderator.id,
        details: {
          scopedChannelId: targetChannel?.id || null,
          totalChannels: channels.length,
          succeededCount: succeeded.length,
          failedCount: failed.length,
          reason: cleanReason,
        },
      });

      statusLabel =
        failed.length > 0
          ? `⚠️ Partial Success (${succeeded.length}/${channels.length} updated)`
          : '✅ Completed (All managed channels updated)';

      announcement = await this.sendAnnouncement({
        guild,
        enabled,
        moderatorId: moderator.id,
        reason: cleanReason,
        succeededCount: succeeded.length,
        totalChannels: channels.length,
        scopedChannelId: targetChannel?.id || null,
        updatedAt: settings.updatedAt,
        channelId: announceChannelId,
      });
    } else {
      this.db.logSoundboardAction({
        guildId: guild.id,
        userId: moderator.id,
        action: enabled ? 'SOUNDBOARD_ON_FAILED' : 'SOUNDBOARD_OFF_FAILED',
        details: {
          scopedChannelId: targetChannel?.id || null,
          totalChannels: channels.length,
          failedCount: failed.length,
        },
      });
      settings = this.db.getOrCreateGuildSettings(guild.id);
      statusLabel = '❌ Failed (0 channels updated; database state unchanged)';
    }

    const allVoiceChannels = targetChannel
      ? await this.getGuildVoiceChannels(guild)
      : channels;

    return {
      ok: true,
      totalChannels: channels.length,
      managedChannelsCount: allVoiceChannels.length,
      succeeded,
      failed,
      statusLabel,
      settings,
      accessSummary: this.buildAccessSummary(
        guild,
        settings.soundboardEnabled,
        allVoiceChannels
      ),
      announcement,
    };
  }

  /**
   * Summarizes which roles currently have Soundboard access.
   */
  buildAccessSummary(guild, soundboardEnabled, channels = []) {
    if (soundboardEnabled) {
      return 'All Eligible Members (`@everyone`) & Administrators';
    }

    const explicitAllowRoleIds = new Set();
    for (const channel of channels) {
      const overwrites = channel.permissionOverwrites?.cache;
      if (!overwrites) continue;
      for (const overwrite of overwrites.values()) {
        if (overwrite.id === guild.id) continue;
        const role = guild.roles?.cache?.get(overwrite.id);
        if (!role) continue;
        if (role.permissions.has(PermissionFlagsBits.Administrator) || role.managed) continue;
        if (overwrite.allow?.has(PermissionFlagsBits.UseSoundboard)) {
          explicitAllowRoleIds.add(role.id);
        }
      }
    }

    if (explicitAllowRoleIds.size === 0) {
      return 'Administrators Only';
    }

    const roleMentions = [...explicitAllowRoleIds]
      .slice(0, 5)
      .map((id) => `<@&${id}>`)
      .join(', ');
    const extra =
      explicitAllowRoleIds.size > 5
        ? ` (+${explicitAllowRoleIds.size - 5} more)`
        : '';
    return `Administrators & Explicit Roles (${roleMentions}${extra})`;
  }

  /**
   * Gathers complete Soundboard status information for /soundboard status.
   * @param {import('discord.js').Guild} guild
   */
  async getStatus(guild) {
    const settings = this.db.getOrCreateGuildSettings(guild.id);
    const channels = await this.getGuildVoiceChannels(guild);
    const latestLog = this.db.getLatestSoundboardLog(guild.id);

    return {
      guildName: guild.name,
      guildIcon:
        typeof guild.iconURL === 'function'
          ? guild.iconURL({ extension: 'png', size: 256 })
          : null,
      soundboardEnabled: settings.soundboardEnabled,
      managedChannelsCount: channels.length,
      accessSummary: this.buildAccessSummary(
        guild,
        settings.soundboardEnabled,
        channels
      ),
      lastUpdatedAt: settings.updatedAt,
      lastUpdatedBy: settings.lastUpdatedBy || latestLog?.user_id || null,
    };
  }

  /**
   * Ensures newly joined voice channels adhere to guild OFF state when needed.
   * @param {import('discord.js').VoiceBasedChannel} channel
   */
  async syncChannelOnVoiceJoin(channel) {
    if (!channel || channel.type !== ChannelType.GuildVoice) return false;

    const guild = channel.guild;
    const settings = this.db.getOrCreateGuildSettings(guild.id);
    if (settings.soundboardEnabled) {
      return false;
    }

    const channelSetting = this.db.getVoiceChannelConfig(guild.id, channel.id);
    if (channelSetting?.configuration?.soundboardEnabled === false) {
      const everyoneOverwrite = channel.permissionOverwrites?.cache?.get(guild.id);
      if (everyoneOverwrite?.deny?.has(PermissionFlagsBits.UseSoundboard)) {
        return false;
      }
    }

    const botMember = await this.resolveBotMember(guild);
    const botPerms = botMember ? channel.permissionsFor(botMember) : null;
    if (
      !botPerms ||
      !botPerms.has(PermissionFlagsBits.ViewChannel) ||
      !botPerms.has(PermissionFlagsBits.ManageRoles)
    ) {
      return false;
    }

    const everyoneRole = guild.roles?.everyone;
    if (!everyoneRole) return false;

    await executeWithRateLimitRetry(
      () =>
        channel.permissionOverwrites.edit(
          everyoneRole,
          { UseSoundboard: false },
          { reason: 'Exomoon Helps auto-sync: guild Soundboard is disabled' }
        ),
      { maxRetries: 2, context: `VoiceJoinSync(${channel.id})` }
    );

    this.db.setVoiceChannelConfig(guild.id, channel.id, {
      soundboardEnabled: false,
      soundboardSyncedAt: new Date().toISOString(),
    });
    return true;
  }
}

const soundboardService = new SoundboardService();

module.exports = {
  SoundboardService,
  soundboardService,
};
