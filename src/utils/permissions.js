const { PermissionFlagsBits } = require('discord.js');
const { config } = require('../config/config');
const { isAdministrator, checkMemberPermissions } = require('./validators');

/**
 * Checks whether a guild member is authorized to act as a Modmail Admin
 * (holds configured ADMIN_ROLE_ID, Administrator permission, or is Server Owner).
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').GuildMember | null | undefined} member
 * @param {{ adminRoleId?: string | null }} [modmailConfig]
 * @returns {boolean}
 */
function isModmailAdmin(guild, member, modmailConfig = config.modmail) {
  if (!guild || !member) return false;
  if (isAdministrator(guild, member)) return true;

  const adminRoleId = modmailConfig?.adminRoleId;
  if (adminRoleId && member.roles?.cache?.has(adminRoleId)) {
    return true;
  }

  return false;
}

/**
 * Builds private permission overwrites for a newly created Modmail ticket channel.
 * Denies @everyone, allows the bot, and allows the configured Admin Role (when present in guild).
 * @param {{
 *   guild: import('discord.js').Guild,
 *   botId: string,
 *   adminRoleId?: string | null
 * }} params
 */
function buildModmailChannelOverwrites({ guild, botId, adminRoleId = null }) {
  const overwrites = [
    {
      id: guild.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    {
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
      ],
    },
  ];

  if (adminRoleId && guild.roles?.cache?.has(adminRoleId)) {
    overwrites.push({
      id: adminRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    });
  }

  return overwrites;
}

/**
 * Checks whether the bot has required permissions to manage Modmail channels in a category/guild.
 * @param {import('discord.js').GuildMember | null} botMember
 * @param {import('discord.js').GuildBasedChannel | null} [targetChannel]
 * @returns {{ allowed: boolean, missing: string[] }}
 */
function checkBotModmailPermissions(botMember, targetChannel = null) {
  const required = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.ReadMessageHistory,
  ];
  return checkMemberPermissions(botMember, required, targetChannel);
}

/**
 * Checks whether the bot can send log embeds & transcript attachments to the log channel.
 * @param {import('discord.js').GuildMember | null} botMember
 * @param {import('discord.js').GuildBasedChannel | null} logChannel
 * @returns {{ allowed: boolean, missing: string[] }}
 */
function checkBotLogChannelPermissions(botMember, logChannel) {
  return checkMemberPermissions(
    botMember,
    [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
      PermissionFlagsBits.AttachFiles,
    ],
    logChannel
  );
}

module.exports = {
  isModmailAdmin,
  buildModmailChannelOverwrites,
  checkBotModmailPermissions,
  checkBotLogChannelPermissions,
};
