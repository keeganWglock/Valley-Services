import { MessageFlags } from 'discord.js';

// ⚙️ MAKE SURE THIS ID MATCHES YOUR SERVER'S WELCOME CHANNEL PERFECTLY
const WELCOME_CHANNEL_ID = '1579676610171379745';

export default {
    name: 'guildMemberAdd',
    async execute(member) {
        const { guild } = member;
        const channel = guild.channels.cache.get(WELCOME_CHANNEL_ID);

        if (!channel) {
            return console.error(`[WELCOME ERROR] Channel ID ${WELCOME_CHANNEL_ID} not found.`);
        }

        // Clean plain text greeting replacing the old embed structure
        const welcomeText = `👋 Welcome ${member} to **${guild.name}**! We hope you enjoy your stay with us.`;

        try {
            await channel.send({
                components: [{
                    type: 17,
                    components: [
                        { type: 10, content: welcomeText },
                        { type: 14, spacing: 2 },
                        {
                            type: 1,
                            components: [
                                {
                                    type: 2,
                                    custom_id: 'welcome_member_count',
                                    label: `👥 ${guild.memberCount}`,
                                    style: 2,
                                    disabled: true
                                },
                                {
                                    type: 2,
                                    label: 'Dashboard',
                                    url: 'https://discord.com/channels/1563753563677794417/1563753565237940240',
                                    style: 5
                                }
                            ]
                        }
                    ]
                }],
                flags: MessageFlags.IsComponentsV2
            });
        } catch (error) {
            console.error('[WELCOME SYSTEM ERROR] Failed to send message:', error);
        }
    }
};


/*
====================================================================
📝 WELCOME SYSTEM REUSABLE PLACEHOLDERS CHEAT SHEET
====================================================================

You can use these data strings anywhere inside your welcome embed 
descriptions, titles, field names, or text content:

• \`\${member}\`           -> Pings the joining user (e.g., @Keegan)
• \`\${member.user.username}\` -> The plain text name of the user (e.g., keegan_dev)
• \`\${member.id}\`          -> The unique 18-digit Discord ID of the user
• \`\${guild.name}\`        -> The current name of your Discord server
• \`\${guild.memberCount}\`  -> The total member count after they join (e.g., 1450)

--------------------------------------------------------------------
🕒 DYNAMIC MARKDOWN TIMESTAMPS:
--------------------------------------------------------------------
Discord auto-translates these into the user's local timezone:

• Created Relative: \`<t:\${Math.floor(member.user.createdTimestamp / 1000)}:R>\`
  ↳ Displays as: "3 years ago" or "2 months ago"
  
• Created Full:     \`<t:\${Math.floor(member.user.createdTimestamp / 1000)}:F>\`
  ↳ Displays as: "Monday, June 15, 2023 4:30 PM"

====================================================================
*/
