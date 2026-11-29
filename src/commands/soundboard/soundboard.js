const {
  SlashCommandBuilder,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { soundboardService } = require('../../services/soundboardService');
const { permissionService } = require('../../services/permissionService');
const { cooldownManager } = require('../../utils/cooldown');
const { buildErrorPayload, buildSoundboardPayload } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('soundboard')
    .setDescription('Enable or disable Soundboard across Voice Channels (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub
        .setName('on')
        .setDescription('Enable Soundboard permission and post announcement (Admin only)')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Optional specific voice channel (defaults to all voice channels)')
            .addChannelTypes(ChannelType.GuildVoice)
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('reason')
            .setDescription('Optional note included in the announcement')
            .setMaxLength(300)
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('off')
        .setDescription('Temporarily disable Soundboard and post announcement (Admin only)')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Optional specific voice channel (defaults to all voice channels)')
            .addChannelTypes(ChannelType.GuildVoice)
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('reason')
            .setDescription('Optional reason why Soundboard is temporarily closed')
            .setMaxLength(300)
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Show current Soundboard status and managed Voice Channels (Admin only)')
    ),

  /**
   * @param {import('discord.js').ChatInputCommandInteraction} interaction
   */
  async execute(interaction) {
    const { guild, member, options } = interaction;
    if (!guild || !member) {
      await interaction.reply(
        buildErrorPayload({
          message: 'This command can only be used inside a server.',
          ephemeral: true,
        })
      );
      return;
    }

    const subcommand = options.getSubcommand();
    const auth = permissionService.canExecuteAdminCommand(
      guild,
      member,
      `\`/soundboard ${subcommand}\``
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

    // Ephemeral ("Only you can see this • Dismiss message") for all /soundboard actions
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (subcommand === 'status') {
      const status = await soundboardService.getStatus(guild);
      await interaction.editReply(buildSoundboardPayload(status));
      return;
    }

    const lockKey = `soundboard:sync:${guild.id}`;
    if (!cooldownManager.acquireLock(lockKey)) {
      await interaction.editReply(
        buildErrorPayload({
          title: '### ⚠️ EXOMOON HELPS — OPERATION IN PROGRESS',
          message:
            'Another Soundboard update is already running in this server. Please wait for it to complete.',
          ephemeral: false,
        })
      );
      return;
    }

    try {
      const enabled = subcommand === 'on';
      const targetChannel = options.getChannel('channel');
      const reason = options.getString('reason');

      const result = await soundboardService.setSoundboardState({
        guild,
        moderator: member,
        enabled,
        targetChannel,
        reason,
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

      if (result.totalChannels === 0) {
        await interaction.editReply(
          buildErrorPayload({
            message: 'No Voice Channels were found in this server to update.',
            ephemeral: false,
          })
        );
        return;
      }

      await interaction.editReply(
        buildSoundboardPayload({
          guildName: guild.name,
          guildIcon:
            typeof guild.iconURL === 'function'
              ? guild.iconURL({ extension: 'png', size: 256 })
              : null,
          soundboardEnabled: result.settings.soundboardEnabled,
          managedChannelsCount: result.managedChannelsCount ?? result.totalChannels,
          accessSummary: result.accessSummary,
          lastUpdatedAt: result.settings.updatedAt,
          operationReport: {
            totalChannels: result.totalChannels,
            succeededCount: result.succeeded.length,
            failed: result.failed,
            statusLabel: result.statusLabel,
            announcement: result.announcement,
          },
        })
      );
    } finally {
      cooldownManager.releaseLock(lockKey);
    }
  },
};
