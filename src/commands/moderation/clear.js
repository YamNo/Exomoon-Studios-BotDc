const {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { adminMessageService } = require('../../services/adminMessageService');
const { buildErrorPayload, buildClearResultPayload } = require('../../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Delete recent messages in this channel (Admin only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addIntegerOption((opt) =>
      opt
        .setName('amount')
        .setDescription('Number of messages to delete (1-100)')
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true)
    )
    .addUserOption((opt) =>
      opt
        .setName('user')
        .setDescription('Optional: only delete messages sent by this user')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('reason')
        .setDescription('Optional reason for clearing messages')
        .setMaxLength(400)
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

    const amount = options.getInteger('amount', true);
    const targetUser = options.getUser('user');
    const reason = options.getString('reason');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await adminMessageService.clearMessages({
      guild,
      channel,
      moderator: member,
      amount,
      targetUserId: targetUser?.id || null,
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

    await interaction.editReply(
      buildClearResultPayload({
        channelId: result.channelId,
        deletedCount: result.deletedCount,
        skippedOldCount: result.skippedOldCount,
        targetUserId: result.targetUserId,
        moderatorId: member.id,
        reason: result.reason,
      })
    );
  },
};
