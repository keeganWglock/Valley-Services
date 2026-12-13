import {
  AuditLogEvent,
  ChannelType,
  EmbedBuilder,
  Events,
  PermissionFlagsBits,
} from 'discord.js';
import { ignoredDeletes } from '../utils/state.js';

const messageCache = new Map();
const MESSAGE_CACHE_LIMIT = 2000;

function rememberMessage(message) {
  if (!message?.id || !message.guild) return;
  messageCache.set(message.id, {
    content: typeof message.content === 'string' ? message.content : '',
    author: message.author ? {
      id: message.author.id,
      username: message.author.username,
      bot: message.author.bot,
      displayAvatarURL: message.author.displayAvatarURL?.(),
    } : null,
    attachments: message.attachments?.map((a) => ({ name: a.name, url: a.url })) ?? [],
  });
  if (messageCache.size > MESSAGE_CACHE_LIMIT) {
    const oldestId = messageCache.keys().next().value;
    if (oldestId) messageCache.delete(oldestId);
  }
}

// Server log channel ID: set SERVER_LOG_CHANNEL_ID in .env, or add a channel
// named server-logs, audit-logs, mod-log, or logs as a fallback.
const SERVER_LOG_CHANNEL_ID = process.env.SERVER_LOG_CHANNEL_ID?.trim() || '';

