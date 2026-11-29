const fs = require('node:fs');
const path = require('node:path');
const { createLogger, format, transports } = require('winston');
const { config } = require('../config/config');

fs.mkdirSync(config.logging.dir, { recursive: true });

const logFormat = format.combine(
  format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  format.errors({ stack: true }),
  format.splat(),
  format.printf(({ timestamp, level, message, stack, ...meta }) => {
    const metaKeys = Object.keys(meta);
    const metaString = metaKeys.length > 0 ? ` ${JSON.stringify(meta)}` : '';
    if (stack) {
      return `[${timestamp}] ${level.toUpperCase()}: ${message}${metaString}\n${stack}`;
    }
    return `[${timestamp}] ${level.toUpperCase()}: ${message}${metaString}`;
  })
);

const logger = createLogger({
  level: config.logging.level,
  format: logFormat,
  transports: [
    new transports.Console({
      format: format.combine(format.colorize(), logFormat),
    }),
    new transports.File({
      filename: path.join(config.logging.dir, 'error.log'),
      level: 'error',
    }),
    new transports.File({
      filename: path.join(config.logging.dir, 'exomoon.log'),
    }),
  ],
});

module.exports = logger;
