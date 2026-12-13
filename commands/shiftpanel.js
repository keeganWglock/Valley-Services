import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  LabelBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  UserSelectMenuBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import fs from 'node:fs';
import path from 'node:path';
import { DATABASE_DIR } from '../utils/paths.js';
import { getGuildConfig } from '../utils/config.js';
import { loadTemplate } from '../utils/components.js';

export const SHIFT_PANEL_FILE = 'shiftpanelmessage.json';
export const SHIFT_MANAGE_FILE = 'shiftmanagemessage.json';

function walkTemplate(nodes, visit) {
  for (const node of nodes ?? []) {
    if (!node || typeof node !== 'object') continue;
    visit(node);
    if (Array.isArray(node.components)) walkTemplate(node.components, visit);
  }
}

function fillTemplateValues(components, values) {
  const copy = structuredClone(components);
  walkTemplate(copy, (node) => {
    if (node.type === 10 && typeof node.content === 'string') {
      for (const [key, value] of Object.entries(values)) node.content = node.content.replaceAll(`{${key}}`, String(value));
    }
  });
  return copy;
}

function ensureManageButtons(components, profile, userId) {
  // Replace any existing shift action rows so the template always reflects the current state
  // and the Start Shift button updates the same Components V2 message.
  for (const container of components) {
    if (container?.type !== 17 || !Array.isArray(container.components)) continue;
    container.components = container.components.filter((node) => {
      if (node?.type !== 1 || !Array.isArray(node.components)) return true;
      return !node.components.some((button) =>
        typeof button?.custom_id === 'string' && /^(shiftpanel:action:)?(startshift|endshift|startbreak|endbreak)_/.test(button.custom_id));
    });
  }

  const row = { type: 1, components:
    profile.currentStatus === 'OFFLINE'
      ? [{ type: 2, style: 2, label: 'Start Shift', custom_id: `shiftpanel:action:startshift_${userId}` }]
      : profile.currentStatus === 'ONLINE'
        ? [{ type: 2, style: 2, label: 'End Shift', custom_id: `shiftpanel:action:endshift_${userId}` }, { type: 2, style: 2, label: 'Start Break', custom_id: `shiftpanel:action:startbreak_${userId}` }]
        : [{ type: 2, style: 2, label: 'End Shift', custom_id: `shiftpanel:action:endshift_${userId}` }, { type: 2, style: 2, label: 'End Break', custom_id: `shiftpanel:action:endbreak_${userId}` }] };
  const container = components.find((node) => node?.type === 17);
  if (container) {
    const footerIndex = container.components.findLastIndex((node) => node?.type === 12);
    if (footerIndex >= 0) container.components.splice(footerIndex, 0, row);
    else container.components.push(row);
  } else {
    components.push(row);
  }
  return components;
}

