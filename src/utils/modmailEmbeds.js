const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const { config } = require('../config/config');
const { formatDiscordTimestamp, formatJakartaTime } = require('./embeds');

const MODMAIL_CLOSING_DM_TEXT =
  'Terima kasih telah menghubungi tim Admin. Tiket Modmail kamu telah ditutup. Jika membutuhkan bantuan kembali, silakan kirim DM ke bot.';

/**
 * Formats an elapsed duration between two timestamps in readable Indonesian.
 * @param {string | Date} startInput
 * @param {string | Date} endInput
 * @returns {string}
 */
function formatDuration(startInput, endInput) {
  const startMs = new Date(startInput).getTime();
  const endMs = new Date(endInput).getTime();

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    return '0 detik';
  }

  const totalSeconds = Math.floor((endMs - startMs) / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds} detik`;
  }

  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts = [];
  if (days > 0) parts.push(`${days} hari`);
  if (hours > 0) parts.push(`${hours} jam`);
  if (minutes > 0) parts.push(`${minutes} menit`);
  if (seconds > 0 && days === 0) parts.push(`${seconds} detik`);

  return parts.join(' ') || '0 detik';
}

/**
 * Safely resolves a Discord user's display avatar URL.
 * @param {import('discord.js').User | null | undefined} user
 * @returns {string | null}
 */
function getUserAvatarUrl(user) {
  if (!user || typeof user.displayAvatarURL !== 'function') return null;
  return user.displayAvatarURL({ extension: 'png', size: 256 });
}

/**
 * Safely resolves a guild icon URL.
 * @param {import('discord.js').Guild | null | undefined} guild
 * @returns {string | null}
 */
function getGuildIconUrl(guild) {
  if (!guild || typeof guild.iconURL !== 'function') return null;
  return guild.iconURL({ extension: 'png', size: 256 });
}

/**
 * Truncates text safely to fit Discord embed description limits.
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string}
 */
function clampText(text, maxLength = 3900) {
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

/**
 * Formats attachment list markdown lines for embeds.
 * @param {Array<{ name: string, url: string }>} attachments
 * @returns {string | null}
 */
function formatAttachmentsField(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  return attachments
    .slice(0, 10)
    .map((att, idx) => `${idx + 1}. [${att.name || `file-${idx + 1}`}](${att.url})`)
    .join('\n');
}

/**
 * Builds the [ 🔒 Tutup Tiket ] button ActionRow.
 * @param {number} ticketId
 * @param {{ disabled?: boolean }} [options]
 */
function buildCloseTicketButtonRow(ticketId, { disabled = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`modmail:close:${ticketId}`)
      .setLabel('Tutup Tiket')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled)
  );
}

/**
 * Builds the opening Modmail ticket message (Admin Role mention + Embed + Close Button).
 */
function buildTicketOpeningPayload({
  ticketId,
  user,
  displayName,
  guild,
  adminRoleId = null,
  hasValidAdminRole = false,
  createdAt,
  embedColor = config.modmail.embedColor,
}) {
  const avatarUrl = getUserAvatarUrl(user);
  const guildIcon = getGuildIconUrl(guild);
  const usernameLabel = user.username || user.tag || 'unknown';

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle('📩 MODMAIL SYSTEM')
    .setDescription(
      `Member **${displayName}** telah membuka percakapan Modmail baru.\n` +
        'Admin dapat langsung membalas pesan di channel ini untuk diteruskan ke DM member.'
    )
    .addFields(
      {
        name: '👤 Username Member',
        value: `${displayName} (\`@${usernameLabel}\`)\n<@${user.id}>`,
        inline: true,
      },
      {
        name: '🆔 User ID',
        value: `\`${user.id}\``,
        inline: true,
      },
      {
        name: '📌 Status',
        value: '🟢 **OPEN**',
        inline: true,
      },
      {
        name: '🎫 Nomor Tiket',
        value: `\`#${ticketId}\``,
        inline: true,
      },
      {
        name: '🕒 Waktu Dibuat',
        value: formatDiscordTimestamp(createdAt),
        inline: true,
      }
    )
    .setFooter({
      text: `${guild.name} • Modmail #${ticketId}`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp(new Date(createdAt));

  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
    embed.setAuthor({
      name: `${displayName} (@${usernameLabel})`,
      iconURL: avatarUrl,
    });
  }

  let content = `📬 Tiket Modmail baru dibuka oleh <@${user.id}>.`;
  let allowedMentions = { parse: [], users: [], roles: [] };

  if (adminRoleId && hasValidAdminRole) {
    content = `<@&${adminRoleId}> — Tiket Modmail baru dibuka oleh <@${user.id}>.`;
    allowedMentions = { parse: [], users: [], roles: [adminRoleId] };
  } else if (!adminRoleId) {
    content =
      `📬 Tiket Modmail baru dibuka oleh <@${user.id}>.\n` +
      '-# Info: `MODMAIL_ADMIN_ROLE_ID` belum diisi di `.env`, mention role dilewati.';
  }

  return {
    content,
    embeds: [embed],
    components: [buildCloseTicketButtonRow(ticketId)],
    allowedMentions,
  };
}

