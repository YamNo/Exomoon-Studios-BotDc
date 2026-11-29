const {
  SlashCommandBuilder,
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { adminMessageService } = require('../../services/adminMessageService');
const { buildErrorPayload, buildSayConfirmationPayload } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('say')
    .setDescription('Send a message or announcement through the bot (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) =>
      opt
        .setName('message')
        .setDescription('Message content to send')
        .setMaxLength(2000)
        .setRequired(true)
    )
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel (defaults to current channel)')
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.PublicThread,
          ChannelType.PrivateThread,
          ChannelType.GuildVoice
        )
        .setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt
        .setName('embed')
        .setDescription('Send message inside an Exomoon Helps card')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('title')
        .setDescription('Optional card title (used when embed is true)')
        .setMaxLength(256)
        .setRequired(false)
    ),

  /**
   * @param {import('discord.js').ChatInputCommandInteraction} interaction
   */
  async execute(interaction) {
    const { guild, channel, member, options } = interaction;
    if (!guild || !channel || !member) {
      await interaction.reply(
        buildErrorPayload({
          message: 'This command can only be used inside a server.',
          ephemeral: true,
        })
      );
      return;
    }

    const message = options.getString('message', true);
    const targetChannel = options.getChannel('channel') || channel;
    const asEmbed = options.getBoolean('embed') ?? false;
    const title = options.getString('title');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await adminMessageService.sendSayMessage({
      guild,
      targetChannel,
      moderator: member,
      message,
      asEmbed,
      title,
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
      buildSayConfirmationPayload({
        channelId: result.channelId,
        messageUrl: result.messageUrl,
        asEmbed: result.asEmbed,
        moderatorId: member.id,
      })
    );
  },
};
