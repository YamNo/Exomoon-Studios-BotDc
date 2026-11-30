const { AttachmentBuilder } = require('discord.js');
const { formatJakartaTime } = require('../utils/embeds');
const { formatDuration } = require('../utils/modmailEmbeds');

/**
 * Sanitizes a username for safe file naming.
 * @param {string} rawName
 * @returns {string}
 */
function sanitizeFileSlug(rawName) {
  const cleaned = String(rawName || 'member')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 32) || 'member';
}

/**
 * Generates plain-text transcript contents preserving exact chronological order.
 * @param {{
 *   ticket: object,
 *   messages: Array<{
 *     sender_type: string,
 *     sender_id: string,
 *     sender_tag: string,
 *     content: string,
 *     attachments?: Array<{ name: string, url: string }>,
 *     created_at: string
 *   }>,
 *   guildName?: string
 * }} params
 * @returns {string}
 */
function buildTranscriptText({ ticket, messages = [], guildName = 'Discord Server' }) {
  const closedAt = ticket.closed_at || new Date().toISOString();
  const duration = formatDuration(ticket.created_at, closedAt);

  const lines = [
    '====================================================================',
    '                    EXOMOON HELPS - MODMAIL TRANSCRIPT              ',
    '====================================================================',
    `Server          : ${guildName}`,
    `Ticket ID       : #${ticket.id}`,
    `Channel ID      : ${ticket.channel_id}`,
    `Member          : ${ticket.user_tag} (${ticket.user_id})`,
    `Closed By       : ${ticket.closed_by_tag || 'Unknown'} (${ticket.closed_by || '-'})`,
    `Status          : ${ticket.status}`,
    `Created At      : ${formatJakartaTime(ticket.created_at)} (${ticket.created_at})`,
    `Closed At       : ${formatJakartaTime(closedAt)} (${closedAt})`,
    `Duration        : ${duration}`,
    `Total Messages  : ${messages.length} (Counter: ${ticket.message_count})`,
    '====================================================================',
    '',
  ];

  if (messages.length === 0) {
    lines.push('[Tidak ada riwayat pesan yang tercatat pada tiket ini.]');
  } else {
    for (const msg of messages) {
      const roleLabel = msg.sender_type === 'ADMIN' ? 'ADMIN ' : 'MEMBER';
      const timeLabel = formatJakartaTime(msg.created_at);
      const header = `[${timeLabel}] [${roleLabel}] ${msg.sender_tag} (${msg.sender_id})`;
      const content = msg.content && msg.content.trim().length > 0
        ? msg.content
        : '(Tidak ada teks)';

      lines.push(header);
      for (const contentLine of content.split(/\r?\n/)) {
        lines.push(`  ${contentLine}`);
      }

      if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        for (const att of msg.attachments) {
          lines.push(`  [Lampiran: ${att.name || 'file'}] ${att.url}`);
        }
      }

      lines.push('');
    }
  }

  lines.push('====================================================================');
  lines.push('                           END OF TRANSCRIPT                        ');
  lines.push('====================================================================');

  return lines.join('\n');
}

/**
 * Builds a Discord.js AttachmentBuilder containing the Modmail TXT transcript.
 * @param {{
 *   ticket: object,
 *   messages: Array<object>,
 *   guildName?: string
 * }} params
 * @returns {{ attachment: AttachmentBuilder, fileName: string, text: string }}
 */
function buildTranscriptAttachment({ ticket, messages = [], guildName = 'Discord Server' }) {
  const text = buildTranscriptText({ ticket, messages, guildName });
  const slug = sanitizeFileSlug(ticket.user_tag || ticket.user_id);
  const fileName = `modmail-transcript-${ticket.id}-${slug}.txt`;
  const attachment = new AttachmentBuilder(Buffer.from(text, 'utf8'), {
    name: fileName,
  });

  return {
    attachment,
    fileName,
    text,
  };
}

module.exports = {
  sanitizeFileSlug,
  buildTranscriptText,
  buildTranscriptAttachment,
};
