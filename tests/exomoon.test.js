const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  Collection,
  PermissionsBitField,
  PermissionFlagsBits,
  ChannelType,
  Events,
  MessageFlags,
} = require('discord.js');
const { RateLimitError } = require('@discordjs/rest');

const { config } = require('../src/config/config');
const { DatabaseService, database } = require('../src/database/database');
const { PermissionService } = require('../src/services/permissionService');
const { VoiceService } = require('../src/services/voiceService');
const { SoundboardService } = require('../src/services/soundboardService');
const { AdminMessageService, FOURTEEN_DAYS_MS } = require('../src/services/adminMessageService');
const { SchedulerService } = require('../src/services/schedulerService');
const { parseScheduleInput, computeNextCronRun } = require('../src/utils/scheduler');
const { CooldownManager, executeWithRateLimitRetry } = require('../src/utils/cooldown');
const { loadCommands } = require('../src/handlers/commandHandler');
const { loadEvents } = require('../src/handlers/eventHandler');
const voicekickCommand = require('../src/commands/moderation/voicekick');
const soundboardCommand = require('../src/commands/soundboard/soundboard');
const clearCommand = require('../src/commands/moderation/clear');
const dmCommand = require('../src/commands/moderation/dm');
const sayCommand = require('../src/commands/utility/say');
const announceCommand = require('../src/commands/utility/announce');
const remindCommand = require('../src/commands/utility/remind');

/**
 * Extracts concatenated text from a Components V2 payload and verifies V2 flags.
 */
function extractV2Text(payload) {
  assert.equal(payload.embeds, undefined, 'Legacy embeds must not be present with Components V2');
  assert.equal(
    (payload.flags & MessageFlags.IsComponentsV2) === MessageFlags.IsComponentsV2,
    true,
    'MessageFlags.IsComponentsV2 must be set'
  );
  const texts = [];
  let hasContainer = false;
  for (const topComp of payload.components) {
    const json = topComp.toJSON();
    if (json.type === 10) {
      texts.push(json.content);
    } else if (json.type === 17) {
      hasContainer = true;
      for (const child of json.components) {
        if (child.type === 10) texts.push(child.content);
        if (child.type === 9) {
          for (const sc of child.components) {
            if (sc.type === 10) texts.push(sc.content);
          }
        }
      }
    }
  }
  assert.equal(hasContainer, true, 'ContainerBuilder (type 17) must be present');
  return texts.join('\n');
}

/**
 * Extracts the Container JSON inside a Components V2 payload.
 */
function extractV2Container(payload) {
  for (const comp of payload.components) {
    const json = comp.toJSON();
    if (json.type === 17) return json;
  }
  return null;
}

/**
 * Extracts the ActionRow JSON inside a Components V2 Container payload.
 */
function extractV2ActionRow(payload) {
  const json = extractV2Container(payload);
  return json ? json.components.find((c) => c.type === 1) || null : null;
}

/**
 * Helper to create a mock Guild + Voice Channels + Roles + Members for testing.
 */
