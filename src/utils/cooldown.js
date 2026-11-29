const { RateLimitError } = require('discord.js');
const logger = require('./logger');

/**
 * Sleeps for the specified duration in milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts a retry delay in milliseconds from a Discord REST/RateLimit error if present.
 * @param {unknown} error
 * @returns {number | null}
 */
function getRetryDelayMs(error) {
  if (!error || typeof error !== 'object') return null;
  if (typeof error.timeToReset === 'number' && error.timeToReset > 0) {
    return Math.ceil(error.timeToReset);
  }
  if (typeof error.retryAfter === 'number' && error.retryAfter > 0) {
    if (
      error instanceof RateLimitError ||
      (typeof error.name === 'string' && error.name.startsWith('RateLimitError'))
    ) {
      return Math.ceil(error.retryAfter);
    }
    return error.retryAfter > 60 ? Math.ceil(error.retryAfter) : Math.ceil(error.retryAfter * 1000);
  }
  if (typeof error.rawError?.retry_after === 'number' && error.rawError.retry_after > 0) {
    return Math.ceil(error.rawError.retry_after * 1000);
  }
  return null;
}

/**
 * Checks whether an error represents a Discord API rate limit or transient 5xx failure.
 * @param {unknown} error
 * @returns {boolean}
 */
function isRetryableDiscordError(error) {
  if (!error || typeof error !== 'object') return false;
  const status = error.status ?? error.httpStatus;
  return (
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    error instanceof RateLimitError ||
    (typeof error.name === 'string' && error.name.startsWith('RateLimitError'))
  );
}

/**
 * Executes an async Discord API operation with automatic backoff on rate limits (429) or transient 5xx errors.
 * @template T
 * @param {() => Promise<T>} operation
 * @param {{ maxRetries?: number, baseDelayMs?: number, context?: string }} [options]
 * @returns {Promise<T>}
 */
async function executeWithRateLimitRetry(operation, options = {}) {
  const { maxRetries = 3, baseDelayMs = 1000, context = 'DiscordAPI' } = options;
  let attempt = 0;

  while (true) {
    try {
      return await operation();
    } catch (error) {
      attempt += 1;
      if (!isRetryableDiscordError(error) || attempt > maxRetries) {
        throw error;
      }

      const retryMs = getRetryDelayMs(error) ?? baseDelayMs * attempt;
      const waitMs = Math.min(Math.max(retryMs + 150, 250), 15000);
      logger.warn(`${context} hit rate limit/transient error. Retrying in ${waitMs}ms (attempt ${attempt}/${maxRetries}).`, {
        status: error.status ?? error.httpStatus,
        code: error.code,
      });
      await sleep(waitMs);
    }
  }
}

class CooldownManager {
  constructor() {
    /** @type {Map<string, number>} */
    this.cooldowns = new Map();
    /** @type {Set<string>} */
    this.executionLocks = new Set();
  }

  /**
   * Checks whether a key is currently on cooldown.
   * @param {string} key
   * @returns {{ onCooldown: boolean, remainingSeconds: number, expiresAt: number | null }}
   */
  check(key) {
    const expiresAt = this.cooldowns.get(key);
    if (!expiresAt) {
      return { onCooldown: false, remainingSeconds: 0, expiresAt: null };
    }

    const now = Date.now();
    if (now >= expiresAt) {
      this.cooldowns.delete(key);
      return { onCooldown: false, remainingSeconds: 0, expiresAt: null };
    }

    const remainingMs = expiresAt - now;
    return {
      onCooldown: true,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      expiresAt,
    };
  }

  /**
   * Starts or refreshes a cooldown for a key.
   * @param {string} key
   * @param {number} seconds
   * @returns {number} Expiration timestamp in ms
   */
  set(key, seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      this.cooldowns.delete(key);
      return 0;
    }

    const expiresAt = Date.now() + seconds * 1000;
    this.cooldowns.set(key, expiresAt);
    return expiresAt;
  }

  /**
   * Clears a cooldown key immediately.
   * @param {string} key
   */
  clear(key) {
    this.cooldowns.delete(key);
  }

  /**
   * Attempts to acquire an exclusive in-memory execution lock to prevent double execution.
   * @param {string} lockKey
   * @returns {boolean} true if acquired, false if already locked
   */
  acquireLock(lockKey) {
    if (this.executionLocks.has(lockKey)) {
      return false;
    }
    this.executionLocks.add(lockKey);
    return true;
  }

  /**
   * Releases an execution lock.
   * @param {string} lockKey
   */
  releaseLock(lockKey) {
    this.executionLocks.delete(lockKey);
  }

  /**
   * Checks if a lock is currently active.
   * @param {string} lockKey
   * @returns {boolean}
   */
  isLocked(lockKey) {
    return this.executionLocks.has(lockKey);
  }

  /**
   * Removes expired cooldown entries to prevent unbounded memory growth.
   */
  cleanup() {
    const now = Date.now();
    for (const [key, expiresAt] of this.cooldowns.entries()) {
      if (now >= expiresAt) {
        this.cooldowns.delete(key);
      }
    }
  }
}

const cooldownManager = new CooldownManager();

module.exports = {
  CooldownManager,
  cooldownManager,
  sleep,
  getRetryDelayMs,
  isRetryableDiscordError,
  executeWithRateLimitRetry,
};
