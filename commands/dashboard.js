import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { loadTemplate } from '../utils/components.js';

const CONTRACTS_ID = 'p_381311570988240897';
const POSITIONS_ID = 'p_381314810186305538';

export function isDashboardInteraction(customId) {
  return customId === CONTRACTS_ID || customId === POSITIONS_ID;
}

export async function handleDashboardButton(interaction) {
  if (!isDashboardInteraction(interaction.customId)) return false;

  const templateFile = interaction.customId === CONTRACTS_ID
    ? 'dashboardcontractsmessage.json'
    : 'dashboardpositionsmessage.json';

  try {
    const components = await loadTemplate(templateFile);
    await interaction.reply({
      components,
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  } catch (error) {
    await interaction.reply({
      content: `❌ Couldn't load the dashboard content: ${error.message}`,
      flags: MessageFlags.Ephemeral,
    });
  }

  return true;
}

export default {
  name: 'dashboard',
  aliases: [],
  description: 'Posts the Valley Services dashboard.',
  async execute(message) {
    if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) return;

    try {
      const components = await loadTemplate('dashboardmessage.json');
      await message.channel.send({
        components,
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (error) {
      await message.reply(`Couldn't post the dashboard: ${error.message}`).catch(() => {});
    }
  },
};