function createMockGuild({
  guildId = '100000000000000001',
  guildName = 'Exomoon Community',
  ownerId = '900000000000000001',
  botPerms = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.MoveMembers,
  ],
} = {}) {
  const rolesCache = new Collection();
  const everyoneRole = {
    id: guildId,
    name: '@everyone',
    position: 0,
    managed: false,
    permissions: new PermissionsBitField([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.Connect,
      PermissionFlagsBits.Speak,
    ]),
  };
  const adminRole = {
    id: '200000000000000001',
    name: 'Admin',
    position: 50,
    managed: false,
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
  };
  const memberRole = {
    id: '200000000000000005',
    name: 'Member',
    position: 5,
    managed: false,
    permissions: new PermissionsBitField([]),
  };

  for (const r of [everyoneRole, adminRole, memberRole]) {
    rolesCache.set(r.id, r);
  }

  const channelsCache = new Collection();
  const membersCache = new Collection();
  const voiceStatesCache = new Collection();

  function makeVoiceChannel({
    id,
    name,
    type = ChannelType.GuildVoice,
    position = 0,
    botChannelPerms = botPerms,
  }) {
    return {
      id,
      name,
      type,
      position,
      rawPosition: position,
      guild: null,
      members: new Collection(),
      isVoiceBased() {
        return type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice;
      },
      permissionsFor(member) {
        if (member.id === botMember.id) {
          return new PermissionsBitField(botChannelPerms);
        }
        return member.permissions;
      },
    };
  }

  function makeMember({
    id,
    tag,
    roles = [everyoneRole, memberRole],
    bot = false,
    voiceChannel = null,
    extraPerms = [],
  }) {
    const roleMap = new Collection();
    let highest = everyoneRole;
    const permBitfield = new PermissionsBitField(extraPerms);

    for (const role of roles) {
      roleMap.set(role.id, role);
      permBitfield.add(role.permissions.bitfield);
      if (role.position > highest.position) {
        highest = role;
      }
    }

    const member = {
      id,
      user: { id, tag, bot },
      roles: {
        cache: roleMap,
        highest,
      },
      permissions: permBitfield,
      voice: {
        channelId: voiceChannel ? voiceChannel.id : null,
        channel: voiceChannel,
        async disconnect() {
          if (member.__failDisconnectWith) {
            throw member.__failDisconnectWith;
          }
          if (member.__rateLimitDisconnects > 0) {
            member.__rateLimitDisconnects -= 1;
            throw new RateLimitError({
              timeToReset: 20,
              limit: 5,
              method: 'PATCH',
              hash: 'voice',
              url: 'https://discord.com/api/v10/guilds/test/members/test',
              route: '/guilds/:id/members/:id',
              majorParameter: guildId,
              global: false,
              retryAfter: 20,
              sublimitTimeout: 0,
              scope: 'user',
            });
          }
          if (member.voice.channel) {
            member.voice.channel.members.delete(member.id);
          }
          member.voice.channel = null;
          member.voice.channelId = null;
          voiceStatesCache.delete(member.id);
          return member;
        },
      },
    };

    membersCache.set(id, member);
    if (voiceChannel) {
      voiceChannel.members.set(id, member);
      voiceStatesCache.set(id, {
        id,
        channelId: voiceChannel.id,
        channel: voiceChannel,
        member,
      });
    }

    return member;
  }

  const botMember = makeMember({
    id: '999999999999999999',
    tag: 'ExomoonHelps#0001',
    roles: [everyoneRole],
    bot: true,
    extraPerms: botPerms,
  });

  const guild = {
    id: guildId,
    name: guildName,
    ownerId,
    roles: {
      everyone: everyoneRole,
      cache: rolesCache,
    },
    channels: {
      cache: channelsCache,
      async fetch() {
        return channelsCache;
      },
    },
    members: {
      me: botMember,
      cache: membersCache,
      async fetch(id) {
        return membersCache.get(id) ?? null;
      },
      async fetchMe() {
        return botMember;
      },
    },
    voiceStates: {
      cache: voiceStatesCache,
    },
    client: {
      user: { id: botMember.id },
    },
  };

  for (const vs of voiceStatesCache.values()) {
    vs.guild = guild;
  }

  return {
    guild,
    botMember,
    roles: { everyoneRole, adminRole, memberRole },
    addVoiceChannel(opts) {
      const ch = makeVoiceChannel(opts);
      ch.guild = guild;
      channelsCache.set(ch.id, ch);
      return ch;
    },
    addMember(opts) {
      const m = makeMember(opts);
      if (voiceStatesCache.has(m.id)) {
        voiceStatesCache.get(m.id).guild = guild;
      }
      return m;
    },
  };
}

/**
 * Helper to create a mock ChatInputCommandInteraction.
 */
function createMockInteraction({
  guild,
  member,
  commandName = 'voicekick',
  subcommand = 'all',
  optionsMap = {},
  client = null,
}) {
  let replyPayload = null;
  let replied = false;

  const mockMessage = {
    _collectorHandlers: {},
    createMessageComponentCollector() {
      return {
        on(event, fn) {
          mockMessage._collectorHandlers[event] = fn;
        },
        stop(reason) {
          mockMessage._stoppedReason = reason;
          if (mockMessage._collectorHandlers.end) {
            mockMessage._collectorHandlers.end(new Collection(), reason);
          }
        },
      };
    },
  };

  return {
    guild,
    guildId: guild.id,
    member,
    user: member.user,
    commandName,
    client: client || { activeKickAllSessions: new Set() },
    get replied() {
      return replied;
    },
    get lastResponse() {
      return replyPayload;
    },
    mockMessage,
    options: {
      getSubcommand() {
        return subcommand;
      },
      getString(name) {
        return optionsMap[name] ?? null;
      },
    },
    async reply(payload) {
      replied = true;
      replyPayload = payload;
      return mockMessage;
    },
    async editReply(payload) {
      replyPayload = payload;
      return mockMessage;
    },
  };
}

