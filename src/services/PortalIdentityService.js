const axios = require('axios');

class PortalIdentityService {
    constructor(database, client, rankSyncService, configManager) {
        this.database = database;
        this.client = client;
        this.rankSyncService = rankSyncService;
        this.configManager = configManager;
        this.baseUrl = String(process.env.QUOTA_API_URL || '').replace(/\/+$/, '');
        this.secret = process.env.QUOTA_BOT_SECRET || '';
        this.timer = null;
    }

    isConfigured() { return Boolean(this.baseUrl && this.secret); }

    async fetchIdentities() {
        if (!this.isConfigured()) throw new Error('Portal identity sync is not configured.');
        // On-demand verification and the scheduled import can share an in-flight snapshot.
        if (this.loading) return this.loading;
        this.loading = axios.get(`${this.baseUrl}/api/internal/roblox-identities`, {
            headers: { Authorization: `Bearer ${this.secret}` },
            timeout: 15000,
            maxRedirects: 0
        }).then(response => Array.isArray(response.data.identities) ? response.data.identities : [])
            .finally(() => { this.loading = null; });
        return this.loading;
    }

    async find(discordId) {
        return (await this.fetchIdentities()).find(row => row.discord_id === discordId) || null;
    }

    async importIdentity(identity) {
        this.database.setVerification(identity.discord_id, identity.roblox_user_id, identity.roblox_username);
    }

    async refresh() {
        if (this.refreshing) return this.refreshing;
        this.refreshing = this.syncChanges().finally(() => { this.refreshing = null; });
        return this.refreshing;
    }

    async syncChanges() {
        const identities = await this.fetchIdentities();
        const changedIdentities = [];
        for (const identity of identities) {
            const existing = this.database.getVerification(identity.discord_id);
            if (!existing || String(existing.roblox_id) !== String(identity.roblox_user_id)
                || existing.roblox_username !== identity.roblox_username) {
                await this.importIdentity(identity);
                changedIdentities.push(identity);
            }
        }
        if (!changedIdentities.length) return;

        for (const config of this.configManager.getAllServerConfigs()) {
            for (const identity of changedIdentities) {
                const result = await this.rankSyncService.syncUserInGuild(
                    this.client,
                    config.guildId,
                    identity.discord_id
                );
                if (!result.success && result.error !== 'Member not found in guild') {
                    console.warn(`[PortalIdentity] Could not sync ${identity.discord_id} in ${config.guildId}: ${result.error}`);
                }
            }
        }
        console.log(`[PortalIdentity] Imported and synced ${changedIdentities.length} new or changed portal link(s).`);
    }

    start() {
        if (!this.isConfigured() || this.timer) return;
        this.refresh().catch(error => console.error('[PortalIdentity] Initial sync failed:', error.message));
        this.timer = setInterval(() => this.refresh().catch(error => console.error('[PortalIdentity] Sync failed:', error.message)), 180 * 1000);
        this.timer.unref?.();
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

module.exports = PortalIdentityService;
