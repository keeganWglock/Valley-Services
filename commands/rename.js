import { isStaff } from './assistance.js';
import { getTicket } from '../utils/tickets.js';
import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from 'discord.js';

// Discord text channel names are lowercase, with hyphens instead of spaces and no punctuation.
function toChannelName(input) {
  return input
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

const text = (content) => new TextDisplayBuilder().setContent(content);
const containerPayload = (content) => ({
  components: [new ContainerBuilder().addTextDisplayComponents(text(content))],
  flags: MessageFlags.IsComponentsV2,
});

export default {
  name: 'rename',
  description: 'Renames the ticket channel you are in.',
  async execute(message, args, argsText) {
    if (!isStaff(message.member)) return;
    await message.delete().catch(() => {});
    if (!getTicket(message.channel.id)) {
      return message.channel.send(containerPayload('This command only works inside a ticket channel.'));
    }
    if (!argsText) return message.channel.send(containerPayload('Usage: `-rename <new name>`'));

    const name = toChannelName(argsText);
    if (!name) return message.channel.send(containerPayload("That name doesn't contain any usable characters."));

    try {
      // Discord only allows 2 renames per channel every 10 minutes, so don't wait forever.
      await Promise.race([
        message.channel.setName(name, `Renamed by ${message.author.username}`),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Discord only allows 2 renames per channel every 10 minutes - try again later.')), 15_000)),
      ]);
    } catch (error) {
      return message.channel.send(containerPayload(`I couldn't rename this ticket: ${error.message}`));
    }
    return message.channel.send(containerPayload(`Renamed this ticket to **#${name}**.`));
  },
};