test('SQLite database initializes voicekick_logs, isolates guilds, persists across restarts, and resists SQL injection', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exomoon-db-'));
  const dbPath = path.join(tempDir, 'exomoon.sqlite');

  try {
    const db1 = new DatabaseService(dbPath).init();
    assert.equal(fs.existsSync(dbPath), true);

    const tables = db1.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => r.name);
    assert.ok(tables.includes('voicekick_logs'));

    const evilReason = "'; DROP TABLE voicekick_logs; --";
    db1.logVoiceAction({
      guildId: 'guild-A',
      moderatorId: 'admin-1',
      targetId: 'ALL',
      channelId: 'ALL',
      action: 'VOICE_KICK_ALL',
      reason: evilReason,
    });
    db1.close();

    const db2 = new DatabaseService(dbPath).init();
    const logsA = db2.getVoiceKickLogs('guild-A', 10);
    const logsB = db2.getVoiceKickLogs('guild-B', 10);

    assert.equal(logsA.length, 1);
    assert.equal(logsA[0].reason, evilReason);
    assert.equal(logsA[0].action, 'VOICE_KICK_ALL');
    assert.deepEqual(logsB, []);
    db2.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Voice Kick All strictly enforces Administrator role, skips bots/admins, and handles missing bot MoveMembers', async () => {
  const db = new DatabaseService(':memory:').init();
  const perms = new PermissionService(db);
  const voice = new VoiceService({ db, permissions: perms });
  const env = createMockGuild();

  const vc1 = env.addVoiceChannel({ id: 'vc-1', name: 'Voice 1' });
  const vc2 = env.addVoiceChannel({ id: 'vc-2', name: 'Voice 2' });

  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
    voiceChannel: vc1,
  });
  const regularUserWithMove = env.addMember({
    id: 'user-move',
    tag: 'MoveUser#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
    extraPerms: [PermissionFlagsBits.MoveMembers],
    voiceChannel: vc1,
  });
  const botInVoice = env.addMember({
    id: 'music-bot',
    tag: 'MusicBot#0000',
    roles: [env.roles.everyoneRole],
    bot: true,
    voiceChannel: vc1,
  });
  const target1 = env.addMember({
    id: 'u-1',
    tag: 'User1#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
    voiceChannel: vc2,
  });
  target1.__rateLimitDisconnects = 1;

  // Non-admin member denied even if holding MoveMembers
  const deniedSnap = await voice.collectKickAllSnapshot({
    guild: env.guild,
    moderator: regularUserWithMove,
  });
  assert.equal(deniedSnap.ok, false);
  assert.equal(deniedSnap.isAccessDenied, true);

  // Admin snapshot counts accurately
  const oldDelay = config.voiceKick.kickAllDelayMs;
  config.voiceKick.kickAllDelayMs = 10;
  try {
    const snapshot = await voice.collectKickAllSnapshot({
      guild: env.guild,
      moderator: admin,
    });
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.totalInVoice, 4);
    assert.equal(snapshot.targets.length, 2); // regularUserWithMove + target1
    assert.equal(snapshot.exempted.length, 2); // admin + bot
    assert.equal(snapshot.botCount, 1);

    const execResult = await voice.executeKickAll({
      guild: env.guild,
      moderator: admin,
      reason: 'Event ended',
    });

    assert.equal(execResult.ok, true);
    assert.equal(execResult.totalTargets, 2);
    assert.equal(execResult.succeededCount, 2);
    assert.equal(execResult.failedDetails.length, 0);
    assert.equal(execResult.exemptedCount, 2);
    assert.equal(botInVoice.voice.channelId, vc1.id);
    assert.equal(admin.voice.channelId, vc1.id);
    assert.equal(regularUserWithMove.voice.channelId, null);
    assert.equal(target1.voice.channelId, null);
  } finally {
    config.voiceKick.kickAllDelayMs = oldDelay;
  }

  // Bot lacking MoveMembers fails gracefully
  const envNoBotMove = createMockGuild({
    botPerms: [PermissionFlagsBits.ViewChannel],
  });
  const vcNoMove = envNoBotMove.addVoiceChannel({ id: 'vc-nm', name: 'NoMove' });
  const adminNoMove = envNoBotMove.addMember({
    id: 'admin-nm',
    tag: 'Admin#0002',
    roles: [envNoBotMove.roles.everyoneRole, envNoBotMove.roles.adminRole],
  });
  envNoBotMove.addMember({
    id: 'target-nm',
    tag: 'Target#0002',
    roles: [envNoBotMove.roles.everyoneRole, envNoBotMove.roles.memberRole],
    voiceChannel: vcNoMove,
  });
  const botMissing = await voice.collectKickAllSnapshot({
    guild: envNoBotMove.guild,
    moderator: adminNoMove,
  });
  assert.equal(botMissing.ok, false);
  assert.match(botMissing.reason, /Bot lacks required Discord permission.*MoveMembers/i);

  db.close();
});

test('Discord API Rate Limit retry helper recovers from 429 responses and locks prevent double execution', async () => {
  let attempts = 0;
  const result = await executeWithRateLimitRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('Too Many Requests');
        err.status = 429;
        err.rawError = { retry_after: 0.02 };
        throw err;
      }
      return 'ok';
    },
    { maxRetries: 3, baseDelayMs: 10, context: 'RateLimitTest' }
  );

  assert.equal(result, 'ok');
  assert.equal(attempts, 3);

  const cm = new CooldownManager();
  assert.equal(cm.acquireLock('kickall-lock'), true);
  assert.equal(cm.acquireLock('kickall-lock'), false);
  cm.releaseLock('kickall-lock');
  assert.equal(cm.acquireLock('kickall-lock'), true);
});

