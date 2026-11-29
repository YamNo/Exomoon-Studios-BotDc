const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config/config');

/**
 * Formats an ISO timestamp or Date into WIB (Asia/Jakarta) readable string.
 * @param {string | Date | number | null | undefined} input
 * @returns {string}
 */
function formatJakartaTime(input) {
  if (!input) return 'Never';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return 'Unknown';

  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone: config.branding.timezone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);

  return `${formatted.replace('.', ':')} WIB`;
}

/**
 * Builds a Discord dynamic timestamp (<t:unix:F>) alongside WIB text.
 * @param {string | Date | number | null | undefined} input
 * @returns {string}
 */
function formatDiscordTimestamp(input) {
  const date = input instanceof Date ? input : input ? new Date(input) : new Date();
  if (Number.isNaN(date.getTime())) return formatJakartaTime(input);
  const unix = Math.floor(date.getTime() / 1000);
  return `<t:${unix}:F> (${formatJakartaTime(date)})`;
}

/**
 * Validates and normalizes an http/https URL string.
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
function parseHttpUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Parses a button link specification: either "Label | https://url" or "https://url".
 * @param {string | null | undefined} rawInput
 * @returns {{ valid: boolean, label?: string | null, url?: string | null, reason?: string }}
 */
function parseButtonLinkInput(rawInput) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!trimmed) {
    return { valid: true, label: null, url: null };
  }

  let label = 'Buka Link';
  let rawUrl = trimmed;

  if (trimmed.includes('|')) {
    const parts = trimmed.split('|');
    const candidateLabel = parts[0].trim();
    rawUrl = parts.slice(1).join('|').trim();
    if (candidateLabel) {
      label = candidateLabel.slice(0, 80);
    }
  }

  const normalizedUrl = parseHttpUrl(rawUrl);
  if (!normalizedUrl) {
    return {
      valid: false,
      reason:
        'URL Tombol Link tidak valid. Gunakan format `Label | https://contoh.com` atau `https://contoh.com`.',
    };
  }

  return { valid: true, label, url: normalizedUrl };
}

/**
 * Builds a mention string and safe allowedMentions config from ping settings.
 * @param {{ pingType?: 'none' | 'here' | 'everyone' | 'role', pingRoleId?: string | null }} opts
 */
function resolvePingConfiguration({ pingType = 'none', pingRoleId = null } = {}) {
  const mentions = [];
  const allowedMentions = { parse: [], users: [], roles: [] };

  if (pingType === 'here') {
    mentions.push('@here');
    allowedMentions.parse.push('everyone');
  } else if (pingType === 'everyone') {
    mentions.push('@everyone');
    allowedMentions.parse.push('everyone');
  }

  if (pingRoleId) {
    mentions.push(`<@&${pingRoleId}>`);
    allowedMentions.roles.push(pingRoleId);
  }

  return {
    pingText: mentions.length > 0 ? mentions.join(' ') : null,
    allowedMentions,
  };
}

/**
 * Parses a flexible ping string from modal input (here, everyone, role ID, or <@&ID>).
 * @param {string | null | undefined} rawPing
 * @param {{ pingType?: string, pingRoleId?: string | null }} [fallback]
 */
function parsePingInput(rawPing, fallback = {}) {
  const trimmed = typeof rawPing === 'string' ? rawPing.trim() : '';
  if (!trimmed) {
    return {
      pingType: fallback.pingType || 'none',
      pingRoleId: fallback.pingRoleId || null,
    };
  }

  let pingType = 'none';
  let pingRoleId = fallback.pingRoleId || null;

  const lower = trimmed.toLowerCase();
  if (lower.includes('@here') || /\bhere\b/.test(lower)) {
    pingType = 'here';
  } else if (lower.includes('@everyone') || /\beveryone\b/.test(lower)) {
    pingType = 'everyone';
  } else if (lower === 'none' || lower === 'tidak' || lower === '-') {
    pingType = 'none';
    pingRoleId = null;
  }

  const roleMentionMatch = trimmed.match(/<@&(\d{17,20})>/);
  const rawIdMatch = trimmed.match(/\b(\d{17,20})\b/);
  if (roleMentionMatch) {
    pingRoleId = roleMentionMatch[1];
  } else if (rawIdMatch) {
    pingRoleId = rawIdMatch[1];
  }

  if (pingType === 'none' && pingRoleId) {
    pingType = 'role';
  }

  return { pingType, pingRoleId };
}