function duration(seconds) {
  seconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}h ${m}m ${s}s` : m ? `${m}m ${s}s` : `${s}s`;
}
function walk(nodes, visit) {
  for (const node of nodes ?? []) {
    if (!node || typeof node !== 'object') continue;
    visit(node);
    if (Array.isArray(node.components)) walk(node.components, visit);
  }
}
function ensurePanelButtons(components) {
  let container = components.find((node) => node?.type === 17);
  if (!container) {
    container = { type: 17, components: [] };
    components.unshift(container);
  }
  if (!Array.isArray(container.components)) container.components = [];

  for (let i = components.length - 1; i >= 0; i--) {
    const node = components[i];
    if (node?.type === 1 && Array.isArray(node.components) && node.components.some((button) =>
      typeof button?.custom_id === 'string' && button.custom_id.startsWith('shiftpanel:'))) {
      components.splice(i, 1);
    }
  }

  const json = JSON.stringify(container.components);
  const missing = [
    ['shiftpanel:manage', 'Shift Manage'],
    ['shiftpanel:leaderboard', 'Leaderboard'],
    ['shiftpanel:admin', 'Admin Panel'],
  ].filter(([customId]) => !json.includes(customId));

  if (missing.length) {
    container.components.push({
      type: 1,
      components: missing.map(([customId, label]) => ({
        type: 2,
        style: 2,
        label,
        custom_id: customId,
      })),
    });
  }
  return components;
}

async function buildShiftPanel(guildId) {
  const db = readDb(guildId);
  let total = 0;
  const now = Date.now();
  for (const profile of Object.values(db)) {
    total += Number(profile.totalShiftTime) || 0;
    if (profile.currentStatus === 'ONLINE' && profile.currentShiftStart) {
      total += Math.max(0, Math.floor((now - profile.currentShiftStart) / 1000));
    }
  }
  const components = ensurePanelButtons(await loadTemplate(SHIFT_PANEL_FILE));
  walk(components, (node) => {
    if (node.type === 10 && typeof node.content === 'string') {
      node.content = node.content.replaceAll('{totalShiftTime}', duration(total));
    }
  });
  return { components, flags: MessageFlags.IsComponentsV2 };
}

async function leaderboard(interaction) {
  const config = getGuildConfig(interaction.guildId);
  if (!config) return interaction.reply({ content: 'This server is not configured.', flags: MessageFlags.Ephemeral });
  await interaction.guild.members.fetch().catch(() => null);
  const role = await interaction.guild.roles.fetch(config.leaderboardRoleID).catch(() => null);
  const members = role ? [...role.members.values()] : [];
  const db = readDb(interaction.guildId);
  const rows = members.map((member) => {
    let requiredSeconds = 0;
    for (const [roleId, quota] of Object.entries(config.quotas ?? {})) {
      if (member.roles.cache.has(roleId)) { requiredSeconds = quota; break; }
    }
    return { id: member.id, total: db[member.id]?.totalShiftTime ?? 0, requiredSeconds };
  }).sort((a, b) => b.total - a.total);
  const lines = rows.length ? rows.map((row, i) => {
    const marker = row.requiredSeconds ? (row.total >= row.requiredSeconds ? '✅' : '❌') : '•';
    return `${i + 1}. ${marker} <@${row.id}> - ${duration(row.total)}`;
  }) : ['No members are configured for the leaderboard.'];
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Shift Leaderboard'))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n').slice(0, 4000)));
  return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
}

function adminPermission(interaction, config) {
  return interaction.member?.permissions?.has(PermissionFlagsBits.Administrator) ||
    interaction.member?.permissions?.has(PermissionFlagsBits.ManageGuild) ||
    interaction.member?.roles?.cache?.has(config?.requiredAdminRoleID);
}

function buildAdminSelect(type) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## Admin Panel - ${type === 'add' ? 'Add Time' : 'Remove Time'}`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId(`shiftpanel:adminselect:${type}`)
        .setPlaceholder('Select a member')
        .setMinValues(1)
        .setMaxValues(1),
    ));
}

function buildTimeModal(type, userId) {
  return new ModalBuilder()
    .setCustomId(`shiftpanel:adminmodal:${type}:${userId}`)
    .setTitle(`${type === 'add' ? 'Add' : 'Remove'} Shift Time`)
    .addLabelComponents(new LabelBuilder()
      .setLabel('Time to add or remove')
      .setDescription('Use H:MM, for example 2:30')
      .setTextInputComponent(new TextInputBuilder()
        .setCustomId('amount')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(20)
        .setRequired(true)));
}

const dbPath = (guildId) => path.join(DATABASE_DIR, `${guildId}.json`);
const panelStatePath = (guildId) => path.join(DATABASE_DIR, `shiftpanel-${guildId}.json`);

function readDb(guildId) {
  fs.mkdirSync(DATABASE_DIR, { recursive: true });
  const filePath = dbPath(guildId);
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    console.error(`[SHIFT PANEL DB] Failed to read ${filePath}:`, error);
    return {};
  }
}

function writeDb(guildId, data) {
  fs.mkdirSync(DATABASE_DIR, { recursive: true });
  fs.writeFileSync(dbPath(guildId), JSON.stringify(data, null, 2));
}

export function isShiftPanelInteraction(customId) {
  return typeof customId === 'string' && (
    customId.startsWith('shiftpanel:')
  );
}

export async function handleShiftPanelButton(interaction) {
  if (!interaction.inGuild()) return;
  const config = getGuildConfig(interaction.guildId);
  if (interaction.customId.startsWith('shiftpanel:action:')) {
    const shiftModule = await import('./shift.js');
    return shiftModule.handleButton(interaction);
  }
  if (interaction.customId === 'shiftpanel:manage') {
    const shiftModule = await import('./shift.js');
    const db = shiftModule.readDatabase?.(interaction.guildId);
  }
}

