const { Events } = require('discord.js');
const { buildErrorPayload } = require('../utils/embeds');
const { modmailSystem } = require('../systems/modmail');
const logger = require('../utils/logger');

/**
 * Safely sends or updates an error reply on an interaction regardless of deferral state.
 * @param {import('discord.js').RepliableInteraction} interaction
 * @param {{ message: string, title?: string, details?: string | null, isAccessDenied?: boolean }} errorOptions
 */
async function safeReplyError(interaction, errorOptions) {
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(
        buildErrorPayload({ ...errorOptions, ephemeral: true })
      );
    } else {
      await interaction.reply(
        buildErrorPayload({ ...errorOptions, ephemeral: true })
      );
    }
  } catch (replyError) {
    logger.error('Failed to send interaction error response', {
      error: replyError.message,
    });
  }
}

module.exports = {
  name: Events.InteractionCreate,
  once: false,

  /**
   * @param {import('discord.js').Interaction} interaction
   */
  async execute(interaction) {
    if (interaction.isChatInputCommand()) {
      const command = interaction.client.commands?.get(interaction.commandName);
      if (!command) {
        logger.warn(`Received unknown slash command: /${interaction.commandName}`);
        await safeReplyError(interaction, {
          message: `Unknown command \`/${interaction.commandName}\`. Please re-deploy slash commands.`,
        });
        return;
      }

      try {
        await command.execute(interaction);
      } catch (error) {
        logger.error(`Error executing /${interaction.commandName}`, {
          guildId: interaction.guildId,
          userId: interaction.user?.id,
          error: error.message,
          stack: error.stack,
        });

        await safeReplyError(interaction, {
          message:
            'An unexpected error occurred while processing this command. Please try again or contact an Administrator.',
          details: error.message,
        });
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      const [modalPrefix, sessionId] = interaction.customId.split(':');
      const commandName = modalPrefix === 'announce_modal' ? 'announce' : null;

      if (!commandName) return;

      const sessionKey = `${commandName}:${sessionId}`;
      const session = interaction.client.pendingModalSessions?.get(sessionKey);
      if (!session) {
        await safeReplyError(interaction, {
          title: '### ⌛ EXOMOON HELPS — SESSION EXPIRED',
          message: `Form session sudah kedaluwarsa atau bot baru restart. Silakan jalankan \`/${commandName}\` kembali.`,
        });
        return;
      }

      interaction.client.pendingModalSessions.delete(sessionKey);
      const command = interaction.client.commands?.get(commandName);

      if (!command || typeof command.handleModalSubmit !== 'function') {
        await safeReplyError(interaction, {
          message: `Handler untuk \`/${commandName}\` tidak tersedia.`,
        });
        return;
      }

      try {
        await command.handleModalSubmit(interaction, session);
      } catch (error) {
        logger.error(`Error processing modal for /${commandName}`, {
          guildId: interaction.guildId,
          userId: interaction.user?.id,
          error: error.message,
          stack: error.stack,
        });

        await safeReplyError(interaction, {
          message: 'Terjadi error saat memproses form modal.',
          details: error.message,
        });
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId.startsWith('modmail:')) {
        try {
          await modmailSystem.handleButtonInteraction(interaction);
        } catch (error) {
          logger.error('Error handling Modmail button interaction', {
            customId: interaction.customId,
            guildId: interaction.guildId,
            userId: interaction.user?.id,
            error: error.message,
            stack: error.stack,
          });
          await safeReplyError(interaction, {
            message: 'Terjadi error saat memproses tombol Modmail.',
            details: error.message,
          });
        }
        return;
      }

      const [prefix, , sessionId] = interaction.customId.split(':');
      if (prefix !== 'voicekick_all') return;

      const isActive = Boolean(
        sessionId && interaction.client.activeKickAllSessions?.has(sessionId)
      );
      if (!isActive) {
        await safeReplyError(interaction, {
          title: '### ⌛ EXOMOON HELPS — SESSION EXPIRED',
          message:
            'This Voice Kick All confirmation session has expired or the bot restarted. Please run `/voicekick all` again.',
        });
      }
    }
  },
};
