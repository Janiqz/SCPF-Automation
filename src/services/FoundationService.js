const axios = require('axios');
const { ButtonStyle, ComponentType, escapeMarkdown } = require('discord.js');

const labels = new Map([
    ['OFFER', 'PROMOTION OFFER'],
    ['COUNCIL OFFER', 'OVERSEER OFFER'],
    ['COUNCIL EXIT', 'OVERSEER SEAT REVIEW'],
    ['QUOTA SHORTFALL', 'QUOTA WARNING'],
    ['DEMOTION PREVIEW', 'SUCCESSION REVIEW'],
    ['CLEARANCE', 'CLEARANCE UPDATE'],
    ['MAIN CLEARANCE', 'FOUNDATION CLEARANCE'],
    ['EXAM REQUIRED', 'QUALIFICATION REQUIRED']
]);

function field(value) {
    return escapeMarkdown(String(value || 'None').replace(/[\u0000-\u001f]/g, ' ').replace(/@/g, '@\u200b').slice(0, 240));
}

function preview(row, revision) {
    const title = labels.get(row?.action);
    const main = row?.action === 'MAIN CLEARANCE';
    // Court and incident reviews remain in the panel. Never disclose them in a DM.
    if (!title || typeof row.id !== 'string' || !/^\d{1,20}$/.test(row.id)
        || !/^[a-z]{1,30}$/.test(row.departmentId || '')
        || main !== (row.departmentId === 'foundation')
        || !Number.isInteger(row.rank) || row.rank < 1 || row.rank > (main ? 255 : 254)
        || !(main ? [-1, 0, 1, 2, 3, 4, 5, 7] : [0, 1, 2, 3, 4, 5]).includes(row.clearance)) return null;

    const entering = row.action === 'COUNCIL OFFER';
    const council = entering || row.action === 'COUNCIL EXIT';
    const offer = row.action === 'OFFER' || entering;
    const plan = row.council;
    if (council && (plan?.level !== 7 || !['REVIEW', 'RETAIN', entering ? 'GRANT' : 'REVOKE'].includes(plan.main)
        || !plan.permissions || typeof plan.permissions !== 'object' || Array.isArray(plan.permissions)
        || Object.values(plan.permissions).some(enabled => typeof enabled !== 'boolean'))) return null;
    const fields = [
        { name: 'Department', value: row.departmentId.toUpperCase(), inline: true },
        { name: main ? 'Current rank' : 'Rank', value: String(row.rank), inline: true },
        { name: 'Clearance', value: row.clearance === -1 ? 'Class D' : 'L' + row.clearance, inline: true }
    ];
    if (council) {
        const permissions = Object.keys(plan.permissions).filter(key => plan.permissions[key]);
        fields.push({ name: 'Overseer', value: entering ? 'Reserve 1 of 1 on acceptance' : 'Verify earned seat loss' },
            { name: 'O5 Council / L7', value: plan.main },
            { name: 'Council authority', value: field(permissions.join(', ')) });
    }
    if (offer) {
        fields.push({ name: 'Duties', value: field(row.duties) },
            { name: 'Authority', value: field(row.permissions) });
    }
    if (offer || row.action === 'QUOTA SHORTFALL') {
        fields.push({ name: 'Weekly quota', value: row.upkeep > 0 ? field(row.upkeep) + ' min' : 'Department standard' });
    }

    const components = offer ? [{
        type: ComponentType.ActionRow,
        components: ['Accept', 'Decline'].map(label => ({
            type: ComponentType.Button,
            label,
            style: label === 'Accept' ? ButtonStyle.Primary : ButtonStyle.Secondary,
            disabled: true,
            custom_id: 'simulation:' + label.toLowerCase()
        }))
    }] : [];

    return {
        revision, robloxUserId: row.id, departmentId: row.departmentId,
        action: row.action,
        message: {
            allowedMentions: { parse: [] },
            embeds: [{ title, fields, color: 0x991b1b, footer: { text: 'SCPF AUTOMATION / SIMULATION' } }],
            components
        },
        // Do not derive global roles from one department. Command powers remain independent.
        sync: main ? {
            requiresAcceptance: false,
            currentRank: row.rank,
            mainClearance: row.clearance,
            steps: ['VERIFY IDENTITY', 'VERIFY MAIN RANK', 'PRESERVE MANUAL APPOINTMENTS',
                'VERIFY CLEARANCE ENTITLEMENT', 'RECONCILE DISCORD ROLES', 'REFRESH PANEL ACCESS']
        } : council ? {
            requiresAcceptance: entering,
            targetRank: row.rank,
            departmentClearance: row.clearance,
            council: plan,
            steps: [
                'VERIFY IDENTITY',
                ...(entering ? ['CHECK ELIGIBILITY', 'CONFIRM ACCEPTANCE', 'RESERVE SOLE SEAT', 'VERIFY OVERSEER RANK']
                    : ['VERIFY EARNED SEAT LOSS', 'RELEASE EARNED SEAT']),
                'PRESERVE MANUAL APPOINTMENTS',
                'CHECK ALL EARNED SEATS',
                ({
                    GRANT: 'GRANT O5 COUNCIL L7',
                    RETAIN: 'RETAIN O5 COUNCIL',
                    REVIEW: 'HOLD MAIN RANK FOR REVIEW',
                    REVOKE: 'REMOVE EARNED O5 ONLY AFTER VERIFIED FINAL SEAT LOSS'
                })[plan.main],
                'RECONCILE DISCORD ROLES', 'REFRESH PANEL ACCESS'
            ]
        } : offer || row.action === 'CLEARANCE' ? {
            requiresAcceptance: offer,
            targetRank: row.rank,
            departmentClearance: row.clearance,
            steps: offer
                ? ['VERIFY IDENTITY', 'CHECK ELIGIBILITY', 'RESERVE SEAT IF CAPPED', 'UPDATE ROBLOX RANK',
                    'VERIFY ROBLOX RANK', 'RECONCILE DISCORD ROLES', 'REFRESH PANEL ACCESS']
                : ['VERIFY IDENTITY', 'VERIFY ROBLOX RANK', 'RECONCILE DISCORD ROLES', 'REFRESH PANEL ACCESS']
        } : null
    };
}

