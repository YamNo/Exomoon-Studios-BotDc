const { Events, ActivityType } = require('discord.js');
const { database } = require('../database/database');
const { modmailSystem } = require('../systems/modmail');
const { cooldownManager } = require('../utils/cooldown');
const logger = require('../utils/logger');

module.exports = {
  name: Events.ClientReady,
  once: true,

  /**
   * @param {import('discord.js').Client} client
   */
  async execute(client) {
    for (const guild of client.guilds.cache.values()) {
      database.getOrCreateGuildSettings(guild.id);
    }

    if (client.user) {
      client.user.setPresence({
        activities: [
          {
            name: 'Admin Tools | Exomoon Studios',
            type: ActivityType.Watching,
          },
        ],
        status: 'idle',
      });
    }

    await modmailSystem.validateStartupConfig(client);

    const cleanupTimer = setInterval(() => {
      cooldownManager.cleanup();
    }, 5 * 60 * 1000);
    cleanupTimer.unref();

    logger.info(
      `Exomoon Helps is online as ${client.user?.tag || 'Unknown'} across ${client.guilds.cache.size} guild(s).`
    );
  },
};
