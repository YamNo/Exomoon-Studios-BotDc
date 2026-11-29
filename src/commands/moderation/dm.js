const {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { adminMessageService } = require('../../services/adminMessageService');
const { buildErrorPayload, buildDmDeliveredPayload } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a Direct Message to a server member via the bot (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addUserOption((opt) =>
      opt
        .setName('user')
        .setDescription('Member to receive the Direct Message')
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('message')
        .setDescription('Message content to deliver via DM')
        .setMaxLength(2000)
        .setRequired(true)
    )
    .addBooleanOption((opt) =>
      opt
        .setName('embed')
        .setDescription('Wrap DM inside a server-branded card (default: true)')
        .setRequired(false)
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

    const targetUser = options.getUser('user', true);
    const message = options.getString('message', true);
    const asEmbed = options.getBoolean('embed') ?? true;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await adminMessageService.sendDirectMessage({
      guild,
      moderator: member,
      targetUser,
      message,
      asEmbed,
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
      buildDmDeliveredPayload({
        targetUserId: result.targetUserId,
        asEmbed: result.asEmbed,
        moderatorId: member.id,
        preview: result.preview,
      })
    );
  },
};