export async function handleShiftPanelInteraction(interaction) {
  if (!interaction.inGuild()) return;
  const config = getGuildConfig(interaction.guildId);
  if (!config) return interaction.reply({ content: 'This server is not configured.', flags: MessageFlags.Ephemeral });

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('shiftpanel:action:')) {
      const shiftModule = await import('./shift.js');
      return shiftModule.handleButton(interaction);
    }
    if (interaction.customId === 'shiftpanel:manage') {
      if (config.requiredManageRoleID && !interaction.member.permissions?.has(PermissionFlagsBits.Administrator) && !interaction.member.permissions?.has(PermissionFlagsBits.ManageGuild) && !interaction.member.roles?.cache?.has(config.requiredManageRoleID)) {
        return interaction.reply({ content: 'You do not have permission to manage shifts.', flags: MessageFlags.Ephemeral });
      }

      const db = readDb(interaction.guildId);
      const profile = db[interaction.user.id] ?? {
        totalShiftTime: 0,
        totalBreakTime: 0,
        currentStatus: 'OFFLINE',
        recentShifts: [],
        lastShiftEnded: null,
        currentShiftStart: null,
        currentBreakStart: null,
        sessionStart: null,
        sessionSeconds: 0,
      };

      const now = Date.now();
      const liveShiftSeconds = (Number(profile.totalShiftTime) || 0) +
        (profile.currentStatus === 'ONLINE' && profile.currentShiftStart
          ? Math.max(0, Math.floor((now - profile.currentShiftStart) / 1000))
          : 0);
      const liveBreakSeconds = (Number(profile.totalBreakTime) || 0) +
        (profile.currentStatus === 'BREAK' && profile.currentBreakStart
          ? Math.max(0, Math.floor((now - profile.currentBreakStart) / 1000))
          : 0);

      const statusText = profile.currentStatus === 'OFFLINE'
        ? 'Not currently on shift'
        : profile.currentStatus === 'BREAK'
          ? 'Currently on break'
          : 'Currently on shift';

      let components;
      try {
        components = fillTemplateValues(await loadTemplate(SHIFT_MANAGE_FILE), {
          status: statusText,
          shiftTime: duration(liveShiftSeconds),
          breakTime: duration(liveBreakSeconds),
          recentShifts: profile.recentShifts?.length ? profile.recentShifts.join('\n') : 'No recent shifts',
        });
      } catch (error) {
        return interaction.reply({ content: `Couldn't load ${SHIFT_MANAGE_FILE}: ${error.message}`, flags: MessageFlags.Ephemeral });
      }
      components = ensureManageButtons(components, profile, interaction.user.id);
      return interaction.reply({ components, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    if (interaction.customId === 'shiftpanel:leaderboard') return leaderboard(interaction);
    if (interaction.customId === 'shiftpanel:admin') {
      if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission to use the admin panel.', flags: MessageFlags.Ephemeral });
      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Shift Admin Panel'))
        .addActionRowComponents(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('shiftpanel:admin:add').setLabel('Add Time').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('shiftpanel:admin:remove').setLabel('Remove Time').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('shiftpanel:admin:wipe').setLabel('Wipe').setStyle(ButtonStyle.Secondary)));
      return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    if (interaction.customId === 'shiftpanel:admin:add' || interaction.customId === 'shiftpanel:admin:remove') {
      if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
      const type = interaction.customId.endsWith(':add') ? 'add' : 'remove';
      return interaction.reply({ components: [buildAdminSelect(type)], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    if (interaction.customId === 'shiftpanel:admin:wipe') {
      if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Confirm Shift Roster Wipe'))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('This will clear every member shift record. This cannot be undone.'))
        .addActionRowComponents(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('shiftpanel:admin:wipeconfirm').setLabel('Confirm Wipe').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('shiftpanel:admin:wipecancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)));
      return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    if (interaction.customId === 'shiftpanel:admin:wipeconfirm') {
      if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
      fs.mkdirSync(DATABASE_DIR, { recursive: true });
      fs.writeFileSync(dbPath(interaction.guildId), '{}');
      await refreshShiftPanel(interaction.client, interaction.guildId);
      return interaction.update({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent('## Shift Roster Wiped\nAll shift records were cleared.'))], flags: MessageFlags.IsComponentsV2 });
    }
    if (interaction.customId === 'shiftpanel:admin:wipecancel') {
      if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
      return interaction.update({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent('## Wipe Cancelled\nNo shift records were changed.'))], flags: MessageFlags.IsComponentsV2 });
    }
  }

  if (interaction.isUserSelectMenu() && interaction.customId.startsWith('shiftpanel:adminselect:')) {
    if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
    const type = interaction.customId.split(':')[2];
    const userId = interaction.values[0];
    return interaction.showModal(buildTimeModal(type, userId));
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith('shiftpanel:adminmodal:')) {
    if (!adminPermission(interaction, config)) return interaction.reply({ content: 'You do not have permission.', flags: MessageFlags.Ephemeral });
    const [, , type, userId] = interaction.customId.split(':');
    const raw = interaction.fields.getTextInputValue('amount').trim();
    let seconds = 0;
    if (/^\d+:\d{1,2}$/.test(raw)) {
      const [h, m] = raw.split(':').map(Number);
      seconds = h * 3600 + m * 60;
    } else if (/^\d+$/.test(raw)) seconds = Number(raw) * 60;
    else return interaction.reply({ content: 'Enter time as minutes or H:MM, for example 90 or 1:30.', flags: MessageFlags.Ephemeral });
    if (!seconds) return interaction.reply({ content: 'Time must be greater than zero.', flags: MessageFlags.Ephemeral });
    const db = readDb(interaction.guildId);
    const profile = db[userId] ?? { totalShiftTime: 0 };
    profile.totalShiftTime = type === 'add' ? (profile.totalShiftTime ?? 0) + seconds : Math.max(0, (profile.totalShiftTime ?? 0) - seconds);
    db[userId] = profile;
    fs.mkdirSync(DATABASE_DIR, { recursive: true });
    fs.writeFileSync(dbPath(interaction.guildId), JSON.stringify(db, null, 2));
    await refreshShiftPanel(interaction.client, interaction.guildId);
    return interaction.reply({ content: `${type === 'add' ? 'Added' : 'Removed'} ${duration(seconds)} ${type === 'add' ? 'to' : 'from'} <@${userId}>.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
}

export async function refreshShiftPanel(client, guildId) {
  try {
    if (!fs.existsSync(panelStatePath(guildId))) return;
    const state = JSON.parse(fs.readFileSync(panelStatePath(guildId), 'utf8'));
    const channel = await client.channels.fetch(state.channelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(state.messageId).catch(() => null);
    if (!message) return;
    await message.edit(await buildShiftPanel(guildId));
  } catch (error) {
    console.warn(`[SHIFT PANEL] Could not refresh panel: ${error.message}`);
  }
}

export async function buildShiftManagePayload(guildId, userId) {
  const db = readDb(guildId);
  const profile = db[userId] ?? {
    totalShiftTime: 0,
    totalBreakTime: 0,
    currentStatus: 'OFFLINE',
    recentShifts: [],
    lastShiftEnded: null,
    currentShiftStart: null,
    currentBreakStart: null,
    sessionStart: null,
    sessionSeconds: 0,
  };

  const now = Date.now();
  const liveShiftSeconds = (Number(profile.totalShiftTime) || 0) +
    (profile.currentStatus === 'ONLINE' && profile.currentShiftStart
      ? Math.max(0, Math.floor((now - profile.currentShiftStart) / 1000))
      : 0);
  const liveBreakSeconds = (Number(profile.totalBreakTime) || 0) +
    (profile.currentStatus === 'BREAK' && profile.currentBreakStart
      ? Math.max(0, Math.floor((now - profile.currentBreakStart) / 1000))
      : 0);

  const statusText = profile.currentStatus === 'OFFLINE'
    ? 'Not currently on shift'
    : profile.currentStatus === 'BREAK'
      ? 'Currently on break'
      : 'Currently on shift';

  let components = fillTemplateValues(await loadTemplate(SHIFT_MANAGE_FILE), {
    status: statusText,
    shiftTime: duration(liveShiftSeconds),
    breakTime: duration(liveBreakSeconds),
    recentShifts: profile.recentShifts?.length ? profile.recentShifts.join('\n') : 'No recent shifts',
  });
  components = ensureManageButtons(components, profile, userId);
  return { components, flags: MessageFlags.IsComponentsV2 };
}

export default {
  name: 'shiftpanel',
  description: 'Posts the shift dashboard.',
  async execute(message) {
    if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) return;
    try {
      const sent = await message.channel.send(await buildShiftPanel(message.guild.id));
      fs.mkdirSync(DATABASE_DIR, { recursive: true });
      fs.writeFileSync(panelStatePath(message.guild.id), JSON.stringify({ channelId: sent.channelId, messageId: sent.id }, null, 2));
    }
    catch (error) { await message.reply(`Couldn't post the shift panel: ${error.message}`).catch(() => {}); }
  },
};