const { ChannelType, PermissionFlagsBits } = require('discord.js');

const VOICE_CHANNEL_TYPES = new Set([
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
]);

/**
 * Checks whether a guild member is the server owner.
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').GuildMember} member
 * @returns {boolean}
 */
function isGuildOwner(guild, member) {
  return Boolean(guild && member && guild.ownerId === member.id);
}

/**
 * Checks whether a guild member has Administrator permission or is the server owner.
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').GuildMember} member
 * @returns {boolean}
 */
function isAdministrator(guild, member) {
  if (!guild || !member) return false;
  if (isGuildOwner(guild, member)) return true;
  return member.permissions.has(PermissionFlagsBits.Administrator);
}

/**
 * Checks whether a channel is a voice-based guild channel (Voice or Stage).
 * @param {import('discord.js').GuildBasedChannel | null | undefined} channel
 * @returns {boolean}
 */
function isVoiceChannel(channel) {
  return Boolean(channel && VOICE_CHANNEL_TYPES.has(channel.type));
}

/**
 * Checks whether a channel is a standard GuildVoice channel (supports Soundboard).
 * @param {import('discord.js').GuildBasedChannel | null | undefined} channel
 * @returns {boolean}
 */
function isSoundboardVoiceChannel(channel) {
  return Boolean(channel && channel.type === ChannelType.GuildVoice);
}

/**
 * Validates role hierarchy between moderator and target member.
 * Server Owner bypasses role hierarchy checks against non-owners.
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').GuildMember} moderator
 * @param {import('discord.js').GuildMember} target
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateModeratorHierarchy(guild, moderator, target) {
  if (!guild || !moderator || !target) {
    return { valid: false, reason: 'Invalid guild or member context.' };
  }

  if (target.id === guild.ownerId) {
    return {
      valid: false,
      reason: 'Server Owner cannot be targeted.',
    };
  }

  if (moderator.id === target.id) {
    return {
      valid: false,
      reason: 'Moderator cannot target themselves.',
    };
  }

  if (isGuildOwner(guild, moderator)) {
    return { valid: true };
  }

  const modHighest = moderator.roles?.highest?.position ?? 0;
  const targetHighest = target.roles?.highest?.position ?? 0;

  if (modHighest <= targetHighest) {
    return {
      valid: false,
      reason: 'Target has an equal or higher role than you.',
    };
  }

  return { valid: true };
}

/**
 * Checks whether a target member is protected by Server Owner or Administrator status.
 * @param {{
 *   guild: import('discord.js').Guild,
 *   moderator: import('discord.js').GuildMember,
 *   target: import('discord.js').GuildMember,
 *   allowOwnerBypass?: boolean
 * }} params
 * @returns {{ protected: boolean, reason?: string }}
 */
function checkTargetProtection({ guild, moderator, target, allowOwnerBypass = false }) {
  if (target.id === guild.ownerId) {
    return {
      protected: true,
      reason: 'Target is the Server Owner.',
    };
  }

  const ownerBypass = allowOwnerBypass && isGuildOwner(guild, moderator);
  if (target.permissions.has(PermissionFlagsBits.Administrator) && !ownerBypass) {
    return {
      protected: true,
      reason: 'Target holds Administrator permission.',
    };
  }

  return { protected: false };
}

/**
 * Checks if a member has all required Discord permissions on a guild or specific channel.
 * @param {import('discord.js').GuildMember} member
 * @param {bigint[]} permissions
 * @param {import('discord.js').GuildBasedChannel | null} [channel]
 * @returns {{ allowed: boolean, missing: string[] }}
 */
function checkMemberPermissions(member, permissions, channel = null) {
  if (!member) {
    return { allowed: false, missing: permissions.map(permissionBitToName) };
  }

  const resolved = channel ? channel.permissionsFor(member) : member.permissions;
  if (!resolved) {
    return { allowed: false, missing: permissions.map(permissionBitToName) };
  }

  const missing = [];
  for (const perm of permissions) {
    if (!resolved.has(perm)) {
      missing.push(permissionBitToName(perm));
    }
  }

  return {
    allowed: missing.length === 0,
    missing,
  };
}

/**
 * Converts a PermissionFlagsBits flag into a human-readable label.
 * @param {bigint} bit
 * @returns {string}
 */
function permissionBitToName(bit) {
  for (const [name, value] of Object.entries(PermissionFlagsBits)) {
    if (value === bit) {
      return name;
    }
  }
  return String(bit);
}

/**
 * Sanitizes and truncates an audit log reason to Discord's 512-character limit.
 * @param {string | null | undefined} reason
 * @param {string} [fallback]
 * @returns {string}
 */
function sanitizeReason(reason, fallback = 'No reason provided') {
  const cleaned = typeof reason === 'string' ? reason.trim() : '';
  if (!cleaned) return fallback;
  return cleaned.length > 480 ? `${cleaned.slice(0, 477)}...` : cleaned;
}

module.exports = {
  VOICE_CHANNEL_TYPES,
  isGuildOwner,
  isAdministrator,
  isVoiceChannel,
  isSoundboardVoiceChannel,
  validateModeratorHierarchy,
  checkTargetProtection,
  checkMemberPermissions,
  permissionBitToName,
  sanitizeReason,
};
