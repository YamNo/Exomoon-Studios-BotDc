const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AttachmentBuilder,
  ChannelType,
  Collection,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} = require('discord.js');

const { config, parseOptionalSnowflake, parseEmbedColor } = require('../src/config/config');
const { DatabaseService } = require('../src/database/database');
const { ModmailSystem } = require('../src/systems/modmail');
const { MODMAIL_CLOSING_DM_TEXT } = require('../src/utils/modmailEmbeds');
const { buildModmailChannelName } = require('../src/systems/ticketManager');

/**
 * Creates a rich mock Guild + Channels + Roles + Users environment for Modmail tests.
 */
function createModmailTestEnv({
  categoryId = '1574210214654119980',
  adminRoleId = '1574210213970452507',
  logChannelId = '300000000000000010',
  embedColor = 0x5865f2,
} = {}) {
  const guildId = '1574210213970452500';
  const rolesCache = new Collection();

  const everyoneRole = {
    id: guildId,
    name: '@everyone',
    position: 0,
    permissions: new PermissionsBitField([PermissionFlagsBits.ViewChannel]),
  };
  const modRole = {
    id: adminRoleId,
    name: 'Modmail Admin',
    position: 20,
    permissions: new PermissionsBitField([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
    ]),
  };
  const memberRole = {
    id: '200000000000000020',
    name: 'Member',
    position: 5,
    permissions: new PermissionsBitField([]),
  };

  rolesCache.set(everyoneRole.id, everyoneRole);
  rolesCache.set(modRole.id, modRole);
  rolesCache.set(memberRole.id, memberRole);

  const channelsCache = new Collection();
  const membersCache = new Collection();
  const usersCache = new Collection();

  const botAllPerms = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.ReadMessageHistory,
  ]);

  const botUser = {
    id: '999999999999999999',
    username: 'ExomoonHelps',
    tag: 'ExomoonHelps',
    bot: true,
    displayAvatarURL: () => 'https://cdn.example.com/bot.png',
  };
  const botMember = {
    id: botUser.id,
    user: botUser,
    permissions: botAllPerms,
    roles: { cache: new Collection([[everyoneRole.id, everyoneRole]]) },
    permissionsIn: () => botAllPerms,
  };
  membersCache.set(botMember.id, botMember);

  const createdChannels = [];
  const logMessages = [];
  let channelSeq = 1;

  function makeTextChannel({ id, name, parentId = null, overwrites = [] }) {
    const sentMessages = [];
    const messageStore = new Map();
    let msgSeq = 1;

    const channel = {
      id,
      name,
      guildId,
      parentId,
      type: ChannelType.GuildText,
      overwrites,
      deleted: false,
      sentMessages,
      isTextBased: () => true,
      permissionsFor: (member) =>
        member.id === botMember.id ? botAllPerms : member.permissions,
      permissionOverwrites: {
        async edit(roleOrId, perms) {
          channel.editedOverwrites = channel.editedOverwrites || [];
          channel.editedOverwrites.push({ roleOrId, perms });
        },
      },
      messages: {
        async fetch(msgId) {
          return messageStore.get(msgId) || null;
        },
      },
      async send(payload) {
        if (channel.deleted) {
          const err = new Error('Unknown Channel');
          err.code = 10003;
          throw err;
        }
        const msgId = `ch-msg-${msgSeq++}`;
        const msgObj = {
          id: msgId,
          payload,
          async edit(updated) {
            msgObj.editedPayload = updated;
            return msgObj;
          },
        };
        sentMessages.push(payload);
        messageStore.set(msgId, msgObj);
        return msgObj;
      },
      async delete() {
        channel.deleted = true;
        channelsCache.delete(id);
      },
    };
    return channel;
  }

  const categoryChannel = {
    id: categoryId,
    name: 'MODMAIL',
    guildId,
    type: ChannelType.GuildCategory,
    isTextBased: () => false,
    permissionsFor: (member) =>
      member.id === botMember.id ? botAllPerms : member.permissions,
  };
  channelsCache.set(categoryChannel.id, categoryChannel);

  const logChannel = makeTextChannel({ id: logChannelId, name: 'modmail-logs' });
  logChannel.send = async (payload) => {
    logMessages.push(payload);
    return { id: `log-msg-${logMessages.length}` };
  };
  channelsCache.set(logChannel.id, logChannel);

  const guild = {
    id: guildId,
    name: 'Exomoon Studios',
    ownerId: '900000000000000001',
    iconURL: () => 'https://cdn.example.com/guild.png',
    roles: {
      cache: rolesCache,
      async fetch(id) {
        return rolesCache.get(id) || null;
      },
    },
    channels: {
      cache: channelsCache,
      async fetch(id) {
        return channelsCache.get(id) || null;
      },
      async create(opts) {
        const ch = makeTextChannel({
          id: `mod-ch-${channelSeq++}`,
          name: opts.name,
          parentId: opts.parent,
          overwrites: opts.permissionOverwrites,
        });
        ch.guild = guild;
        channelsCache.set(ch.id, ch);
        createdChannels.push(ch);
        return ch;
      },
    },
    members: {
      me: botMember,
      cache: membersCache,
      async fetch(id) {
        return membersCache.get(id) || null;
      },
      async fetchMe() {
        return botMember;
      },
    },
  };
  logChannel.guild = guild;

  const client = {
    user: botUser,
    guilds: {
      cache: new Collection([[guild.id, guild]]),
      async fetch(id) {
        return id === guild.id ? guild : null;
      },
    },
    users: {
      async fetch(id) {
        return usersCache.get(id) || null;
      },
    },
  };
  guild.client = client;

  function addTestUser({ id, username, displayName = username, roles = [everyoneRole, memberRole], bot = false }) {
    const dmSent = [];
    const user = {
      id,
      username,
      globalName: displayName,
      tag: username,
      bot,
      __failDm50007: false,
      dmSent,
      displayAvatarURL: () => `https://cdn.example.com/avatars/${id}.png`,
      async send(payload) {
        if (user.__failDm50007) {
          const err = new Error('Cannot send messages to this user');
          err.code = 50007;
          throw err;
        }
        dmSent.push(payload);
        return { id: `dm-${dmSent.length}` };
      },
    };
    usersCache.set(id, user);

    if (roles !== null) {
      const roleMap = new Collection();
      const perms = new PermissionsBitField();
      for (const r of roles) {
        roleMap.set(r.id, r);
        perms.add(r.permissions.bitfield);
      }
      const member = {
        id,
        displayName,
        user,
        roles: { cache: roleMap },
        permissions: perms,
      };
      membersCache.set(id, member);
      return { user, member };
    }

    return { user, member: null };
  }

  return {
    guild,
    client,
    roles: { everyoneRole, modRole, memberRole },
    categoryChannel,
    logChannel,
    logMessages,
    createdChannels,
    modmailConfig: {
      categoryId,
      adminRoleId,
      logChannelId,
      embedColor,
      maxAttachmentUploadBytes: 8 * 1024 * 1024,
    },
    discordConfig: { guildId },
    addTestUser,
  };
}

