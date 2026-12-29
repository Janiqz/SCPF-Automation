const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle
} = require('discord.js');
const Site = require('./SiteFeed');
const activityConfig = require('../../config/activity.json');
const { resolveEmbedImage } = require('../utils/embedImage');

const DEFAULT_REFRESH_MS = 30 * 1000;
const DEFAULT_STALE_SECONDS = 120;
const ALERT_COOLDOWN_SECONDS = 30 * 60;

function numeric(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function buildConfiguredMention(template = {}) {
    const mode = String(template.notifyMode || 'none').toLowerCase();
    if (mode === 'everyone') {
        return { content: '@everyone', allowedMentions: { parse: ['everyone'], roles: [] } };
    }
    if (mode === 'role' && /^\d{16,20}$/.test(String(template.notifyRoleId || ''))) {
        const roleId = String(template.notifyRoleId);
        return { content: `<@&${roleId}>`, allowedMentions: { parse: [], roles: [roleId] } };
    }
    return { content: '', allowedMentions: { parse: [], roles: [] } };
}

function getScpSummary(components) {
    const tracked = [];
    const breached = [];
    const incidents = [];
    for (const [key, state] of Object.entries(components)) {
        if (!key.startsWith('SCP:') || !state || typeof state !== 'object') continue;
        const name = key.slice(4);
        tracked.push(name);
        if (state.Status === 'breached' || state.Status === 'displaced') breached.push(name);
        if (state.Status === 'outbreak') incidents.push(`${name} outbreak`);
    }
    return { tracked, breached, incidents };
}

function summarizeSnapshot(snapshot, nowSeconds = Math.floor(Date.now() / 1000), staleSeconds = DEFAULT_STALE_SECONDS) {
    const components = snapshot.Components || {};
    const lights = components.Lights || {};
    const cafeteria = components.Cafeteria || {};
    const alarms = components.Alarms || {};
    const elevators = components.Elevators || {};
    const scanners = components.Scanners || {};
    const paidRiot = components.PaidRiot || {};
    const scps = getScpSummary(components);
    const updatedAt = numeric(snapshot.UpdatedAt);
    const age = updatedAt > 0 ? Math.max(0, nowSeconds - updatedAt) : Infinity;
    const stale = age > staleSeconds;
    const activeAlarm = typeof alarms.ActivePanelId === 'string' ? alarms.ActivePanelId : '';
    const brokenLights = numeric(lights.BrokenCount);
    const totalLights = numeric(lights.TotalLights || lights.TotalCount);
    const stock = numeric(cafeteria.TotalStock);
    const capacity = numeric(cafeteria.TotalCapacity);
    const brokenElevators = numeric(elevators.BrokenCount);
    const disabledElevators = numeric(elevators.DisabledCount);
    const totalElevators = numeric(elevators.TotalElevators);
    const brokenScanners = numeric(scanners.BrokenCount);
    const totalScanners = numeric(scanners.TotalScanners || scanners.TotalCount);
    const thresholds = activityConfig.facilityHealth || {};
    const lightsDegradedAt = Math.max(1, numeric(thresholds.brokenLightsDegraded, 40));
    const elevatorsDegradedAt = Math.max(1, numeric(thresholds.brokenElevatorsDegraded, 1));
    const stockRatioDegradedAt = Math.min(1, Math.max(0, numeric(thresholds.cafeteriaStockRatioDegraded, 0.1)));
    const lowStock = capacity > 0 && stock / capacity <= stockRatioDegradedAt;

    let level = 'stable';
    if (activeAlarm || scps.breached.length > 0 || scps.incidents.length > 0) level = 'critical';
    else if (brokenLights >= lightsDegradedAt
        || brokenElevators >= elevatorsDegradedAt
        || lowStock) level = 'degraded';

    return {
        level,
        stale,
        age,
        updatedAt,
        playerCount: numeric(snapshot.PlayerCount),
        placeId: String(snapshot.PlaceId || ''),
        jobId: String(snapshot.JobId || ''),
        revision: numeric(snapshot.Revision),
        activeAlarm,
        brokenLights,
        totalLights,
        stock,
        capacity,
        brokenElevators,
        disabledElevators,
        totalElevators,
        brokenScanners,
        totalScanners,
        paidRiot: {
            active: paidRiot.Active === true,
            startedAt: numeric(paidRiot.StartedAt),
            endsAt: numeric(paidRiot.EndsAt)
        },
        scps
    };
}

function formatAlarmName(panelId) {
    if (!panelId) return 'No active alarm';
    return panelId
        .replace(/Panel$/, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .trim();
}

function buildMessage(snapshot, nowSeconds, activity) {
    const summary = summarizeSnapshot(snapshot, nowSeconds);
    const actionRow = new ActionRowBuilder();
    if (summary.placeId) {
        const joinUrl = summary.stale || !summary.jobId
            ? `https://www.roblox.com/games/start?placeId=${encodeURIComponent(summary.placeId)}`
            : `https://www.roblox.com/games/start?placeId=${encodeURIComponent(summary.placeId)}&gameInstanceId=${encodeURIComponent(summary.jobId)}`;
        actionRow.addComponents(
            new ButtonBuilder().setLabel('Join Area 37').setStyle(ButtonStyle.Link).setURL(joinUrl)
        );
    }
    if (typeof activityConfig.subscriberRoleId === 'string'
        && /^\d{16,20}$/.test(activityConfig.subscriberRoleId)) {
        actionRow.addComponents(
            new ButtonBuilder()
                .setCustomId('facility_toggle_session_notifications')
                .setLabel('Toggle session alerts')
                .setStyle(ButtonStyle.Secondary)
        );
    }
    return { ...Site.feed(summary, activity, formatAlarmName(summary.activeAlarm), actionRow), summary };
}

class FacilityStatusPublisher {
    constructor(client, stateService, configManager, database, options = {}) {
        this.client = client;
        this.stateService = stateService;
        this.configManager = configManager;
        this.database = database;
        this.interval = null;
        this.refreshMs = Math.max(15000, numeric(options.refreshMs || process.env.FACILITY_STATUS_REFRESH_SECONDS, 30) * (options.refreshMs ? 1 : 1000));
        this.observedLevels = new Map();
        this.refreshInProgress = false;
        this.lastSnapshot = null;
        this.persistenceRestored = false;
        this.existingFeedsRecovered = false;
    }

    start() {
        if (this.interval) return;
        this.restorePersistentSettings();
        this.refreshAll().catch(error => console.error('[FacilityStatus] Initial refresh failed:', error.message));
        this.interval = setInterval(() => {
            this.refreshAll().catch(error => console.error('[FacilityStatus] Refresh failed:', error.message));
        }, this.refreshMs);
    }

    restorePersistentSettings() {
        if (this.persistenceRestored || !this.database) return;
        this.persistenceRestored = true;
        for (const config of this.configManager.getAllServerConfigs()) {
            const saved = this.database.getFacilityStatusMessage(config.guildId);
            if (!saved) continue;
            config.facilityStatus = {
                ...(config.facilityStatus || {}),
                enabled: Number(saved.enabled) === 1,
                channelId: String(saved.channel_id),
                messageId: String(saved.message_id)
            };
        }
    }

    persistMessage(config, enabled = true) {
        if (!this.database || !config.facilityStatus) return;
        const settings = config.facilityStatus;
        if (!settings.channelId || !settings.messageId) return;
        const saved = this.database.getFacilityStatusMessage(config.guildId);
        if (saved
            && String(saved.channel_id) === String(settings.channelId)
            && String(saved.message_id) === String(settings.messageId)
            && Number(saved.enabled) === (enabled ? 1 : 0)) return;
        this.database.setFacilityStatusMessage(
            config.guildId,
            String(settings.channelId),
            String(settings.messageId),
            enabled
        );
    }

    async recoverExistingFeeds() {
        if (this.existingFeedsRecovered || !this.database) return;
        this.existingFeedsRecovered = true;
        for (const config of this.configManager.getAllServerConfigs()) {
            const settings = config.facilityStatus;
            if (!settings || !settings.channelId || this.database.getFacilityStatusMessage(config.guildId)) continue;
            try {
                const channel = await this.client.channels.fetch(settings.channelId);
                if (!channel || !channel.isTextBased()) continue;
                const message = await this.findStatusMessage(channel, settings.messageId);
                if (!message) continue;
                settings.enabled = true;
                settings.messageId = message.id;
                this.persistMessage(config, true);
                console.log(`[FacilityStatus] Restored existing feed message for guild ${config.guildId}.`);
            } catch (error) {
                console.warn(`[FacilityStatus] Existing feed recovery failed for ${config.guildId}:`, error.message);
            }
        }
    }

    stop() {
        if (this.interval) clearInterval(this.interval);
        this.interval = null;
    }

    async refreshAll() {
        if (this.refreshInProgress) return;
        this.refreshInProgress = true;
        try {
            await this.recoverExistingFeeds();
            const configs = this.configManager.getAllServerConfigs()
                .filter(config => config.facilityStatus && config.facilityStatus.enabled);
            if (!configs.length || !this.stateService.isConfigured()) return;
            let snapshot;
            try {
                snapshot = await this.stateService.fetchSnapshot();
                this.lastSnapshot = snapshot;
            } catch (error) {
                if (!this.lastSnapshot) throw error;
                snapshot = this.lastSnapshot;
                console.warn('[FacilityStatus] Using the last verified snapshot:', error.message);
            }
            const results = await Promise.allSettled(configs.map(config => this.publish(config, snapshot)));
            for (const result of results) {
                if (result.status === 'rejected') {
                    console.error('[FacilityStatus] Could not update a configured Discord message:', result.reason.message);
                }
            }
        } finally {
            this.refreshInProgress = false;
        }
    }

    async refreshGuild(guildId) {
        const config = this.configManager.getServerConfig(guildId);
        if (!config || !config.facilityStatus || !config.facilityStatus.enabled) {
            throw new Error('Facility status is not set up in this server.');
        }
        const snapshot = await this.stateService.fetchSnapshot();
        this.lastSnapshot = snapshot;
        return this.publish(config, snapshot);
    }

    async findStatusMessage(channel, messageId) {
        if (messageId) {
            try { return await channel.messages.fetch(messageId); }
            catch (error) { if (Number(error.code) !== 10008) throw error; }
        }
        const recent = await channel.messages.fetch({ limit: 50 });
        return recent.find(candidate => candidate.author.id === this.client.user.id && (
            candidate.embeds?.some(embed => embed.footer?.text === 'Area 37 Facility Status • updates automatically')
            || candidate.components?.some(box => box.components?.[0]?.content?.includes('## '+Site.marker+'\n'))
        )) || null;
    }

    async publish(config, snapshot) {
        const settings = config.facilityStatus;
        const channel = await this.client.channels.fetch(settings.channelId);
        if (!channel || !channel.isTextBased()) throw new Error('Configured facility channel is unavailable.');
        const { summary, ...payload } = buildMessage(snapshot, undefined, settings.activity);
        let message = await this.findStatusMessage(channel, settings.messageId);
        if (message) await message.edit(Site.edit(payload));
        else message = await channel.send(payload);
        if (settings.messageId !== message.id) {
            settings.messageId = message.id;
            this.configManager.addOrUpdateServer(config);
        }
        this.persistMessage(config, true);

        const previousLevel = this.observedLevels.get(config.guildId);
        if (!summary.stale) this.observedLevels.set(config.guildId, summary.level);
        const now = Math.floor(Date.now() / 1000);
        const cooldownPassed = now - numeric(settings.lastAlertAt) >= ALERT_COOLDOWN_SECONDS;
        if (!summary.stale && settings.alertEveryone === true && previousLevel && previousLevel !== 'critical'
            && summary.level === 'critical' && cooldownPassed) {
            const alertConfig = activityConfig.facilityAlerts?.critical || {};
            await channel.send(Site.card({ title: 'Area 37 emergency',
                body: String(alertConfig.message || 'Check the site feed for current alarms.'),
                mention: buildConfiguredMention(alertConfig) }));
            settings.lastAlertAt = now;
            this.configManager.addOrUpdateServer(config);
        }
        if (!summary.stale && summary.paidRiot.active
            && numeric(settings.lastPaidRiotEndsAt) !== summary.paidRiot.endsAt) {
            const riotConfig = activityConfig.paidRiotAlert || {};
            await channel.send(Site.card({ title: riotConfig.title || 'Paid riot underway',
                body: riotConfig.description || 'A paid riot is now active at Area 37.',
                mention: buildConfiguredMention(riotConfig), banner: resolveEmbedImage(activityConfig.sessionEmbed || {}) }));
            settings.lastPaidRiotEndsAt = summary.paidRiot.endsAt;
            this.configManager.addOrUpdateServer(config);
        }
        return summary;
    }

    async setup(interaction, channel, alertEveryone) {
        const config = this.configManager.getServerConfig(interaction.guildId);
        if (!config) throw new Error('This Discord server has no bot configuration yet.');
        const previousSettings = config.facilityStatus ? { ...config.facilityStatus } : null;
        const snapshot = await this.stateService.fetchSnapshot();
        const { summary, ...payload } = buildMessage(snapshot, undefined, previousSettings?.activity);
        const existing = previousSettings?.channelId === channel.id
            ? await this.findStatusMessage(channel, previousSettings.messageId) : null;
        const sent = existing || await channel.send(payload);
        if (existing) await existing.edit(Site.edit(payload));
        config.facilityStatus = {
            ...previousSettings,
            enabled: true,
            channelId: channel.id,
            messageId: sent.id,
            alertEveryone: alertEveryone === true,
            lastAlertAt: 0
        };
        const result = this.configManager.addOrUpdateServer(config);
        if (!result.success) {
            if (!existing) await sent.delete().catch(() => {});
            config.facilityStatus = previousSettings;
            throw new Error(`Could not save facility configuration: ${result.error}`);
        }
        this.persistMessage(config, true);
        if (previousSettings && previousSettings.channelId
            && previousSettings.channelId !== channel.id) {
            try {
                const oldChannel = await this.client.channels.fetch(previousSettings.channelId);
                if (oldChannel && oldChannel.isTextBased()) {
                    const oldMessage = await this.findStatusMessage(oldChannel, previousSettings.messageId);
                    if (oldMessage) await oldMessage.delete();
                }
            } catch (error) {
                console.warn('[FacilityStatus] Could not remove the old channel embed:', error.message);
            }
        }
        this.observedLevels.set(interaction.guildId, summary.level);
        this.lastSnapshot = snapshot;
        return sent;
    }

    setAlerts(guildId, enabled) {
        const config = this.configManager.getServerConfig(guildId);
        if (!config || !config.facilityStatus) {
            throw new Error('Facility status is not set up in this server.');
        }
        config.facilityStatus.alertEveryone = enabled === true;
        const result = this.configManager.addOrUpdateServer(config);
        if (!result.success) throw new Error(`Could not save facility configuration: ${result.error}`);
    }

    async disable(guildId) {
        const config = this.configManager.getServerConfig(guildId);
        if (!config || !config.facilityStatus) {
            throw new Error('Facility status is not set up in this server.');
        }
        const settings = config.facilityStatus;
        try {
            const channel = await this.client.channels.fetch(settings.channelId);
            if (channel && channel.isTextBased() && settings.messageId) {
                const message = await channel.messages.fetch(settings.messageId);
                await message.edit(Site.edit(Site.card({
                    title: 'Area 37 · Feed paused', body: 'The server owner has turned off live site updates.'
                })));
            }
        } catch (error) {
            console.warn('[FacilityStatus] Could not mark the old message as disabled:', error.message);
        }
        settings.enabled = false;
        const result = this.configManager.addOrUpdateServer(config);
        if (!result.success) throw new Error(`Could not save facility configuration: ${result.error}`);
        this.persistMessage(config, false);
        this.observedLevels.delete(guildId);
    }
}

module.exports = FacilityStatusPublisher;
module.exports.buildMessage = buildMessage;
module.exports.summarizeSnapshot = summarizeSnapshot;
module.exports.formatAlarmName = formatAlarmName;
module.exports.buildConfiguredMention = buildConfiguredMention;