/**
 * Builds a standardized Discord.js Components V2 ContainerBuilder card.
 * @param {{
 *   accentColor?: number,
 *   headerText: string,
 *   bodyBlocks?: string[],
 *   thumbnailUrl?: string | null,
 *   bannerUrl?: string | null,
 *   footerText?: string | null,
 *   actionRow?: import('discord.js').ActionRowBuilder | null
 * }} options
 * @returns {ContainerBuilder}
 */
function createComponentContainer({
  accentColor = config.branding.colors.darkBlue,
  headerText,
  bodyBlocks = [],
  thumbnailUrl = null,
  bannerUrl = null,
  footerText = config.branding.footerText,
  actionRow = null,
}) {
  const container = new ContainerBuilder().setAccentColor(accentColor);

  if (thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnailUrl))
    );
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText));
  }

  for (const block of bodyBlocks) {
    if (!block) continue;
    container.addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(block));
  }

  if (bannerUrl) {
    container.addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(false)
        .setSpacing(SeparatorSpacingSize.Small)
    );
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(bannerUrl)
      )
    );
  }

  if (actionRow) {
    container.addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    );
    container.addActionRowComponents(actionRow);
  }

  if (footerText) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${footerText}`)
    );
  }

  return container;
}

/**
 * Wraps a Components V2 ContainerBuilder into a Discord message/interaction payload.
 * @param {ContainerBuilder} container
 * @param {{ ephemeral?: boolean, pingText?: string | null, allowedMentions?: object }} [options]
 */
function toV2Payload(
  container,
  { ephemeral = false, pingText = null, allowedMentions = undefined } = {}
) {
  const components = pingText
    ? [new TextDisplayBuilder().setContent(pingText), container]
    : [container];

  const payload = {
    components,
    flags: ephemeral
      ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
      : MessageFlags.IsComponentsV2,
  };

  if (allowedMentions) {
    payload.allowedMentions = allowedMentions;
  }

  return payload;
}

/**
 * Builds a Components V2 Access Denied or Error payload.
 */
function buildErrorPayload({
  title = '### ❌ EXOMOON HELPS — ERROR',
  message,
  details = null,
  isAccessDenied = false,
  ephemeral = true,
}) {
  const heading = isAccessDenied
    ? '### 🛡️ EXOMOON HELPS — ACCESS DENIED'
    : title.startsWith('#')
      ? title
      : `### ${title}`;

  const bodyBlocks = [message];
  if (details) {
    bodyBlocks.push(`**Details:** ${details}`);
  }

  const container = createComponentContainer({
    accentColor: isAccessDenied
      ? config.branding.colors.warning
      : config.branding.colors.danger,
    headerText: heading,
    bodyBlocks,
  });

  return toV2Payload(container, { ephemeral });
}

/**
 * Builds the Voice Kick All confirmation Components V2 payload with buttons inside the container.
 */
function buildKickAllConfirmationPayload({
  totalInVoice,
  voiceChannelCount,
  targetCount,
  exemptedCount,
  botCount,
  moderatorId,
  reason,
  actionRow,
}) {
  const container = createComponentContainer({
    accentColor: config.branding.colors.warning,
    headerText:
      '### 🔨 EXOMOON HELPS — VOICE KICK ALL\nApakah kamu yakin ingin mengeluarkan seluruh member dari Voice Channel?',
    bodyBlocks: [
      [
        `**Total Member in Voice:** ${totalInVoice}`,
        `**Active Voice Channels:** ${voiceChannelCount}`,
        `**Target Members to Disconnect:** ${targetCount}`,
        `**Exempted Members:** ${exemptedCount} (including ${botCount} bot(s))`,
        `**Moderator:** <@${moderatorId}>`,
        `**Reason:** ${reason}`,
      ].join('\n'),
    ],
    actionRow,
  });

  return toV2Payload(container);
}

/**
 * Builds the Voice Kick All result/cancelled/timeout Components V2 payload.
 */
function buildKickAllResultPayload({
  totalTargets,
  succeeded,
  failed,
  exempted,
  moderatorId,
  reason,
  statusText,
  color = config.branding.colors.purple,
  failedDetails = [],
  actionRow = null,
}) {
  const bodyBlocks = [
    [
      `**Total Targets:** ${totalTargets}`,
      `**Successfully Disconnected:** ${succeeded}`,
      `**Failed:** ${failed}`,
      `**Exempted:** ${exempted}`,
      `**Moderator:** <@${moderatorId}>`,
      `**Reason:** ${reason}`,
      '',
      `**Status:** ${statusText}`,
    ].join('\n'),
  ];

  if (failedDetails.length > 0) {
    const preview = failedDetails
      .slice(0, 8)
      .map((item) => `• <@${item.userId}>: ${item.reason}`)
      .join('\n');
    const extra =
      failedDetails.length > 8
        ? `\n...and ${failedDetails.length - 8} more failure(s).`
        : '';
    bodyBlocks.push(`**Failed Disconnects**\n${preview}${extra}`);
  }

  const container = createComponentContainer({
    accentColor: color,
    headerText: '### 🔨 EXOMOON HELPS — VOICE KICK ALL',
    bodyBlocks,
    actionRow,
  });

  return toV2Payload(container);
}

