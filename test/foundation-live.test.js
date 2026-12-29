const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const Live = require('../src/services/FoundationLiveService');

const job = { id: '11111111-1111-4111-8111-111111111111', token: '22222222-2222-4222-8222-222222222222',
    discord_id: '123456789012345678', user_id: '77', department_id: 'security', kind: 'OFFER',
    payload: { title: 'PROMOTION OFFER', description: 'Review @everyone duties', offerId: 'offer' } };
const options = { apiUrl: 'https://panel.example', secret: 'x'.repeat(32) };

function harness(override = {}) {
    const sends = [], receipts = [], checks = [];
    let eligible = true, jobs = [job], checkError = false, sendError = false, receiptError = false;
    const httpClient = {
        get: async () => ({ data: { jobs } }),
        post: async (url, body) => {
            if (url.endsWith('/check')) {
                checks.push(body);
                if (checkError) throw Error('offline');
                return { data: { eligible, job: jobs.find(j => j.id === body.id) } };
            }
            receipts.push(body);
            if (receiptError) throw Error('receipt unavailable');
            return { data: {} };
        }
    };
    const client = { users: { fetch: async id => ({ send: async message => {
        if (sendError) throw Error('DM blocked'); sends.push({ id, message });
    } }) } };
    const service = new Live(client, { ...options, httpClient, ...override });
    return { service, sends, receipts, checks, client, httpClient,
        setEligible: v => { eligible = v; }, setJobs: v => { jobs = v; },
        setCheckError: v => { checkError = v; }, setSendError: v => { sendError = v; },
        setReceiptError: v => { receiptError = v; } };
}

test('live offer opens the correct department and suppresses mentions', async () => {
    const h = harness();
    await h.service.poll();
    assert.equal(h.sends.length, 1);
    assert.equal(h.sends[0].id, job.discord_id);
    const message = h.sends[0].message;
    assert.deepEqual(message.allowedMentions, { parse: [] });
    assert.equal(message.enforceNonce, true);
    assert.equal(message.nonce.length, 25);
    assert.equal(message.components[0].toJSON().components[1].components[0].url, options.apiUrl + '/?department=security&section=promotions');
    assert.ok(message.components[0].toJSON().components[0].content.includes('@\u200beveryone'));
    assert.ok(h.checks.length >= 2);
    assert.equal(h.receipts[0].delivered, true);
    assert.equal(h.receipts[0].token, job.token);
});

test('mention links open the correct department and notices link to the matching section', () => {
    const { service } = harness();
    const link = kind => service.buildMessage({ ...job, department_id: 'iia', kind, payload: {} }).components[0].toJSON().components[1].components[0].url;
    assert.equal(link('MENTION'), options.apiUrl + '/?department=iia');
    assert.equal(link('OFFER'), options.apiUrl + '/?department=iia&section=promotions');
    assert.equal(link('RESTORED'), options.apiUrl + '/?department=iia');
});

test('scope failure, disconnected endpoint and disabled DMs never acknowledge delivery', async () => {
    for (const state of ['ineligible', 'offline', 'preferences']) {
        const h = harness(state === 'preferences' ? { notificationPreferences: { canSend: async () => false } } : {});
        if (state === 'ineligible') h.setEligible(false);
        if (state === 'offline') h.setCheckError(true);
        await h.service.poll();
        assert.equal(h.sends.length, 0);
        assert.equal(h.receipts[0].delivered, false);
    }
});

test('eligibility revoked while fetching recipient prevents send', async () => {
    const h = harness();
    h.client.users.fetch = async () => { h.setEligible(false); return { send: async () => assert.fail('sent after scope revoked') }; };
    await h.service.poll();
    assert.equal(h.receipts[0].delivered, false);
});

test('an acknowledged job is not resent while a receipt is retried', async () => {
    const h = harness();
    h.setReceiptError(true);
    await h.service.poll();
    h.setReceiptError(false);
    await h.service.poll();
    assert.equal(h.sends.length, 1);
    assert.equal(h.receipts.at(-1).delivered, true);
});

test('malformed recipient and changed canonical recipient cannot send', async () => {
    const h = harness();
    h.setJobs([{ ...job, discord_id: 'everyone' }]);
    await h.service.poll();
    assert.equal(h.checks.length, 0);
    h.setJobs([job]);
    h.httpClient.post = async () => ({ data: { eligible: true, job: { ...job, user_id: '88' } } });
    await h.service.poll();
    assert.equal(h.sends.length, 0);
});

