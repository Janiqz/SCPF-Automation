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

    isConfigured() { return this.baseUrl.startsWith('https://') && this.secret.length >= 16; }

    async fetchIdentities(filters = {}) {
        if (!this.isConfigured()) throw new Error('Portal identity sync is not configured.');
        const identities = [];
        for (let offset=0; ; offset+=500) {
            const {data} = await axios.get(this.baseUrl+'/api/internal/roblox-identities', {
                params:{...filters,offset}, headers:{Authorization:'Bearer '+this.secret},
                timeout:15000, maxRedirects:0
            });
            if (!Array.isArray(data?.identities)) throw Error('Invalid portal identity response');
            identities.push(...data.identities);
            if (filters.discordId || data.identities.length !== 500) return identities;
        }
    }

    async find(discordId) {
        return (await this.fetchIdentities({discordId})).find(row => row.discord_id === discordId) || null;
    }

    async verificationFor(discordId) {
        const existing = this.database.getVerification(discordId);
        if (!this.isConfigured()) return existing;
        const identity = await this.find(discordId);
        if (!identity) return null;
        if (String(existing?.roblox_id) !== String(identity.roblox_user_id)
            || existing.roblox_username !== identity.roblox_username) {
            await this.importIdentity(identity);
        }
        return this.database.getVerification(discordId);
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
        const now = Date.now();
        const full = !this.lastFull || now-this.lastFull >= 86400000;
        // Overlap catches links committed while the previous page was in flight.
        const identities = await this.fetchIdentities(full ? {} : {since:new Date(this.lastCheck-60000).toISOString()});
        if (full) this.lastFull = now;
        this.lastCheck = now;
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
            if (!this.client.guilds.cache.has(config.guildId)) continue;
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