test('Config helpers parse placeholders (ISI_SENDIRI) and hex colors safely', () => {
  assert.equal(config.modmail.adminRoleId, '1574210213970452507');
  assert.equal(config.modmail.categoryId, '1574210214654119980');
  assert.equal(parseOptionalSnowflake('ISI_SENDIRI'), null);
  assert.equal(parseOptionalSnowflake('isi_sendiri'), null);
  assert.equal(parseOptionalSnowflake(''), null);
  assert.equal(parseOptionalSnowflake('1574210214654119980'), '1574210214654119980');
  assert.equal(parseEmbedColor('#5865F2'), 0x5865f2);
  assert.equal(parseEmbedColor('0x2ecc71'), 0x2ecc71);
  assert.equal(parseEmbedColor('invalid', 0x162447), 0x162447);
  assert.equal(buildModmailChannelName({ id: '123', username: 'Arfah.Dev!' }), 'modmail-arfah-dev');
  assert.equal(buildModmailChannelName({ id: '123', username: '🔥🔥🔥' }), 'modmail-123');
});

test('Modmail end-to-end flow: DM open, concurrent dedupe, 2-way chat, close confirmation, TXT transcript, and anti-double-close', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exomoon-modmail-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');

  const db = new DatabaseService(dbPath).init();
  const env = createModmailTestEnv();
  const modmail = new ModmailSystem({
    db,
    modmailConfig: env.modmailConfig,
    discordConfig: env.discordConfig,
  });

  const { user: memberUser } = env.addTestUser({
    id: '500000000000000001',
    username: 'budi_gamer',
    displayName: 'Budi Gamer',
  });
  const { user: adminUser, member: adminMember } = env.addTestUser({
    id: '500000000000000002',
    username: 'admin_exo',
    displayName: 'Admin Exo',
    roles: [env.roles.everyoneRole, env.roles.modRole],
  });
  const { user: nonAdminUser, member: nonAdminMember } = env.addTestUser({
    id: '500000000000000003',
    username: 'random_user',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
  });
  const { user: outsiderUser } = env.addTestUser({
    id: '500000000000000004',
    username: 'outsider',
    roles: null,
  });

  // 1. Outsider (not in guild) cannot open Modmail
  await modmail.handleMessageCreate({
    id: 'dm-outsider-1',
    author: outsiderUser,
    guildId: null,
    channel: { type: ChannelType.DM },
    content: 'Halo dari luar server',
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date('2026-11-30T07:00:00.000Z'),
  });
  assert.equal(env.createdChannels.length, 0);
  assert.equal(outsiderUser.dmSent.length, 1);
  assert.match(outsiderUser.dmSent[0].embeds[0].toJSON().title, /Ditolak/);

  // 2. Rapid concurrent DMs from the same member create ONLY ONE channel and forward both messages
  const dmReactions = [];
  const makeDmMsg = (id, content, ts) => ({
    id,
    author: memberUser,
    guildId: null,
    channel: { type: ChannelType.DM },
    content,
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date(ts),
    async react(emoji) {
      dmReactions.push({ id, emoji });
    },
  });

  await Promise.all([
    modmail.handleMessageCreate(makeDmMsg('dm-1', 'Halo min, butuh bantuan!', '2026-11-30T07:01:00.000Z')),
    modmail.handleMessageCreate(makeDmMsg('dm-2', 'Ini pesan lanjutan saya.', '2026-11-30T07:01:05.000Z')),
    // Duplicate message ID should be ignored completely
    modmail.handleMessageCreate(makeDmMsg('dm-1', 'Halo min, butuh bantuan!', '2026-11-30T07:01:00.000Z')),
  ]);

  assert.equal(env.createdChannels.length, 1);
  const ticketChannel = env.createdChannels[0];
  assert.equal(ticketChannel.name, 'modmail-budi_gamer');
  assert.equal(ticketChannel.parentId, env.modmailConfig.categoryId);

  // Verify permission overwrites: @everyone denied ViewChannel, Admin Role allowed
  const everyoneOw = ticketChannel.overwrites.find((o) => o.id === env.guild.id);
  const adminOw = ticketChannel.overwrites.find((o) => o.id === env.modmailConfig.adminRoleId);
  assert.ok(everyoneOw.deny.includes(PermissionFlagsBits.ViewChannel));
  assert.ok(adminOw.allow.includes(PermissionFlagsBits.ViewChannel));

  // Opener message + 2 forwarded member messages
  assert.equal(ticketChannel.sentMessages.length, 3);
  const openerMsg = ticketChannel.sentMessages[0];
  assert.match(openerMsg.content, new RegExp(`<@&${env.modmailConfig.adminRoleId}>`));
  const openerEmbed = openerMsg.embeds[0].toJSON();
  assert.equal(openerEmbed.title, '📩 MODMAIL SYSTEM');
  assert.ok(openerEmbed.fields.some((f) => f.value.includes('OPEN')));
  assert.ok(openerEmbed.fields.some((f) => f.value.includes(memberUser.id)));
  assert.equal(openerMsg.components[0].toJSON().components[0].label, 'Tutup Tiket');

  // Welcome DM + exact reactions
  assert.equal(memberUser.dmSent.length, 1);
  assert.equal(dmReactions.length, 2);

  // 3. Non-admin cannot reply inside Modmail channel
  const nonAdminWarnings = [];
  await modmail.handleMessageCreate({
    id: 'ch-msg-intruder',
    author: nonAdminUser,
    member: nonAdminMember,
    guildId: env.guild.id,
    guild: env.guild,
    channel: ticketChannel,
    content: 'Saya nyamar jadi admin',
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date('2026-11-30T07:02:00.000Z'),
    async reply(p) {
      nonAdminWarnings.push(p);
      return null;
    },
  });
  assert.equal(nonAdminWarnings.length, 1);
  assert.equal(memberUser.dmSent.length, 1); // No DM leaked!

  // 4. Admin replies inside Modmail channel -> forwarded to member DM
  const adminReactions = [];
  await modmail.handleMessageCreate({
    id: 'ch-msg-admin-1',
    author: adminUser,
    member: adminMember,
    guildId: env.guild.id,
    guild: env.guild,
    channel: ticketChannel,
    content: 'Halo Budi, ada yang bisa kami bantu?',
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date('2026-11-30T07:03:00.000Z'),
    async react(emoji) {
      adminReactions.push(emoji);
    },
  });
  assert.equal(memberUser.dmSent.length, 2);
  const adminReplyEmbed = memberUser.dmSent[1].embeds[0].toJSON();
  assert.match(adminReplyEmbed.author.name, /Admin Exo/);
  assert.equal(adminReplyEmbed.description, 'Halo Budi, ada yang bisa kami bantu?');
  assert.deepEqual(adminReactions, ['✅']);

  // 5. Handle DM blocked (50007) gracefully without crashing or recording undelivered message
  memberUser.__failDm50007 = true;
  await modmail.handleMessageCreate({
    id: 'ch-msg-admin-fail',
    author: adminUser,
    member: adminMember,
    guildId: env.guild.id,
    guild: env.guild,
    channel: ticketChannel,
    content: 'Pesan saat DM mati',
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date('2026-11-30T07:03:30.000Z'),
    async react() {},
  });
  const warnSent = ticketChannel.sentMessages[ticketChannel.sentMessages.length - 1];
  assert.match(warnSent.embeds[0].toJSON().title, /DM Tidak Dapat Dikirim/);
  memberUser.__failDm50007 = false;

  // 6. Close button: Non-admin rejected; Admin gets confirmation; Cancel keeps OPEN; Confirm closes & logs TXT
  const activeTicket = db.getOpenModmailTicketByUser(env.guild.id, memberUser.id);
  assert.equal(activeTicket.message_count, 3); // 2 member + 1 delivered admin

  let nonAdminBtnReply = null;
  await modmail.handleButtonInteraction({
    customId: `modmail:close:${activeTicket.id}`,
    guild: env.guild,
    guildId: env.guild.id,
    user: nonAdminUser,
    member: nonAdminMember,
    client: env.client,
    async reply(p) {
      nonAdminBtnReply = p;
    },
  });
  assert.equal((nonAdminBtnReply.flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral, true);
  assert.match(nonAdminBtnReply.embeds[0].toJSON().title, /Akses Ditolak/);

  let promptReply = null;
  await modmail.handleButtonInteraction({
    customId: `modmail:close:${activeTicket.id}`,
    guild: env.guild,
    guildId: env.guild.id,
    user: adminUser,
    member: adminMember,
    client: env.client,
    async reply(p) {
      promptReply = p;
    },
  });
  assert.equal((promptReply.flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral, true);
  assert.equal(promptReply.components[0].toJSON().components.length, 2);

  // Cancel close
  let cancelUpdate = null;
  await modmail.handleButtonInteraction({
    customId: `modmail:cancel_close:${activeTicket.id}`,
    guild: env.guild,
    guildId: env.guild.id,
    user: adminUser,
    member: adminMember,
    client: env.client,
    async update(p) {
      cancelUpdate = p;
    },
  });
  assert.match(cancelUpdate.embeds[0].toJSON().title, /Dibatalkan/);
  assert.equal(db.getModmailTicketById(activeTicket.id).status, 'OPEN');

  // Confirm close
  let confirmUpdate = null;
  await modmail.handleButtonInteraction({
    customId: `modmail:confirm_close:${activeTicket.id}`,
    guild: env.guild,
    guildId: env.guild.id,
    user: adminUser,
    member: adminMember,
    client: env.client,
    async update(p) {
      confirmUpdate = p;
    },
  });
  assert.match(confirmUpdate.embeds[0].toJSON().title, /Tiket Ditutup/);

  // Second close attempt must NOT close twice
  let doubleCloseUpdate = null;
  await modmail.handleButtonInteraction({
    customId: `modmail:confirm_close:${activeTicket.id}`,
    guild: env.guild,
    guildId: env.guild.id,
    user: adminUser,
    member: adminMember,
    client: env.client,
    async update(p) {
      doubleCloseUpdate = p;
    },
  });
  assert.match(doubleCloseUpdate.embeds[0].toJSON().title, /Sudah Ditutup/);

  // Verify exact closing DM text
  const closingDm = memberUser.dmSent[memberUser.dmSent.length - 1];
  assert.equal(closingDm.embeds[0].toJSON().description, MODMAIL_CLOSING_DM_TEXT);

  // Verify log embed & TXT AttachmentBuilder sent to log channel
  assert.equal(env.logMessages.length, 1);
  const logPayload = env.logMessages[0];
  const logEmbedJson = logPayload.embeds[0].toJSON();
  assert.match(logEmbedJson.title, new RegExp(`TIKET #${activeTicket.id}`));
  assert.ok(logEmbedJson.fields.some((f) => f.value.includes(memberUser.id)));
  assert.ok(logEmbedJson.fields.some((f) => f.value.includes(adminUser.id)));
  assert.ok(logEmbedJson.fields.some((f) => f.value.includes('CLOSED')));
  assert.equal(logPayload.files.length, 1);
  assert.ok(logPayload.files[0] instanceof AttachmentBuilder);
  assert.match(logPayload.files[0].name, /\.txt$/);

  const transcriptText = logPayload.files[0].attachment.toString('utf8');
  assert.match(transcriptText, /\[MEMBER\] budi_gamer/);
  assert.match(transcriptText, /Halo min, butuh bantuan!/);
  assert.match(transcriptText, /Ini pesan lanjutan saya\./);
  assert.match(transcriptText, /\[ADMIN \] admin_exo/);
  assert.match(transcriptText, /Halo Budi, ada yang bisa kami bantu\?/);
  assert.ok(
    transcriptText.indexOf('Halo min, butuh bantuan!') <
      transcriptText.indexOf('Ini pesan lanjutan saya.') &&
      transcriptText.indexOf('Ini pesan lanjutan saya.') <
        transcriptText.indexOf('Halo Budi, ada yang bisa kami bantu?')
  );

  // Admin message in CLOSED channel must be ignored (forwarding stopped)
  const dmCountBeforeClosedMsg = memberUser.dmSent.length;
  await modmail.handleMessageCreate({
    id: 'ch-msg-after-close',
    author: adminUser,
    member: adminMember,
    guildId: env.guild.id,
    guild: env.guild,
    channel: ticketChannel,
    content: 'Seharusnya tidak terkirim',
    attachments: new Collection(),
    stickers: new Collection(),
    client: env.client,
    createdAt: new Date('2026-11-30T07:05:00.000Z'),
  });
  assert.equal(memberUser.dmSent.length, dmCountBeforeClosedMsg);

  // Persistence check across DB restart
  db.close();
  const db2 = new DatabaseService(dbPath).init();
  const persisted = db2.getModmailTicketById(activeTicket.id);
  assert.equal(persisted.status, 'CLOSED');
  assert.equal(persisted.closed_by, adminUser.id);
  assert.equal(persisted.message_count, 3);
  assert.equal(db2.getModmailMessages(activeTicket.id).length, 3);

  // 7. Manual channel deletion recovery: open new ticket, delete channel, send DM -> new ticket opens cleanly
  const modmail2 = new ModmailSystem({
    db: db2,
    modmailConfig: env.modmailConfig,
    discordConfig: env.discordConfig,
  });
  await modmail2.handleMessageCreate(
    makeDmMsg('dm-reopen-1', 'Tiket baru min', '2026-11-30T08:00:00.000Z')
  );
  assert.equal(env.createdChannels.length, 2);
  const secondChannel = env.createdChannels[1];

  // Simulate manual channel delete
  await secondChannel.delete();
  await modmail2.handleChannelDelete(secondChannel);
  assert.equal(db2.getOpenModmailTicketByUser(env.guild.id, memberUser.id), null);

  await modmail2.handleMessageCreate(
    makeDmMsg('dm-reopen-2', 'Buka lagi setelah channel kehapus', '2026-11-30T08:02:00.000Z')
  );
  assert.equal(env.createdChannels.length, 3);
  assert.ok(db2.getOpenModmailTicketByUser(env.guild.id, memberUser.id));

  db2.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
