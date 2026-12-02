const { EmbedBuilder } = require('discord.js');
const { database } = require('../database/database');
const logger = require('../utils/logger');

const STARBOARD_CHANNEL_ID = '1574210214654119983';
const STAR_EMOJI = '⭐';

class StarboardSystem {
  constructor({ db = database, starboardChannelId = STARBOARD_CHANNEL_ID } = {}) {
    this.db = db;
    this.starboardChannelId = starboardChannelId;
  }

  async resolveReaction(reaction) {
    if (reaction.partial) {
      await reaction.fetch();
    }
    if (reaction.message.partial) {
      await reaction.message.fetch();
    }
    return reaction;
  }

  async handleReactionAdd(reaction, user) {
    await this.resolveReaction(reaction);
    const source = reaction.message;
    if (
      reaction.emoji.name !== STAR_EMOJI ||
      user.bot ||
      !source.guild ||
      source.channelId === this.starboardChannelId
    ) {
      return;
    }

    const existing = this.db.getStarboardMessage(source.id);
    if (existing) return;

    const starboardChannel = await source.client.channels.fetch(this.starboardChannelId);
    if (!starboardChannel || starboardChannel.guildId !== source.guildId) {
      logger.warn(`Starboard channel ${this.starboardChannelId} is unavailable in guild ${source.guildId}.`);
      return;
    }

    if (!this.db.reserveStarboardMessage({
      sourceMessageId: source.id,
      sourceChannelId: source.channelId,
      starboardChannelId: starboardChannel.id,
      guildId: source.guildId,
    })) {
      return;
    }

    const attachments = [...source.attachments.values()];
    const image = attachments.find((attachment) =>
      attachment.contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(attachment.name)
    );
    const embed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setAuthor({
        name: source.member?.displayName || source.author.tag,
        iconURL: source.author.displayAvatarURL(),
      })
      .setDescription(source.content ? source.content.slice(0, 4096) : '*Pesan berisi lampiran*')
      .addFields({ name: 'Sumber', value: `[Lihat pesan](${source.url}) di <#${source.channelId}>` })
      .setTimestamp(source.createdAt);

    if (image) embed.setImage(image.url);
    if (attachments.length > (image ? 1 : 0)) {
      embed.addFields({
        name: 'Lampiran lainnya',
        value: attachments
          .filter((attachment) => attachment !== image)
          .map((attachment) => `[${attachment.name}](${attachment.url})`)
          .join('\n')
          .slice(0, 1024),
      });
    }

    let starboardMessage;
    try {
      starboardMessage = await starboardChannel.send({ embeds: [embed] });
      this.db.setStarboardMessageId(source.id, starboardMessage.id);
    } catch (error) {
      this.db.deleteStarboardMessage(source.id);
      throw error;
    }

    try {
      await starboardMessage.pin();
    } catch (error) {
      logger.warn(`Could not pin starboard message ${starboardMessage.id}: ${error.message}`);
    }
  }

  async handleReactionRemove(reaction) {
    await this.resolveReaction(reaction);
    const source = reaction.message;
    if (reaction.emoji.name !== STAR_EMOJI || !source.guild || reaction.count > 0) return;

    const entry = this.db.getStarboardMessage(source.id);
    if (!entry) return;

    try {
      const channel = await source.client.channels.fetch(entry.starboard_channel_id);
      const starboardMessage = channel && entry.starboard_message_id
        ? await channel.messages.fetch(entry.starboard_message_id).catch(() => null)
        : null;
      if (starboardMessage) await starboardMessage.delete();
      this.db.deleteStarboardMessage(source.id);
    } catch (error) {
      logger.warn(`Could not remove starboard message for ${source.id}: ${error.message}`);
      throw error;
    }
  }
}

const starboardSystem = new StarboardSystem();

module.exports = {
  StarboardSystem,
  starboardSystem,
  STARBOARD_CHANNEL_ID,
  STAR_EMOJI,
};
