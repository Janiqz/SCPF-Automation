const axios = require('axios');
const Site = require('./SiteFeed');
const roles = require('../../config/departmentRoles.json');
const lifetime = 1800;

const routes = {
    raid: ['sd','mtf','dea','iia'],
    riot: ['mtf','sd'],
    breach: ['mtf'],
    damage: ['et','ld'],
    stock: ['ld'],
    medical: ['md']
};

function incidents(s, now) {
    const list = {};
    if (!s || s.stale) return list;
    const escaped = [...s.scps.breached, ...s.scps.incidents];
    const location = s.auto?.TriggeredAt > now-180 && escaped.includes(s.auto.SCP) ? ' · Last seen near '+Site.clean(s.auto.Location) : '';
    if (escaped.length) list.breach = ['Containment breach', Site.clean(escaped.join(', '))+location+' · Secure the area and coordinate recontainment.'];
    if (s.paidRiot.active && (!s.paidRiot.endsAt || s.paidRiot.endsAt > now))
        list.riot = ['Paid Class-D riot', 'Secure Class-D access points and coordinate with site command.'];
    if (s.damage) list.damage = ['Site integrity · '+s.damage,
        'Coordinate repairs and supplies. Out of service: '+s.brokenLights+' lights, '+s.brokenScanners+' scanners and '+s.brokenElevators+' elevators.'];
    if (s.empty.length) list.stock = ['Restock needed', Site.clean(s.empty.join(', '))+' · No stock remaining. Arrange a delivery.'];
    const c = s.casualties;
    if (c.TriggeredAt <= now && c.TriggeredAt > now-180 && c.PeakCount >= 3)
        list.medical = ['Medical response needed', Number(c.PeakCount)+' personnel died within one minute. Set up triage and check for survivors.'];
    return list;
}

function notice(kind, [title, body], now) {
    const ids = routes[kind].map(key => roles[key]);
    if (ids.some(id => !/^\d{16,20}$/.test(id))) throw Error('Missing incident role for '+kind);
    return Site.card({
        title, body, accent: {medical:0x509ddd, stock:0xd59245, damage:0xeab047}[kind] || 0xcd5353,
        mention: {content: ids.map(id => '<@&'+id+'>').join(' '), allowedMentions:{parse:[], roles:ids}},
        detail:'[Respond at Area 37](https://www.roblox.com/games/5161073653/Area-37-Reimagined)\n-# Auto-deletes after 30 minutes · <t:'+(now+lifetime)+':R>'
    });
}

class IncidentDispatch {
    constructor(client, database) {
        this.client = client;
        this.db = database;
        this.busy = false;
        this.state = {active:{},sent:{},deletions:{}};
        if (database?.db) {
            database.db.run('CREATE TABLE IF NOT EXISTS incident_dispatch (id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
            const saved = database.db.exec('SELECT state FROM incident_dispatch WHERE id=1')[0];
            if (saved) this.state = JSON.parse(saved.values[0][0]);
        }
    }
    save() {
        if (!this.db?.db) return;
        this.db.db.run('INSERT OR REPLACE INTO incident_dispatch VALUES (1,?)',[JSON.stringify(this.state)]);
        this.db.save();
    }
    async cleanup(now) {
        for (const [id, entry] of Object.entries(this.state.deletions)) {
            if (entry.until > now) continue;
            try {
                const channel = await this.client.channels.fetch(entry.channel);
                await channel.messages.delete(id);
            } catch (e) {
                if (![10008,10003].includes(Number(e.code))) {
                    console.warn('[Incident] Delete retry pending', id, e.message);
                    continue;
                }
            }
            delete this.state.deletions[id];
            this.save();
        }
    }
    async raid(now) {
        const url = (process.env.QUOTA_API_URL||'').replace(/\/+$/, '');
        const secret = process.env.QUOTA_BOT_SECRET;
        if (!url || !secret) return 0;
        const {data} = await axios.get(url+'/api/internal/raid',{
            headers:{Authorization:'Bearer '+secret},timeout:5000,maxRedirects:0
        });
        return data.issued > now-300 && data.issued <= now ? data.issued : 0;
    }
    async run(config, summary, now = Math.floor(Date.now()/1000)) {
        if (this.busy) return;
        this.busy = true;
        try {
            await this.cleanup(now);
            if (!config || config.facilityStatus.departmentAlerts === false) return;
            const list = incidents(summary,now);
            const {active,sent,deletions} = this.state;
            if (summary && !summary.stale) {
                for (const kind of Object.keys(active)) {
                    if (!list[kind]) { delete active[kind]; this.save(); }
                }
            }
            const issued = await this.raid(now).catch(e => {
                console.warn('[Incident] Raid check failed',e.message);
                return 0;
            });
            if (issued && issued > (sent.raid||0)) list.raid = ['External raid confirmed','An external group is raiding Area 37. Report to site command for assignments.'];
            for (const [kind,info] of Object.entries(list)) {
                if (active[kind] || (sent[kind] && now-sent[kind]<lifetime)) continue;
                try {
                    const channel = await this.client.channels.fetch(config.facilityStatus.channelId);
                    if (channel.guildId !== config.guildId) throw Error('Mismatched site feed guild');
                    const msg = await channel.send(notice(kind,info,now));
                    sent[kind] = now;
                    if (kind !== 'raid') active[kind] = true;
                    deletions[msg.id] = {channel:channel.id,until:now+lifetime};
                    this.save();
                } catch (e) { console.warn('[Incident] Dispatch failed',kind,e.message); }
            }
        } finally { this.busy=false; }
    }
}
module.exports = {IncidentDispatch, incidents, notice, routes};
