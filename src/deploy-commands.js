const { REST, Routes } = require('discord.js');
const { config, validateConfig } = require('./config/config');
const { loadCommands } = require('./handlers/commandHandler');
const logger = require('./utils/logger');

/**
 * Registers slash commands to a specific guild (if GUILD_ID is set) or globally.
 * Pass `--global` on CLI to force global deployment even if GUILD_ID is present.
 */
async function deployCommands() {
  validateConfig({ requireToken: true, requireClientId: true });

  const forceGlobal = process.argv.includes('--global');
  const { commandPayloads } = loadCommands();

  const rest = new REST().setToken(config.discord.token);
  const useGuildScope = Boolean(config.discord.guildId) && !forceGlobal;

  const route = useGuildScope
    ? Routes.applicationGuildCommands(config.discord.clientId, config.discord.guildId)
    : Routes.applicationCommands(config.discord.clientId);

  logger.info(
    `Deploying ${commandPayloads.length} slash command(s) (${
      useGuildScope ? `guild:${config.discord.guildId}` : 'global'
    })...`
  );

  const response = await rest.put(route, { body: commandPayloads });
  logger.info(`Successfully deployed ${response.length} slash command(s).`);
  return response;
}

if (require.main === module) {
  deployCommands().catch((error) => {
    logger.error('Slash command deployment failed', {
      error: error.message,
      stack: error.stack,
    });
    process.exit(1);
  });
}

module.exports = {
  deployCommands,
};
