const DepartmentRoles = require('./DepartmentRoles');
const Notices = require('./Notices');
const axios = require('axios');
const { PermissionFlagsBits } = require('discord.js');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const userId = /^\d{1,20}$/;
const discordId = /^\d{15,20}$/;
const text = (value, limit) => String(value || '').replace(/[\u0000-\u001f]/g, ' ').replace(/@/g, '@\u200b').slice(0, limit);

class FoundationLiveService {
    constructor(client, options = {}) {
        this.client = client;
        this.apiUrl = String(options.apiUrl || process.env.QUOTA_API_URL || '').replace(/\/+$/, '');
        this.secret = String(options.secret || process.env.QUOTA_BOT_SECRET || '');
        this.http = options.httpClient || axios;
        this.database = options.database;
        this.roblox = options.robloxService;
        this.config = options.configManager;
        this.rankSync = options.rankSyncService;
        this.preferences = options.notificationPreferences;
        this.intervalMs = 30000;
        this.nextCycle = 0;
        this.refreshes = new Map();
        this.running = false;
        this.generation = 0;
        this.completed = new Map();
    }

    configured() { return /^https:\/\//.test(this.apiUrl) && this.secret.length >= 16; }
    endpoint() { return this.apiUrl + '/api/internal/foundation/live'; }
    request() { return { headers: { Authorization: 'Bearer ' + this.secret }, timeout: 45000, maxRedirects: 0 }; }
    valid(job) {
        return job && uuid.test(job.id) && uuid.test(job.token) && typeof job.user_id === 'string' && userId.test(job.user_id)
            && typeof job.discord_id === 'string' && discordId.test(job.discord_id) && typeof job.kind === 'string'
            && /^[a-z]{1,30}$/.test(job.department_id || '')
            && job.payload && typeof job.payload === 'object' && !Array.isArray(job.payload)
            && (job.kind !== 'PERSONNEL_RESET' || (job.department_id === 'foundation' && job.payload.personnelReset === true));
    }

    start() {
        if (this.timer || !this.configured()) return;
        this.timer = setInterval(() => this.poll(), this.intervalMs);
        this.timer.unref?.();
        void this.poll();
    }
    stop() { this.generation++; clearInterval(this.timer); this.timer = null; }

    async refresh(discord) {
        if (!this.configured() || !discordId.test(discord) || !this.database?.getVerification(discord)) return;
        const now = Date.now();
        if (this.refreshes.get(discord) > now) return;
        if (this.refreshes.size >= 2000) this.refreshes.delete(this.refreshes.keys().next().value);
        this.refreshes.set(discord, now + 300000);
        const generation = this.generation;
        try {
            await this.http.post(this.endpoint(), { refresh: discord }, this.request());
            if (generation === this.generation) await this.poll(true);
        } catch {
            this.refreshes.delete(discord);
            console.warn('[FoundationLive] Individual refresh held');
        }
    }

    async check(original, generation) {
        if (generation !== this.generation) throw Error('Worker stopped');
        const { data } = await this.http.post(this.endpoint() + '/check', { id: original.id, token: original.token }, this.request());
        if (generation !== this.generation || data?.eligible !== true) throw Error('Live scope or eligibility changed');
        const job = data.job;
        if (!this.valid(job) || job.id !== original.id || job.token !== original.token
            || job.user_id !== original.user_id || job.discord_id !== original.discord_id
            || job.kind !== original.kind || job.department_id !== original.department_id
            || (job.payload.personnelReset === true) !== (original.payload.personnelReset === true)) throw Error('Job identity changed');
        return job;
    }

    buildMessage(job) { return Notices.live(job,this.apiUrl); }

    async sync(job, generation) {
        if (!this.database || !this.roblox || !this.config) throw Error('Rank synchronisation unavailable');
        const verification = this.database.getVerification(job.discord_id);
        if (String(verification?.roblox_id) !== job.user_id) throw Error('Verified identity not imported or changed');
        const configs = this.config.getAllServerConfigs().filter(cfg =>
            !this.client.guilds.cache || this.client.guilds.cache.has(cfg.guildId));
        if (!Array.isArray(configs) || !configs.length) throw Error('No Discord rank configurations');
        let held;
        for (const cfg of configs) {
            try {
                const action = () => this.syncGuild(job, generation, cfg);
                if (this.rankSync) await this.rankSync.withMember(cfg.guildId,job.discord_id,action);
                else await action();
            } catch (error) {
                if (generation !== this.generation) throw error;
                held ||= error;
            }
        }
        if (held) throw held;
    }

    async syncGuild(job, generation, cfg) {
        const fresh = await this.check(job, generation);
        const guild = await this.client.guilds.fetch(cfg.guildId);
        let member;
        try { member = await guild.members.fetch({user:job.discord_id, force:true}); }
        catch (error) { if (Number(error.code) === 10007) return; throw error; }
        const main = this.rankSync ? this.rankSync.isMainScpGuild(cfg.guildId)
            : cfg.serverMemberDefaults === true || cfg.guildId === process.env.MAIN_SCP_GUILD_ID;
        const reset = main && fresh.payload.personnelReset === true;
        if (reset && fresh.payload.mainRank !== 1) throw Error('Unexpected reset rank');
        const result = main && Number.isInteger(fresh.payload.mainRank) && fresh.payload.mainRank > 0
            ? { success: true, rank: fresh.payload.mainRank }
            : await this.roblox.getUserRankInGroup(job.user_id, cfg.robloxGroupId);
        if (!result.success || !Number.isInteger(result.rank) || result.rank < 0 || result.rank > 255) throw Error('Current Roblox rank unavailable');
        await guild.roles.fetch();
        const bot = await guild.members.fetchMe();
        if (!bot.permissions.has(PermissionFlagsBits.ManageRoles)) throw Error('Missing role permission');
        const rank = result.rank;
        const mapping = cfg.rankMappings?.[String(rank)];
        const targetName = mapping?.roleName || (rank === 0 && main ? 'D Class Personnel' : null);
        if (rank > 0 && !targetName) throw Error('Exact Discord rank mapping missing');
        if (reset && targetName !== 'D Class Personnel') throw Error('Unexpected reset mapping');
        const matches = targetName ? [...guild.roles.cache.values()].filter(role => role.name === targetName) : [];
        if (matches.length > 1) throw Error('Ambiguous Discord rank role');
        const target = matches[0];
        if (targetName && !target) throw Error('Configured rank role missing');
        const managedNames = new Set(Object.values(cfg.rankMappings || {}).map(m => m.roleName));
        if (main) { managedNames.add('D Class Personnel'); managedNames.add('Server Member'); }
        const wanted = new Set(target ? [target.id] : []);
        const managed = new Set([...guild.roles.cache.values()].filter(r => managedNames.has(r.name)).map(r => r.id));
        for (const binding of cfg.roleBindings || []) {
            if (DepartmentRoles.reserved.has(String(binding.roleId))) continue;
            const role = guild.roles.cache.get(String(binding.roleId));
            if (!role) throw Error('Bound role missing');
            managed.add(role.id);
            if (Array.isArray(binding.ranks) && binding.ranks.map(Number).includes(rank)) wanted.add(role.id);
        }
        // Resolve every role before changing any role in this server.
        const changes = [...managed].flatMap(id => {
            const role = guild.roles.cache.get(id);
            const add = wanted.has(id), has = member.roles.cache.has(id);
            if (add === has) return [];
            if (!role || role.managed || id === guild.id || bot.roles.highest.position <= role.position) throw Error('Role hierarchy prevents synchronisation');
            return [{ role, add }];
        }).sort((a, b) => Number(b.add) - Number(a.add));
        for (const { role, add } of changes) {
            const verified = await this.check(job, generation);
            if (main && verified.payload.mainRank != null && verified.payload.mainRank !== rank) throw Error('Main rank changed during synchronisation');
            const current = this.database.getVerification(job.discord_id);
            if (String(current?.roblox_id) !== job.user_id) throw Error('Identity changed during synchronisation');
            if (add) await member.roles.add(role, 'Foundation rank reconciliation');
            else await member.roles.remove(role, 'Foundation rank reconciliation');
        }
        if (main && this.rankSync) {
            // A verified full reset removes all memberships. Public Roblox lists
            // may briefly retain old roles and would re-enable department pings.
            const snapshot = reset ? {success:true,groups:[]} : await this.roblox.getUserRankInGroup(job.user_id,cfg.robloxGroupId);
            if (!snapshot.success) throw Error('Department membership unavailable');
            const verified = await this.check(job,generation);
            if (verified.payload.mainRank != null && verified.payload.mainRank !== rank) throw Error('Main rank changed during synchronisation');
            await DepartmentRoles.reconcile(this.database,member,job.user_id,snapshot.groups,verified.payload.notifiedGroup);
            if (reset) {
                const identity = this.database.getVerification(job.discord_id);
                if (String(identity?.roblox_id) !== job.user_id) throw Error('Identity changed during reset');
                if (identity.roblox_username) await this.rankSync.syncNickname(member,cfg,identity.roblox_username,rank);
            }
        }
        this.database.setGuildRank(job.discord_id, cfg.guildId, rank);
    }

    async acknowledge(job, delivered, error) {
        await this.http.post(this.endpoint(), { id: job.id, token: job.token, delivered,
            error: error ? text(error, 500) : undefined }, this.request());
    }

    async process(original, generation) {
        if (!this.valid(original)) return;
        try {
            const job = await this.check(original, generation);
            if (!this.completed.has(job.id)) {
                if (job.kind === 'SYNC') await this.sync(job, generation);
                else {
                    if (this.preferences && !await this.preferences.canSend(job.discord_id,Notices.categories[job.kind])) throw Error('Recipient disabled DMs');
                    const user = await this.client.users.fetch(job.discord_id);
                    const current = await this.check(job, generation);
                    if (current.kind === 'PERSONNEL_RESET' && (user.bot || user.id !== current.discord_id ||
                        String(this.database?.getVerification(current.discord_id)?.roblox_id) !== current.user_id)) {
                        throw Error('Verified reset recipient changed');
                    }
                    await user.send(this.buildMessage(current));
                }
                if (this.completed.size >= 1000) this.completed.delete(this.completed.keys().next().value);
                this.completed.set(job.id, Date.now());
            }
            await this.acknowledge(job, true);
        } catch (error) {
            try { await this.acknowledge(original, false, error.message || 'Delivery failed'); }
            catch (ack) { console.warn('[FoundationLive] Receipt held', ack.response?.status || 'offline'); }
            console.warn('[FoundationLive] Job held', original.id, error.response?.status || text(error.message, 150));
        }
    }

    async poll(queueOnly=false) {
        if (!this.configured() || this.running) return;
        this.running = true;
        const generation = this.generation;
        const cycle = !queueOnly && Date.now() >= this.nextCycle;
        if (cycle) this.nextCycle = Date.now() + 180000;
        if (cycle && this.client.notificationPreferences) void require("./NoticePreviews").deliver(this);
        try {
            const { data } = await this.http.get(this.endpoint() + (cycle ? '' : '?queue=only'), this.request());
            if (!Array.isArray(data?.jobs)) throw Error('Invalid live queue');
            for (const job of data.jobs.slice(0, 20)) {
                if (generation !== this.generation) break;
                await this.process(job, generation);
            }
        } catch (error) { console.warn('[FoundationLive] Poll held', error.response?.status || text(error.message, 150)); }
        finally { this.running = false; }
    }
}
module.exports = FoundationLiveService;
