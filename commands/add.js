import { ContainerBuilder, MessageFlags, PermissionFlagsBits, TextDisplayBuilder } from 'discord.js';
import { isStaff } from './assistance.js';
import { getTicket } from '../utils/tickets.js';

const text = (content) => new TextDisplayBuilder().setContent(content);
const containerPayload = (content) => ({
  components: [new ContainerBuilder().addTextDisplayComponents(text(content))],
  flags: MessageFlags.IsComponentsV2,
});

export default {
  name: 'add',
  description: 'Adds a user (by ID or mention) to the ticket you are in.',
  async execute(message, args) {
    if (!isStaff(message.member)) return;
    await message.delete().catch(() => {});
    if (!getTicket(message.channel.id)) {
      return message.channel.send(containerPayload('This command only works inside a ticket channel.'));
    }

    const userId = args[0]?.match(/^(?:<@!?)?(\d{17,20})>?$/)?.[1];
    if (!userId) return message.channel.send(containerPayload('Usage: `-add <user ID>`'));

    const member = await message.guild.members.fetch(userId).catch(() => null);
    if (!member) return message.channel.send(containerPayload("I couldn't find a member with that ID in this server."));

    const existing = message.channel.permissionOverwrites.cache.get(userId);
    if (existing?.allow.has(PermissionFlagsBits.ViewChannel)) {
      return message.channel.send(containerPayload(`<@${userId}> is already in this ticket.`));
    }

    try {
      await message.channel.permissionOverwrites.edit(userId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
      });
    } catch (error) {
      return message.channel.send(containerPayload(`I couldn't add that user: ${error.message}`));
    }
  },
};