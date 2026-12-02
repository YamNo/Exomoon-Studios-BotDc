const { Events } = require('discord.js');
const { starboardSystem } = require('../systems/starboard');

module.exports = {
  name: Events.MessageReactionAdd,
  once: false,

  async execute(reaction, user) {
    await starboardSystem.handleReactionAdd(reaction, user);
  },
};
