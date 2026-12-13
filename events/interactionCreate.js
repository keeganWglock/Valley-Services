import { Events, MessageFlags } from 'discord.js';
import { handleButton as handleVerifyButton } from '../commands/verify.js';
import { handleButton as handleShiftButton, isShiftButton } from '../commands/shift.js';
import {
  handleButton as handleFeedbackButton,
  handleModal as handleFeedbackModal,
  isFeedbackInteraction,
} from '../commands/feedback.js';
import {
  handleButton as handleTrButton,
  handleModal as handleTrModal,
  isTrInteraction,
} from '../commands/tr.js';
import {
  handleButton as handleInfoButton,
  handleModal as handleInfoModal,
  isInfoInteraction,
} from '../commands/info.js';
import {
  handleShiftPanelInteraction,
  isShiftPanelInteraction,
} from '../commands/shiftpanel.js';
import {
  handleButton as handleLoaButton,
  isLoaInteraction,
} from '../commands/loa.js';
import {
  handleButton as handleAssistanceButton,
  isTicketInteraction,
} from '../commands/assistance.js';
import {
  handleDashboardButton,
  isDashboardInteraction,
} from '../commands/dashboard.js';

export default {
  name: Events.InteractionCreate,
  async execute(interaction) {
    try {
      if (interaction.isChatInputCommand()) {
        const command = interaction.client.slashCommands.get(interaction.commandName);
        if (command) await command.execute(interaction);
      } else if (interaction.isButton()) {
        if (isDashboardInteraction(interaction.customId)) await handleDashboardButton(interaction);
        else if (interaction.customId.startsWith('verify1:')) await handleVerifyButton(interaction);
        else if (isFeedbackInteraction(interaction.customId)) await handleFeedbackButton(interaction);
        else if (isTrInteraction(interaction.customId)) await handleTrButton(interaction);
        else if (isInfoInteraction(interaction.customId)) await handleInfoButton(interaction);
        else if (isShiftPanelInteraction(interaction.customId)) await handleShiftPanelInteraction(interaction);
        else if (isShiftButton(interaction.customId)) await handleShiftButton(interaction);
        else if (isLoaInteraction(interaction.customId)) await handleLoaButton(interaction);
        else if (isTicketInteraction(interaction.customId)) await handleAssistanceButton(interaction);
      } else if (interaction.isModalSubmit()) {
        if (isFeedbackInteraction(interaction.customId)) await handleFeedbackModal(interaction);
        else if (isTrInteraction(interaction.customId)) await handleTrModal(interaction);
        else if (isInfoInteraction(interaction.customId)) await handleInfoModal(interaction);
        else if (isShiftPanelInteraction(interaction.customId)) await handleShiftPanelInteraction(interaction);
        else if (isLoaInteraction(interaction.customId)) await handleLoaButton(interaction);
      } else if (interaction.isUserSelectMenu()) {
        if (isShiftPanelInteraction(interaction.customId)) await handleShiftPanelInteraction(interaction);
      } else if (interaction.isStringSelectMenu()) {
        if (isLoaInteraction(interaction.customId)) await handleLoaButton(interaction);
        else if (isTicketInteraction(interaction.customId)) await handleAssistanceButton(interaction);
      }
    } catch (error) {
      const staleInteraction = error?.code === 10062 || error?.code === 40060;
      if (staleInteraction) {
        console.warn('[INTERACTION] Interaction expired or was already acknowledged; ignoring it.');
        return;
      }
      console.error('[INTERACTION ERROR]', error);
      const payload = { content: '❌ Something went wrong handling that. Please try again.', flags: MessageFlags.Ephemeral };
      try {
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
        else await interaction.reply(payload);
      } catch {
        // Interaction expired - nothing else we can do.
      }
    }
  },
};