// This worker deliberately has no Discord client, role writer or DM delivery method.
class FoundationService {
    constructor(options = {}) {
        this.apiUrl = String(options.apiUrl || process.env.QUOTA_API_URL || '').replace(/\/+$/, '');
        this.secret = String(options.secret || process.env.QUOTA_BOT_SECRET || '');
        this.http = options.httpClient || axios;
        this.running = false;
        this.intervalMs = 300_000;
        this.previews = [];
        this.generation = 0;
    }

    isConfigured() {
        return /^https:\/\//.test(this.apiUrl) && this.secret.length >= 16;
    }

    start() {
        if (this.timer || !this.isConfigured()) return;
        this.timer = setInterval(() => this.poll(), this.intervalMs);
        this.timer.unref?.();
        void this.poll();
    }

    stop() {
        this.generation++;
        clearInterval(this.timer);
        this.timer = null;
        this.previews = [];
    }

    async poll() {
        if (this.running || !this.isConfigured()) return;
        const generation = this.generation;
        this.running = true;
        this.previews = [];
        try {
            const { data } = await this.http.post(this.apiUrl + '/api/internal/foundation', {}, {
                headers: { Authorization: 'Bearer ' + this.secret },
                timeout: 45000,
                maxRedirects: 0
            });
            if (generation !== this.generation || data?.mode !== 'AUTO' || data.simulation !== true
                || data.paused !== false || !Number.isSafeInteger(data.revision) || data.revision < 1
                || !Array.isArray(data.previews)) return;
            this.previews = data.previews.slice(0, 100).map(row => preview(row, data.revision)).filter(Boolean);
        } catch (error) {
            console.warn('[Foundation] Simulation held', error.response?.status || 'offline');
        } finally {
            this.running = false;
        }
    }
}
module.exports = FoundationService;