test('Command and event loaders register voicekick, clear, say, and dm and handle button confirmation flows safely', async () => {
  const fakeClient = {
    onceCalls: [],
    onCalls: [],
    once(name, fn) {
      this.onceCalls.push({ name, fn });
    },
    on(name, fn) {
      this.onCalls.push({ name, fn });
    },
  };

  const { commands, commandPayloads } = loadCommands(fakeClient);
  assert.deepEqual(
    [...commands.keys()].sort(),
    ['announce', 'clear', 'dm', 'remind', 'say', 'soundboard', 'voicekick']
  );
  assert.equal(commandPayloads.length, 7);
  const vkPayload = commandPayloads.find((p) => p.name === 'voicekick');
  assert.deepEqual(
    vkPayload.options.map((o) => o.name),
    ['all']
  );

  const eventCount = loadEvents(fakeClient);
  assert.equal(eventCount, 3);
  assert.equal(fakeClient.onceCalls[0].name, Events.ClientReady);
  assert.deepEqual(
    fakeClient.onCalls.map((c) => c.name).sort(),
    [Events.InteractionCreate, Events.VoiceStateUpdate].sort()
  );

  database.dbPath = ':memory:';
  database.close();
  database.init();

  const env = createMockGuild();
  const vc = env.addVoiceChannel({ id: 'vc-1', name: 'Lobby' });
  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
  });
  const intruder = env.addMember({
    id: 'intruder-1',
    tag: 'Intruder#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
  });
  const target = env.addMember({
    id: 'target-1',
    tag: 'Target#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
    voiceChannel: vc,
  });

  // Non-admin denied running /voicekick all directly
  const nonAdminIx = createMockInteraction({
    guild: env.guild,
    member: intruder,
  });
  await voicekickCommand.execute(nonAdminIx);
  assert.match(extractV2Text(nonAdminIx.lastResponse), /ACCESS DENIED/);
  assert.equal(
    (nonAdminIx.lastResponse.flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral,
    true
  );

  // Admin runs /voicekick all -> intruder cannot click button, admin cancels cleanly
  const cancelIx = createMockInteraction({
    guild: env.guild,
    member: admin,
  });
  await voicekickCommand.execute(cancelIx);
  assert.ok(extractV2ActionRow(cancelIx.lastResponse));

  let intruderReply = null;
  await cancelIx.mockMessage._collectorHandlers.collect({
    user: intruder.user,
    customId: 'voicekick_all:confirm:mock1',
    async reply(payload) {
      intruderReply = payload;
    },
  });
  assert.match(extractV2Text(intruderReply), /ACCESS DENIED/);

  let cancelUpdate = null;
  await cancelIx.mockMessage._collectorHandlers.collect({
    user: admin.user,
    customId: 'voicekick_all:cancel:mock1',
    async update(payload) {
      cancelUpdate = payload;
    },
  });
  assert.match(extractV2Text(cancelUpdate), /Cancelled/);
  assert.equal(extractV2ActionRow(cancelUpdate).components[0].disabled, true);
  assert.equal(target.voice.channelId, vc.id);

  // Admin runs /voicekick all again and confirms -> target disconnected & buttons disabled
  const confirmIx = createMockInteraction({
    guild: env.guild,
    member: admin,
    optionsMap: { reason: 'Server reset' },
  });
  await voicekickCommand.execute(confirmIx);

  let confirmUpdate = null;
  let confirmEdited = null;
  const oldDelay = config.voiceKick.kickAllDelayMs;
  config.voiceKick.kickAllDelayMs = 5;
  try {
    await confirmIx.mockMessage._collectorHandlers.collect({
      user: admin.user,
      customId: 'voicekick_all:confirm:mock2',
      async update(payload) {
        confirmUpdate = payload;
      },
      async editReply(payload) {
        confirmEdited = payload;
      },
    });
  } finally {
    config.voiceKick.kickAllDelayMs = oldDelay;
  }

  assert.equal(extractV2ActionRow(confirmUpdate).components[0].disabled, true);
  assert.match(extractV2Text(confirmEdited), /Successfully Disconnected:\*\* 1/);
  assert.equal(target.voice.channelId, null);

  database.close();
});

