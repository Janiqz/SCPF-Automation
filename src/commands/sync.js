const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('sync')
        .setDescription('Manually sync your Roblox rank and roles'),

    async execute(interaction, { database, robloxService, rankSyncService, configManager, portalIdentities }) {
        await interaction.deferReply({ flags: 64 }); // 64 = ephemeral flag

        try {
            // Check if server is configured
            if (!configManager.hasServerConfig(interaction.guildId)) {
                return interaction.editReply({
                    content: '❌ This server is not configured for rank syncing. Please contact an administrator.'
                });
            }

            // Check if user is verified
            await interaction.editReply({content:'Checking the personnel panel link…'});
            const verification = portalIdentities
                ? await portalIdentities.verificationFor(interaction.user.id)
                : database.getVerification(interaction.user.id);
            if (!verification) {
                return interaction.editReply({
                    content: '❌ You are not verified. Use `/verify` to link your Roblox account first.'
                });
            }

            await interaction.editReply({content:'Checking the linked Roblox account and current roles…'});

            const syncResult = await rankSyncService.syncUserInGuild(
                interaction.client,
                interaction.guildId,
                interaction.user.id
            );

            if (!syncResult.success) {
                return interaction.editReply({
                    content: `❌ Failed to sync: ${syncResult.error}`
                });
            }

            // Create success embed
            const embed = new EmbedBuilder()
                .setColor(0x00ff00)
                .setTitle('✅ Sync Successful')
                .setDescription(`Checked membership and roles for **${verification.roblox_username}**`)
                .addFields(
                    {
                        name: 'Current Rank',
                        value: `${syncResult.roleName} (rank ${syncResult.rank})`,
                        inline: true
                    }
                )
                .setTimestamp();

            if (syncResult.departments) {
                embed.addFields({name:'Department notifications', value:syncResult.departments.warning || (syncResult.departments.subscribed
                    ? syncResult.departments.count+' department role(s) active'
                    : 'Off. Turn on session notifications in the site feed.')});
            }

            if (syncResult.rankChanged) {
                embed.addFields({
                    name: 'Rank Changed',
                    value: `Changed from ${syncResult.previousRank} to ${syncResult.rank}`,
                    inline: true
                });
            }

            if (syncResult.rolesUpdated) {
                embed.addFields({
                    name: 'Roles',
                    value: '✓ Updated',
                    inline: true
                });
            }

            if (syncResult.nicknameIssue) {
                const suggestion = syncResult.suggestedNickname ? '\nSet your nickname to `'+syncResult.suggestedNickname+'`.' : '';
                embed.addFields({name:'Nickname unchanged',value:syncResult.nicknameIssue+suggestion});
            } else if (syncResult.nicknameUpdated) {
                embed.addFields({
                    name: 'Nickname',
                    value: '✓ Updated',
                    inline: true
                });
            }

            void interaction.client.foundationLive?.refresh(interaction.user.id);
            await interaction.editReply({ content:null, embeds: [embed] });

        } catch (error) {
            console.error('[Sync Command] Error:', error);
            await interaction.editReply({
                content: '❌ An error occurred during sync. Please try again later.'
            });
        }
    }
};
