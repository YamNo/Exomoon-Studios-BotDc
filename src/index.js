const { Client, GatewayIntentBits, Partials, Collection } = require('discord.js');
const { config, validateConfig } = require('./config/config');
const { database } = require('./database/database');
const { loadCommands } = require('./handlers/commandHandler');
const { loadEvents } = require('./handlers/eventHandler');
const logger = require('./utils/logger');

/**
 * Creates, configures, and starts the Exomoon Helps Discord client.
 * @returns {Promise<Client>}
 */
async function startBot() {
  validateConfig({ requireToken: true, requireClientId: false });

  database.init();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction],
  });

  client.commands = new Collection();
  client.activeKickAllSessions = new Set();
  client.pendingModalSessions = new Map();

  loadCommands(client);
  loadEvents(client);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}. Shutting down Exomoon Helps gracefully...`);
    try {
      await client.destroy();
    } catch (err) {
      logger.error('Error destroying Discord client', { error: err.message });
    }
    try {
      database.close();
    } catch (err) {
      logger.error('Error closing SQLite database', { error: err.message });
    }
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  await client.login(config.discord.token);
  return client;
}

if (require.main === module) {
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled Promise Rejection', {
      reason: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception', {
      error: error.message,
      stack: error.stack,
    });
    database.close();
    process.exit(1);
  });

  startBot().catch((error) => {
    logger.error('Failed to start Exomoon Helps', {
      error: error.message,
      stack: error.stack,
    });
    database.close();
    process.exit(1);
  });
}

module.exports = {
  startBot,
};
