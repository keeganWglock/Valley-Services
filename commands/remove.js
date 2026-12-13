import { isStaff } from './assistance.js';
import { getTicket } from '../utils/tickets.js';
import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from 'discord.js';

const text = (content) => new TextDisplayBuilder().setContent(content);
const containerPayload = (content) => ({
  components: [new ContainerBuilder().addTextDisplayComponents(text(content))],
  flags: MessageFlags.IsComponentsV2,
});

export default {
  name: 'remove',
  description: 'Removes a user (by ID or mention) from the ticket you are in.',
  async execute(message, args) {
    if (!isStaff(message.member)) return;
    await message.delete().catch(() => {});
    const ticket = getTicket(message.channel.id);
    if (!ticket) return message.channel.send(containerPayload('This command only works inside a ticket channel.'));

    const userId = args[0]?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
    if (!userId) return message.channel.send(containerPayload('Usage: `-remove <user ID>`'));

    if (userId === ticket.owner) {
      return message.channel.send(containerPayload("You can't remove the ticket owner - close the ticket instead."));
    }
    if (userId === message.client.user.id) return message.channel.send(containerPayload("I can't remove myself from the ticket."));

    if (!message.channel.permissionOverwrites.cache.has(userId)) {
      return message.channel.send(containerPayload('That user was not added individually, so there is nothing to remove.'));
    }

    try {
      await message.channel.permissionOverwrites.delete(userId, `Removed by ${message.author.username}`);
    } catch (error) {
      return message.channel.send(containerPayload(`I couldn't remove that user: ${error.message}`));
    }
    return message.channel.send({
      ...containerPayload(`<@${userId}> was removed from the ticket by <@${message.author.id}>.`),
      allowedMentions: { parse: [] },
    });
  },
};