const COLORS = {
  green: 0x57f287,
  red: 0xed4245,
  yellow: 0xfee75c,
  blue: 0x5865f2,
  orange: 0xe67e22,
  grey: 0x95a5a6,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const unix = (ms) => Math.floor(ms / 1000);
const stamp = (ms) => `<t:${unix(ms)}:F> (<t:${unix(ms)}:R>)`;

function trunc(value, max = 1000) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
const fieldValue = (value, max = 1000) => trunc(value, max) || '*(none)*';

function baseEmbed({ title, description, color, user, footer }) {
  const embed = new EmbedBuilder().setTitle(trunc(title, 250)).setColor(color).setTimestamp();
  if (description) embed.setDescription(trunc(description, 4000));
  if (user) {
    embed.setAuthor({ name: trunc(user.username ?? 'Unknown', 250), iconURL: user.displayAvatarURL?.() });
  }
  if (footer) embed.setFooter({ text: trunc(footer, 2000) });
  return embed;
}

const isValidId = (id) => /^\d{17,20}$/.test(id);
let cachedChannel = null;

async function getLogChannel(client) {
  if (!client?.guilds) return null;
  if (cachedChannel) return cachedChannel;

  if (isValidId(SERVER_LOG_CHANNEL_ID)) {
    const configured = await client.channels.fetch(SERVER_LOG_CHANNEL_ID).catch(() => null);
    if (configured?.isTextBased?.() && typeof configured.send === 'function') {
      cachedChannel = configured;
      return cachedChannel;
    }
  }

  const names = new Set(['server-logs', 'audit-logs', 'mod-log', 'logs']);
  for (const guild of client.guilds.cache.values()) {
    const found = guild.channels.cache.find((channel) =>
      channel.isTextBased?.() && typeof channel.send === 'function' && names.has(channel.name.toLowerCase())
    );
    if (found) {
      cachedChannel = found;
      console.log(`[SERVER LOG] Using #${found.name} (${found.id}) for server logs.`);
      return cachedChannel;
    }
  }
  return null;
}

async function sendLog(guild, embed) {
  try {
    const channel = await getLogChannel(guild.client);
    // Only log events from the server that owns the log channel.
    if (!channel || channel.guildId !== guild.id) return;
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('[SERVER LOG] Failed to send log:', error.message);
  }
}

// Best-effort "who did it" lookup. Returns the audit log entry or null.
async function findAuditEntry(guild, type, targetId, { maxAgeMs = 10_000, match } = {}) {
  try {
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
    const logs = await guild.fetchAuditLogs({ type, limit: 8 });
    return (
      logs.entries.find(
        (entry) =>
          entry.targetId === targetId &&
          Date.now() - entry.createdTimestamp < maxAgeMs &&
          (!match || match(entry)),
      ) ?? null
    );
  } catch {
    return null;
  }
}

function addExecutor(embed, entry, label = 'Done by') {
  if (!entry) return;
  if (entry.executor) embed.addFields({ name: label, value: `<@${entry.executor.id}> (${trunc(entry.executor.username, 80)})`, inline: true });
  if (entry.reason) embed.addFields({ name: 'Reason', value: fieldValue(entry.reason), inline: false });
}

const channelTypeName = (type) => ChannelType[type] ?? 'Unknown';

// ---------------------------------------------------------------------------
// Event registration
// ---------------------------------------------------------------------------
function register(client) {
  if (!isValidId(SERVER_LOG_CHANNEL_ID)) {
    console.log('[SERVER LOG] SERVER_LOG_CHANNEL_ID is not set; looking for a server-logs/audit-logs/mod-log/logs channel.');
  }

  // Keep a local copy of recent messages so partial delete events still reveal text.
  client.on(Events.MessageCreate, (message) => {
    rememberMessage(message);
  });

  client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
    rememberMessage(newMessage);
  });

  // Wraps every handler so one bad event can never crash the bot.
  const on = (eventName, handler) => {
    client.on(eventName, async (...args) => {
      try {
        await handler(...args);
      } catch (error) {
        console.error(`[SERVER LOG] Error in ${eventName}:`, error);
      }
    });
  };

  // ----- Members -----------------------------------------------------------
  on(Events.GuildMemberAdd, async (member) => {
    const embed = baseEmbed({
      title: 'Member Joined',
      description: `${member} (${member.user.username}) joined the server.`,
      color: COLORS.green,
      user: member.user,
      footer: `User ID: ${member.id}`,
    })
      .setThumbnail(member.user.displayAvatarURL())
      .addFields(
        { name: 'Account Created', value: stamp(member.user.createdTimestamp), inline: false },
        { name: 'Member Count', value: String(member.guild.memberCount), inline: true },
      );
    await sendLog(member.guild, embed);
  });

  on(Events.GuildMemberRemove, async (member) => {
    await sleep(1000); // give the audit log a moment to catch up
    const guild = member.guild;

    // Bans log themselves through guildBanAdd.
    if (await findAuditEntry(guild, AuditLogEvent.MemberBanAdd, member.id)) return;
    const kick = await findAuditEntry(guild, AuditLogEvent.MemberKick, member.id);

    const embed = baseEmbed({
      title: kick ? 'Member Kicked' : 'Member Left',
      description: `${member.user ?? `<@${member.id}>`} (${member.user?.username ?? 'unknown'}) ${kick ? 'was kicked from' : 'left'} the server.`,
      color: kick ? COLORS.orange : COLORS.red,
      user: member.user,
      footer: `User ID: ${member.id}`,
    });
    if (member.user) embed.setThumbnail(member.user.displayAvatarURL());
    if (member.joinedTimestamp) embed.addFields({ name: 'Joined', value: stamp(member.joinedTimestamp), inline: false });

    const roles = member.roles?.cache.filter((role) => role.id !== guild.id).map((role) => `<@&${role.id}>`) ?? [];
    if (roles.length) embed.addFields({ name: 'Roles', value: fieldValue(roles.join(' ')), inline: false });
    addExecutor(embed, kick, 'Kicked by');
    await sendLog(guild, embed);
  });

  on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
    if (oldMember.partial) return; // nothing to compare against
    const guild = newMember.guild;
    const user = newMember.user;

    // Roles
    const added = newMember.roles.cache.filter((role) => !oldMember.roles.cache.has(role.id));
    const removed = oldMember.roles.cache.filter((role) => !newMember.roles.cache.has(role.id));
    if (added.size || removed.size) {
      const entry = await findAuditEntry(guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
      const embed = baseEmbed({
        title: 'Member Roles Updated',
        description: `${newMember} (${user.username})`,
        color: COLORS.blue,
        user,
        footer: `User ID: ${newMember.id}`,
      });
      if (added.size) embed.addFields({ name: 'Roles Added', value: fieldValue(added.map((r) => `<@&${r.id}>`).join(' ')), inline: false });
      if (removed.size) embed.addFields({ name: 'Roles Removed', value: fieldValue(removed.map((r) => `<@&${r.id}>`).join(' ')), inline: false });
      addExecutor(embed, entry, 'Changed by');
      await sendLog(guild, embed);
    }

    // Nickname
    if (oldMember.nickname !== newMember.nickname) {
      const entry = await findAuditEntry(guild, AuditLogEvent.MemberUpdate, newMember.id);
      const embed = baseEmbed({
        title: 'Nickname Changed',
        description: `${newMember} (${user.username})`,
        color: COLORS.blue,
        user,
        footer: `User ID: ${newMember.id}`,
      }).addFields(
        { name: 'Before', value: fieldValue(oldMember.nickname ?? '*(no nickname)*'), inline: true },
        { name: 'After', value: fieldValue(newMember.nickname ?? '*(no nickname)*'), inline: true },
      );
      addExecutor(embed, entry, 'Changed by');
      await sendLog(guild, embed);
    }

    // Timeouts
    const oldUntil = oldMember.communicationDisabledUntilTimestamp ?? null;
    const newUntil = newMember.communicationDisabledUntilTimestamp ?? null;
    if (oldUntil !== newUntil) {
      const timedOut = newUntil && newUntil > Date.now();
      const cleared = !newUntil && oldUntil && oldUntil > Date.now();
      if (timedOut || cleared) {
        const entry = await findAuditEntry(guild, AuditLogEvent.MemberUpdate, newMember.id);
        const embed = baseEmbed({
          title: timedOut ? 'Member Timed Out' : 'Timeout Removed',
          description: `${newMember} (${user.username})`,
          color: timedOut ? COLORS.orange : COLORS.green,
          user,
          footer: `User ID: ${newMember.id}`,
        });
        if (timedOut) embed.addFields({ name: 'Timed Out Until', value: stamp(newUntil), inline: false });
        addExecutor(embed, entry, timedOut ? 'Timed out by' : 'Removed by');
        await sendLog(guild, embed);
      }
    }
  });

  on(Events.UserUpdate, async (oldUser, newUser) => {
    if (oldUser.partial) return;
    const changes = [];
    if (oldUser.username !== newUser.username) changes.push({ name: 'Username', value: `${fieldValue(oldUser.username, 400)} → ${fieldValue(newUser.username, 400)}` });
    if (oldUser.globalName !== newUser.globalName) changes.push({ name: 'Display Name', value: `${fieldValue(oldUser.globalName ?? '*(none)*', 400)} → ${fieldValue(newUser.globalName ?? '*(none)*', 400)}` });
    if (oldUser.avatar !== newUser.avatar) changes.push({ name: 'Avatar', value: 'Profile picture changed.' });
    if (!changes.length) return;

    for (const guild of client.guilds.cache.values()) {
      if (!guild.members.cache.has(newUser.id)) continue;
      const embed = baseEmbed({
        title: 'User Updated',
        description: `<@${newUser.id}> (${newUser.username})`,
        color: COLORS.blue,
        user: newUser,
        footer: `User ID: ${newUser.id}`,
      })
        .setThumbnail(newUser.displayAvatarURL())
        .addFields(changes.map((change) => ({ ...change, inline: false })));
      await sendLog(guild, embed);
    }
  });

  // ----- Bans --------------------------------------------------------------
  on(Events.GuildBanAdd, async (ban) => {
    await sleep(1000);
    if (ban.partial) await ban.fetch().catch(() => null);
    const entry = await findAuditEntry(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
    const embed = baseEmbed({
      title: 'Member Banned',
      description: `${ban.user} (${ban.user.username}) was banned.`,
      color: COLORS.red,
      user: ban.user,
      footer: `User ID: ${ban.user.id}`,
    }).setThumbnail(ban.user.displayAvatarURL());
    if (ban.reason && !entry?.reason) embed.addFields({ name: 'Reason', value: fieldValue(ban.reason), inline: false });
    addExecutor(embed, entry, 'Banned by');
    await sendLog(ban.guild, embed);
  });

  on(Events.GuildBanRemove, async (ban) => {
    await sleep(1000);
    const entry = await findAuditEntry(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
    const embed = baseEmbed({
      title: 'Member Unbanned',
      description: `${ban.user} (${ban.user.username}) was unbanned.`,
      color: COLORS.green,
      user: ban.user,
      footer: `User ID: ${ban.user.id}`,
    }).setThumbnail(ban.user.displayAvatarURL());
    addExecutor(embed, entry, 'Unbanned by');
    await sendLog(ban.guild, embed);
  });

  // ----- Messages ----------------------------------------------------------
  on(Events.MessageDelete, async (message) => {
    if (!message.guild) return;
    if (ignoredDeletes.delete(message.id)) return;
    if (message.author?.id === client.user.id) return;
    const channel = await getLogChannel(client);
    if (channel && message.channelId === channel.id) return;

    if (message.partial) await message.fetch().catch(() => null);
    const cached = messageCache.get(message.id);

    const embed = baseEmbed({
      title: 'Message Deleted',
      description: (!message.content && !cached?.content) ? '*No cached text was available for this message.*' : null,
      color: COLORS.red,
      user: message.author ?? undefined,
      footer: `Message ID: ${message.id}`,
    }).addFields({ name: 'Channel', value: `<#${message.channelId}>`, inline: true });

    if (message.author) {
      embed.addFields({ name: 'Author', value: `<@${message.author.id}> (${trunc(message.author.username, 80)})`, inline: true });
    } else if (cached?.author) {
      embed.addFields({ name: 'Author', value: `<@${cached.author.id}> (${trunc(cached.author.username, 80)})`, inline: true });
    }

    const content = message.content || cached?.content;
    if
