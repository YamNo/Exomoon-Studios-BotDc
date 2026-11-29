const crypto = require('node:crypto');
const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { config } = require('../../config/config');
const { permissionService } = require('../../services/permissionService');
const { announceService } = require('../../services/announceService');
const {
  buildErrorPayload,
  buildAnnounceConfirmationPayload,
  parseButtonLinkInput,
  parsePingInput,
} = require('../../utils/embeds');

/**
 * Stores pending modal metadata safely with TTL cleanup.
 * @param {import('discord.js').Client} client
 * @param {string} sessionId
 * @param {object} data
 */
function saveModalSession(client, sessionId, data) {
  if (!client.pendingModalSessions) {
    client.pendingModalSessions = new Map();
  }
  client.pendingModalSessions.set(sessionId, {
    ...data,
    createdAt: Date.now(),
  });

  // Clean up stale sessions older than 30 minutes
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [key, val] of client.pendingModalSessions.entries()) {
    if (val.createdAt < cutoff) {
      client.pendingModalSessions.delete(key);
    }
  }
}

/**
 * Formats pre-filled ping value for the Modal input.
 */
function formatPrefilledPing(pingType, roleId) {
  const tokens = [];
  if (pingType === 'here') tokens.push('here');
  if (pingType === 'everyone') tokens.push('everyone');
  if (roleId) tokens.push(roleId);
  return tokens.join(' ');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Buka form editor pengumuman interaktif via Modal (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) =>
      opt
        .setName('ping')
        .setDescription('Pilihan ping untuk pengumuman (default: tidak ada)')
        .addChoices(
          { name: 'Tidak ada', value: 'none' },
          { name: '@here', value: 'here' },
          { name: '@everyone', value: 'everyone' }
        )
        .setRequired(false)
    )
    .addRoleOption((opt) =>
      opt
        .setName('role')
        .setDescription('Opsional: pilih role spesifik untuk di-ping')
        .setRequired(false)
    )
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription(
          `Channel tujuan pengumuman (default: #${config.soundboard.announceChannelId})`
        )
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.PublicThread,
          ChannelType.PrivateThread
        )
        .setRequired(false)
    ),

  /**
   * Opens the interactive Modal editor for /announce.
   * @param {import('discord.js').ChatInputCommandInteraction} interaction
   */
  async execute(interaction) {
    const { guild, member, options, client } = interaction;
    if (!guild || !member) {
      await interaction.reply(
        buildErrorPayload({
          message: 'Command ini hanya dapat digunakan di dalam server.',
          ephemeral: true,
        })
      );
      return;
    }

    const auth = permissionService.canExecuteAdminCommand(
      guild,
      member,
      '`/announce`'
    );
    if (!auth.allowed) {
      await interaction.reply(
        buildErrorPayload({
          isAccessDenied: true,
          message: auth.reason,
          ephemeral: true,
        })
      );
      return;
    }

    const targetChannelOption = options.getChannel('channel');
    const targetChannelId =
      targetChannelOption?.id || config.soundboard.announceChannelId;

    const resolvedChannel =
      targetChannelOption ||
      (await announceService.resolveGuildChannel(guild, targetChannelId));

    const channelCheck = await announceService.validateTargetChannel(
      guild,
      resolvedChannel
    );
    if (!channelCheck.ok) {
      await interaction.reply(
        buildErrorPayload({
          message: channelCheck.reason,
          ephemeral: true,
        })
      );
      return;
    }

    const pingChoice = options.getString('ping') || 'none';
    const selectedRole = options.getRole('role');
    const roleId =
      selectedRole && selectedRole.id !== guild.id ? selectedRole.id : null;

    const sessionId = crypto.randomBytes(6).toString('hex');
    saveModalSession(client, `announce:${sessionId}`, {
      userId: member.id,
      guildId: guild.id,
      channelId: resolvedChannel.id,
      pingType: pingChoice,
      pingRoleId: roleId,
    });

    const modal = new ModalBuilder()
      .setCustomId(`announce_modal:${sessionId}`)
      .setTitle('Buat Pengumuman — Exomoon Helps');

    const titleInput = new TextInputBuilder()
      .setCustomId('title')
      .setLabel('Judul Pengumuman')
      .setPlaceholder('Contoh: Event Mingguan Exomoon Studios!')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(256)
      .setRequired(true);

    const contentInput = new TextInputBuilder()
      .setCustomId('content')
      .setLabel('Isi Pengumuman (Mendukung Multi-Baris)')
      .setPlaceholder('Tulis isi pengumuman lengkap di sini...\nBisa pakai **bold**, bullet list, dll.')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(3800)
      .setRequired(true);

    const bannerInput = new TextInputBuilder()
      .setCustomId('banner_url')
      .setLabel('URL Gambar / Banner (Opsional)')
      .setPlaceholder('https://contoh.com/banner.png')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(500)
      .setRequired(false);

    const buttonInput = new TextInputBuilder()
      .setCustomId('button_link')
      .setLabel('Tombol Link (Opsional: Label | https://...)')
      .setPlaceholder('Daftar Sekarang | https://contoh.com')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(300)
      .setRequired(false);

    const pingInput = new TextInputBuilder()
      .setCustomId('ping_input')
      .setLabel('Ping (Opsional: here / everyone / Role ID)')
      .setPlaceholder('Kosongkan untuk tanpa ping, atau isi: here / everyone / ID Role')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(100)
      .setRequired(false);

    const prefillPing = formatPrefilledPing(pingChoice, roleId);
    if (prefillPing) {
      pingInput.setValue(prefillPing);
    }

    modal.addComponents(
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(contentInput),
      new ActionRowBuilder().addComponents(bannerInput),
      new ActionRowBuilder().addComponents(buttonInput),
      new ActionRowBuilder().addComponents(pingInput)
    );

    await interaction.showModal(modal);
  },

  /**
   * Processes the submitted /announce modal.
   * @param {import('discord.js').ModalSubmitInteraction} interaction
   * @param {object} session
   */
  async handleModalSubmit(interaction, session) {
    const { guild, member, fields } = interaction;
    if (!guild || !member) {
      await interaction.reply(
        buildErrorPayload({
          message: 'Modal ini hanya berlaku di dalam server.',
          ephemeral: true,
        })
      );
      return;
    }

    if (session.userId !== member.id) {
      await interaction.reply(
        buildErrorPayload({
          isAccessDenied: true,
          message: 'Anda tidak memiliki akses ke sesi form ini.',
          ephemeral: true,
        })
      );
      return;
    }

    const title = fields.getTextInputValue('title');
    const message = fields.getTextInputValue('content');
    const bannerUrl = fields.getTextInputValue('banner_url');
    const rawButton = fields.getTextInputValue('button_link');
    const rawPing = fields.getTextInputValue('ping_input');

    const parsedButton = parseButtonLinkInput(rawButton);
    if (!parsedButton.valid) {
      await interaction.reply(
        buildErrorPayload({
          message: parsedButton.reason,
          ephemeral: true,
        })
      );
      return;
    }

    const { pingType, pingRoleId } = parsePingInput(rawPing, {
      pingType: session.pingType,
      pingRoleId: session.pingRoleId,
    });

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetChannel = await announceService.resolveGuildChannel(
      guild,
      session.channelId
    );

    const result = await announceService.publishAnnouncement({
      guild,
      targetChannel,
      moderator: member,
      title,
      message,
      bannerUrl,
      buttonLabel: parsedButton.label,
      buttonUrl: parsedButton.url,
      pingType,
      pingRoleId,
    });

    if (!result.ok) {
      await interaction.editReply(
        buildErrorPayload({
          isAccessDenied: Boolean(result.isAccessDenied),
          message: result.reason,
          ephemeral: false,
        })
      );
      return;
    }

    await interaction.editReply(
      buildAnnounceConfirmationPayload({
        channelId: result.channelId,
        messageUrl: result.messageUrl,
        pingLabel: result.pingLabel,
        hasBanner: result.hasBanner,
        hasButton: result.hasButton,
      })
    );
  },
};
