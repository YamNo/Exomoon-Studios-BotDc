const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ quiet: true });

const config = {
  discord: {
    token: (process.env.DISCORD_TOKEN || '').trim(),
    clientId: (process.env.CLIENT_ID || '').trim(),
    guildId: (process.env.GUILD_ID || '').trim(),
  },
  database: {
    path: path.resolve(
      process.cwd(),
      process.env.DATABASE_PATH || './database/exomoon.sqlite'
    ),
  },
  logging: {
    level: (process.env.LOG_LEVEL || 'info').trim().toLowerCase(),
    dir: path.resolve(process.cwd(), 'logs'),
  },
  voiceKick: {
    kickAllDelayMs: 350,
    kickAllMaxRetries: 3,
    confirmationTimeoutMs: 60000,
  },
  soundboard: {
    announceChannelId: (
      process.env.SOUNDBOARD_ANNOUNCE_CHANNEL_ID || '1574210214654119983'
    ).trim(),
  },
  branding: {
    name: 'Exomoon Helps',
    footerText: 'Exomoon Helps',
    timezone: (process.env.TIMEZONE || 'Asia/Jakarta').trim(),
    colors: {
      darkBlue: 0x162447,
      purple: 0x6c3ce9,
      accent: 0x3b4cca,
      success: 0x2ecc71,
      warning: 0xf39c12,
      danger: 0xe74c3c,
    },
  },
};

/**
 * Validates required runtime credentials before connecting to Discord.
 * @param {{ requireToken?: boolean, requireClientId?: boolean }} [options]
 */
function validateConfig(options = {}) {
  const { requireToken = true, requireClientId = false } = options;
  const missing = [];

  if (requireToken && !config.discord.token) {
    missing.push('DISCORD_TOKEN');
  }
  if (requireClientId && !config.discord.clientId) {
    missing.push('CLIENT_ID');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. Please configure your .env file.`
    );
  }
}

module.exports = {
  config,
  validateConfig,
};
