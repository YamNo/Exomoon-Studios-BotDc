const fs = require('node:fs');
const path = require('node:path');
const logger = require('../utils/logger');

/**
 * Loads and registers all Discord.js event listeners from src/events.
 * @param {import('discord.js').Client} client
 * @param {string} [eventsDir]
 * @returns {number} Number of registered event handlers
 */
function loadEvents(client, eventsDir = path.resolve(__dirname, '../events')) {
  if (!fs.existsSync(eventsDir)) {
    logger.warn(`Events directory not found: ${eventsDir}`);
    return 0;
  }

  const files = fs
    .readdirSync(eventsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => path.join(eventsDir, entry.name))
    .sort();

  let count = 0;

  for (const filePath of files) {
    const event = require(filePath);
    if (!event || !event.name || typeof event.execute !== 'function') {
      logger.warn(`Skipping invalid event module at ${filePath}`);
      continue;
    }

    const listener = async (...args) => {
      try {
        await event.execute(...args);
      } catch (error) {
        logger.error(`Unhandled error in event "${event.name}"`, {
          error: error.message,
          stack: error.stack,
        });
      }
    };

    if (event.once) {
      client.once(event.name, listener);
    } else {
      client.on(event.name, listener);
    }

    count += 1;
    logger.debug(`Registered event: ${event.name} (once=${Boolean(event.once)})`);
  }

  logger.info(`Loaded ${count} event handler(s).`);
  return count;
}

module.exports = {
  loadEvents,
};