/**
 * Rebuilds the opening ticket message with Status CLOSED and disabled button.
 */
function buildTicketClosedOpenerUpdate({
  ticket,
  user,
  displayName,
  guild,
  embedColor = config.modmail.embedColor,
}) {
  const avatarUrl = getUserAvatarUrl(user);
  const guildIcon = getGuildIconUrl(guild);
  const usernameLabel = user?.username || ticket.user_tag || 'unknown';

  const embed = new EmbedBuilder()
    .setColor(config.branding.colors.danger)
    .setTitle('📩 MODMAIL SYSTEM')
    .setDescription(
      `Tiket Modmail milik **${displayName || usernameLabel}** telah ditutup.`
    )
    .addFields(
      {
        name: '👤 Username Member',
        value: `${displayName || usernameLabel} (\`@${usernameLabel}\`)\n<@${ticket.user_id}>`,
        inline: true,
      },
      {
        name: '🆔 User ID',
        value: `\`${ticket.user_id}\``,
        inline: true,
      },
      {
        name: '📌 Status',
        value: '🔴 **CLOSED**',
        inline: true,
      },
      {
        name: '🎫 Nomor Tiket',
        value: `\`#${ticket.id}\``,
        inline: true,
      },
      {
        name: '🕒 Waktu Dibuat',
        value: formatDiscordTimestamp(ticket.created_at),
        inline: true,
      },
      {
        name: '🔒 Ditutup Oleh',
        value: ticket.closed_by ? `<@${ticket.closed_by}>` : 'System',
        inline: true,
      }
    )
    .setFooter({
      text: `${guild.name} • Modmail #${ticket.id} • CLOSED`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp(new Date(ticket.closed_at || Date.now()));

  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
    embed.setAuthor({
      name: `${displayName || usernameLabel} (@${usernameLabel})`,
      iconURL: avatarUrl,
    });
  }

  // Keep reference color param documented cleanly even when closed uses danger tone
  void embedColor;

  return {
    embeds: [embed],
    components: [buildCloseTicketButtonRow(ticket.id, { disabled: true })],
  };
}

/**
 * Builds the welcome DM embed sent to the member when a new ticket opens.
 */
function buildMemberWelcomeEmbed({
  guild,
  ticketId,
  embedColor = config.modmail.embedColor,
}) {
  const guildIcon = getGuildIconUrl(guild);

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle('📩 MODMAIL SYSTEM')
    .setDescription(
      `Halo! Tiket Modmail kamu di **${guild.name}** telah dibuka (\`#${ticketId}\`).\n\n` +
        'Pesan kamu sudah diteruskan ke tim Admin. Kamu dapat mengirim pesan lanjutan di DM ini kapan saja dan balasan Admin akan masuk langsung ke sini.'
    )
    .addFields({
      name: '📌 Status Tiket',
      value: '🟢 **OPEN**',
      inline: true,
    })
    .setFooter({
      text: `${guild.name} • Modmail #${ticketId}`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp();

  if (guildIcon) {
    embed.setThumbnail(guildIcon);
  }

  return embed;
}

/**
 * Builds the forwarded member message embed inside the Modmail guild channel.
 */
function buildMemberToChannelEmbed({
  user,
  displayName,
  content,
  attachments = [],
  createdAt = new Date(),
  embedColor = config.modmail.embedColor,
}) {
  const avatarUrl = getUserAvatarUrl(user);
  const body = clampText(content) || '*(Mengirim lampiran)*';

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setAuthor({
      name: `${displayName} (@${user.username})`,
      iconURL: avatarUrl || undefined,
    })
    .setDescription(body)
    .setFooter({
      text: `Dari Member • ID: ${user.id}`,
    })
    .setTimestamp(new Date(createdAt));

  const firstImage = attachments.find((att) => att.isImage && att.url);
  if (firstImage) {
    embed.setImage(firstImage.url);
  }

  const attachList = formatAttachmentsField(attachments);
  if (attachList) {
    embed.addFields({ name: '📎 Lampiran', value: attachList });
  }

  return embed;
}

/**
 * Builds the forwarded admin reply embed sent to the member's DM.
 */
function buildAdminToMemberEmbed({
  adminUser,
  adminDisplayName,
  guild,
  content,
  attachments = [],
  createdAt = new Date(),
  embedColor = config.modmail.embedColor,
}) {
  const adminAvatar = getUserAvatarUrl(adminUser);
  const guildIcon = getGuildIconUrl(guild);
  const body = clampText(content) || '*(Mengirim lampiran)*';

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setAuthor({
      name: `Admin • ${adminDisplayName} (@${adminUser.username})`,
      iconURL: adminAvatar || undefined,
    })
    .setDescription(body)
    .setFooter({
      text: `${guild.name} • Tim Admin`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp(new Date(createdAt));

  const firstImage = attachments.find((att) => att.isImage && att.url);
  if (firstImage) {
    embed.setImage(firstImage.url);
  }

  const attachList = formatAttachmentsField(attachments);
  if (attachList) {
    embed.addFields({ name: '📎 Lampiran', value: attachList });
  }

  return embed;
}

/**
 * Builds the ephemeral confirmation prompt before closing a Modmail ticket.
 */
function buildCloseConfirmationPayload({
  ticketId,
  userTag,
  messageCount,
}) {
  const embed = new EmbedBuilder()
    .setColor(config.branding.colors.warning)
    .setTitle('⚠️ Konfirmasi Tutup Tiket')
    .setDescription(
      `Apakah kamu yakin ingin menutup tiket Modmail **#${ticketId}** milik **${userTag}**?\n\n` +
        '• Komunikasi dua arah akan dihentikan.\n' +
        '• Member akan menerima DM notifikasi penutupan.\n' +
        '• Log & transcript `.txt` akan dikirim ke channel log.'
    )
    .addFields({
      name: '💬 Total Pesan Tercatat',
      value: `${messageCount} pesan`,
      inline: true,
    })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`modmail:confirm_close:${ticketId}`)
      .setLabel('Konfirmasi Tutup')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`modmail:cancel_close:${ticketId}`)
      .setLabel('Batal')
      .setEmoji('❌')
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * Builds the DM embed sent to the member when their Modmail ticket is closed.
 */
function buildMemberClosedDmEmbed({
  guild,
  ticketId,
}) {
  const guildIcon = getGuildIconUrl(guild);

  const embed = new EmbedBuilder()
    .setColor(config.branding.colors.danger)
    .setTitle('🔒 Tiket Modmail Ditutup')
    .setDescription(MODMAIL_CLOSING_DM_TEXT)
    .addFields(
      {
        name: '🎫 Nomor Tiket',
        value: `\`#${ticketId}\``,
        inline: true,
      },
      {
        name: '📌 Status',
        value: '🔴 **CLOSED**',
        inline: true,
      }
    )
    .setFooter({
      text: `${guild.name} • Modmail #${ticketId}`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp();

  if (guildIcon) {
    embed.setThumbnail(guildIcon);
  }

  return embed;
}

/**
 * Builds the closing summary posted inside the Modmail channel with optional delete-channel button.
 */
function buildChannelClosedSummaryPayload({
  ticket,
  durationText,
  dmDelivered,
  logStatusText,
}) {
  const embed = new EmbedBuilder()
    .setColor(config.branding.colors.danger)
    .setTitle('🔒 TIKET MODMAIL DITUTUP')
    .setDescription(
      `Tiket **#${ticket.id}** telah ditutup oleh <@${ticket.closed_by}>.\n` +
        'Sistem penerusan pesan dua arah untuk tiket ini telah dihentikan.'
    )
    .addFields(
      {
        name: '📌 Status',
        value: '🔴 **CLOSED**',
        inline: true,
      },
      {
        name: '⏱️ Durasi',
        value: durationText,
        inline: true,
      },
      {
        name: '💬 Jumlah Pesan',
        value: `${ticket.message_count} pesan`,
        inline: true,
      },
      {
        name: '✉️ DM Penutupan Member',
        value: dmDelivered
          ? '✅ Terkirim ke DM member'
          : '⚠️ Gagal dikirim (DM member nonaktif / memblokir bot)',
        inline: false,
      },
      {
        name: '🗂️ Log & Transcript',
        value: logStatusText,
        inline: false,
      }
    )
    .setTimestamp(new Date(ticket.closed_at || Date.now()));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`modmail:delete_channel:${ticket.id}`)
      .setLabel('Hapus Channel')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * Builds the Modmail ticket log embed sent to LOG_CHANNEL_ID alongside the TXT transcript.
 */
function buildModmailLogEmbed({
  ticket,
  memberTag,
  memberAvatarUrl,
  adminTag,
  guild,
  durationText,
  dmDelivered,
  embedColor = config.modmail.embedColor,
}) {
  const guildIcon = getGuildIconUrl(guild);

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle(`🗂️ MODMAIL LOG — TIKET #${ticket.id}`)
    .setDescription(
      `Ringkasan tiket Modmail milik <@${ticket.user_id}>. Transcript lengkap percakapan terlampir pada file \`.txt\`.`
    )
    .addFields(
      {
        name: '👤 Nama Member',
        value: `${memberTag}\n<@${ticket.user_id}>`,
        inline: true,
      },
      {
        name: '🆔 User ID Member',
        value: `\`${ticket.user_id}\``,
        inline: true,
      },
      {
        name: '📌 Status Tiket',
        value: '🔴 **CLOSED**',
        inline: true,
      },
      {
        name: '🛡️ Admin Penutup',
        value: `${adminTag}\n<@${ticket.closed_by}>`,
        inline: true,
      },
      {
        name: '🆔 ID Admin',
        value: `\`${ticket.closed_by}\``,
        inline: true,
      },
      {
        name: '💬 Jumlah Pesan',
        value: `${ticket.message_count} pesan`,
        inline: true,
      },
      {
        name: '📅 Tanggal Dibuat',
        value: formatDiscordTimestamp(ticket.created_at),
        inline: true,
      },
      {
        name: '📅 Tanggal Ditutup',
        value: formatDiscordTimestamp(ticket.closed_at),
        inline: true,
      },
      {
        name: '⏱️ Durasi Tiket',
        value: durationText,
        inline: true,
      },
      {
        name: '✉️ Notifikasi DM Penutupan',
        value: dmDelivered ? 'Terkirim' : 'Gagal (DM nonaktif)',
        inline: true,
      }
    )
    .setFooter({
      text: `${guild.name} • Modmail Log • ${formatJakartaTime(ticket.closed_at)}`,
      iconURL: guildIcon || undefined,
    })
    .setTimestamp(new Date(ticket.closed_at || Date.now()));

  if (memberAvatarUrl) {
    embed.setThumbnail(memberAvatarUrl);
  }

  return embed;
}

/**
 * Builds a clean alert embed for DM delivery failures or system notices.
 */
function buildModmailNoticeEmbed({
  title,
  description,
  color = config.branding.colors.warning,
}) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp();
}

module.exports = {
  MODMAIL_CLOSING_DM_TEXT,
  formatDuration,
  getUserAvatarUrl,
  getGuildIconUrl,
  buildCloseTicketButtonRow,
  buildTicketOpeningPayload,
  buildTicketClosedOpenerUpdate,
  buildMemberWelcomeEmbed,
  buildMemberToChannelEmbed,
  buildAdminToMemberEmbed,
  buildCloseConfirmationPayload,
  buildMemberClosedDmEmbed,
  buildChannelClosedSummaryPayload,
  buildModmailLogEmbed,
  buildModmailNoticeEmbed,
};
