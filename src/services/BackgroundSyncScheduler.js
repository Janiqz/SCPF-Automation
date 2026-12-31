class BackgroundSyncScheduler {
    constructor(client, rankSyncService, configManager) {
        this.client = client;
        this.rankSyncService = rankSyncService;
        this.configManager = configManager;
        this.intervals = new Map();
        this.running = new Set();
    }

    start() {
        console.log('[BackgroundSync] Starting scheduler...');

        const configs = this.configManager.getAllServerConfigs();

        for (const config of configs) {
            if (!this.client.guilds.cache.has(config.guildId)) continue;
            if (config.syncSettings && config.syncSettings.backgroundSyncEnabled) {
                this.scheduleGuild(config);
            }
        }

        console.log(`[BackgroundSync] Scheduled ${this.intervals.size} guilds for background sync`);
    }

    scheduleGuild(config) {
        const intervalMinutes = Math.max(1440, Number(config.syncSettings.syncIntervalMinutes) || 1440);
        const intervalMs = intervalMinutes * 60 * 1000;

        // Clear existing interval if any
        if (this.intervals.has(config.guildId)) {
            clearInterval(this.intervals.get(config.guildId));
        }

        // Schedule sync
        const run = async () => {
            if (this.running.has(config.guildId) || !this.client.guilds.cache.has(config.guildId)) return;
            this.running.add(config.guildId);
            console.log(`[BackgroundSync] Running scheduled sync for guild ${config.guildName || config.guildId}`);
            
            try {
                const result = await this.rankSyncService.syncAllInGuild(this.client, config.guildId);
                
                if (result.success) {
                    console.log(`[BackgroundSync] Completed for ${config.guildName || config.guildId}: ${result.results.synced} synced, ${result.results.failed} failed`);
                } else {
                    console.error(`[BackgroundSync] Failed for ${config.guildName || config.guildId}: ${result.error}`);
                }
            } catch (error) {
                console.error(`[BackgroundSync] Error syncing guild ${config.guildId}:`, error);
            } finally { this.running.delete(config.guildId); }
        };
        const intervalId = setInterval(run, intervalMs);
        if (this.rankSyncService.isMainScpGuild(config.guildId)) {
            clearTimeout(this.firstScan);
            this.firstScan = setTimeout(run,60000);
            this.firstScan.unref?.();
        }

        this.intervals.set(config.guildId, intervalId);

        console.log(`[BackgroundSync] Scheduled ${config.guildName || config.guildId} to sync every ${intervalMinutes} minutes`);
    }

    stop() {
        console.log('[BackgroundSync] Stopping scheduler...');

        for (const [guildId, intervalId] of this.intervals) {
            clearInterval(intervalId);
        }

        clearTimeout(this.firstScan);
        this.intervals.clear();
        console.log('[BackgroundSync] All intervals cleared');
    }

    reload() {
        console.log('[BackgroundSync] Reloading schedules...');
        this.stop();
        this.start();
    }

    getStatus() {
        return {
            activeSchedules: this.intervals.size,
            guilds: Array.from(this.intervals.keys())
        };
    }
}

module.exports = BackgroundSyncScheduler;
