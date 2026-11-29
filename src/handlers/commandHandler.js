const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');
const logger = require('../utils/logger');

/**
 * Recursively collects all .js files inside a directory.
 * @param {string} dirPath
 * @returns {string[]}
 */
function collectJsFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

/**
 * Loads all slash command modules from src/commands.
 * @param {import('discord.js').Client | null} [client]
 * @param {string} [commandsDir]
 * @returns {{ commands: Collection<string, object>, commandPayloads: object[] }}
 */
function loadCommands(
  client = null,
  commandsDir = path.resolve(__dirname, '../commands')
) {
  const commands = new Collection();
  const commandPayloads = [];
  const files = collectJsFiles(commandsDir);

  for (const filePath of files) {
    const command = require(filePath);
    if (!command || !command.data || typeof command.execute !== 'function') {
      logger.warn(`Skipping invalid command module at ${filePath}`);
      continue;
    }

    const name = command.data.name;
    commands.set(name, command);
    commandPayloads.push(command.data.toJSON());
    logger.debug(`Loaded slash command: /${name}`);
  }

  if (client) {
    client.commands = commands;
  }

  logger.info(`Loaded ${commands.size} slash command(s).`);
  return { commands, commandPayloads };
}

module.exports = {
  loadCommands,
  collectJsFiles,
};
