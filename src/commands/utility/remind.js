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
const { schedulerService } = require('../../services/schedulerService');
const { parseScheduleInput } = require('../../utils/scheduler');
const {
  buildErrorPayload,
  buildScheduleActionPayload,
  buildScheduleListPayload,
  buildAnnounceConfirmationPayload,
  formatDiscordTimestamp,
  parseButtonLinkInput,
  resolvePingConfiguration,
} = require('../../utils/embeds');

/**
 * Stores pending /remind modal session data safely.
 */
function saveRemindModalSession(client, sessionId, data) {
  if (!client.pendingModalSessions) {
    client.pendingModalSessions = new Map();
  }
  client.pendingModalSessions.set(sessionId, {
    ...data,
    createdAt: Date.now(),
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Jadwalkan pengingat atau pengumuman otomatis (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Buat jadwal pengingat/pengumuman otomatis via Modal')
        .addStringOption((opt) =>
          opt
            .setName('jadwal')
            .setDescription(
              'Contoh: 30m | 2026-12-01 20:00 | harian 08:00 | mingguan senin 19:00 | 0 20 * * 5'
            )
            .setMaxLength(100)
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('ping')
            .setDescription('Pilihan ping saat pengingat terkirim')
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
            .setDescription('Opsional: role spesifik untuk di-ping')
            .setRequired(false)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription(
              `Channel tujuan (default: #${config.soundboard.announceChannelId})`
            )
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('Lihat semua jadwal pengingat aktif dan selesai')
    )
    .addSubcommand((sub) =>
      sub
        .setName('toggle')
        .setDescription('Jeda (pause) atau aktifkan kembali jadwal berdasarkan ID')
        .addIntegerOption((opt) =>
          opt
            .setName('id')
            .setDescription('ID jadwal dari /remind list')
            .setMinValue(1)
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Hapus jadwal pengingat permanen berdasarkan ID')
        .addIntegerOption((opt) =>
          opt
            .setName('id')
            .setDescription('ID jadwal dari /remind list')
            .setMinValue(1)
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('run')
        .setDescription('Kirim uji coba / jalankan jadwal sekarang secara manual')
        .addIntegerOption((opt) =>
          opt
            .setName('id')
            .setDescription('ID jadwal dari /remind list')
            .setMinValue(1)
            .setRequired(true)
        )
    ),

  /**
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

    const subcommand = options.getSubcommand();
    const auth = permissionService.canExecuteAdminCommand(
      guild,
      member,
      `\`/remind ${subcommand}\``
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

    if (subcommand === 'add') {
      const scheduleInput = options.getString('jadwal', true);
      const parsed = parseScheduleInput(scheduleInput);
      if (!parsed.ok) {
        await interaction.reply(
          buildErrorPayload({
            message: parsed.reason,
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

      const pingType = options.getString('ping') || 'none';
      const selectedRole = options.getRole('role');
      const pingRoleId =
        selectedRole && selectedRole.id !== guild.id ? selectedRole.id : null;

      const sessionId = crypto.randomBytes(6).toString('hex');
      saveRemindModalSession(client, `remind:${sessionId}`, {
        userId: member.id,
        guildId: guild.id,
        channelId: resolvedChannel.id,
        scheduleInput,
        pingType: pingType === 'none' && pingRoleId ? 'role' : pingType,
        pingRoleId,
      });

      const modal = new ModalBuilder()
        .setCustomId(`remind_modal:${sessionId}`)
        .setTitle('Jadwalkan Pengingat — Exomoon Helps');

      const titleInput = new TextInputBuilder()
        .setCustomId('title')
        .setLabel('Judul Pengingat / Pengumuman')
        .setPlaceholder('Contoh: Pengingat Event Mingguan!')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(256)
        .setRequired(true);

      const contentInput = new TextInputBuilder()
        .setCustomId('content')
        .setLabel('Isi Pesan Pengingat (Multi-Baris)')
        .setPlaceholder('Tulis pesan pengingat otomatis di sini...')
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
        .setPlaceholder('Join Event | https://contoh.com')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(300)
        .setRequired(false);

      modal.addComponents(
        new ActionRowBuilder().addComponents(titleInput),
        new ActionRowBuilder().addComponents(contentInput),
        new ActionRowBuilder().addComponents(bannerInput),
        new ActionRowBuilder().addComponents(buttonInput)
      );

      await interaction.showModal(modal);
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (subcommand === 'list') {
      const res = schedulerService.listSchedules(guild, member);
      if (!res.ok) {
        await interaction.editReply(
          buildErrorPayload({
            isAccessDenied: Boolean(res.isAccessDenied),
            message: res.reason,
            ephemeral: false,
          })
        );
        return;
      }

      await interaction.editReply(
        buildScheduleListPayload({
          guildName: guild.name,
          schedules: res.schedules,
        })
      );
      return;
    }

    const scheduleId = options.getInteger('id', true);

    if (subcommand === 'toggle') {
      const res = schedulerService.toggleSchedule({
        guild,
        moderator: member,
        scheduleId,
      });
      if (!res.ok) {
        await interaction.editReply(
          buildErrorPayload({
            isAccessDenied: Boolean(res.isAccessDenied),
            message: res.reason,
            ephemeral: false,
          })
        );
        return;
      }

      const { record, enabled } = res;
      await interaction.editReply(
        buildScheduleActionPayload({
          heading: enabled
            ? '### ▶️ EXOMOON HELPS — JADWAL DIAKTIFKAN'
            : '### ⏸️ EXOMOON HELPS — JADWAL DIJEDA',
          lines: [
            `**ID:** #${record.id}`,
            `**Judul:** ${record.title}`,
            `**Jadwal:** ${record.schedule_label}`,
            `**Berikutnya:** ${
              record.next_run_at ? formatDiscordTimestamp(record.next_run_at) : '-'
            }`,
          ],
          color: enabled
            ? config.branding.colors.purple
            : config.branding.colors.darkBlue,
        })
      );
      return;
    }

    if (subcommand === 'delete') {
      const res = schedulerService.deleteSchedule({
        guild,
        moderator: member,
        scheduleId,
      });
      if (!res.ok) {
        await interaction.editReply(
          buildErrorPayload({
            isAccessDenied: Boolean(res.isAccessDenied),
            message: res.reason,
            ephemeral: false,
          })
        );
        return;
      }

      await interaction.editReply(
        buildScheduleActionPayload({
          heading: '### 🗑️ EXOMOON HELPS — JADWAL DIHAPUS',
          lines: [
            `**ID:** #${res.deletedRecord.id}`,
            `**Judul:** ${res.deletedRecord.title}`,
            `**Channel:** <#${res.deletedRecord.channel_id}>`,
          ],
          color: config.branding.colors.darkBlue,
        })
      );
      return;
    }

    if (subcommand === 'run') {
      const res = await schedulerService.runScheduleNow({
        guild,
        moderator: member,
        scheduleId,
      });
      if (!res.ok) {
        await interaction.editReply(
          buildErrorPayload({
            isAccessDenied: Boolean(res.isAccessDenied),
            message: res.reason,
            ephemeral: false,
          })
        );
        return;
      }

      await interaction.editReply(
        buildAnnounceConfirmationPayload({
          channelId: res.channelId,
          messageUrl: res.messageUrl,
          pingLabel: res.pingLabel,
          hasBanner: res.hasBanner,
          hasButton: res.hasButton,
        })
      );
    }
  },

  /**
   * Processes the submitted /remind add modal.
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

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetChannel = await announceService.resolveGuildChannel(
      guild,
      session.channelId
    );

    const res = await schedulerService.createSchedule({
      guild,
      targetChannel,
      moderator: member,
      scheduleInput: session.scheduleInput,
      title,
      message,
      bannerUrl,
      buttonLabel: parsedButton.label,
      buttonUrl: parsedButton.url,
      pingType: session.pingType,
      pingRoleId: session.pingRoleId,
    });

    if (!res.ok) {
      await interaction.editReply(
        buildErrorPayload({
          isAccessDenied: Boolean(res.isAccessDenied),
          message: res.reason,
          ephemeral: false,
        })
      );
      return;
    }

    const { record } = res;
    const pingText =
      resolvePingConfiguration({
        pingType: record.ping_type,
        pingRoleId: record.ping_role_id,
      }).pingText || 'Tidak ada';

    await interaction.editReply(
      buildScheduleActionPayload({
        heading: '### ⏰ EXOMOON HELPS — JADWAL DIBUAT',
        lines: [
          `**ID:** #${record.id}`,
          `**Judul:** ${record.title}`,
          `**Jadwal:** ${record.schedule_label}`,
          `**Pengiriman Berikutnya:** ${formatDiscordTimestamp(record.next_run_at)}`,
          `**Channel:** <#${record.channel_id}>`,
          `**Ping:** ${pingText}`,
          `**Banner:** ${record.banner_url ? 'Ya' : 'Tidak'} | **Tombol Link:** ${
            record.button_url ? 'Ya' : 'Tidak'
          }`,
        ],
        color: config.branding.colors.purple,
      })
    );
  },
};