test('AdminMessageService and commands handle /clear, /say, and /dm with SQLite audit logs and permission checks', async () => {
  const db = new DatabaseService(':memory:').init();
  const perms = new PermissionService(db);
  const msgService = new AdminMessageService({ db, permissions: perms });
  const env = createMockGuild({
    botPerms: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ],
  });

  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
  });
  const regular = env.addMember({
    id: 'member-1',
    tag: 'Member#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
  });
  const botTarget = env.addMember({
    id: 'bot-2',
    tag: 'Bot2#0000',
    roles: [env.roles.everyoneRole],
    bot: true,
  });

  const dmSent = [];
  regular.user.send = async (payload) => {
    if (regular.__failDm50007) {
      const err = new Error('Cannot send messages to this user');
      err.code = 50007;
      throw err;
    }
    dmSent.push(payload);
    return { id: 'dm-msg-1' };
  };

  const now = Date.now();
  const mockMessages = new Collection([
    ['m1', { id: 'm1', author: { id: regular.id }, createdTimestamp: now - 1000 }],
    ['m2', { id: 'm2', author: { id: admin.id }, createdTimestamp: now - 2000 }],
    ['m3', { id: 'm3', author: { id: regular.id }, createdTimestamp: now - (FOURTEEN_DAYS_MS + 5000) }],
  ]);

  const channelSent = [];
  const bulkDeletedIds = [];

  const textChannel = {
    id: 'txt-1',
    name: 'general',
    guildId: env.guild.id,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor(member) {
      return member.id === env.botMember.id
        ? new PermissionsBitField([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
        : member.permissions;
    },
    messages: {
      async fetch() {
        return mockMessages;
      },
    },
    async bulkDelete(items) {
      const col = new Collection();
      for (const item of items) {
        bulkDeletedIds.push(item.id);
        col.set(item.id, item);
      }
      return col;
    },
    async send(payload) {
      channelSent.push(payload);
      return {
        id: 'sent-1',
        url: `https://discord.com/channels/${env.guild.id}/txt-1/sent-1`,
      };
    },
  };

  // 1. /clear: non-admin denied
  const clearDenied = await msgService.clearMessages({
    guild: env.guild,
    channel: textChannel,
    moderator: regular,
    amount: 10,
  });
  assert.equal(clearDenied.isAccessDenied, true);

  // 2. /clear filtered by regular user skips >14 day old message cleanly
  const clearRes = await msgService.clearMessages({
    guild: env.guild,
    channel: textChannel,
    moderator: admin,
    amount: 10,
    targetUserId: regular.id,
    reason: 'Spam cleanup',
  });
  assert.equal(clearRes.ok, true);
  assert.equal(clearRes.deletedCount, 1);
  assert.equal(clearRes.skippedOldCount, 1);
  assert.deepEqual(bulkDeletedIds, ['m1']);

  // 3. /say: plain text & embed
  const sayPlain = await msgService.sendSayMessage({
    guild: env.guild,
    targetChannel: textChannel,
    moderator: admin,
    message: 'Server maintenance in 5 minutes',
    asEmbed: false,
  });
  assert.equal(sayPlain.ok, true);
  assert.equal(channelSent[0].content, 'Server maintenance in 5 minutes');

  const sayEmbed = await msgService.sendSayMessage({
    guild: env.guild,
    targetChannel: textChannel,
    moderator: admin,
    message: 'Event started!',
    asEmbed: true,
    title: 'ANNOUNCEMENT',
  });
  assert.equal(sayEmbed.ok, true);
  assert.match(extractV2Text(channelSent[1]), /ANNOUNCEMENT/);
  assert.match(extractV2Text(channelSent[1]), /Event started!/);

  // 4. /dm: rejects bots, delivers V2 card DM, handles 50007 gracefully
  const dmBot = await msgService.sendDirectMessage({
    guild: env.guild,
    moderator: admin,
    targetUser: botTarget.user,
    message: 'hi',
  });
  assert.equal(dmBot.ok, false);

  const dmOk = await msgService.sendDirectMessage({
    guild: env.guild,
    moderator: admin,
    targetUser: regular.user,
    message: 'Please check rules',
    asEmbed: true,
  });
  assert.equal(dmOk.ok, true);
  assert.match(extractV2Text(dmSent[0]), /Exomoon Community/);

  regular.__failDm50007 = true;
  const dmClosed = await msgService.sendDirectMessage({
    guild: env.guild,
    moderator: admin,
    targetUser: regular.user,
    message: 'Second DM',
  });
  assert.equal(dmClosed.ok, false);
  assert.match(dmClosed.reason, /DMs disabled/);

  const logs = db.getModerationLogs(env.guild.id, 10);
  assert.equal(logs.length, 4); // CLEAR + 2 SAY + 1 DM_USER
  assert.deepEqual(
    logs.map((l) => l.action).sort(),
    ['CLEAR', 'DM_USER', 'SAY', 'SAY']
  );

  // Command wrapper smoke checks
  database.dbPath = ':memory:';
  database.close();
  database.init();

  const clearCmdIx = {
    guild: env.guild,
    channel: textChannel,
    member: admin,
    user: admin.user,
    deferred: false,
    replyData: null,
    options: {
      getInteger: () => 5,
      getUser: () => null,
      getString: () => 'Test',
    },
    async deferReply() {
      this.deferred = true;
    },
    async editReply(p) {
      this.replyData = p;
    },
  };
  await clearCommand.execute(clearCmdIx);
  assert.match(extractV2Text(clearCmdIx.replyData), /Deleted Messages:\*\* 2/);

  const sayCmdIx = {
    guild: env.guild,
    channel: textChannel,
    member: admin,
    user: admin.user,
    options: {
      getString: (k) => (k === 'message' ? 'Hello world' : null),
      getChannel: () => textChannel,
      getBoolean: () => false,
    },
    replyData: null,
    async deferReply() { },
    async editReply(p) {
      this.replyData = p;
    },
  };
  await sayCommand.execute(sayCmdIx);
  assert.match(extractV2Text(sayCmdIx.replyData), /SAY MESSAGE SENT/);

  regular.__failDm50007 = false;
  const dmCmdIx = {
    guild: env.guild,
    member: admin,
    user: admin.user,
    options: {
      getUser: () => regular.user,
      getString: () => 'Hello from admin',
      getBoolean: () => false,
    },
    replyData: null,
    async deferReply() { },
    async editReply(p) {
      this.replyData = p;
    },
  };
  await dmCommand.execute(dmCmdIx);
  assert.match(extractV2Text(dmCmdIx.replyData), /DIRECT MESSAGE DELIVERED/);

  database.close();
  db.close();
});

