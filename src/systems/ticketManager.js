const { database } = require('../database/database');

/**
 * Formats a Discord username into a valid "modmail-nama-member" text channel name.
 * @param {{ id: string, username?: string | null, tag?: string | null }} user
 * @returns {string}
 */
function buildModmailChannelName(user) {
  const rawName = user?.username || user?.tag || user?.id || 'member';
  const cleaned = String(rawName)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  const suffix = cleaned || String(user?.id || 'member');
  return `modmail-${suffix}`.slice(0, 90);
}

class TicketManager {
  /**
   * @param {{ db?: import('../database/database').DatabaseService }} [deps]
   */
  constructor(deps = {}) {
    this.db = deps.db || database;
  }

  /**
   * Finds an active OPEN ticket for a member inside a guild.
   * @param {string} guildId
   * @param {string} userId
   */
  getOpenTicketByUser(guildId, userId) {
    return this.db.getOpenModmailTicketByUser(guildId, userId);
  }

  /**
   * Finds an active OPEN ticket associated with a Discord text channel.
   * @param {string} channelId
   */
  getOpenTicketByChannel(channelId) {
    return this.db.getOpenModmailTicketByChannel(channelId);
  }

  /**
   * Fetches any ticket (OPEN or CLOSED) by its numeric ID.
   * @param {number} ticketId
   */
  getTicketById(ticketId) {
    return this.db.getModmailTicketById(ticketId);
  }

  /**
   * Persists a newly created Modmail ticket.
   */
  createTicket({
    guildId,
    userId,
    userTag,
    channelId,
    openerMessageId = null,
    createdAt = new Date().toISOString(),
  }) {
    return this.db.createModmailTicket({
      guildId,
      userId,
      userTag,
      channelId,
      openerMessageId,
      createdAt,
    });
  }

  /**
   * Stores the opening message ID on a ticket record.
   * @param {number} ticketId
   * @param {string} openerMessageId
   */
  setOpenerMessageId(ticketId, openerMessageId) {
    return this.db.setModmailOpenerMessageId(ticketId, openerMessageId);
  }

  /**
   * Records a forwarded DM or Admin message and updates message_count atomically.
   */
  recordMessage({
    ticketId,
    senderType,
    senderId,
    senderTag,
    content,
    attachments = null,
    discordMessageId = null,
    createdAt = new Date().toISOString(),
  }) {
    return this.db.recordModmailMessage({
      ticketId,
      senderType,
      senderId,
      senderTag,
      content,
      attachments,
      discordMessageId,
      createdAt,
    });
  }

  /**
   * Returns all messages for a ticket in chronological order.
   * @param {number} ticketId
   */
  getMessages(ticketId) {
    return this.db.getModmailMessages(ticketId);
  }

  /**
   * Atomically closes an OPEN ticket. Returns { closed: false } if already closed.
   */
  closeTicket({
    ticketId,
    closedBy,
    closedByTag,
    closeReason = 'CLOSED_BY_ADMIN',
    closedAt = new Date().toISOString(),
  }) {
    return this.db.closeModmailTicket({
      ticketId,
      closedBy,
      closedByTag,
      closeReason,
      closedAt,
    });
  }

  /**
   * Marks an active ticket CLOSED when its Discord channel is deleted manually.
   * @param {string} channelId
   * @param {string} [closedByTag]
   */
  markChannelDeleted(channelId, closedByTag = 'System (Channel Deleted)') {
    const ticket = this.getOpenTicketByChannel(channelId);
    if (!ticket) {
      return { closed: false, ticket: null };
    }
    return this.closeTicket({
      ticketId: ticket.id,
      closedBy: 'SYSTEM',
      closedByTag,
      closeReason: 'CHANNEL_DELETED',
    });
  }
}

const ticketManager = new TicketManager();

module.exports = {
  TicketManager,
  ticketManager,
  buildModmailChannelName,
};
