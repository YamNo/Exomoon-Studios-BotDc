const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const { DatabaseService } = require('../src/database/database');
const { StarboardSystem, STARBOARD_CHANNEL_ID } = require('../src/systems/starboard');

function createStarboardEnv() {
  const db = new DatabaseService(':memory:').init();
  const sentMessages = [];
  const messages = new Map();
  const starboardChannel = {
    id: STARBOARD_CHANNEL_ID,
    guildId: 'guild-1',
    sentMessages,
    messages: {
      async fetch(id) {
        return messages.get(id) || null;
      },
    },
    async send(payload) {
      const posted = {
        id: `star-${sentMessages.length + 1}`,
        payload,
        pinned: false,
        deleted: false,
        async pin() {
          posted.pinned = true;
        },
        async delete() {
          posted.deleted = true;
          messages.delete(posted.id);
        },
      };
      sentMessages.push(posted);
      messages.set(posted.id, posted);
      return posted;
    },
  };
  const client = {
    channels: {
      async fetch(id) {
        return id === STARBOARD_CHANNEL_ID ? starboardChannel : null;
      },
    },
  };
  const source = {
    id: 'source-1',
    channelId: 'source-channel',
    guildId: 'guild-1',
    guild: { id: 'guild-1' },
    client,
    content: 'Pesan yang dibintangi',
    url: 'https://discord.com/channels/guild-1/source-channel/source-1',
    createdAt: new Date('2026-12-02T00:00:00Z'),
    member: { displayName: 'Member' },
    author: {
      tag: 'member#0001',
      displayAvatarURL: () => 'https://cdn.example.com/avatar.png',
    },
    attachments: new Collection([
      ['attachment-1', {
        name: 'image.png',
        url: 'https://cdn.example.com/image.png',
        contentType: 'image/png',
      }],
    ]),
    partial: false,
    async fetch() {
      return source;
    },
  };
  const reaction = {
    emoji: { name: '⭐' },
    message: source,
    count: 1,
    partial: false,
    async fetch() {
      return reaction;
    },
  };
  const system = new StarboardSystem({ db });
  return { db, system, source, reaction, starboardChannel, sentMessages };
}

test('Starboard posts and pins a starred message with its image', async (t) => {
  const env = createStarboardEnv();
  t.after(() => env.db.close());

  await env.system.handleReactionAdd(env.reaction, { bot: false });

  assert.equal(env.sentMessages.length, 1);
  assert.equal(env.sentMessages[0].pinned, true);
  assert.match(env.sentMessages[0].payload.embeds[0].data.description, /Pesan yang dibintangi/);
  assert.equal(env.sentMessages[0].payload.embeds[0].data.image.url, 'https://cdn.example.com/image.png');
  assert.equal(env.db.getStarboardMessage(env.source.id).starboard_message_id, 'star-1');
});

test('Starboard does not duplicate a source message', async (t) => {
  const env = createStarboardEnv();
  t.after(() => env.db.close());

  await env.system.handleReactionAdd(env.reaction, { bot: false });
  await env.system.handleReactionAdd(env.reaction, { bot: false });

  assert.equal(env.sentMessages.length, 1);
});

test('Starboard deletes the pinned post when the last star is removed', async (t) => {
  const env = createStarboardEnv();
  t.after(() => env.db.close());

  await env.system.handleReactionAdd(env.reaction, { bot: false });
  env.reaction.count = 0;
  await env.system.handleReactionRemove(env.reaction);

  assert.equal(env.sentMessages[0].deleted, true);
  assert.equal(env.db.getStarboardMessage(env.source.id), null);
});

test('Starboard keeps its post while stars remain', async (t) => {
  const env = createStarboardEnv();
  t.after(() => env.db.close());

  await env.system.handleReactionAdd(env.reaction, { bot: false });
  env.reaction.count = 1;
  await env.system.handleReactionRemove(env.reaction);

  assert.equal(env.sentMessages[0].deleted, false);
  assert.notEqual(env.db.getStarboardMessage(env.source.id), null);
});
