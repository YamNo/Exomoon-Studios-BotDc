const { Events } = require('discord.js');
const { modmailSystem } = require('../systems/modmail');

module.exports = {
  name: Events.MessageCreate,
  once: false,

  /**
   * @param {import('discord.js').Message} message
   */
  async execute(message) {
    await modmailSystem.handleMessageCreate(message);
  },
};
