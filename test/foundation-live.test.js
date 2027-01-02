const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');
const Live = require('../src/services/FoundationLiveService');

const job = { id: '11111111-1111-4111-8111-111111111111', token: '22222222-2222-4222-8222-222222222222',
    discord_id: '123456789012345678', user_id: '77', department_id: 'security', kind: 'OFFER',
    payload: { title: 'PROMOTION OFFER', description: 'Review @everyone duties', offerId: 'offer' } };
const options = { apiUrl: 'https://panel.example', secret: 'x'.repeat(32) };

test('reset uses the linked user, rejects swapped accounts and escapes private notes',async()=>{
    const reset={...job,department_id:'foundation',kind:'PERSONNEL_RESET',
        payload:{personnelReset:true,description:'Please contact @everyone about your rank.'}};
    for(const linked of [true,false]){
        const h=harness({database:{getVerification:()=>({roblox_id:linked?job.user_id:'88'})}});
        h.setJobs([reset]);
        h.client.users.fetch=async id=>({id,send:async p=>h.sends.push(p)});
        await h.service.poll();
        assert.equal(h.receipts[0].delivered,linked);
        if(!linked){assert.equal(h.sends.length,0);continue;}
        const msg=h.sends[0], box=msg.components[0].toJSON();
        assert.deepEqual(msg.allowedMentions,{parse:[]});
        assert.match(box.components[0].content,/Class D.*department memberships/);
        assert.match(box.components[0].content,/AUTO checks/);
        assert.match(box.components[0].content,/Please contact/);
        assert.doesNotMatch(box.components[0].content,/@everyone|Preview only/);
        assert.equal(box.components[1].components[0].url,options.apiUrl+'/');
        assert.doesNotMatch(JSON.stringify(h.service.buildMessage({...reset,payload:{personnelReset:true,removedDepartments:false}}).components),/department memberships/);
    }
});

test('preview can only reach the Administrator once, even after a concurrent start and a database restart',async()=>{
    const {resetPreview}=require('../src/services/NoticePreviews');
    const SQL=await require('sql.js')();
    const database={db:new SQL.Database(),save(){this.bytes=this.db.export();}};
    const sends=[];
    const client={users:{fetch:async id=>({id,send:async message=>{
        sends.push({id,message});
        assert.ok(database.bytes);
        return {id:'receipt'};
    }})}};
    await assert.rejects(resetPreview({users:{fetch:async()=>({id:'other'})}},database),/Recipient mismatch/);
    await Promise.all([resetPreview(client,database),resetPreview(client,database)]);
    database.db.close();
    database.db=new SQL.Database(database.bytes);
    await resetPreview(client,database);
    assert.equal(sends.length,1);
    assert.equal(sends[0].id,'1145537903183802368');
    assert.equal(sends[0].message.enforceNonce,true);
    assert.match(JSON.stringify(sends[0].message.components),/Preview only.*Class D.*AUTO checks/);
    database.db.close();
});

test('preview never retries ambiguous Discord delivery',async()=>{
    const {resetPreview}=require('../src/services/NoticePreviews');
    const SQL=await require('sql.js')();
    const database={db:new SQL.Database(),save(){}};
    let attempts=0;
    const client={users:{fetch:async id=>({id,send:async()=>{attempts++;throw Error('timeout');}})}};
    await assert.rejects(resetPreview(client,database),/timeout/);
    await resetPreview(client,database);
    assert.equal(attempts,1);
    database.db.close();
});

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

test('verified Class D reset removes old rank and subscriptions without a second DM or stale public lookup',async()=>{
    const h=syncHarness({rank:5});
    const cfg=h.service.config.getAllServerConfigs()[0];
    cfg.rankMappings[1].roleName='D Class Personnel';
    h.held.get('old').name='D Class Personnel';
    const guild=await h.client.guilds.fetch();
    const member=await guild.members.fetch();
    member.guild=guild;
    member.id=job.discord_id;
    const et=require('../config/departmentRoles.json').et;
    guild.roles.cache.set(et,{id:et,name:'ET alerts',position:1});
    h.held.set(et,guild.roles.cache.get(et));
    h.held.set('new',guild.roles.cache.get('new'));
    h.held.set('bound',guild.roles.cache.get('bound'));
    member.roles.remove=async r=>h.held.delete(r.id || r);
    h.service.database.areSessionNotificationsEnabled=()=>true;
    h.service.database.recordDepartmentRanks=(_id,_user,ranks)=>{
        assert.deepEqual(ranks,{});
        return {et:{rank:4,name:'Engineer'}};
    };
    h.service.rankSync={isMainScpGuild:()=>true,withMember:(_guild,_user,fn)=>fn()};
    h.service.roblox.getUserRankInGroup=async()=>assert.fail('stale lookup');
    h.setJobs([{...job,kind:'SYNC',department_id:'foundation',payload:{personnelReset:true,mainRank:1}}]);
    await h.service.poll();
    assert.equal(h.receipts[0].delivered,true);
    assert.equal(h.sends.length,0);
    assert.deepEqual([...h.held.keys()],['old','personal']);
});

test('reset cannot assign a privileged rank and ambiguous Discord role names are rejected',async()=>{
    const h=syncHarness();
    h.service.config.getAllServerConfigs()[0].serverMemberDefaults=true;
    h.setJobs([{...job,kind:'SYNC',department_id:'foundation',payload:{personnelReset:true,mainRank:5}}]);
    await h.service.poll();
    assert.equal(h.receipts[0].delivered,false);
    const guild=await h.client.guilds.fetch();
    guild.roles.cache.set('duplicate',{id:'duplicate',name:'Officer',position:2});
    h.setJobs([{...job,kind:'SYNC',payload:{mainRank:5}}]);
    await h.service.poll();
    assert.equal(h.receipts[1].delivered,false);
    assert.equal(h.calls.length,0);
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
