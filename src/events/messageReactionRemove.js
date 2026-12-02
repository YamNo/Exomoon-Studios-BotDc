const { Events } = require('discord.js');
const { starboardSystem } = require('../systems/starboard');

module.exports = {
  name: Events.MessageReactionRemove,
  once: false,

  async execute(reaction) {
    await starboardSystem.handleReactionRemove(reaction);
  },
};
