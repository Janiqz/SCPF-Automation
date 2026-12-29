const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const Roblox = require('../src/services/RobloxService');
const RankSync = require('../src/services/RankSyncService');

test('only a valid group list establishes nonmembership', async () => {
    const api = Object.create(Roblox.prototype);
    api.retryRequest = async () => ({ data: {} });
    assert.equal((await api.getUserRankInGroup('7', '10')).success, false);
    api.retryRequest = async () => { throw { response: { status: 404 } }; };
    assert.equal((await api.getUserRankInGroup('7', '10')).success, false);
    api.retryRequest = async () => ({ data: { data: [] } });
    assert.equal((await api.getUserRankInGroup('7', '10')).rank, 0);
});

test('confirmed departure revokes mapped roles only, failed lookup never changes membership', async () => {
    const removed = [], saved = [];
    const guild = { id: 'dept', members: { fetch: async () => member } };
    const member = { guild, roles: {
        cache: new Collection([['1', { name: 'Captain' }], ['2', { name: 'Staff' }]]),
        remove: async role => removed.push(role.name)
    } };
    const db = { getVerification: () => ({ roblox_id: '7' }), setGuildRank: (...args) => saved.push(args) };
    const roblox = { getUserProfile: async () => ({}), getUserRankInGroup: async () => ({ success: false }) };
    const config = { getServerConfig: () => ({ robloxGroupId: 10 }), getAllRoleNames: () => ['Captain'] };
    const service = new RankSync(db, roblox, config);
    const run = () => service.syncUserInGuild({ guilds: { fetch: async () => guild } }, 'dept', 'discord');
    assert.equal((await run()).success, false);
    assert.deepEqual(removed, []);
    assert.deepEqual(saved, []);
    roblox.getUserRankInGroup = async () => ({ success: true, rank: 0, roleName: 'Guest' });
    assert.equal((await run()).success, true);
    assert.deepEqual(removed, ['Captain']);
    assert.deepEqual(saved, [['discord', 'dept', 0]]);
});