/**
 * Builds the /clear result Components V2 payload.
 */
function buildClearResultPayload({
  channelId,
  deletedCount,
  skippedOldCount,
  targetUserId = null,
  moderatorId,
  reason,
}) {
  const lines = [
    `**Channel:** <#${channelId}>`,
    `**Deleted Messages:** ${deletedCount}`,
  ];

  if (targetUserId) {
    lines.push(`**Filtered User:** <@${targetUserId}>`);
  }
  if (skippedOldCount > 0) {
    lines.push(
      `**Skipped (>14 days old):** ${skippedOldCount} *(Discord bulkDelete limit)*`
    );
  }
  lines.push(`**Moderator:** <@${moderatorId}>`);
  if (reason) {
    lines.push(`**Reason:** ${reason}`);
  }

  const container = createComponentContainer({
    accentColor:
      deletedCount > 0
        ? config.branding.colors.purple
        : config.branding.colors.warning,
    headerText: '### 🧹 EXOMOON HELPS — CLEAR MESSAGES',
    bodyBlocks: [lines.join('\n')],
  });

  return toV2Payload(container);
}

/**
 * Builds the /say announcement Components V2 payload.
 */
function buildSayAnnouncementPayload({ title, message }) {
  const heading = title ? `### ${title}` : '### 📢 EXOMOON HELPS';
  const container = createComponentContainer({
    accentColor: config.branding.colors.purple,
    headerText: heading,
    bodyBlocks: [message],
  });

  return toV2Payload(container);
}

/**
 * Builds the ephemeral confirmation payload returned to the admin after /say.
 */
function buildSayConfirmationPayload({
  channelId,
  messageUrl = null,
  asEmbed,
  moderatorId,
}) {
  const lines = [
    `**Channel:** <#${channelId}>`,
    `**Format:** ${asEmbed ? 'Components V2 Card' : 'Plain Text'}`,
    `**Sent By:** <@${moderatorId}>`,
  ];

  if (messageUrl) {
    lines.push(`**Jump Link:** [View Message](${messageUrl})`);
  }

  const container = createComponentContainer({
    accentColor: config.branding.colors.darkBlue,
    headerText: '### 📢 EXOMOON HELPS — SAY MESSAGE SENT',
    bodyBlocks: [lines.join('\n')],
  });

  return toV2Payload(container);
}

/**
 * Builds the DM Components V2 payload received by a target user (does NOT reveal admin identity).
 */
function buildDmRecipientPayload({ guildName, guildIcon = null, message }) {
  const container = createComponentContainer({
    accentColor: config.branding.colors.purple,
    headerText: `### ✉️ Message from ${guildName}`,
    bodyBlocks: [message],
    thumbnailUrl: guildIcon,
  });

  return toV2Payload(container);
}

/**
 * Builds the ephemeral confirmation payload returned to the admin after /dm.
 */
function buildDmDeliveredPayload({ targetUserId, asEmbed, moderatorId, preview }) {
  const container = createComponentContainer({
    accentColor: config.branding.colors.purple,
    headerText: '### ✉️ EXOMOON HELPS — DIRECT MESSAGE DELIVERED',
    bodyBlocks: [
      [
        `**Recipient:** <@${targetUserId}>`,
        `**Format:** ${asEmbed ? 'Components V2 Card' : 'Plain Text'}`,
        `**Sent By:** <@${moderatorId}>`,
        `**Message Preview:** ${preview}`,
      ].join('\n'),
    ],
  });

  return toV2Payload(container);
}

/**
 * Builds the ephemeral admin summary Components V2 payload for /soundboard.
 */
