const { Events } = require('discord.js');
const { soundboardService } = require('../services/soundboardService');
const logger = require('../utils/logger');

module.exports = {
  name: Events.VoiceStateUpdate,
  once: false,

  /**
   * @param {import('discord.js').VoiceState} oldState
   * @param {import('discord.js').VoiceState} newState
   */
  async execute(oldState, newState) {
    if (!newState?.channel || oldState?.channelId === newState.channelId) {
      return;
    }

    try {
      const synced = await soundboardService.syncChannelOnVoiceJoin(newState.channel);
      if (synced) {
        logger.info('Auto-synced Soundboard OFF overwrite for Voice Channel on join', {
          guildId: newState.guild.id,
          channelId: newState.channel.id,
          channelName: newState.channel.name,
        });
      }
    } catch (error) {
      logger.warn('Failed to auto-sync Voice Channel on voiceStateUpdate', {
        guildId: newState.guild?.id,
        channelId: newState.channel?.id,
        error: error.message,
      });
    }
  },
};