function syncHarness({ missingMap = false, differentIdentity = false, rank = 5 } = {}) {
    const calls = [];
    const roles = new Collection([
        ['old', { id: 'old', name: 'Cadet', position: 1 }],
        ['new', { id: 'new', name: 'Officer', position: 2 }],
        ['personal', { id: 'personal', name: 'Personal colour', position: 1 }],
        ['bound', { id: 'bound', name: 'Command', position: 3 }]
    ]);
    const held = new Collection([['old', roles.get('old')], ['personal', roles.get('personal')]]);
    const member = { roles: { cache: held, add: async role => { calls.push(['add', role.id]); held.set(role.id, role); },
        remove: async role => { calls.push(['remove', role.id]); held.delete(role.id); } } };
    const cfg = { guildId: 'guild', robloxGroupId: 'group', rankMappings: missingMap ? {} : {
        1: { roleName: 'Cadet' }, 5: { roleName: 'Officer' }
    }, roleBindings: [{ roleId: 'bound', ranks: [5] }] };
    const h = harness({
        database: { getVerification: () => ({ roblox_id: differentIdentity ? '88' : '77' }), setGuildRank: (...args) => calls.push(['saved', ...args]) },
        robloxService: { getUserRankInGroup: async () => ({ success: true, rank }) },
        configManager: { getAllServerConfigs: () => [cfg] }
    });
    h.setJobs([{ ...job, kind: 'SYNC' }]);
    h.client.guilds = { fetch: async () => ({ id: 'guild',
        roles: { cache: roles, fetch: async () => roles },
        members: { fetch: async () => member, fetchMe: async () => ({ permissions: { has: () => true }, roles: { highest: { position: 10 } } }) }
    }) };
    return { ...h, calls, held };
}

test('SYNC reconciles mapped and bound roles while preserving unrelated roles', async () => {
    const h = syncHarness();
    await h.service.poll();
    assert.equal(h.sends.length, 0);
    assert.equal(h.held.has('new'), true);
    assert.equal(h.held.has('bound'), true);
    assert.equal(h.held.has('old'), false);
    assert.equal(h.held.has('personal'), true);
    assert.equal(h.receipts[0].delivered, true);
    assert.ok(h.checks.length >= 4);
    assert.equal(h.calls[0][0], 'add');
});

test('main guild uses verified panel membership when public Roblox data lags', async () => {
    const h = syncHarness({ rank: 1 });
    h.service.config.getAllServerConfigs()[0].serverMemberDefaults = true;
    h.setJobs([{ ...job, kind: 'SYNC', payload: { mainRank: 5 } }]);
    await h.service.poll();
    assert.equal(h.held.has('new'), true);
    assert.equal(h.held.has('old'), false);
    assert.equal(h.receipts[0].delivered, true);
});

test('one broken guild does not prevent other guilds syncing and remains retryable', async () => {
    const h = syncHarness();
    const cfg = h.service.config.getAllServerConfigs()[0];
    h.service.config.getAllServerConfigs = () => [{ ...cfg, guildId: 'broken', rankMappings: {} }, cfg];
    await h.service.poll();
    assert.equal(h.held.has('new'), true);
    assert.equal(h.receipts[0].delivered, false);
});

test('SYNC rejects stale identity, missing mapping and unknown Roblox rank before mutations', async () => {
    for (const opts of [{ differentIdentity: true }, { missingMap: true }, { rank: null }]) {
        const h = syncHarness(opts);
        await h.service.poll();
        assert.equal(h.calls.length, 0);
        assert.equal(h.receipts[0].delivered, false);
    }
});

test('stop and overlapping polling cannot dispatch stale messages', async () => {
    const h = harness();
    let finish;
    h.httpClient.get = () => new Promise(resolve => { finish = resolve; });
    const pending = h.service.poll();
    await h.service.poll();
    h.service.stop();
    finish({ data: { jobs: [job] } });
    await pending;
    assert.equal(h.sends.length, 0);
    assert.equal(h.checks.length, 0);
});

test('department discipline opens the voting view', () => {
    const service = new Live({}, options);
    const message = service.buildMessage({ ...job, kind: 'DEPT_REVIEW', payload: { title: 'Review' } });
    assert.equal(message.components[0].toJSON().components[1].components[0].url, options.apiUrl + '/?department=security&section=discipline');
});

test('individual refresh coalesces interactions and fast polls skip maintenance', async () => {
    const h = harness({ database: { getVerification: id => id === job.discord_id } });
    const visits = [];
    h.httpClient.get = async url => { visits.push(url); return { data: { jobs: [] } }; };
    await h.service.poll();
    await Promise.all([h.service.refresh(job.discord_id), h.service.refresh(job.discord_id)]);
    await h.service.refresh('123456789012345679');
    assert.deepEqual(h.receipts, [{ refresh: job.discord_id }]);
    assert.deepEqual(visits, [h.service.endpoint(), h.service.endpoint() + '?queue=only']);
});

test('clearance notices respect the rank DM preference', async () => {
    const categories = [];
    const h = harness({ notificationPreferences: { canSend: async (_, kind) => { categories.push(kind); return false; } } });
    h.setJobs([{ ...job, kind: 'CLEARANCE', department_id: 'foundation' }]);
    await h.service.poll();
    assert.deepEqual(categories, ['rank']);
    assert.equal(h.sends.length, 0);
    assert.equal(h.receipts[0].error, 'Recipient disabled DMs');
});
