const { Events } = require('discord.js');
const { modmailSystem } = require('../systems/modmail');

module.exports = {
  name: Events.ChannelDelete,
  once: false,

  /**
   * @param {import('discord.js').GuildBasedChannel} channel
   */
  async execute(channel) {
    await modmailSystem.handleChannelDelete(channel);
  },
};