function buildSoundboardPayload(data) {
  const isPartialOrFailed =
    data.operationReport && data.operationReport.failed.length > 0;

  let color = data.soundboardEnabled
    ? config.branding.colors.purple
    : config.branding.colors.darkBlue;

  if (isPartialOrFailed) {
    color =
      data.operationReport.succeededCount > 0
        ? config.branding.colors.warning
        : config.branding.colors.danger;
  }

  const statusText = data.soundboardEnabled ? '🟢 ENABLED' : '🔴 DISABLED';

  const infoLines = [
    `**Status:** ${statusText}`,
    `**Server:** ${data.guildName}`,
    `**Managed Voice Channels:** ${data.managedChannelsCount}`,
    `**Access:** ${data.accessSummary}`,
    `**Last Updated:** ${formatJakartaTime(data.lastUpdatedAt)}`,
  ];

  const bodyBlocks = [infoLines.join('\n')];

  if (data.operationReport) {
    const { totalChannels, succeededCount, failed, statusLabel, announcement } =
      data.operationReport;

    const reportLines = [
      '**Channel Synchronization Report**',
      `**Execution Status:** ${statusLabel}`,
      `**Target Channels:** ${totalChannels}`,
      `**Succeeded:** ${succeededCount}`,
      `**Failed:** ${failed.length}`,
    ];

    if (announcement) {
      reportLines.push(
        announcement.sent
          ? `**Notification:** Sent to <#${announcement.channelId}>`
          : `**Notification:** ⚠️ Failed (${announcement.reason})`
      );
    }

    bodyBlocks.push(reportLines.join('\n'));

    if (failed.length > 0) {
      const preview = failed
        .slice(0, 8)
        .map((item) => `• **#${item.channelName}** (<#${item.channelId}>): ${item.reason}`)
        .join('\n');
      const extra =
        failed.length > 8 ? `\n...and ${failed.length - 8} more channel(s).` : '';
      bodyBlocks.push(`**Failed Channels**\n${preview}${extra}`);
    }
  }

  const container = createComponentContainer({
    accentColor: color,
    headerText: '### 🔊 EXOMOON HELPS — SOUNDBOARD CONTROL',
    bodyBlocks,
    thumbnailUrl: data.guildIcon || null,
  });

  return toV2Payload(container);
}

/**
 * Builds the public announcement Components V2 payload sent when Soundboard is toggled ON/OFF.
 * Intentionally hides Admin identity.
 */
function buildSoundboardAnnouncementPayload({
  guildName,
  guildIcon = null,
  enabled,
  reason = null,
  succeededCount,
  totalChannels,
  scopedChannelId = null,
  updatedAt,
}) {
  const scopeText = scopedChannelId
    ? `<#${scopedChannelId}>`
    : `Seluruh Voice Channel (${succeededCount}/${totalChannels} channel)`;

  const headerLines = enabled
    ? [
        '### 📢 EXOMOON HELPS — PENGUMUMAN SOUNDBOARD',
        '🔊 **SOUNDBOARD DIBUKA KEMBALI**',
        'Fitur **Soundboard** telah **diaktifkan kembali** untuk seluruh member yang memenuhi syarat.',
      ]
    : [
        '### 📢 EXOMOON HELPS — PENGUMUMAN SOUNDBOARD',
        '🔇 **SOUNDBOARD DITUTUP SEMENTARA**',
        'Fitur **Soundboard** saat ini **ditutup sementara** untuk member biasa hingga diaktifkan kembali.',
      ];

  const detailLines = [
    `**Status:** ${enabled ? '🟢 DIBUKA (ON)' : '🔴 DITUTUP SEMENTARA (OFF)'}`,
    `**Server:** ${guildName}`,
    `**Cakupan:** ${scopeText}`,
  ];

  if (reason) {
    detailLines.push(`**Keterangan:** ${reason}`);
  }
  detailLines.push(`**Waktu:** ${formatDiscordTimestamp(updatedAt)}`);

  const container = createComponentContainer({
    accentColor: enabled
      ? config.branding.colors.purple
      : config.branding.colors.warning,
    headerText: headerLines.join('\n'),
    bodyBlocks: [detailLines.join('\n')],
    thumbnailUrl: guildIcon,
  });

  return toV2Payload(container);
}

/**
 * Builds a rich Components V2 announcement card for /announce and scheduled /remind dispatches.
 * Intentionally hides Admin identity.
 */