test('Soundboard ON/OFF posts announcements to channel 1574210214654119983, preserves other overwrites, and uses ephemeral Dismiss message replies', async () => {
  database.dbPath = ':memory:';
  database.close();
  database.init();

  const env = createMockGuild({
    botPerms: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ],
  });

  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
  });
  const regular = env.addMember({
    id: 'member-1',
    tag: 'Member#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
  });

  const createStatefulVc = (id, name, initialOverwrites = []) => {
    const ovCache = new Collection();
    for (const ov of initialOverwrites) {
      ovCache.set(ov.id, {
        id: ov.id,
        allow: new PermissionsBitField(ov.allow ?? 0n),
        deny: new PermissionsBitField(ov.deny ?? 0n),
      });
    }
    const ch = {
      id,
      name,
      type: ChannelType.GuildVoice,
      position: 0,
      rawPosition: 0,
      guild: env.guild,
      members: new Collection(),
      permissionsFor(member) {
        return member.id === env.botMember.id
          ? new PermissionsBitField([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.ManageRoles,
          ])
          : member.permissions;
      },
      permissionOverwrites: {
        cache: ovCache,
        async edit(target, opts) {
          const tid = typeof target === 'string' ? target : target.id;
          const prev = ovCache.get(tid);
          const allow = new PermissionsBitField(prev ? prev.allow.bitfield : 0n);
          const deny = new PermissionsBitField(prev ? prev.deny.bitfield : 0n);
          for (const [k, v] of Object.entries(opts)) {
            const bit = PermissionFlagsBits[k];
            if (!bit) continue;
            if (v === true) {
              allow.add(bit);
              deny.remove(bit);
            } else if (v === false) {
              deny.add(bit);
              allow.remove(bit);
            } else if (v === null) {
              allow.remove(bit);
              deny.remove(bit);
            }
          }
          ovCache.set(tid, { id: tid, allow, deny });
          return ch;
        },
      },
    };
    env.guild.channels.cache.set(id, ch);
    return ch;
  };

  const vc1 = createStatefulVc('vc-sb-1', 'General Voice', [
    {
      id: env.guild.id,
      allow: PermissionFlagsBits.Speak,
      deny: PermissionFlagsBits.Connect,
    },
    {
      id: env.roles.adminRole.id,
      allow: PermissionFlagsBits.UseSoundboard | PermissionFlagsBits.Administrator,
    },
  ]);

  const announcements = [];
  const announceChannel = {
    id: '1574210214654119983',
    name: 'pengumuman',
    guildId: env.guild.id,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor(member) {
      return member.id === env.botMember.id
        ? new PermissionsBitField([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
        : member.permissions;
    },
    async send(payload) {
      announcements.push(payload);
      return { id: `ann-${announcements.length}` };
    },
  };
  env.guild.channels.cache.set(announceChannel.id, announceChannel);

  // 1. Non-admin denied ephemerally
  let nonAdminReply = null;
  await soundboardCommand.execute({
    guild: env.guild,
    member: regular,
    options: {
      getSubcommand: () => 'off',
      getChannel: () => null,
      getString: () => null,
    },
    async reply(payload) {
      nonAdminReply = payload;
    },
  });
  assert.equal(
    (nonAdminReply.flags & MessageFlags.Ephemeral) === MessageFlags.Ephemeral,
    true
  );
  assert.match(extractV2Text(nonAdminReply), /ACCESS DENIED/);

  // 2. Admin /soundboard off -> ephemeral defer + V2 announcement to 1574210214654119983 WITHOUT Admin name
  let deferOptionsOff = null;
  let replyOff = null;
  await soundboardCommand.execute({
    guild: env.guild,
    member: admin,
    options: {
      getSubcommand: () => 'off',
      getChannel: () => null,
      getString: () => 'Sedang ada event diskusi',
    },
    async deferReply(opts) {
      deferOptionsOff = opts;
    },
    async editReply(payload) {
      replyOff = payload;
    },
  });

  assert.equal(deferOptionsOff.flags, MessageFlags.Ephemeral);
  assert.match(extractV2Text(replyOff), /DISABLED/);
  assert.equal(
    vc1.permissionOverwrites.cache.get(env.guild.id).deny.has(PermissionFlagsBits.UseSoundboard),
    true
  );
  assert.equal(
    vc1.permissionOverwrites.cache.get(env.guild.id).allow.has(PermissionFlagsBits.Speak),
    true
  );
  assert.equal(
    vc1.permissionOverwrites.cache.get(env.guild.id).deny.has(PermissionFlagsBits.Connect),
    true
  );
  assert.equal(announcements.length, 1);
  const offAnnouncementText = extractV2Text(announcements[0]);
  assert.match(offAnnouncementText, /SOUNDBOARD DITUTUP SEMENTARA/);
  assert.match(offAnnouncementText, /Sedang ada event diskusi/);
  assert.equal(/\bAdmin:/i.test(offAnnouncementText), false);
  assert.equal(offAnnouncementText.includes(admin.id), false);

  // 3. Auto-sync newly created VC while guild Soundboard is OFF
  const vcNew = createStatefulVc('vc-sb-new', 'Temp VC');
  const sbService = new SoundboardService({ db: database });
  const autoSynced = await sbService.syncChannelOnVoiceJoin(vcNew);
  assert.equal(autoSynced, true);
  assert.equal(
    vcNew.permissionOverwrites.cache.get(env.guild.id).deny.has(PermissionFlagsBits.UseSoundboard),
    true
  );

  // 4. Admin /soundboard on immediately (zero cooldown!) -> ephemeral defer + re-open V2 announcement
  let deferOptionsOn = null;
  let replyOn = null;
  await soundboardCommand.execute({
    guild: env.guild,
    member: admin,
    options: {
      getSubcommand: () => 'on',
      getChannel: () => null,
      getString: () => null,
    },
    async deferReply(opts) {
      deferOptionsOn = opts;
    },
    async editReply(payload) {
      replyOn = payload;
    },
  });

  assert.equal(deferOptionsOn.flags, MessageFlags.Ephemeral);
  assert.match(extractV2Text(replyOn), /ENABLED/);
  assert.equal(announcements.length, 2);
  const onAnnouncementText = extractV2Text(announcements[1]);
  assert.match(onAnnouncementText, /SOUNDBOARD DIBUKA KEMBALI/);
  assert.equal(/\bAdmin:/i.test(onAnnouncementText), false);
  assert.equal(onAnnouncementText.includes(admin.id), false);

  database.close();
});

