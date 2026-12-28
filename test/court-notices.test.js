const { test } = require('node:test');
const assert = require('node:assert/strict');
const CourtNoticeService = require('../src/services/CourtNoticeService');

test('the main bot sends a private case link and acknowledges Discord delivery', async () => {
    const messages = [];
    const acknowledgements = [];
    const service = new CourtNoticeService({
        users: { fetch: async id => ({ send: async message => messages.push({ id, message }) }) },
    }, {
        apiUrl: 'https://example.test',
        secret: 'test-secret-at-least-16',
        httpClient: { post: async (url, body) => acknowledgements.push({ url, body }) },
    });
    const job = { id: '12345678-1234-4234-8234-123456789abc', case_id: 'court-case', kind: 'serve', discord_id: '123456789012345678' };
    assert.equal(await service.deliver(job), true);
    assert.equal(messages[0].id, job.discord_id);
    assert.match(messages[0].message.components[0].toJSON().components[1].components[0].url, /https:\/\/example.test\/court\?case=court-case/);
    assert.deepEqual(messages[0].message.allowedMentions, { parse: [] });
    assert.equal(messages[0].message.enforceNonce, true);
    assert.equal(acknowledgements[0].url, 'https://example.test/api/internal/court/notices');
    assert.equal(acknowledgements[0].body.delivered, true);
});
