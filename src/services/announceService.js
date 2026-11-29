const { PermissionFlagsBits } = require('discord.js');
const { config } = require('../config/config');
const { database } = require('../database/database');
const { permissionService } = require('./permissionService');
const { executeWithRateLimitRetry } = require('../utils/cooldown');
const { checkMemberPermissions } = require('../utils/validators');
const {
  parseHttpUrl,
  resolvePingConfiguration,
  buildRichAnnouncementPayload,
} = require('../utils/embeds');

class AnnounceService {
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
   * Resolves a channel inside a guild by ID (falling back to REST fetch).
   * @param {import('discord.js').Guild} guild
   * @param {string} channelId
   */
  async resolveGuildChannel(guild, channelId) {
    let channel = guild.channels.cache.get(channelId);
    if (!channel && typeof guild.channels.fetch === 'function') {
      channel = await guild.channels.fetch(channelId).catch(() => null);
    }
    return channel || null;
  }

  /**
   * Validates that a target channel is text-based in this guild and the bot can send Components V2 cards.
   */
  async validateTargetChannel(guild, targetChannel) {
    if (
      !targetChannel ||
      targetChannel.guildId !== guild.id ||
      typeof targetChannel.isTextBased !== 'function' ||
      !targetChannel.isTextBased() ||
      typeof targetChannel.send !== 'function'
    ) {
      return {
        ok: false,
        reason: 'Target channel must be a valid text channel inside this server.',
      };
    }

    const isThread =
      typeof targetChannel.isThread === 'function' && targetChannel.isThread();
    const requiredPerms = [
      PermissionFlagsBits.ViewChannel,
      isThread
        ? PermissionFlagsBits.SendMessagesInThreads
        : PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ];

    const botMember = await this.resolveBotMember(guild);
    const botCheck = checkMemberPermissions(botMember, requiredPerms, targetChannel);
    if (!botCheck.allowed) {
      return {
        ok: false,
        reason: `Bot lacks required Discord permission(s) in <#${targetChannel.id}>: ${botCheck.missing.join(', ')}.`,
      };
    }

    return { ok: true, channel: targetChannel };
  }

  /**
   * Publishes a rich Components V2 announcement card to a guild channel.
   */
  async publishAnnouncement({
    guild,
    targetChannel,
    moderator,
    title,
    message,
    bannerUrl = null,
    buttonLabel = null,
    buttonUrl = null,
    pingType = 'none',
    pingRoleId = null,
    footerLabel = null,
    auditAction = 'ANNOUNCE',
  }) {
    if (moderator) {
      const auth = this.permissions.canExecuteAdminCommand(
        guild,
        moderator,
        '`/announce`'
      );
      if (!auth.allowed) {
        return { ok: false, isAccessDenied: true, reason: auth.reason };
      }
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const cleanMessage = typeof message === 'string' ? message.trim() : '';

    if (!cleanTitle || cleanTitle.length > 256) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Judul pengumuman wajib diisi (maksimal 256 karakter).',
      };
    }
    if (!cleanMessage || cleanMessage.length > 3800) {
      return {
        ok: false,
        isAccessDenied: false,
        reason: 'Isi pengumuman wajib diisi (maksimal 3800 karakter).',
      };
    }

    let normalizedBanner = null;
    if (bannerUrl && String(bannerUrl).trim()) {
      normalizedBanner = parseHttpUrl(bannerUrl);
      if (!normalizedBanner) {
        return {
          ok: false,
          isAccessDenied: false,
          reason: 'URL Gambar / Banner tidak valid. Harus diawali `http://` atau `https://`.',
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

    const channelCheck = await this.validateTargetChannel(guild, targetChannel);
    if (!channelCheck.ok) {
      return { ok: false, isAccessDenied: false, reason: channelCheck.reason };
    }

    const payload = buildRichAnnouncementPayload({
      guildName: guild.name,
      guildIcon:
        typeof guild.iconURL === 'function'
          ? guild.iconURL({ extension: 'png', size: 256 })
          : null,
      title: cleanTitle,
      message: cleanMessage,
      bannerUrl: normalizedBanner,
      buttonLabel: buttonLabel ? String(buttonLabel).trim().slice(0, 80) : null,
      buttonUrl: normalizedButtonUrl,
      pingType,
      pingRoleId,
      footerLabel,
    });

    const sent = await executeWithRateLimitRetry(
      () => targetChannel.send(payload),
      {
        maxRetries: config.voiceKick.kickAllMaxRetries,
        context: `Announce(${targetChannel.id})`,
      }
    );

    if (moderator) {
      this.db.logModerationAction({
        guildId: guild.id,
        moderatorId: moderator.id,
        targetId: sent?.id || null,
        channelId: targetChannel.id,
        action: auditAction,
        details: {
          title: cleanTitle,
          pingType,
          pingRoleId,
          hasBanner: Boolean(normalizedBanner),
          hasButton: Boolean(normalizedButtonUrl),
        },
      });
    }

    const { pingText } = resolvePingConfiguration({ pingType, pingRoleId });

    return {
      ok: true,
      channelId: targetChannel.id,
      messageId: sent?.id || null,
      messageUrl: sent?.url || null,
      pingLabel: pingText || 'Tidak ada',
      hasBanner: Boolean(normalizedBanner),
      hasButton: Boolean(normalizedButtonUrl),
    };
  }
}

const announceService = new AnnounceService();

module.exports = {
  AnnounceService,
  announceService,
};