test('Interactive /announce Modal sends rich Components V2 card with banner, link button, and @here/role pings to 1574210214654119983', async () => {
  database.dbPath = ':memory:';
  database.close();
  database.init();

  const env = createMockGuild({
    botPerms: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ],
  });

  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
  });
  const regular = env.addMember({
    id: 'member-1',
    tag: 'Member#0001',
    roles: [env.roles.everyoneRole, env.roles.memberRole],
  });

  const posted = [];
  const announceChannel = {
    id: '1574210214654119983',
    name: 'announcements',
    guildId: env.guild.id,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor(member) {
      return member.id === env.botMember.id
        ? new PermissionsBitField([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
          ])
        : member.permissions;
    },
    async send(payload) {
      posted.push(payload);
      return {
        id: 'msg-ann-1',
        url: `https://discord.com/channels/${env.guild.id}/1574210214654119983/msg-ann-1`,
      };
    },
  };
  env.guild.channels.cache.set(announceChannel.id, announceChannel);

  const client = { pendingModalSessions: new Map() };

  // 1. Non-admin denied
  let deniedReply = null;
  await announceCommand.execute({
    guild: env.guild,
    member: regular,
    client,
    options: {
      getChannel: () => null,
      getString: () => null,
      getRole: () => null,
    },
    async reply(p) {
      deniedReply = p;
    },
  });
  assert.match(extractV2Text(deniedReply), /ACCESS DENIED/);

  // 2. Admin runs /announce -> receives Modal with pre-filled ping
  let shownModal = null;
  await announceCommand.execute({
    guild: env.guild,
    member: admin,
    client,
    options: {
      getChannel: () => null,
      getString: () => 'here',
      getRole: () => env.roles.memberRole,
    },
    async showModal(modal) {
      shownModal = modal;
    },
  });
  assert.ok(shownModal);
  const modalJson = shownModal.toJSON();
  assert.match(modalJson.custom_id, /^announce_modal:/);
  assert.equal(modalJson.components.length, 5);

  const sessionId = modalJson.custom_id.split(':')[1];
  const session = client.pendingModalSessions.get(`announce:${sessionId}`);
  assert.equal(session.channelId, '1574210214654119983');

  // 3. Submit Modal with multi-line text, banner image, and link button
  let confirmReply = null;
  const fieldValues = {
    title: 'Event Akhir Pekan!',
    content: 'Baris 1: Briefing\nBaris 2: Main Bareng\nBaris 3: Hadiah!',
    banner_url: 'https://example.com/banner.png',
    button_link: 'Daftar Event | https://example.com/daftar',
    ping_input: `here ${env.roles.memberRole.id}`,
  };
  await announceCommand.handleModalSubmit(
    {
      guild: env.guild,
      member: admin,
      fields: {
        getTextInputValue: (k) => fieldValues[k],
      },
      async deferReply() {},
      async editReply(p) {
        confirmReply = p;
      },
    },
    session
  );

  assert.equal(posted.length, 1);
  const sentText = extractV2Text(posted[0]);
  assert.match(sentText, /@here/);
  assert.match(sentText, new RegExp(`<@&${env.roles.memberRole.id}>`));
  assert.match(sentText, /Event Akhir Pekan!/);
  assert.match(sentText, /Baris 2: Main Bareng/);
  assert.equal(sentText.includes(admin.id), false);

  assert.deepEqual(posted[0].allowedMentions, {
    parse: ['everyone'],
    users: [],
    roles: [env.roles.memberRole.id],
  });

  const containerJson = extractV2Container(posted[0]);
  const gallery = containerJson.components.find((c) => c.type === 12);
  assert.ok(gallery, 'Banner MediaGalleryBuilder must be present');
  assert.equal(gallery.items[0].media.url, 'https://example.com/banner.png');

  const btnRow = extractV2ActionRow(posted[0]);
  assert.equal(btnRow.components[0].label, 'Daftar Event');
  assert.equal(btnRow.components[0].url, 'https://example.com/daftar');
  assert.equal(btnRow.components[0].style, 5); // ButtonStyle.Link

  assert.match(extractV2Text(confirmReply), /PENGUMUMAN TERKIRIM/);

  database.close();
});

