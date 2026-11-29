const { isAdministrator } = require('../utils/validators');

class PermissionService {
  /**
   * Checks whether a member holds Administrator or Server Owner authority.
   * @param {import('discord.js').Guild} guild
   * @param {import('discord.js').GuildMember} member
   * @param {string} [commandLabel]
   * @returns {{ allowed: boolean, reason?: string }}
   */
  canExecuteAdminCommand(guild, member, commandLabel = 'this command') {
    if (isAdministrator(guild, member)) {
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: `Access Denied: Only Server Administrators can execute ${commandLabel}.`,
    };
  }

  /**
   * Checks whether a member is allowed to run /voicekick all.
   * @param {import('discord.js').Guild} guild
   * @param {import('discord.js').GuildMember} member
   * @returns {{ allowed: boolean, reason?: string }}
   */
  canExecuteVoiceKickAll(guild, member) {
    return this.canExecuteAdminCommand(guild, member, '`/voicekick all`');
  }
}

const permissionService = new PermissionService();

module.exports = {
  PermissionService,
  permissionService,
};
