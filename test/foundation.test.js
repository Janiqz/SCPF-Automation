const test = require('node:test');
const assert = require('node:assert/strict');
const Foundation = require('../src/services/FoundationService');
const Logs = require('../src/services/LogDispatchService');
const { ChannelType } = require('discord.js');

const offer = { action: 'OFFER', id: '7337', departmentId: 'security', clearance: 3, rank: 28,
    duties: 'Guard', permissions: 'Supervisor', upkeep: 120 };
const batch = { mode: 'AUTO', paused: false, simulation: true, revision: 1,
    previews: ['OFFER', 'CLEARANCE', 'QUOTA SHORTFALL', 'REVIEW INCIDENTS', 'VERIFY DISPOSITION']
        .map(action => ({ ...offer, action })) };
const options = { apiUrl: 'https://panel.example', secret: 'x'.repeat(24) };

test('simulation only builds disabled previews and scoped plans', async () => {
    let payload = batch;
    const service = new Foundation({ ...options, httpClient: { post: async url => {
        assert.equal(url, options.apiUrl + '/api/internal/foundation');
        return { data: payload };
    } } });
    await service.poll();
    assert.equal(service.previews.length, 3);
    const [promotion, clearance, warning] = service.previews;
    assert.deepEqual(promotion.message.components[0].components.map(c => c.disabled), [true, true]);
    assert.equal(promotion.sync.requiresAcceptance, true);
    assert.equal(clearance.sync.departmentClearance, 3);
    assert.equal(warning.sync, null);
    assert.equal(service.deliver, undefined);
    for (const override of [{ paused: true }, { mode: 'MANUAL' }, { simulation: false }, { revision: null },
        { previews: [{ ...offer, clearance: 6 }] }]) {
        payload = { ...batch, ...override };
        await service.poll();
        assert.deepEqual(service.previews, []);
    }
});

test('no overlapping batches or stale completion after shutdown', async () => {
    let calls = 0, finish;
    const service = new Foundation({ ...options, httpClient: { post: () => {
        calls++;
        return new Promise(resolve => { finish = resolve; });
    } } });
    const first = service.poll();
    await service.poll();
    assert.equal(calls, 1);
    service.stop();
    finish({ data: batch });
    await first;
    assert.deepEqual(service.previews, []);
});

test('unchanged channel snapshots skip writes', async () => {
    let writes = 0;
    const channel = { id: '1', name: 'logs', type: ChannelType.GuildText };
    const guild = { channels: { fetch: async () => [channel] } };
    const logs = new Logs({ guilds: { fetch: async () => guild } }, {
        ...options,
        httpClient: {
            get: async () => ({ data: { departments: [{ id: 'security', guildId: '2' }] } }),
            post: async () => { writes++; }
        }
    });
    for (const name of ['logs', 'logs', 'records']) {
        channel.name = name;
        logs.lastSync = 0;
        await logs.syncChannels();
    }
    assert.equal(writes, 2);
});

test('Council requires one seat and verified final loss, respecting manual appointments', async () => {
    const row = (action, main) => ({
        ...offer, action, council: { level: 7, main, permissions: { appoint: false, manage: true } }
    });
    const previews = [
        row('COUNCIL OFFER', 'GRANT'), row('COUNCIL EXIT', 'REVOKE'),
        row('COUNCIL EXIT', 'RETAIN'), row('COUNCIL EXIT', 'REVIEW'),
        row('COUNCIL OFFER', 'REVOKE'), row('COUNCIL EXIT', 'GRANT'),
        { ...offer, action: 'COUNCIL OFFER' }
    ];
    const service = new Foundation({ ...options, httpClient: {
        post: async () => ({ data: { ...batch, previews } })
    } });
    await service.poll();
    assert.equal(service.previews.length, 4);
    const [entry, exit, retain, hold] = service.previews;
    assert.ok(entry.sync.requiresAcceptance);
    assert.ok(entry.message.components[0].components.every(c => c.disabled));
    assert.ok(entry.sync.steps.includes('RESERVE SOLE SEAT'));
    assert.equal(entry.sync.council.level, 7);
    assert.equal(entry.message.embeds[0].fields.find(f => f.name === 'Council authority').value, 'manage');
    assert.equal(exit.message.components.length, 0);
    assert.ok(exit.sync.steps.includes('PRESERVE MANUAL APPOINTMENTS'));
    assert.match(exit.sync.steps.join(' '), /VERIFIED FINAL SEAT LOSS/);
    for (const p of [retain, hold]) assert.doesNotMatch(p.sync.steps.join(' '), /REMOVE EARNED O5/);
});

test('main clearance keeps current rank separate and accepts only Foundation clearance values', async () => {
    const row = { id: '123', departmentId: 'foundation', action: 'MAIN CLEARANCE', rank: 255, score: 0 };
    const previews = [-1, 0, 1, 2, 3, 4, 5, 7, 6, 8, -2].map(clearance => ({ ...row, clearance }));
    previews.push({ ...row, clearance: 3, departmentId: 'ethics', rank: 3 },
        { ...row, clearance: 3, rank: 256 }, { ...row, clearance: 3, rank: 0 });
    const service = new Foundation({ ...options, httpClient: {
        post: async () => ({ data: { ...batch, previews } })
    } });
    await service.poll();
    assert.deepEqual(service.previews.map(p => p.sync.mainClearance), [-1, 0, 1, 2, 3, 4, 5, 7]);
    assert.equal(service.previews[0].message.embeds[0].fields[2].value, 'Class D');
    for (const p of service.previews) {
        assert.equal(p.sync.currentRank, 255);
        assert.equal(p.sync.targetRank, undefined);
        assert.equal(p.message.components.length, 0);
    }
    previews.splice(0, previews.length, ...Array.from({ length: 101 }, (_, i) => ({ ...row, id: String(i+1), clearance: 1 })));
    await service.poll();
    assert.equal(service.previews.length, 100);
});
