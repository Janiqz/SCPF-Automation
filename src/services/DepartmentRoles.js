const ids = require('../../config/departmentRoles.json');
const Notices = require('./Notices');

// Rank 1 is reserved for suspended / inactive members.
const groups = { mtf:5459069, sd:5459441, ec:5460476, iia:6459529, et:6448879,
    md:6648925, dea:5465286, ld:8441931, csd:5464330 };

function readRanks(snapshot) {
    if (!Array.isArray(snapshot)) throw Error('Department memberships unavailable');
    const ranks = {};
    for (const [key, groupId] of Object.entries(groups)) {
        const entry = snapshot.find(g => g.group.id === groupId);
        if (!entry) continue;
        const role = entry.role;
        if (!Number.isInteger(role?.rank) || role.rank < 1 || role.rank > 255 ||
            typeof role.name !== 'string' || !role.name.trim() || role.name === '@everyone') {
            throw Error('Incomplete department rank');
        }
        ranks[key] = {rank:role.rank, name:role.name};
    }
    return ranks;
}

const seats = {dea:2,ld:3,csd:4,iia:5,ec:6,md:7,et:8,sd:9,mtf:10};
function councilPrefix(rank, snapshot) {
    if (rank === 255) return '[O5-1] ';
    if (rank !== 10) return null;
    const ranks = readRanks(snapshot);
    const held = Object.keys(seats).filter(key =>
        ranks[key]?.rank > 2 && ranks[key].name.trim().toLowerCase() === 'overseer');
    // Multiple appointments do not establish a primary seat.
    return held.length === 1 ? '[O5-'+seats[held[0]]+'] ' : null;
}

async function reconcile(db, member, account, snapshot, notifiedGroup) {
    const id = member.id, guild = member.guild;
    const verified = () => db.getVerification(id)?.roblox_id;
    const enabled = () => db.areSessionNotificationsEnabled(id, guild.id);
    const ranks = account && snapshot ? readRanks(snapshot) : {};
    if (account && !snapshot && enabled()) throw Error('Department memberships unavailable');
    const subscribed = enabled();
    const wanted = Object.keys(ids).filter(key => subscribed && ranks[key]?.rank > 1 && !/^suspended$/i.test(ranks[key].name.trim()));
    const failed = [];
    let updated = false;
    // Only touch the explicit notification IDs. Remove stale subscriptions first.
    for (const key of Object.keys(ids).sort((a,b) => Number(wanted.includes(a))-Number(wanted.includes(b)))) {
        if (String(verified() ?? '') !== String(account ?? '') || subscribed !== enabled()) {
            throw Error('Account or preference changed. Please retry /sync.');
        }
        const role = ids[key], add = wanted.includes(key);
        if (member.roles.cache.has(role) === add) continue;
        try {
            if (!guild.roles.cache.has(role)) throw Error('Role missing');
            await member.roles[add ? 'add' : 'remove'](role, 'Area 37 department notification preference');
            updated = true;
        } catch { failed.push(key); }
    }
    if (updated && !failed.length) {
        const latest = await guild.members.fetch({user:id,force:true});
        for (const key of Object.keys(ids)) {
            if (latest.roles.cache.has(ids[key]) !== wanted.includes(key)) failed.push(key);
        }
    }
    if (account && snapshot && String(verified()) === String(account)) {
        const previous = db.recordDepartmentRanks(id, account, ranks);
        const changes = Object.keys(ranks).filter(k => groups[k] !== Number(notifiedGroup) &&
            previous[k]?.rank > ranks[k].rank);
        if (changes.length) {
            try {
                if (await member.client.notificationPreferences.canSend(id,'rank') && String(verified()) === String(account)) {
                    const lines = changes.map(k => 'Your rank in '+k.toUpperCase()+' changed from '+previous[k].name+' to '+ranks[k].name+'.');
                    await member.send(Notices.demotions(lines));
                }
            } catch (error) { console.warn('[DepartmentRoles] Demotion DM unavailable', id, error.code); }
        }
    }
    if (failed.length) throw Error('Could not update '+failed.join(', ').toUpperCase()+' notification roles. Staff should check role permissions.');
    return {updated, subscribed, count:wanted.length};
}

module.exports = {councilPrefix, readRanks, reconcile, reserved:new Set(Object.values(ids))};
