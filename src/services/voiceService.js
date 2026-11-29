const { PermissionFlagsBits } = require('discord.js');
const { config } = require('../config/config');
const { database } = require('../database/database');
const { permissionService } = require('./permissionService');
const { executeWithRateLimitRetry, sleep } = require('../utils/cooldown');
const {
  isVoiceChannel,
  validateModeratorHierarchy,
  checkTargetProtection,
  checkMemberPermissions,
  sanitizeReason,
} = require('../utils/validators');
const logger = require('../utils/logger');

class VoiceService {
  /**
   * @param {{ db?: import('../database/database').DatabaseService, permissions?: import('./permissionService').PermissionService }} [deps]
   */
  constructor(deps = {}) {
    this.db = deps.db || database;
    this.permissions = deps.permissions || permissionService;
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
   * Resolves the bot's required permissions on guild or channel.
   * @param {import('discord.js').Guild} guild
   * @param {bigint[]} requiredPermissions
   * @param {import('discord.js').GuildBasedChannel | null} [channel]
   */
  async validateBotPermissions(guild, requiredPermissions, channel = null) {
    const botMember = await this.resolveBotMember(guild);
    if (!botMember) {
      return {
        allowed: false,
        reason: 'Bot member context could not be resolved in this server.',
      };
    }

    const check = checkMemberPermissions(botMember, requiredPermissions, channel);
    if (!check.allowed) {
      return {
        allowed: false,
        reason: `Bot lacks required Discord permission(s): ${check.missing.join(', ')}.`,
      };
    }

    return { allowed: true, botMember };
  }

  /**
   * Collects an accurate snapshot of connected voice members, eligible targets, bots, and protected admins.
   */
  async collectKickAllSnapshot({ guild, moderator }) {
    const auth = this.permissions.canExecuteVoiceKickAll(guild, moderator);
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const botCheck = await this.validateBotPermissions(guild, [
      PermissionFlagsBits.MoveMembers,
    ]);
    if (!botCheck.allowed) {
      return { ok: false, isAccessDenied: false, reason: botCheck.reason };
    }

    const voiceChannels = [...guild.channels.cache.values()].filter((ch) =>
      isVoiceChannel(ch)
    );

    /** @type {Map<string, { member: import('discord.js').GuildMember, channel: import('discord.js').VoiceBasedChannel }>} */
    const connectedMap = new Map();

    if (guild.voiceStates?.cache) {
      for (const vs of guild.voiceStates.cache.values()) {
        if (!vs.channelId || !vs.channel) continue;
        let member = vs.member;
        if (!member && typeof guild.members.fetch === 'function') {
          member = await guild.members.fetch(vs.id).catch(() => null);
        }
        if (member) {
          connectedMap.set(member.id, { member, channel: vs.channel });
        }
      }
    }

    for (const channel of voiceChannels) {
      if (!channel.members) continue;
      for (const member of channel.members.values()) {
        if (!connectedMap.has(member.id)) {
          connectedMap.set(member.id, { member, channel });
        }
      }
    }

    const targets = [];
    const exempted = [];
    let botCount = 0;
    const occupiedChannelIds = new Set();

    for (const { member, channel } of connectedMap.values()) {
      occupiedChannelIds.add(channel.id);

      if (member.user?.bot) {
        botCount += 1;
        exempted.push({ member, channel, reason: 'Bot account' });
        continue;
      }

      const protection = checkTargetProtection({
        guild,
        moderator,
        target: member,
        allowOwnerBypass: false,
      });

      if (protection.protected) {
        exempted.push({ member, channel, reason: protection.reason });
        continue;
      }

      const hierarchy = validateModeratorHierarchy(guild, moderator, member);
      if (!hierarchy.valid) {
        exempted.push({ member, channel, reason: hierarchy.reason });
        continue;
      }

      targets.push({ member, channel });
    }

    return {
      ok: true,
      totalInVoice: connectedMap.size,
      voiceChannelCount: voiceChannels.length,
      occupiedChannelCount: occupiedChannelIds.size,
      targets,
      exempted,
      botCount,
    };
  }

  /**
   * Executes Voice Kick All gradually with Discord API rate-limit handling.
   */
  async executeKickAll({ guild, moderator, reason, onProgress = null }) {
    const snapshot = await this.collectKickAllSnapshot({ guild, moderator });
    if (!snapshot.ok) {
      return snapshot;
    }

    const auditReason = sanitizeReason(reason, 'Voice Kick All by Exomoon Helps');
    const targets = snapshot.targets;
    const failedDetails = [];
    let succeededCount = 0;

    for (let i = 0; i < targets.length; i += 1) {
      const { member, channel } = targets[i];

      if (!member.voice?.channelId) {
        continue;
      }

      const channelBotCheck = await this.validateBotPermissions(
        guild,
        [PermissionFlagsBits.MoveMembers],
        channel
      );
      if (!channelBotCheck.allowed) {
        failedDetails.push({
          userId: member.id,
          channelId: channel.id,
          reason: channelBotCheck.reason,
        });
        continue;
      }

      try {
        await executeWithRateLimitRetry(
          () =>
            member.voice.disconnect(
              `${auditReason} | Mod: ${moderator.user?.tag || moderator.id}`
            ),
          {
            maxRetries: config.voiceKick.kickAllMaxRetries,
            context: `VoiceKickAll(${member.id})`,
          }
        );
        succeededCount += 1;
      } catch (error) {
        const errMsg = error?.message || error?.name || 'Discord API disconnect failed';
        logger.warn('Failed to disconnect member during Voice Kick All', {
          guildId: guild.id,
          targetId: member.id,
          channelId: channel.id,
          error: errMsg,
        });
        failedDetails.push({
          userId: member.id,
          channelId: channel.id,
          reason: errMsg,
        });
      }

      if (typeof onProgress === 'function' && (i + 1) % 5 === 0 && i + 1 < targets.length) {
        await onProgress({ processed: i + 1, total: targets.length, succeededCount });
      }

      if (i < targets.length - 1 && config.voiceKick.kickAllDelayMs > 0) {
        await sleep(config.voiceKick.kickAllDelayMs);
      }
    }

    this.db.logVoiceAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: 'ALL',
      channelId: 'ALL',
      action: 'VOICE_KICK_ALL',
      reason: `${auditReason} (Targets: ${targets.length}, Disconnected: ${succeededCount}, Failed: ${failedDetails.length}, Exempted: ${snapshot.exempted.length})`,
    });

    return {
      ok: true,
      totalTargets: targets.length,
      succeededCount,
      failedDetails,
      exemptedCount: snapshot.exempted.length,
      reason: auditReason,
    };
  }
}

const voiceService = new VoiceService();

module.exports = {
  VoiceService,
  voiceService,
};