test('Scheduler parser and /remind system persist WIB schedules, dispatch due announcements, and prevent double runs', async () => {
  // Reference time: 2026-12-01T05:00:00Z = 2026-12-01 12:00:00 WIB (Tuesday)
  const refNow = new Date('2026-12-01T05:00:00.000Z');

  const rel = parseScheduleInput('30m', refNow);
  assert.equal(rel.ok, true);
  assert.equal(rel.scheduleType, 'once');
  assert.equal(rel.nextRunAt.toISOString(), '2026-12-01T05:30:00.000Z');

  const exactWib = parseScheduleInput('2026-12-01 20:00', refNow);
  assert.equal(exactWib.ok, true);
  // 20:00 WIB = 13:00 UTC
  assert.equal(exactWib.nextRunAt.toISOString(), '2026-12-01T13:00:00.000Z');

  const daily = parseScheduleInput('harian 08:30', refNow);
  assert.equal(daily.ok, true);
  assert.equal(daily.scheduleType, 'daily');
  // Next 08:30 WIB after 12:00 WIB Dec 1 is Dec 2 08:30 WIB = Dec 2 01:30 UTC
  assert.equal(daily.nextRunAt.toISOString(), '2026-12-02T01:30:00.000Z');

  const weekly = parseScheduleInput('mingguan sabtu 19:00', refNow);
  assert.equal(weekly.ok, true);
  assert.equal(weekly.scheduleType, 'weekly');
  // Dec 1 2026 is Tuesday -> Saturday is Dec 5 19:00 WIB = Dec 5 12:00 UTC
  assert.equal(weekly.nextRunAt.toISOString(), '2026-12-05T12:00:00.000Z');

  const cronNext = computeNextCronRun('0 20 * * 5', refNow);
  // Next Friday Dec 4 20:00 WIB = Dec 4 13:00 UTC
  assert.equal(cronNext.toISOString(), '2026-12-04T13:00:00.000Z');

  const pastErr = parseScheduleInput('2026-11-01 10:00', refNow);
  assert.equal(pastErr.ok, false);

  // Full SQLite + SchedulerService dispatch test
  const db = new DatabaseService(':memory:').init();
  const scheduler = new SchedulerService({ db });
  const env = createMockGuild({
    botPerms: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ],
  });

  const admin = env.addMember({
    id: 'admin-1',
    tag: 'Admin#0001',
    roles: [env.roles.everyoneRole, env.roles.adminRole],
  });

  const dispatchedMessages = [];
  const announceChannel = {
    id: '1574210214654119983',
    name: 'announcements',
    guildId: env.guild.id,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor(member) {
      return member.id === env.botMember.id
        ? new PermissionsBitField([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
          ])
        : member.permissions;
    },
    async send(payload) {
      dispatchedMessages.push(payload);
      return { id: `rem-${dispatchedMessages.length}` };
    },
  };
  env.guild.channels.cache.set(announceChannel.id, announceChannel);

  const createdOnce = await scheduler.createSchedule({
    guild: env.guild,
    targetChannel: announceChannel,
    moderator: admin,
    scheduleInput: '1m',
    title: 'Pengingat Cepat',
    message: 'Jangan lupa absen event!',
    pingType: 'here',
  });
  assert.equal(createdOnce.ok, true);

  const createdDaily = await scheduler.createSchedule({
    guild: env.guild,
    targetChannel: announceChannel,
    moderator: admin,
    scheduleInput: 'harian 20:00',
    title: 'Reset Harian',
    message: 'Server daily reset jam 20:00 WIB!',
  });
  assert.equal(createdDaily.ok, true);

  // Simulate future time when createdOnce is due, but createdDaily is NOT yet due
  const futureCheck = new Date(new Date(createdOnce.record.next_run_at).getTime() + 5000);
  const fakeClient = {
    guilds: { cache: new Collection([[env.guild.id, env.guild]]) },
  };

  const sentCount1 = await scheduler.processDueSchedules(fakeClient, futureCheck);
  assert.equal(sentCount1, 1);
  assert.equal(dispatchedMessages.length, 1);
  assert.match(extractV2Text(dispatchedMessages[0]), /Pengingat Cepat/);
  assert.match(extractV2Text(dispatchedMessages[0]), /@here/);

  // Re-running tick at same time must NOT double-fire createdOnce
  const sentCount2 = await scheduler.processDueSchedules(fakeClient, futureCheck);
  assert.equal(sentCount2, 0);
  const onceAfter = db.getScheduledAnnouncementById(createdOnce.record.id, env.guild.id);
  assert.equal(onceAfter.enabled, 0);
  assert.equal(onceAfter.run_count, 1);

  // Pause & resume daily schedule, then delete
  const paused = scheduler.toggleSchedule({
    guild: env.guild,
    moderator: admin,
    scheduleId: createdDaily.record.id,
  });
  assert.equal(paused.ok, true);
  assert.equal(paused.enabled, false);

  const resumed = scheduler.toggleSchedule({
    guild: env.guild,
    moderator: admin,
    scheduleId: createdDaily.record.id,
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.enabled, true);

  const deleted = scheduler.deleteSchedule({
    guild: env.guild,
    moderator: admin,
    scheduleId: createdDaily.record.id,
  });
  assert.equal(deleted.ok, true);

  // Smoke check /remind add modal flow
  const modalClient = { pendingModalSessions: new Map() };
  let remindModal = null;
  await remindCommand.execute({
    guild: env.guild,
    member: admin,
    client: modalClient,
    options: {
      getSubcommand: () => 'add',
      getString: (k) => (k === 'jadwal' ? 'mingguan minggu 20:00' : 'none'),
      getRole: () => null,
      getChannel: () => announceChannel,
    },
    async showModal(m) {
      remindModal = m;
    },
  });
  assert.ok(remindModal);
  const rSessionId = remindModal.toJSON().custom_id.split(':')[1];
  assert.ok(modalClient.pendingModalSessions.has(`remind:${rSessionId}`));

  db.close();
});
