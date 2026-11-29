const { PermissionFlagsBits, DiscordAPIError } = require('discord.js');
const { config } = require('../config/config');
const { database } = require('../database/database');
const { permissionService } = require('./permissionService');
const { executeWithRateLimitRetry } = require('../utils/cooldown');
const { checkMemberPermissions, sanitizeReason } = require('../utils/validators');
const {
  buildSayAnnouncementPayload,
  buildDmRecipientPayload,
} = require('../utils/embeds');

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

class AdminMessageService {
  /**
   * @param {{ db?: import('../database/database').DatabaseService, permissions?: import('./permissionService').PermissionService }} [deps]
   */
  constructor(deps = {}) {
    this.db = deps.db || database;
    this.permissions = deps.permissions || permissionService;
  }

  /**
   * Resolves the bot's GuildMember safely.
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
   * Bulk-deletes recent messages in a text channel (optionally filtered by user).
   * Handles Discord's 14-day bulkDelete limit gracefully without crashing.
   */
  async clearMessages({
    guild,
    channel,
    moderator,
    amount,
    targetUserId = null,
    reason = null,
  }) {
    const auth = this.permissions.canExecuteAdminCommand(guild, moderator, '`/clear`');
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    if (!Number.isInteger(amount) || amount < 1 || amount > 100) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Amount must be a whole number between 1 and 100.',
      };
    }

    if (
      !channel ||
      typeof channel.isTextBased !== 'function' ||
      !channel.isTextBased() ||
      typeof channel.bulkDelete !== 'function' ||
      !channel.messages?.fetch
    ) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'This command can only be used in a standard guild text channel.',
      };
    }

    const botMember = await this.resolveBotMember(guild);
    const botCheck = checkMemberPermissions(
      botMember,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
      channel
    );
    if (!botCheck.allowed) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Bot lacks required Discord permission(s) in <#${channel.id}>: ${botCheck.missing.join(', ')}.`,
      };
    }

    const fetchLimit = targetUserId ? 100 : amount;
    const fetched = await executeWithRateLimitRetry(
      () => channel.messages.fetch({ limit: fetchLimit }),
      { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ClearFetch(${channel.id})` }
    );

    let matched = [...fetched.values()];
    if (targetUserId) {
      matched = matched.filter((msg) => msg.author?.id === targetUserId).slice(0, amount);
    } else {
      matched = matched.slice(0, amount);
    }

    if (matched.length === 0) {
      return {
        ok: true,
        channelId: channel.id,
        deletedCount: 0,
        skippedOldCount: 0,
        targetUserId,
        reason: sanitizeReason(reason, 'Channel cleanup by Administrator'),
      };
    }

    const cutoff = Date.now() - FOURTEEN_DAYS_MS;
    const deletable = [];
    let skippedOldCount = 0;

    for (const msg of matched) {
      const createdAt = msg.createdTimestamp ?? Date.now();
      if (createdAt > cutoff) {
        deletable.push(msg);
      } else {
        skippedOldCount += 1;
      }
    }

    let deletedCount = 0;
    if (deletable.length > 0) {
      const deleted = await executeWithRateLimitRetry(
        () => channel.bulkDelete(deletable, true),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ClearBulkDelete(${channel.id})` }
      );
      deletedCount = deleted?.size ?? deletable.length;
    }

    const auditReason = sanitizeReason(reason, 'Channel cleanup by Administrator');
    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: targetUserId,
      channelId: channel.id,
      action: 'CLEAR',
      details: {
        requestedAmount: amount,
        deletedCount,
        skippedOldCount,
        reason: auditReason,
      },
    });

    return {
      ok: true,
      channelId: channel.id,
      deletedCount,
      skippedOldCount,
      targetUserId,
      reason: auditReason,
    };
  }

  /**
   * Sends a message (plain text or branded embed) to a guild text channel as the bot.
   */
  async sendSayMessage({
    guild,
    targetChannel,
    moderator,
    message,
    asEmbed = false,
    title = null,
  }) {
    const auth = this.permissions.canExecuteAdminCommand(guild, moderator, '`/say`');
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    const content = typeof message === 'string' ? message.trim() : '';
    if (!content) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Message content cannot be empty.',
      };
    }

    if (!asEmbed && content.length > 2000) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Plain text messages cannot exceed 2000 characters. Enable `embed:true` for longer messages.',
      };
    }
    if (asEmbed && content.length > 4000) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Embed message content cannot exceed 4000 characters.',
      };
    }

    if (
      !targetChannel ||
      targetChannel.guildId !== guild.id ||
      typeof targetChannel.isTextBased !== 'function' ||
      !targetChannel.isTextBased() ||
      typeof targetChannel.send !== 'function'
    ) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Target channel must be a valid text channel in this server.',
      };
    }

    const isThread =
      typeof targetChannel.isThread === 'function' && targetChannel.isThread();
    const requiredPerms = [
      PermissionFlagsBits.ViewChannel,
      isThread ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages,
    ];
    if (asEmbed) {
      requiredPerms.push(PermissionFlagsBits.EmbedLinks);
    }

    const botMember = await this.resolveBotMember(guild);
    const botCheck = checkMemberPermissions(botMember, requiredPerms, targetChannel);
    if (!botCheck.allowed) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `Bot lacks required Discord permission(s) in <#${targetChannel.id}>: ${botCheck.missing.join(', ')}.`,
      };
    }

    const cleanTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 256) : null;
    const payload = asEmbed
      ? buildSayAnnouncementPayload({ title: cleanTitle, message: content })
      : { content };

    const sent = await executeWithRateLimitRetry(
      () => targetChannel.send(payload),
      { maxRetries: config.voiceKick.kickAllMaxRetries, context: `Say(${targetChannel.id})` }
    );

    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: sent?.id || null,
      channelId: targetChannel.id,
      action: 'SAY',
      details: {
        asEmbed,
        title: cleanTitle,
        preview: content.slice(0, 200),
      },
    });

    return {
      ok: true,
      channelId: targetChannel.id,
      messageId: sent?.id || null,
      messageUrl: sent?.url || null,
      asEmbed,
    };
  }

  /**
   * Sends a Direct Message to a guild member as the bot.
   */
  async sendDirectMessage({
    guild,
    moderator,
    targetUser,
    message,
    asEmbed = true,
  }) {
    const auth = this.permissions.canExecuteAdminCommand(guild, moderator, '`/dm`');
    if (!auth.allowed) {
      return { ok: false, isAccessDenied: true, reason: auth.reason };
    }

    if (!targetUser || !targetUser.id) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Target user could not be resolved.',
      };
    }

    if (targetUser.bot) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'You cannot send a Direct Message to a bot account.',
      };
    }

    const memberInGuild =
      guild.members?.cache?.get(targetUser.id) ||
      (typeof guild.members?.fetch === 'function'
        ? await guild.members.fetch(targetUser.id).catch(() => null)
        : null);

    if (!memberInGuild) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: `<@${targetUser.id}> is not a member of this server.`,
      };
    }

    const content = typeof message === 'string' ? message.trim() : '';
    if (!content) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Message content cannot be empty.',
      };
    }

    if (!asEmbed && content.length > 2000) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Plain text DM cannot exceed 2000 characters.',
      };
    }
    if (asEmbed && content.length > 4000) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Embed DM cannot exceed 4000 characters.',
      };
    }

    const guildIcon =
      typeof guild.iconURL === 'function'
        ? guild.iconURL({ extension: 'png', size: 256 })
        : null;
    const payload = asEmbed
      ? buildDmRecipientPayload({
          guildName: guild.name,
          guildIcon,
          message: content,
        })
      : { content };

    try {
      await executeWithRateLimitRetry(
        () => targetUser.send(payload),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: `DM(${targetUser.id})` }
      );
    } catch (error) {
      if (
        error?.code === 50007 ||
        (error instanceof DiscordAPIError && error.code === 50007)
      ) {
        return {
          ok: false,
          isAccessDenied: false,
          reason: `Cannot send DM to <@${targetUser.id}>. The user may have DMs disabled for this server or blocked the bot.`,
        };
      }
      throw error;
    }

    const preview = content.length > 150 ? `${content.slice(0, 147)}...` : content;

    this.db.logModerationAction({
      guildId: guild.id,
      moderatorId: moderator.id,
      targetId: targetUser.id,
      channelId: 'DM',
      action: 'DM_USER',
      details: {
        asEmbed,
        preview,
      },
    });

    return {
      ok: true,
      targetUserId: targetUser.id,
      asEmbed,
      preview,
    };
  }
}

const adminMessageService = new AdminMessageService();

module.exports = {
  AdminMessageService,
  adminMessageService,
  FOURTEEN_DAYS_MS,
};
