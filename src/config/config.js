const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ quiet: true });

/**
 * Parses an optional Discord Snowflake ID, returning null for empty or placeholder values.
 * @param {string | undefined | null} rawValue
 * @returns {string | null}
 */
function parseOptionalSnowflake(rawValue) {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed || /^isi_sendiri$/i.test(trimmed)) {
    return null;
  }
  return /^\d{17,20}$/.test(trimmed) ? trimmed : null;
}

/**
 * Parses a hex/numeric color string (e.g. "#5865F2", "0x5865F2") into a 24-bit integer.
 * @param {string | number | undefined | null} rawColor
 * @param {number} fallback
 * @returns {number}
 */
function parseEmbedColor(rawColor, fallback = 0x5865f2) {
  if (typeof rawColor === 'number' && Number.isInteger(rawColor)) {
    return rawColor >= 0 && rawColor <= 0xffffff ? rawColor : fallback;
  }

  const trimmed = typeof rawColor === 'string' ? rawColor.trim() : '';
  if (!trimmed) return fallback;

  const normalized = trimmed.startsWith('#')
    ? trimmed.slice(1)
    : trimmed.toLowerCase().startsWith('0x')
      ? trimmed.slice(2)
      : trimmed;

  if (!/^[0-9a-f]{1,6}$/i.test(normalized)) {
    return fallback;
  }

  const parsed = Number.parseInt(normalized, 16);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const config = {
  discord: {
    token: (process.env.DISCORD_TOKEN || process.env.BOT_TOKEN || '').trim(),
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
  modmail: {
    categoryId:
      parseOptionalSnowflake(
        process.env.MODMAIL_CATEGORY_ID || process.env.CATEGORY_ID
      ) || '1574210214654119980',
    adminRoleId:
      parseOptionalSnowflake(
        process.env.MODMAIL_ADMIN_ROLE_ID || process.env.ADMIN_ROLE_ID
      ) || '1574210213970452507',
    logChannelId: parseOptionalSnowflake(
      process.env.MODMAIL_LOG_CHANNEL_ID || process.env.LOG_CHANNEL_ID
    ),
    embedColor: parseEmbedColor(
      process.env.MODMAIL_EMBED_COLOR || process.env.EMBED_COLOR,
      0x5865f2
    ),
    maxAttachmentUploadBytes: 8 * 1024 * 1024,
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
  parseOptionalSnowflake,
  parseEmbedColor,
};
