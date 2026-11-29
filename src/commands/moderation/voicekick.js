const crypto = require('node:crypto');
const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  InteractionContextType,
  PermissionFlagsBits,
} = require('discord.js');
const { config } = require('../../config/config');
const { voiceService } = require('../../services/voiceService');
const { cooldownManager } = require('../../utils/cooldown');
const { sanitizeReason } = require('../../utils/validators');
const {
  buildErrorPayload,
  buildKickAllConfirmationPayload,
  buildKickAllResultPayload,
} = require('../../utils/embeds');
const logger = require('../../utils/logger');

/**
 * Builds the Confirm / Cancel button row for Voice Kick All.
 * @param {string} sessionId
 * @param {boolean} [disabled]
 * @returns {ActionRowBuilder<ButtonBuilder>}
 */
function buildConfirmationButtons(sessionId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`voicekick_all:confirm:${sessionId}`)
      .setLabel('CONFIRM')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`voicekick_all:cancel:${sessionId}`)
      .setLabel('CANCEL')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('voicekick')
    .setDescription('Disconnect all non-admin members from all Voice Channels')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((sub) =>
      sub
        .setName('all')
        .setDescription('Disconnect all eligible members across all Voice Channels (Admin only)')
        .addStringOption((opt) =>
          opt
            .setName('reason')
            .setDescription('Optional reason for Voice Kick All')
            .setMaxLength(400)
            .setRequired(false)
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
          message: 'This command can only be used inside a server.',
          ephemeral: true,
        })
      );
      return;
    }

    const subcommand = options.getSubcommand();
    if (subcommand !== 'all') {
      await interaction.reply(
        buildErrorPayload({
          message: 'Unknown subcommand. Use `/voicekick all`.',
          ephemeral: true,
        })
      );
      return;
    }

    const lockKey = `voicekick_all:${guild.id}`;
    if (cooldownManager.isLocked(lockKey)) {
      await interaction.reply(
        buildErrorPayload({
          title: '### ⚠️ EXOMOON HELPS — OPERATION IN PROGRESS',
          message:
            'A Voice Kick All operation is already running in this server. Please wait for it to finish.',
          ephemeral: true,
        })
      );
      return;
    }

    const reason = sanitizeReason(
      options.getString('reason'),
      'Community Voice Kick All'
    );

    const snapshot = await voiceService.collectKickAllSnapshot({
      guild,
      moderator: member,
    });

    if (!snapshot.ok) {
      await interaction.reply(
        buildErrorPayload({
          isAccessDenied: Boolean(snapshot.isAccessDenied),
          message: snapshot.reason,
          ephemeral: true,
        })
      );
      return;
    }

    if (snapshot.targets.length === 0) {
      await interaction.reply(
        buildErrorPayload({
          title: '### 🔨 EXOMOON HELPS — VOICE KICK ALL',
          message:
            snapshot.totalInVoice === 0
              ? 'There are currently no members connected to any Voice Channel.'
              : `No eligible targets to disconnect. (${snapshot.exempted.length} connected member(s) are bots or administrators.)`,
          ephemeral: true,
        })
      );
      return;
    }

    const sessionId = crypto.randomBytes(6).toString('hex');
    if (!client.activeKickAllSessions) {
      client.activeKickAllSessions = new Set();
    }
    client.activeKickAllSessions.add(sessionId);

    const response = await interaction.reply(
      buildKickAllConfirmationPayload({
        totalInVoice: snapshot.totalInVoice,
        voiceChannelCount: snapshot.voiceChannelCount,
        targetCount: snapshot.targets.length,
        exemptedCount: snapshot.exempted.length,
        botCount: snapshot.botCount,
        moderatorId: member.id,
        reason,
        actionRow: buildConfirmationButtons(sessionId, false),
      })
    );

    const collector = response.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: config.voiceKick.confirmationTimeoutMs,
    });

    let handled = false;

    collector.on('collect', async (buttonInteraction) => {
      if (buttonInteraction.user.id !== member.id) {
        await buttonInteraction.reply(
          buildErrorPayload({
            isAccessDenied: true,
            message: `Only <@${member.id}> can confirm or cancel this Voice Kick All action.`,
            ephemeral: true,
          })
        );
        return;
      }

      if (handled) {
        await buttonInteraction.reply(
          buildErrorPayload({
            message: 'This confirmation has already been processed.',
            ephemeral: true,
          })
        );
        return;
      }

      const [, action] = buttonInteraction.customId.split(':');

      if (action === 'cancel') {
        handled = true;
        client.activeKickAllSessions.delete(sessionId);
        collector.stop('cancelled');

        await buttonInteraction.update(
          buildKickAllResultPayload({
            totalTargets: snapshot.targets.length,
            succeeded: 0,
            failed: 0,
            exempted: snapshot.exempted.length,
            moderatorId: member.id,
            reason,
            statusText: '🚫 Cancelled by Administrator',
            color: config.branding.colors.darkBlue,
            actionRow: buildConfirmationButtons(sessionId, true),
          })
        );
        return;
      }

      if (action === 'confirm') {
        if (!cooldownManager.acquireLock(lockKey)) {
          await buttonInteraction.reply(
            buildErrorPayload({
              title: '### ⚠️ EXOMOON HELPS — DOUBLE EXECUTION BLOCKED',
              message: 'Voice Kick All is already executing for this server.',
              ephemeral: true,
            })
          );
          return;
        }

        handled = true;
        client.activeKickAllSessions.delete(sessionId);
        collector.stop('confirmed');

        try {
          await buttonInteraction.update(
            buildKickAllResultPayload({
              totalTargets: snapshot.targets.length,
              succeeded: 0,
              failed: 0,
              exempted: snapshot.exempted.length,
              moderatorId: member.id,
              reason,
              statusText: '⏳ Executing Voice Kick All...',
              color: config.branding.colors.warning,
              actionRow: buildConfirmationButtons(sessionId, true),
            })
          );

          const result = await voiceService.executeKickAll({
            guild,
            moderator: member,
            reason,
            onProgress: async ({ processed, total, succeededCount }) => {
              await buttonInteraction
                .editReply(
                  buildKickAllResultPayload({
                    totalTargets: total,
                    succeeded: succeededCount,
                    failed: processed - succeededCount,
                    exempted: snapshot.exempted.length,
                    moderatorId: member.id,
                    reason,
                    statusText: `⏳ Processing (${processed}/${total})...`,
                    color: config.branding.colors.warning,
                    actionRow: buildConfirmationButtons(sessionId, true),
                  })
                )
                .catch(() => null);
            },
          });

          if (!result.ok) {
            await buttonInteraction.editReply(
              buildErrorPayload({
                isAccessDenied: Boolean(result.isAccessDenied),
                message: result.reason,
                ephemeral: false,
              })
            );
            return;
          }

          const statusText =
            result.failedDetails.length > 0
              ? result.succeededCount > 0
                ? '⚠️ Completed with Partial Failures'
                : '❌ Failed'
              : '✅ Completed';

          const color =
            result.failedDetails.length > 0
              ? result.succeededCount > 0
                ? config.branding.colors.warning
                : config.branding.colors.danger
              : config.branding.colors.purple;

          await buttonInteraction.editReply(
            buildKickAllResultPayload({
              totalTargets: result.totalTargets,
              succeeded: result.succeededCount,
              failed: result.failedDetails.length,
              exempted: result.exemptedCount,
              moderatorId: member.id,
              reason: result.reason,
              statusText,
              color,
              failedDetails: result.failedDetails,
              actionRow: buildConfirmationButtons(sessionId, true),
            })
          );
        } catch (error) {
          logger.error('Unexpected error during Voice Kick All execution', {
            guildId: guild.id,
            moderatorId: member.id,
            error: error.message,
            stack: error.stack,
          });
          await buttonInteraction
            .editReply(
              buildErrorPayload({
                message: 'An unexpected error occurred while executing Voice Kick All.',
                details: error.message,
                ephemeral: false,
              })
            )
            .catch(() => null);
        } finally {
          cooldownManager.releaseLock(lockKey);
        }
      }
    });

    collector.on('end', async (_, endReason) => {
      client.activeKickAllSessions.delete(sessionId);
      if (!handled && endReason === 'time') {
        await interaction
          .editReply(
            buildKickAllResultPayload({
              totalTargets: snapshot.targets.length,
              succeeded: 0,
              failed: 0,
              exempted: snapshot.exempted.length,
              moderatorId: member.id,
              reason,
              statusText: '⌛ Confirmation Timed Out (No members were disconnected)',
              color: config.branding.colors.darkBlue,
              actionRow: buildConfirmationButtons(sessionId, true),
            })
          )
          .catch(() => null);
      }
    });
  },
};
