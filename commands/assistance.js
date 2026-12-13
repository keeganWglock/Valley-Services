import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { fetchSendableChannel, loadTemplate } from '../utils/components.js';
import { createTranscript } from '../utils/transcript.js';
import {
  claimTicketInDb,
  findOpenTicketByOwner,
  generateSupportId,
  getTicket,
  removeTicket,
  saveTicket,
  updateTicket,
} from '../utils/tickets.js';
import { lookupRoblox } from '../utils/roblox.js';

const generalSupportCategoryId = '1581574654601072723';
const commandSupportCategoryId = '1581574714449731675';
const contractsCategoryId = '1581574876060450836';
const SUPPORT_ROLE_IDS = {
  general: '1580330602308173926',
  commandsupport: '1580330717781557368',
  contracts: '1580330717781557368',
};
const TICKET_LOG_CHANNEL_ID = '1579686972526694450';
const DELETE_DELAY_MS = 5000;
const closing = new Set();

const SUPPORT_TITLES = {
  general: 'General Support',
  command_support: 'Command Support',
  contracts: 'Contracts',
};

const SUPPORT_FILES = {
  general: 'generalsupportmessage.json',
  command_support: 'commandsupportmessage.json',
  contracts: 'contractmessage.json',
};

const isValidId = (id) => /^\d{17,20}$/.test(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (content) => new TextDisplayBuilder().setContent(content);

export function getAssistanceCategoryId(kind = 'general') {
  return resolveTicketCategoryId(kind);
}

export function isTicketInteraction(customId) {
  return typeof customId === 'string' && customId.startsWith('ticket:');
}

export function resolveTicketCategoryId(kind = 'general') {
  const normalized = String(kind ?? '').trim().toLowerCase().replace(/[-_\s]+/g, '');
  if (normalized === 'commandsupport' || normalized === 'command') return commandSupportCategoryId;
  if (normalized === 'contracts' || normalized === 'contract') return contractsCategoryId;
  return generalSupportCategoryId;
}

function ticketInfo(channel) {
  return channel ? getTicket(channel.id) : null;
}

export function isStaff(member) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const roleIds = Object.values(SUPPORT_ROLE_IDS);
  return roleIds.some((roleId) => member.roles?.cache?.has(roleId));
}

function walkText(nodes, visit) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 10 && typeof node.content === 'string') visit(node);
    if (Array.isArray(node.components)) walkText(node.components, visit);
  }
}

function ensureTicketButtons(components) {
  const json = JSON.stringify(components);
  if (json.includes('"ticket:claim"') && json.includes('"ticket:close"')) return components;
  const row = {
    type: 1,
    components: [
      { type: 2, style: 3, label: 'Claim', custom_id: 'ticket:claim' },
      { type: 2, style: 4, label: 'Close', custom_id: 'ticket:close' },
    ],
  };
  const container = components.find((c) => c?.type === 17 && Array.isArray(c.components));
  if (container) container.components.push(row);
  else components.push(row);
  return components;
}

