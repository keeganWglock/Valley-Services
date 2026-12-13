import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { getGuildConfig } from '../utils/config.js';
import { canUseStaffCommands } from '../utils/permissions.js';
import { postNotice } from '../utils/components.js';

const RANKING_CHANNEL_ID = '1579677411958591608';
const RANKING_LOG_CHANNEL_ID = '1579687171852472560';

export default {
  data: new SlashCommandBuilder()
    .setName('ranking')
    .setDescription('Post a ranking notice and update the employee role.')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((o) => o.setName('employee').setDescription('The employee whose rank is changing.').setRequired(true))
    .addStringOption((o) => o
      .setName('what_type_of_ranking')
      .setDescription('Select whether this employee is being promoted or demoted.')
      .setRequired(true)
      .addChoices(
        { name: 'Promotion', value: 'promotion' },
        { name: 'Demotion', value: 'demotion' },
      ))
    .addStringOption((o) => o.setName('reason').setDescription('Reason for the rank change.').setRequired(true).setMaxLength(1000))
    .addRoleOption((o) => o.setName('new_rank').setDescription('Their new rank. Required for promotions only.').setRequired(false))
    .addStringOption((o) => o.setName('new_callsign').setDescription('Their new callsign. Promotion only.').setRequired(false).setMaxLength(100)),

  async execute(interaction) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
    }
    if (!canUseStaffCommands(interaction.member, getGuildConfig(interaction.guildId))) {
      return interaction.reply({ content: "You don't have permission to change rankings.", flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const employee = interaction.options.getUser('employee', true);
    const rankingType = interaction.options.getString('what_type_of_ranking', true);
    const rank = interaction.options.getRole('new_rank', false);
    const callsign = interaction.options.getString('new_callsign', false);
    const reason = interaction.options.getString('reason', true);

    if (rankingType === 'promotion' && !rank) {
      return interaction.editReply({ content: '❌ New rank is required for a promotion.' });
    }
    if (rankingType === 'promotion' && !callsign) {
      return interaction.editReply({ content: '❌ New callsign is required for a promotion.' });
    }
    if (rankingType === 'demotion' && rank) {
      return interaction.editReply({ content: '❌ New rank is not used for a demotion.' });
    }

    let member;
    try {
      member = await interaction.guild.members.fetch(employee.id);
    } catch {
      return interaction.editReply({ content: '❌ That employee could not be found in this server.' });
    }

    const highestRank = member.roles.cache
      .filter((role) => role.id !== interaction.guild.id && !role.managed)
      .sort((a, b) => b.position - a.position)
      .first() ?? null;

    try {
      if (rankingType === 'promotion') {
        if (highestRank) await member.roles.remove(highestRank);
        await member.roles.add(rank);
      } else {
        if (!highestRank) {
          return interaction.editReply({ content: '❌ This employee does not have a removable rank.' });
        }
        await member.roles.remove(highestRank);
      }
    } catch (error) {
      console.error('[RANKING] Failed to update roles:', error);
      return interaction.editReply({ content: `❌ Couldn't update the employee's roles: ${error.message}` });
    }

    if (rankingType === 'promotion') {
      return postNotice({
        interaction,
        templateFile: 'promotionmessage.json',
        label: 'promotion',
        channelId: RANKING_CHANNEL_ID,
        logChannelId: RANKING_LOG_CHANNEL_ID,
        mentionUserIds: [employee.id],
        fields: {
          Employee: `<@${employee.id}>`,
          Reason: reason,
          'New Rank': `<@&${rank.id}>`,
          'New Callsign': callsign,
        },
      });
    }

    return postNotice({
      interaction,
      templateFile: 'demotionmessage.json',
      label: 'demotion',
      channelId: RANKING_CHANNEL_ID,
      logChannelId: RANKING_LOG_CHANNEL_ID,
      mentionUserIds: [employee.id],
      fields: {
        Employee: `<@${employee.id}>`,
        Reason: reason,
        'Former Rank': `<@&${highestRank.id}>`,
      },
    });
  },
};