function buildRichAnnouncementPayload({
  guildName,
  guildIcon = null,
  title,
  message,
  bannerUrl = null,
  buttonLabel = null,
  buttonUrl = null,
  pingType = 'none',
  pingRoleId = null,
  footerLabel = null,
  timestamp = new Date(),
}) {
  const { pingText, allowedMentions } = resolvePingConfiguration({
    pingType,
    pingRoleId,
  });

  let actionRow = null;
  if (buttonUrl) {
    actionRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel(buttonLabel || 'Buka Link')
        .setStyle(ButtonStyle.Link)
        .setURL(buttonUrl)
    );
  }

  const footer = footerLabel
    ? `${guildName} • ${footerLabel} • ${formatJakartaTime(timestamp)}`
    : `${guildName} • ${formatJakartaTime(timestamp)}`;

  const container = createComponentContainer({
    accentColor: config.branding.colors.purple,
    headerText: `### 📢 ${title}`,
    bodyBlocks: [message],
    thumbnailUrl: guildIcon,
    bannerUrl,
    actionRow,
    footerText: footer,
  });

  return toV2Payload(container, { pingText, allowedMentions });
}

/**
 * Builds the ephemeral confirmation card after sending an interactive /announce message.
 */
function buildAnnounceConfirmationPayload({
  channelId,
  messageUrl = null,
  pingLabel,
  hasBanner,
  hasButton,
}) {
  const lines = [
    `**Channel Tujuan:** <#${channelId}>`,
    `**Ping:** ${pingLabel}`,
    `**Banner Gambar:** ${hasBanner ? 'Ya' : 'Tidak'}`,
    `**Tombol Link:** ${hasButton ? 'Ya' : 'Tidak'}`,
  ];

  if (messageUrl) {
    lines.push(`**Jump Link:** [Lihat Pengumuman](${messageUrl})`);
  }

  const container = createComponentContainer({
    accentColor: config.branding.colors.purple,
    headerText: '### 📢 EXOMOON HELPS — PENGUMUMAN TERKIRIM',
    bodyBlocks: [lines.join('\n')],
  });

  return toV2Payload(container);
}

/**
 * Builds an ephemeral confirmation/action card for /remind schedules.
 */
function buildScheduleActionPayload({ heading, lines, color = config.branding.colors.purple }) {
  const container = createComponentContainer({
    accentColor: color,
    headerText: heading,
    bodyBlocks: [lines.join('\n')],
  });

  return toV2Payload(container);
}

/**
 * Builds an ephemeral list card for /remind list.
 */
function buildScheduleListPayload({ guildName, schedules }) {
  if (schedules.length === 0) {
    const container = createComponentContainer({
      accentColor: config.branding.colors.darkBlue,
      headerText: '### ⏰ EXOMOON HELPS — JADWAL PENGINGAT',
      bodyBlocks: ['Belum ada jadwal pengumuman/pengingat yang tersimpan di server ini.'],
    });
    return toV2Payload(container);
  }

  const blocks = schedules.slice(0, 10).map((item) => {
    const status = item.enabled
      ? '🟢 Aktif'
      : item.schedule_type === 'once' && item.run_count > 0
        ? '✅ Selesai'
        : '⏸️ Dijeda';
    const nextRun = item.next_run_at
      ? formatDiscordTimestamp(item.next_run_at)
      : 'Tidak ada jadwal berikutnya';
    const ping = resolvePingConfiguration({
      pingType: item.ping_type,
      pingRoleId: item.ping_role_id,
    }).pingText || 'Tidak ada';

    return [
      `**#${item.id} — ${item.title}** (${status})`,
      `• **Jadwal:** ${item.schedule_label}`,
      `• **Berikutnya:** ${nextRun}`,
      `• **Channel:** <#${item.channel_id}> | **Ping:** ${ping} | **Terkirim:** ${item.run_count}x`,
    ].join('\n');
  });

  if (schedules.length > 10) {
    blocks.push(`*Menampilkan 10 dari ${schedules.length} jadwal terbaru.*`);
  }

  const container = createComponentContainer({
    accentColor: config.branding.colors.darkBlue,
    headerText: `### ⏰ EXOMOON HELPS — JADWAL PENGINGAT (${guildName})`,
    bodyBlocks: blocks,
  });

  return toV2Payload(container);
}

module.exports = {
  formatJakartaTime,
  formatDiscordTimestamp,
  parseHttpUrl,
  parseButtonLinkInput,
  resolvePingConfiguration,
  parsePingInput,
  createComponentContainer,
  toV2Payload,
  buildErrorPayload,
  buildKickAllConfirmationPayload,
  buildKickAllResultPayload,
  buildClearResultPayload,
  buildSayAnnouncementPayload,
  buildSayConfirmationPayload,
  buildDmRecipientPayload,
  buildDmDeliveredPayload,
  buildSoundboardPayload,
  buildSoundboardAnnouncementPayload,
  buildRichAnnouncementPayload,
  buildAnnounceConfirmationPayload,
  buildScheduleActionPayload,
  buildScheduleListPayload,
};