async function createTicket(interaction, kind = 'general') {
  const reply = (content) => interaction.editReply({ content });
  try {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }
  } catch (error) {
    console.error('[TICKET] Could not acknowledge the ticket interaction:', error);
    try {
      await interaction.reply({ content: '❌ Could not start the ticket request.', flags: MessageFlags.Ephemeral });
    } catch {}
    return;
  }

  const normalizedKind = String(kind ?? '').trim().toLowerCase().replace(/[-_\s]+/g, '');
  const categoryId = resolveTicketCategoryId(kind);
  const supportRoleId = SUPPORT_ROLE_IDS[normalizedKind] ?? SUPPORT_ROLE_IDS.general;
  if (!isValidId(categoryId) || !isValidId(supportRoleId)) {
    return reply('❌ Tickets are not set up yet. Set the category IDs for each assistance path in assistance.js.');
  }

  const guild = interaction.guild;
  const user = interaction.user;
  const existing = findOpenTicketByOwner(guild, user.id);
  if (existing) return reply(`❌ You already have an open ticket: <#${existing}>`);

  let channel;
  let supportId;
  try {
    const ticketOwnerMember = guild.members.cache.get(user.id) ?? (await guild.members.fetch(user.id).catch(() => null));
    const supportRole = guild.roles.cache.get(supportRoleId) ?? (await guild.roles.fetch(supportRoleId).catch(() => null));
    const botMember = guild.members.me ?? guild.members.cache.get(interaction.client.user.id) ?? (await guild.members.fetch({ user: interaction.client.user.id, force: true }).catch(() => null));

    if (!guild.roles.everyone) throw new Error('The guild everyone role could not be resolved.');
    if (!ticketOwnerMember && !user) throw new Error('The ticket owner could not be resolved.');
    if (!supportRole) throw new Error(`Support role ${supportRoleId} could not be resolved.`);
    if (!botMember) throw new Error('The bot member could not be resolved for the ticket channel permissions.');

    supportId = generateSupportId();
    const name = `ticket-${user.username}`.toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 90) || `ticket-${user.id}`;
    channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: categoryId,
      topic: supportId,
      reason: `Ticket opened by ${user.username}`,
      permissionOverwrites: [
        { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: ticketOwnerMember ?? user,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles],
        },
        {
          id: supportRole,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles],
        },
        {
          id: botMember,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels],
        },
      ],
    });
  } catch (error) {
    console.error('[TICKET] Could not create the ticket channel:', error);
    return reply(`❌ Couldn't create your ticket: ${error.message}`);
  }

  saveTicket(channel.id, { guildId: guild.id, owner: user.id, supportId, claimedBy: null, roblox: null });

  let roblox = null;
  try {
    roblox = await lookupRoblox(guild.id, user.id);
    if (roblox) updateTicket(channel.id, { roblox });
  } catch (error) {
    console.warn(`[TICKET] Roblox lookup failed for ${user.id}: ${error.message}`);
  }

  try {
    const normalizedType = normalizedKind === 'commandsupport' ? 'command_support' : normalizedKind;
    const templateFile = SUPPORT_FILES[normalizedType] ?? SUPPORT_FILES.general;
    const components = await loadTemplate(templateFile);
    walkText(components, (node) => {
      node.content = node.content
        .replaceAll('{user}', () => `<@${user.id}>`)
        .replaceAll('{support}', () => `<@&${supportRoleId}>`)
        .replaceAll('{supportid}', () => supportId)
        .replace(/\{roblox_username\}/gi, () => roblox?.name ?? 'Not verified')
        .replaceAll('{roblox_id_', () => roblox?.id ?? 'Not verified')
        .replaceAll('{roblox_profile_url)', () => roblox?.profile ?? 'Not verified')
        .replace(/\{roblox_id\}/gi, () => roblox?.id ?? 'Not verified')
        .replace(/\{roblox_profile_url\}/gi, () => roblox?.profile ?? 'Not verified')
        .replace(/\{robloxid\}/gi, () => roblox?.id ?? 'Not verified')
        .replace(/\{robloxurl\}/gi, () => roblox?.profile ?? 'Not verified')
        .replace(/\{roblox\}/gi, () => roblox?.name ?? 'Not verified');
    });

    await channel.send({
      components,
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [], users: [user.id], roles: [supportRoleId] },
    });
  } catch (error) {
    console.error('[TICKET] Could not post the support message:', error);
    await channel.send({ content: `<@${user.id}> your ticket was created, but the support message failed to load: ${error.message}` }).catch(() => {});
  }

  return reply(`✅ Your ticket has been created: <#${channel.id}>`);
}

async function claimTicket(interaction) {
  const ephemeral = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  const channel = interaction.channel;
  const info = ticketInfo(channel);
  if (!info) return ephemeral('This is not a ticket channel.');
  if (!isStaff(interaction.member)) return ephemeral('Only support staff can claim tickets.');

  const result = claimTicketInDb(channel.id, interaction.user.id);
  if (!result.ok) {
    return ephemeral(
      result.claimedBy === interaction.user.id
        ? 'You have already claimed this ticket.'
        : `This ticket was already claimed by <@${result.claimedBy}>.`,
    );
  }

  return interaction.reply({
    content: `<@${interaction.user.id}> has claimed the ticket.`,
    allowedMentions: { parse: [] },
  });
}

function buildCloseLog({ channel, info, closer, transcriptUrl }) {
  const lines = [
    `**Support ID:** ${info.supportId ?? 'Unknown'}`,
    `**Opened By:** ${info.owner ? `<@${info.owner}>` : 'Unknown'}`,
    `**Roblox:** ${info.roblox ? `[${info.roblox.name}](${info.roblox.profile}) (${info.roblox.id})` : 'Not verified'}`,
    `**Closed By:** <@${closer.id}>`,
  ];
  if (info.claimedBy) lines.push(`**Claimed By:** <@${info.claimedBy}>`);
  lines.push(`**Ticket:** #${channel.name}`, `**Closed At:** <t:${Math.floor(Date.now() / 1000)}:F>`);

  return new ContainerBuilder()
    .addTextDisplayComponents(text('## Ticket Closed'))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(text(lines.join('\n')))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Transcript').setStyle(ButtonStyle.Link).setURL(transcriptUrl),
      ),
    );
}

