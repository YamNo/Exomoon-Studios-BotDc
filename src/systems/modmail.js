const {
  ChannelType,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { config } = require('../config/config');
const { executeWithRateLimitRetry } = require('../utils/cooldown');
const {
  isModmailAdmin,
  buildModmailChannelOverwrites,
  checkBotModmailPermissions,
  checkBotLogChannelPermissions,
} = require('../utils/permissions');
const { checkMemberPermissions } = require('../utils/validators');
const {
  formatDuration,
  getUserAvatarUrl,
  buildTicketOpeningPayload,
  buildTicketClosedOpenerUpdate,
  buildMemberWelcomeEmbed,
  buildMemberToChannelEmbed,
  buildAdminToMemberEmbed,
  buildCloseConfirmationPayload,
  buildMemberClosedDmEmbed,
  buildChannelClosedSummaryPayload,
  buildModmailLogEmbed,
  buildModmailNoticeEmbed,
} = require('../utils/modmailEmbeds');
const { TicketManager, ticketManager, buildModmailChannelName } = require('./ticketManager');
const { buildTranscriptAttachment } = require('./transcript');
const logger = require('../utils/logger');

const DEDUPE_TTL_MS = 5 * 60 * 1000;
const MAX_DEDUPE_ENTRIES = 2000;

/**
 * Extracts normalized content and attachment metadata from a Discord message.
 * @param {import('discord.js').Message} message
 */
function extractMessagePayload(message) {
  const parts = [];
  const rawText = typeof message.content === 'string' ? message.content.trim() : '';
  if (rawText) {
    parts.push(rawText);
  }

  const stickers = message.stickers?.size ? [...message.stickers.values()] : [];
  if (stickers.length > 0) {
    parts.push(stickers.map((s) => `[Stiker: ${s.name}]`).join(' '));
  }

  const attachments = message.attachments?.size
    ? [...message.attachments.values()].map((att) => ({
        name: att.name || 'attachment',
        url: att.url,
        size: Number(att.size || 0),
        contentType: att.contentType || null,
        isImage: Boolean(
          (att.contentType && att.contentType.startsWith('image/')) ||
            /\.(png|jpe?g|gif|webp)$/i.test(att.name || '')
        ),
      }))
    : [];

  return {
    content: parts.join('\n').trim(),
    attachments,
    hasAnyContent: parts.length > 0 || attachments.length > 0,
  };
}

/**
 * Safely checks whether a Discord error indicates DMs cannot be delivered (50007).
 * @param {unknown} error
 * @returns {boolean}
 */
function isDmBlockedError(error) {
  return Boolean(
    error &&
      (error.code === 50007 ||
        (error instanceof DiscordAPIError && error.code === 50007))
  );
}

/**
 * Checks whether a Discord error indicates Unknown Channel (10003).
 * @param {unknown} error
 * @returns {boolean}
 */
function isUnknownChannelError(error) {
  return Boolean(
    error &&
      (error.code === 10003 ||
        (error instanceof DiscordAPIError && error.code === 10003))
  );
}

class ModmailSystem {
  /**
   * @param {{
   *   db?: import('../database/database').DatabaseService,
   *   tickets?: TicketManager,
   *   modmailConfig?: typeof config.modmail,
   *   discordConfig?: typeof config.discord
   * }} [deps]
   */
  constructor(deps = {}) {
    this.tickets = deps.tickets || (deps.db ? new TicketManager({ db: deps.db }) : ticketManager);
    this.modmailConfig = deps.modmailConfig || config.modmail;
    this.discordConfig = deps.discordConfig || config.discord;
    this.processedMessageIds = new Map();
    this.userLocks = new Map();
    this.closingTickets = new Set();
  }

  /**
   * Marks a message ID as processed; returns false if already processed recently.
   * @param {string} messageId
   * @returns {boolean}
   */
  #claimMessageId(messageId) {
    if (!messageId) return true;
    const now = Date.now();

    if (this.processedMessageIds.has(messageId)) {
      return false;
    }

    if (this.processedMessageIds.size >= MAX_DEDUPE_ENTRIES) {
      for (const [id, ts] of this.processedMessageIds.entries()) {
        if (now - ts > DEDUPE_TTL_MS || this.processedMessageIds.size >= MAX_DEDUPE_ENTRIES) {
          this.processedMessageIds.delete(id);
        }
        if (this.processedMessageIds.size < MAX_DEDUPE_ENTRIES / 2) {
          break;
        }
      }
    }

    this.processedMessageIds.set(messageId, now);
    return true;
  }

  /**
   * Serializes DM processing per user ID so rapid burst DMs never create duplicate tickets.
   * @template T
   * @param {string} userId
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  #withUserLock(userId, task) {
    const previous = this.userLocks.get(userId) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    const tail = next.finally(() => {
      if (this.userLocks.get(userId) === tail) {
        this.userLocks.delete(userId);
      }
    });
    this.userLocks.set(userId, tail);
    return next;
  }

  /**
   * Resolves the configured Guild (or single guild fallback when GUILD_ID is unset).
   * @param {import('discord.js').Client} client
   */
  async resolveTargetGuild(client) {
    const targetId = this.discordConfig?.guildId;
    if (targetId) {
      const cached = client.guilds?.cache?.get(targetId);
      if (cached) return cached;
      if (typeof client.guilds?.fetch === 'function') {
        return client.guilds.fetch(targetId).catch(() => null);
      }
      return null;
    }

    if (client.guilds?.cache?.size === 1) {
      return client.guilds.cache.first() || null;
    }

    return null;
  }

  /**
   * Resolves the bot's GuildMember safely.
   * @param {import('discord.js').Guild} guild
   */
  async resolveBotMember(guild) {
    if (guild.members?.me) return guild.members.me;
    if (typeof guild.members?.fetchMe === 'function') {
      return guild.members.fetchMe().catch(() => null);
    }
    if (guild.client?.user?.id && typeof guild.members?.fetch === 'function') {
      return guild.members.fetch(guild.client.user.id).catch(() => null);
    }
    return null;
  }

  /**
   * Resolves a guild channel from cache or REST API.
   * @param {import('discord.js').Guild} guild
   * @param {string | null | undefined} channelId
   */
  async resolveGuildChannel(guild, channelId) {
    if (!guild || !channelId) return null;
    const cached = guild.channels?.cache?.get(channelId);
    if (cached) return cached;
    if (typeof guild.channels?.fetch === 'function') {
      return guild.channels.fetch(channelId).catch(() => null);
    }
    return null;
  }

  /**
   * Resolves whether the configured Modmail Admin Role exists in the guild.
   * @param {import('discord.js').Guild} guild
   * @param {string | null | undefined} adminRoleId
   * @returns {Promise<boolean>}
   */
  async #resolveAdminRoleExists(guild, adminRoleId) {
    if (!guild || !adminRoleId) return false;
    if (guild.roles?.cache?.has(adminRoleId)) return true;
    if (typeof guild.roles?.fetch === 'function') {
      const role = await guild.roles.fetch(adminRoleId).catch(() => null);
      return Boolean(role);
    }
    return false;
  }

  /**
   * Validates Modmail configuration on bot startup and logs helpful warnings for placeholders.
   * @param {import('discord.js').Client} client
   */
  async validateStartupConfig(client) {
    const guild = await this.resolveTargetGuild(client);
    if (!guild) {
      logger.warn(
        'Modmail startup check: Target guild could not be resolved. Set GUILD_ID in .env.'
      );
      return;
    }

    const category = await this.resolveGuildChannel(guild, this.modmailConfig.categoryId);
    if (!category || category.type !== ChannelType.GuildCategory) {
      logger.warn(
        `Modmail startup check: Category ${this.modmailConfig.categoryId} was not found or is not a category channel in guild ${guild.id}.`
      );
    }

    if (!this.modmailConfig.adminRoleId) {
      logger.warn(
        'Modmail startup check: MODMAIL_ADMIN_ROLE_ID is not configured yet (still ISI_SENDIRI). Falling back to Discord Administrator permission until configured.'
      );
    } else if (!(await this.#resolveAdminRoleExists(guild, this.modmailConfig.adminRoleId))) {
      logger.warn(
        `Modmail startup check: Configured MODMAIL_ADMIN_ROLE_ID (${this.modmailConfig.adminRoleId}) was not found in guild ${guild.id}.`
      );
    }

    if (!this.modmailConfig.logChannelId) {
      logger.warn(
        'Modmail startup check: MODMAIL_LOG_CHANNEL_ID is not configured yet (still ISI_SENDIRI). Ticket close logs will not be sent to a log channel until configured.'
      );
    } else {
      const logChannel = await this.resolveGuildChannel(guild, this.modmailConfig.logChannelId);
      if (!logChannel || !logChannel.isTextBased?.()) {
        logger.warn(
          `Modmail startup check: Configured MODMAIL_LOG_CHANNEL_ID (${this.modmailConfig.logChannelId}) was not found or is not text-based.`
        );
      }
    }

    logger.info(
      `Modmail system ready (guild=${guild.id}, category=${this.modmailConfig.categoryId}, adminRole=${this.modmailConfig.adminRoleId || 'UNSET'}, logChannel=${this.modmailConfig.logChannelId || 'UNSET'}).`
    );
  }

  /**
   * Entry point for Discord MessageCreate events.
   * Routes DM messages from members and channel replies from Admins.
   * @param {import('discord.js').Message} message
   */
  async handleMessageCreate(message) {
    if (!message || message.author?.bot || message.webhookId || message.system) {
      return;
    }

    if (message.partial && typeof message.fetch === 'function') {
      const fetched = await message.fetch().catch(() => null);
      if (!fetched) return;
    }

    if (!this.#claimMessageId(message.id)) {
      return;
    }

    if (message.channel?.partial && typeof message.channel.fetch === 'function') {
      await message.channel.fetch().catch(() => null);
    }

    const isDm =
      !message.guildId &&
      (!message.channel || message.channel.type === ChannelType.DM);

    if (isDm) {
      await this.#withUserLock(message.author.id, () =>
        this.#handleIncomingDm(message)
      );
      return;
    }

    if (message.guild) {
      await this.#handleGuildChannelReply(message);
    }
  }

  /**
   * Sends a message payload with safe attachment re-upload (falls back to embed URLs if upload fails).
   * @param {{ send: Function }} target
   * @param {object} payloadWithoutFiles
   * @param {Array<{ name: string, url: string, size: number }>} attachments
   * @param {string} contextLabel
   */
  async #sendWithSafeAttachments(target, payloadWithoutFiles, attachments, contextLabel) {
    const maxBytes = this.modmailConfig.maxAttachmentUploadBytes || 8 * 1024 * 1024;
    const uploadable = attachments
      .filter((att) => att.url && (!att.size || att.size <= maxBytes))
      .slice(0, 10)
      .map((att) => ({
        attachment: att.url,
        name: att.name,
      }));

    if (uploadable.length === 0) {
      return executeWithRateLimitRetry(
        () => target.send(payloadWithoutFiles),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: contextLabel }
      );
    }

    try {
      return await executeWithRateLimitRetry(
        () => target.send({ ...payloadWithoutFiles, files: uploadable }),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: contextLabel }
      );
    } catch (error) {
      if (isDmBlockedError(error) || isUnknownChannelError(error)) {
        throw error;
      }
      logger.warn(`Attachment upload failed for ${contextLabel}; retrying with links only`, {
        error: error.message,
      });
      return executeWithRateLimitRetry(
        () => target.send(payloadWithoutFiles),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: contextLabel }
      );
    }
  }

  /**
   * Opens a new Modmail channel & SQLite ticket for a member, sending the opening embed and welcome DM.
   */
  async #openNewTicket({ guild, member, user, createdAt }) {
    const category = await this.resolveGuildChannel(guild, this.modmailConfig.categoryId);
    if (!category || category.type !== ChannelType.GuildCategory) {
      logger.error('Modmail category not found or invalid', {
        guildId: guild.id,
        categoryId: this.modmailConfig.categoryId,
      });
      await user
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⚠️ Modmail Tidak Tersedia',
              description:
                'Kategori Modmail di server belum valid. Silakan hubungi Admin server secara langsung.',
              color: config.branding.colors.danger,
            }),
          ],
        })
        .catch(() => {});
      return null;
    }

    const botMember = await this.resolveBotMember(guild);
    const permCheck = checkBotModmailPermissions(botMember, category);
    if (!permCheck.allowed) {
      logger.error('Bot lacks required permissions in Modmail category', {
        guildId: guild.id,
        categoryId: category.id,
        missing: permCheck.missing,
      });
      await user
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⚠️ Modmail Sedang Bermasalah',
              description:
                'Bot kekurangan izin di server untuk membuat channel Modmail. Silakan hubungi Admin server.',
              color: config.branding.colors.danger,
            }),
          ],
        })
        .catch(() => {});
      return null;
    }

    const botId = botMember?.id || guild.client?.user?.id;
    const channelName = buildModmailChannelName(user);
    const adminRoleId = this.modmailConfig.adminRoleId;
    const hasValidAdminRole = await this.#resolveAdminRoleExists(guild, adminRoleId);

    const overwrites = buildModmailChannelOverwrites({
      guild,
      botId,
      adminRoleId: hasValidAdminRole ? adminRoleId : null,
    });

    const channel = await executeWithRateLimitRetry(
      () =>
        guild.channels.create({
          name: channelName,
          type: ChannelType.GuildText,
          parent: category.id,
          topic: `Modmail Ticket | Member: ${user.username} (${user.id})`,
          permissionOverwrites: overwrites,
          reason: `Modmail ticket opened by ${user.username} (${user.id})`,
        }),
      { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ModmailCreate(${user.id})` }
    );

    const userTag = user.username || user.tag || user.id;
    let ticket;
    try {
      ticket = this.tickets.createTicket({
        guildId: guild.id,
        userId: user.id,
        userTag,
        channelId: channel.id,
        createdAt,
      });
    } catch (dbErr) {
      await channel.delete('Rollback Modmail channel after DB failure').catch(() => {});
      throw dbErr;
    }

    const displayName = member?.displayName || user.globalName || user.username || user.id;
    const openingPayload = buildTicketOpeningPayload({
      ticketId: ticket.id,
      user,
      displayName,
      guild,
      adminRoleId,
      hasValidAdminRole,
      createdAt: ticket.created_at,
      embedColor: this.modmailConfig.embedColor,
    });

    const openerMsg = await executeWithRateLimitRetry(
      () => channel.send(openingPayload),
      { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ModmailOpener(${ticket.id})` }
    );
    if (openerMsg?.id) {
      this.tickets.setOpenerMessageId(ticket.id, openerMsg.id);
      ticket.opener_message_id = openerMsg.id;
    }

    await user
      .send({
        embeds: [
          buildMemberWelcomeEmbed({
            guild,
            ticketId: ticket.id,
            embedColor: this.modmailConfig.embedColor,
          }),
        ],
      })
      .catch(() => {});

    logger.info('Opened new Modmail ticket', {
      ticketId: ticket.id,
      guildId: guild.id,
      userId: user.id,
      channelId: channel.id,
    });

    return { ticket, channel };
  }

  /**
   * Handles an incoming DM message from a member, opening a ticket if needed and forwarding it.
   * @param {import('discord.js').Message} message
   */
  async #handleIncomingDm(message) {
    const user = message.author;
    const extracted = extractMessagePayload(message);
    if (!extracted.hasAnyContent) {
      return;
    }

    const guild = await this.resolveTargetGuild(message.client);
    if (!guild) {
      logger.error('Modmail failed: cannot resolve target guild for DM', {
        userId: user.id,
      });
      await user
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⚠️ Modmail Belum Terkonfigurasi',
              description:
                'Server tujuan Modmail belum dikonfigurasi pada bot (`GUILD_ID`).',
              color: config.branding.colors.danger,
            }),
          ],
        })
        .catch(() => {});
      return;
    }

    const member =
      guild.members?.cache?.get(user.id) ||
      (typeof guild.members?.fetch === 'function'
        ? await guild.members.fetch(user.id).catch(() => null)
        : null);

    if (!member) {
      await user
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⛔ Akses Modmail Ditolak',
              description: `Maaf, layanan Modmail hanya tersedia untuk member yang terdaftar di server **${guild.name}**.`,
              color: config.branding.colors.warning,
            }),
          ],
        })
        .catch(() => {});
      return;
    }

    const createdAt = (message.createdAt || new Date()).toISOString();
    let ticket = this.tickets.getOpenTicketByUser(guild.id, user.id);
    let channel = null;

    if (ticket) {
      channel = await this.resolveGuildChannel(guild, ticket.channel_id);
      if (!channel || !channel.isTextBased?.()) {
        logger.warn('Detected manually deleted Modmail channel; resetting stale ticket', {
          ticketId: ticket.id,
          channelId: ticket.channel_id,
          userId: user.id,
        });
        this.tickets.markChannelDeleted(ticket.channel_id);
        ticket = null;
        channel = null;
      }
    }

    if (!ticket) {
      const opened = await this.#openNewTicket({
        guild,
        member,
        user,
        createdAt,
      });
      if (!opened) return;
      ticket = opened.ticket;
      channel = opened.channel;
    }

    const displayName = member.displayName || user.globalName || user.username || user.id;
    const forwardEmbed = buildMemberToChannelEmbed({
      user,
      displayName,
      content: extracted.content,
      attachments: extracted.attachments,
      createdAt,
      embedColor: this.modmailConfig.embedColor,
    });

    try {
      await this.#sendWithSafeAttachments(
        channel,
        { embeds: [forwardEmbed] },
        extracted.attachments,
        `ModmailDM->Channel(${ticket.id})`
      );
    } catch (error) {
      if (isUnknownChannelError(error)) {
        logger.warn('Modmail channel vanished during send; recreating ticket', {
          ticketId: ticket.id,
          channelId: ticket.channel_id,
        });
        this.tickets.markChannelDeleted(ticket.channel_id);
        const reopened = await this.#openNewTicket({
          guild,
          member,
          user,
          createdAt,
        });
        if (!reopened) return;
        ticket = reopened.ticket;
        channel = reopened.channel;
        await this.#sendWithSafeAttachments(
          channel,
          { embeds: [forwardEmbed] },
          extracted.attachments,
          `ModmailDM->ChannelRetry(${ticket.id})`
        );
      } else {
        logger.error('Failed to forward member DM to Modmail channel', {
          ticketId: ticket.id,
          userId: user.id,
          error: error.message,
        });
        await user
          .send({
            embeds: [
              buildModmailNoticeEmbed({
                title: '⚠️ Pesan Gagal Diteruskan',
                description:
                  'Terjadi kendala saat meneruskan pesan kamu ke channel Modmail. Silakan coba kirim ulang sebentar lagi.',
                color: config.branding.colors.danger,
              }),
            ],
          })
          .catch(() => {});
        return;
      }
    }

    this.tickets.recordMessage({
      ticketId: ticket.id,
      senderType: 'MEMBER',
      senderId: user.id,
      senderTag: user.username || user.tag || user.id,
      content: extracted.content || '[Lampiran]',
      attachments: extracted.attachments,
      discordMessageId: message.id,
      createdAt,
    });

    if (typeof message.react === 'function') {
      await message.react('✅').catch(() => {});
    }
  }

  /**
   * Handles a message sent inside an OPEN Modmail channel by an Admin, forwarding it to the member's DM.
   * @param {import('discord.js').Message} message
   */
  async #handleGuildChannelReply(message) {
    const ticket = this.tickets.getOpenTicketByChannel(message.channel.id);
    if (!ticket) {
      return;
    }

    const member =
      message.member ||
      (typeof message.guild.members?.fetch === 'function'
        ? await message.guild.members.fetch(message.author.id).catch(() => null)
        : null);

    if (!isModmailAdmin(message.guild, member, this.modmailConfig)) {
      const warnMsg = await message
        .reply({
          embeds: [
            buildModmailNoticeEmbed({
              title: '🛡️ Akses Ditolak',
              description:
                'Hanya **Admin** atau pemegang **Admin Role** yang dapat membalas melalui channel Modmail.',
              color: config.branding.colors.warning,
            }),
          ],
        })
        .catch(() => null);

      if (warnMsg && typeof warnMsg.delete === 'function') {
        const timer = setTimeout(() => {
          warnMsg.delete().catch(() => {});
        }, 6000);
        if (typeof timer.unref === 'function') timer.unref();
      }
      return;
    }

    const extracted = extractMessagePayload(message);
    if (!extracted.hasAnyContent) {
      return;
    }

    const targetUser = await message.client.users
      .fetch(ticket.user_id)
      .catch(() => null);

    if (!targetUser) {
      await message.channel
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⚠️ Member Tidak Ditemukan',
              description: `Gagal mengambil data user <@${ticket.user_id}> (\`${ticket.user_id}\`). Pesan tidak dapat dikirim ke DM.`,
              color: config.branding.colors.danger,
            }),
          ],
        })
        .catch(() => {});
      return;
    }

    const createdAt = (message.createdAt || new Date()).toISOString();
    const adminDisplayName =
      member?.displayName ||
      message.author.globalName ||
      message.author.username ||
      message.author.id;

    const dmEmbed = buildAdminToMemberEmbed({
      adminUser: message.author,
      adminDisplayName,
      guild: message.guild,
      content: extracted.content,
      attachments: extracted.attachments,
      createdAt,
      embedColor: this.modmailConfig.embedColor,
    });

    try {
      await this.#sendWithSafeAttachments(
        targetUser,
        { embeds: [dmEmbed] },
        extracted.attachments,
        `ModmailChannel->DM(${ticket.id})`
      );
    } catch (error) {
      if (typeof message.react === 'function') {
        await message.react('❌').catch(() => {});
      }

      if (isDmBlockedError(error)) {
        await message.channel
          .send({
            embeds: [
              buildModmailNoticeEmbed({
                title: '⚠️ DM Tidak Dapat Dikirim',
                description:
                  `Pesan tidak dapat dikirim ke DM <@${ticket.user_id}>.\n` +
                  'Kemungkinan member menonaktifkan DM server, memblokir bot, atau sudah keluar dari server.',
                color: config.branding.colors.warning,
              }),
            ],
          })
          .catch(() => {});
        return;
      }

      logger.error('Failed to forward Admin reply to member DM', {
        ticketId: ticket.id,
        userId: ticket.user_id,
        error: error.message,
      });
      await message.channel
        .send({
          embeds: [
            buildModmailNoticeEmbed({
              title: '⚠️ Gagal Mengirim Balasan',
              description: `Terjadi error saat mengirim DM ke member: ${error.message}`,
              color: config.branding.colors.danger,
            }),
          ],
        })
        .catch(() => {});
      return;
    }

    this.tickets.recordMessage({
      ticketId: ticket.id,
      senderType: 'ADMIN',
      senderId: message.author.id,
      senderTag: message.author.username || message.author.tag || message.author.id,
      content: extracted.content || '[Lampiran]',
      attachments: extracted.attachments,
      discordMessageId: message.id,
      createdAt,
    });

    if (typeof message.react === 'function') {
      await message.react('✅').catch(() => {});
    }
  }

  /**
   * Handles Modmail button interactions (close prompt, confirm close, cancel close, delete channel).
   * @param {import('discord.js').ButtonInteraction} interaction
   */
  async handleButtonInteraction(interaction) {
    if (!interaction?.customId?.startsWith('modmail:')) {
      return false;
    }

    if (!interaction.guild) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '⛔ Tidak Tersedia di DM',
            description: 'Tombol ini hanya dapat digunakan di dalam server.',
            color: config.branding.colors.danger,
          }),
        ],
      });
      return true;
    }

    const member =
      interaction.member ||
      (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));

    if (!isModmailAdmin(interaction.guild, member, this.modmailConfig)) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '🛡️ Akses Ditolak',
            description:
              'Hanya **Admin** atau pemegang **Admin Role** yang berhak menggunakan tombol Modmail ini.',
            color: config.branding.colors.warning,
          }),
        ],
      });
      return true;
    }

    const [, action, rawTicketId] = interaction.customId.split(':');
    const ticketId = Number.parseInt(rawTicketId, 10);
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '❌ Tiket Tidak Valid',
            description: 'ID tiket pada tombol ini tidak valid.',
            color: config.branding.colors.danger,
          }),
        ],
      });
      return true;
    }

    if (action === 'close') {
      await this.#handleClosePrompt(interaction, ticketId);
      return true;
    }

    if (action === 'cancel_close') {
      await interaction.update({
        embeds: [
          buildModmailNoticeEmbed({
            title: '↩️ Penutupan Dibatalkan',
            description: `Penutupan tiket **#${ticketId}** dibatalkan. Tiket tetap aktif (**OPEN**).`,
            color: this.modmailConfig.embedColor,
          }),
        ],
        components: [],
      });
      return true;
    }

    if (action === 'confirm_close') {
      await this.#handleConfirmClose(interaction, ticketId);
      return true;
    }

    if (action === 'delete_channel') {
      await this.#handleDeleteClosedChannel(interaction, ticketId);
      return true;
    }

    return false;
  }

  /**
   * Displays an ephemeral confirmation prompt before closing a Modmail ticket.
   */
  async #handleClosePrompt(interaction, ticketId) {
    const ticket = this.tickets.getTicketById(ticketId);
    if (!ticket) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '❌ Tiket Tidak Ditemukan',
            description: `Data tiket **#${ticketId}** tidak ditemukan di database.`,
            color: config.branding.colors.danger,
          }),
        ],
      });
      return;
    }

    if (ticket.status !== 'OPEN') {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: 'ℹ️ Tiket Sudah Ditutup',
            description: `Tiket **#${ticket.id}** sudah berstatus **CLOSED** dan tidak bisa ditutup ulang.`,
            color: config.branding.colors.warning,
          }),
        ],
      });
      return;
    }

    const confirmPayload = buildCloseConfirmationPayload({
      ticketId: ticket.id,
      userTag: ticket.user_tag,
      messageCount: ticket.message_count,
    });

    await interaction.reply({
      ...confirmPayload,
      flags: MessageFlags.Ephemeral,
    });
  }

  /**
   * Atomically closes a Modmail ticket, sends closing DM, generates transcript TXT, and posts log.
   */
  async #handleConfirmClose(interaction, ticketId) {
    if (this.closingTickets.has(ticketId)) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '⏳ Sedang Diproses',
            description: `Tiket **#${ticketId}** sedang dalam proses penutupan oleh Admin lain.`,
            color: config.branding.colors.warning,
          }),
        ],
      });
      return;
    }

    this.closingTickets.add(ticketId);
    try {
      const closedAt = new Date().toISOString();
      const adminTag =
        interaction.user.username || interaction.user.tag || interaction.user.id;

      const { closed, ticket } = this.tickets.closeTicket({
        ticketId,
        closedBy: interaction.user.id,
        closedByTag: adminTag,
        closeReason: 'CLOSED_BY_ADMIN',
        closedAt,
      });

      if (!ticket) {
        await interaction.update({
          embeds: [
            buildModmailNoticeEmbed({
              title: '❌ Tiket Tidak Ditemukan',
              description: `Tiket **#${ticketId}** tidak ditemukan.`,
              color: config.branding.colors.danger,
            }),
          ],
          components: [],
        });
        return;
      }

      if (!closed) {
        await interaction.update({
          embeds: [
            buildModmailNoticeEmbed({
              title: 'ℹ️ Tiket Sudah Ditutup',
              description: `Tiket **#${ticket.id}** sudah ditutup sebelumnya dan tidak bisa ditutup berkali-kali.`,
              color: config.branding.colors.warning,
            }),
          ],
          components: [],
        });
        return;
      }

      await interaction.update({
        embeds: [
          buildModmailNoticeEmbed({
            title: '✅ Tiket Ditutup',
            description: `Tiket Modmail **#${ticket.id}** telah ditutup. Mengirim DM member & log transcript...`,
            color: config.branding.colors.success,
          }),
        ],
        components: [],
      });

      // 1. Send closing DM to member
      const targetUser = await interaction.client.users
        .fetch(ticket.user_id)
        .catch(() => null);

      let dmDelivered = false;
      if (targetUser) {
        try {
          await executeWithRateLimitRetry(
            () =>
              targetUser.send({
                embeds: [
                  buildMemberClosedDmEmbed({
                    guild: interaction.guild,
                    ticketId: ticket.id,
                  }),
                ],
              }),
            { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ModmailCloseDM(${ticket.id})` }
          );
          dmDelivered = true;
        } catch (dmErr) {
          logger.warn('Failed to send closing DM to member', {
            ticketId: ticket.id,
            userId: ticket.user_id,
            code: dmErr.code,
            error: dmErr.message,
          });
        }
      }

      const ticketChannel = await this.resolveGuildChannel(
        interaction.guild,
        ticket.channel_id
      );

      // 2. Update opener embed & disable close button + lock channel overwrites
      if (ticketChannel && ticketChannel.isTextBased?.()) {
        if (ticket.opener_message_id && ticketChannel.messages?.fetch) {
          const openerMsg = await ticketChannel.messages
            .fetch(ticket.opener_message_id)
            .catch(() => null);
          if (openerMsg && typeof openerMsg.edit === 'function') {
            const member = await interaction.guild.members
              .fetch(ticket.user_id)
              .catch(() => null);
            const displayName =
              member?.displayName ||
              targetUser?.globalName ||
              targetUser?.username ||
              ticket.user_tag;
            await openerMsg
              .edit(
                buildTicketClosedOpenerUpdate({
                  ticket,
                  user: targetUser,
                  displayName,
                  guild: interaction.guild,
                  embedColor: this.modmailConfig.embedColor,
                })
              )
              .catch(() => {});
          }
        }

        if (
          this.modmailConfig.adminRoleId &&
          interaction.guild.roles?.cache?.has(this.modmailConfig.adminRoleId) &&
          ticketChannel.permissionOverwrites?.edit
        ) {
          await ticketChannel.permissionOverwrites
            .edit(
              this.modmailConfig.adminRoleId,
              { SendMessages: false },
              { reason: `Modmail ticket #${ticket.id} closed` }
            )
            .catch(() => {});
        }
      }

      // 3. Generate transcript TXT & send log embed to LOG_CHANNEL_ID
      const messages = this.tickets.getMessages(ticket.id);
      const durationText = formatDuration(ticket.created_at, ticket.closed_at);
      const { attachment } = buildTranscriptAttachment({
        ticket,
        messages,
        guildName: interaction.guild.name,
      });

      const logStatusText = await this.#dispatchLogMessage({
        guild: interaction.guild,
        ticket,
        targetUser,
        adminTag,
        durationText,
        dmDelivered,
        attachment,
      });

      // 4. Post closed summary in the ticket channel
      if (ticketChannel && ticketChannel.isTextBased?.()) {
        const summaryPayload = buildChannelClosedSummaryPayload({
          ticket,
          durationText,
          dmDelivered,
          logStatusText,
        });
        await ticketChannel.send(summaryPayload).catch((err) => {
          logger.warn('Failed to post closed summary in Modmail channel', {
            ticketId: ticket.id,
            channelId: ticket.channel_id,
            error: err.message,
          });
        });
      }

      logger.info('Closed Modmail ticket', {
        ticketId: ticket.id,
        guildId: interaction.guild.id,
        userId: ticket.user_id,
        closedBy: interaction.user.id,
        messageCount: ticket.message_count,
        dmDelivered,
      });
    } finally {
      this.closingTickets.delete(ticketId);
    }
  }

  /**
   * Sends the ticket closure log embed + TXT transcript to MODMAIL_LOG_CHANNEL_ID.
   * @returns {Promise<string>} Human-readable delivery status text
   */
  async #dispatchLogMessage({
    guild,
    ticket,
    targetUser,
    adminTag,
    durationText,
    dmDelivered,
    attachment,
  }) {
    const logChannelId = this.modmailConfig.logChannelId;
    if (!logChannelId) {
      return '⚠️ `MODMAIL_LOG_CHANNEL_ID` belum diisi di `.env` (`ISI_SENDIRI`). Log tidak dikirim.';
    }

    const logChannel = await this.resolveGuildChannel(guild, logChannelId);
    if (!logChannel || !logChannel.isTextBased?.()) {
      logger.warn('Modmail log channel not found or not text-based', {
        guildId: guild.id,
        logChannelId,
      });
      return `⚠️ Channel log (<#${logChannelId}>) tidak ditemukan atau bukan text channel.`;
    }

    const botMember = await this.resolveBotMember(guild);
    const permCheck = checkBotLogChannelPermissions(botMember, logChannel);
    if (!permCheck.allowed) {
      logger.warn('Bot lacks permissions in Modmail log channel', {
        guildId: guild.id,
        logChannelId,
        missing: permCheck.missing,
      });
      return `⚠️ Bot kekurangan izin di <#${logChannelId}>: ${permCheck.missing.join(', ')}.`;
    }

    const logEmbed = buildModmailLogEmbed({
      ticket,
      memberTag: targetUser?.username || ticket.user_tag,
      memberAvatarUrl: getUserAvatarUrl(targetUser),
      adminTag,
      guild,
      durationText,
      dmDelivered,
      embedColor: this.modmailConfig.embedColor,
    });

    try {
      await executeWithRateLimitRetry(
        () =>
          logChannel.send({
            embeds: [logEmbed],
            files: [attachment],
          }),
        { maxRetries: config.voiceKick.kickAllMaxRetries, context: `ModmailLog(${ticket.id})` }
      );
      return `✅ Log & transcript \`.txt\` terkirim ke <#${logChannelId}>.`;
    } catch (error) {
      logger.error('Failed to send Modmail log message', {
        ticketId: ticket.id,
        logChannelId,
        error: error.message,
      });
      return `⚠️ Gagal mengirim log ke <#${logChannelId}>: ${error.message}`;
    }
  }

  /**
   * Handles optional [ 🗑️ Hapus Channel ] button click on an already-closed Modmail channel.
   */
  async #handleDeleteClosedChannel(interaction, ticketId) {
    const ticket = this.tickets.getTicketById(ticketId);
    if (!ticket || ticket.status !== 'CLOSED') {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '⛔ Tidak Dapat Menghapus',
            description: 'Hanya channel dari tiket yang sudah berstatus **CLOSED** yang dapat dihapus.',
            color: config.branding.colors.warning,
          }),
        ],
      });
      return;
    }

    if (interaction.channel?.id !== ticket.channel_id) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '❌ Channel Tidak Cocok',
            description: 'Tombol ini hanya berlaku untuk channel tiket terkait.',
            color: config.branding.colors.danger,
          }),
        ],
      });
      return;
    }

    const botMember = await this.resolveBotMember(interaction.guild);
    const deletePermCheck = checkMemberPermissions(
      botMember,
      [PermissionFlagsBits.ManageChannels],
      interaction.channel
    );
    if (!deletePermCheck.allowed) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          buildModmailNoticeEmbed({
            title: '⚠️ Izin Bot Kurang',
            description: 'Bot tidak memiliki izin `ManageChannels` untuk menghapus channel ini.',
            color: config.branding.colors.danger,
          }),
        ],
      });
      return;
    }

    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      embeds: [
        buildModmailNoticeEmbed({
          title: '🗑️ Menghapus Channel',
          description: `Channel untuk tiket **#${ticket.id}** sedang dihapus...`,
          color: this.modmailConfig.embedColor,
        }),
      ],
    });

    await interaction.channel
      .delete(`Closed Modmail #${ticket.id} deleted by ${interaction.user.username}`)
      .catch((err) => {
        logger.warn('Failed to delete closed Modmail channel', {
          ticketId: ticket.id,
          channelId: ticket.channel_id,
          error: err.message,
        });
      });
  }

  /**
   * Handles manual deletion of an open Modmail channel by closing the stale DB record.
   * @param {import('discord.js').GuildBasedChannel} channel
   */
  async handleChannelDelete(channel) {
    if (!channel?.id) return;
    const { closed, ticket } = this.tickets.markChannelDeleted(channel.id);
    if (closed && ticket) {
      logger.warn('Open Modmail channel was deleted manually; marked ticket CLOSED in SQLite', {
        ticketId: ticket.id,
        channelId: channel.id,
        userId: ticket.user_id,
      });
    }
  }
}

const modmailSystem = new ModmailSystem();

module.exports = {
  ModmailSystem,
  modmailSystem,
  extractMessagePayload,
  isDmBlockedError,
  isUnknownChannelError,
};