async function closeTicket(interaction) {
  const ephemeral = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  const channel = interaction.channel;
  const info = ticketInfo(channel);
  if (!info) return ephemeral('This is not a ticket channel.');
  if (!isStaff(interaction.member) && interaction.user.id !== info.owner) {
    return ephemeral('Only support staff or the ticket owner can close this ticket.');
  }
  if (!isValidId(TICKET_LOG_CHANNEL_ID)) {
    return ephemeral('❌ The ticket log channel is not set up yet.');
  }
  if (closing.has(channel.id)) return ephemeral('This ticket is already being closed.');

  closing.add(channel.id);
  try {
    await interaction.deferUpdate();
  } catch (error) {
    closing.delete(channel.id);
    if (error?.code !== 10062 && error?.code !== 40060) console.error('[TICKET] Could not acknowledge the close interaction:', error);
    return;
  }
  await channel.send({ content: 'Closing soon, saving transcript.' }).catch(() => {});

  let transcriptUrl;
  try {
    transcriptUrl = await createTranscript(interaction.client, channel.id);
  } catch (error) {
    console.error('[TICKET] Transcript failed:', error);
    closing.delete(channel.id);
    await channel.send({ content: `❌ I couldn't save the transcript (${error.message}). The ticket was left open - press **Close** to try again.` }).catch(() => {});
    return;
  }

  try {
    const logChannel = await fetchSendableChannel(interaction.client, TICKET_LOG_CHANNEL_ID);
    await logChannel.send({
      components: [buildCloseLog({ channel, info, closer: interaction.user, transcriptUrl })],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error('[TICKET] Could not write the close log:', error);
    closing.delete(channel.id);
    await channel.send({ content: `❌ I couldn't post the log (${error.message}). Transcript: ${transcriptUrl}\nThe ticket was left open.` }).catch(() => {});
    return;
  }

  await sleep(DELETE_DELAY_MS);
  try {
    await channel.delete(`Ticket closed by ${interaction.user.username}`);
    removeTicket(channel.id);
  } catch (error) {
    console.error('[TICKET] Could not delete the ticket channel:', error);
    await channel.send({ content: '⚠️ The log was saved, but I could not delete this channel. Please delete it manually.' }).catch(() => {});
  } finally {
    closing.delete(channel.id);
  }
}

export function buildSupportSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('ticket:type_select')
      .setPlaceholder('Select support type')
      .addOptions(
        { label: 'General Support', description: 'Open a general support ticket', value: 'general' },
        { label: 'Command Support', description: 'Open a command support ticket', value: 'command_support' },
        { label: 'Contracts', description: 'Open a contracts support ticket', value: 'contracts' },
      ),
  );
}

export async function handleButton(interaction) {
  if (!interaction.inGuild()) return;
  if (interaction.customId === 'ticket:type_select' && interaction.values?.length) {
    return createTicket(interaction, interaction.values[0]);
  }
  if (interaction.customId === 'ticket:create' || interaction.customId === 'ticket:create:general') return createTicket(interaction, 'general');
  if (interaction.customId === 'ticket:create:command_support' || interaction.customId === 'ticket:create:commandsupport') return createTicket(interaction, 'command_support');
  if (interaction.customId === 'ticket:create:contracts' || interaction.customId === 'ticket:create:contract') return createTicket(interaction, 'contracts');
  if (interaction.customId === 'ticket:claim') return claimTicket(interaction);
  if (interaction.customId === 'ticket:close') return closeTicket(interaction);
}

export function openAssistanceTicket(interaction, kind = 'general') {
  const normalized = String(kind ?? '').trim().toLowerCase().replace(/[-_\s]+/g, '');
  const ticketType = normalized === 'commandsupport' || normalized === 'command'
    ? 'command_support'
    : normalized === 'contracts' || normalized === 'contract'
      ? 'contracts'
      : 'general';

  return handleButton({
    ...interaction,
    customId: `ticket:create:${ticketType}`,
    values: [ticketType],
    deferReply: interaction.deferReply?.bind(interaction),
    editReply: interaction.editReply?.bind(interaction),
    reply: interaction.reply?.bind(interaction),
    inGuild: () => Boolean(interaction.guild),
  });
}

export default {
  name: 'assistance',
  description: 'Posts the general, command, and contracts support selector.',
  async execute(message) {
    if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) return;

    try {
      const components = await loadTemplate('assistancemessage.json');
      await message.channel.send({ components, flags: MessageFlags.IsComponentsV2 });
    } catch (error) {
      await message.reply(`Couldn't post the assistance panel: ${error.message}`).catch(() => {});
    }
  },
};
