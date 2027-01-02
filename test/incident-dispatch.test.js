const {test} = require('node:test');
const assert = require('node:assert/strict');
const {summarizeSnapshot} = require('../src/services/FacilityStatusPublisher');
const {IncidentDispatch, incidents, notice} = require('../src/services/IncidentDispatch');
const roles = require('../config/departmentRoles.json');

function sample(now,components) {
    return summarizeSnapshot({UpdatedAt:now, Components:components},now);
}
const now = 5000;
test('pipe jobs are counted separately from general damage, only Engineering is alerted above five',()=>{
    const {buildMessage}=require('../src/services/FacilityStatusPublisher');
    for(const n of [0,1,5,6,9,10]){
        const result=buildMessage({UpdatedAt:now,Components:{Pipes:{BrokenCount:n}}},now);
        const engineering=result.components[2].toJSON().components[0].content;
        assert.ok(engineering.includes('Sector 2 pipes'));
        assert.ok(engineering.includes(n ? n+' burst pipe' : 'No bursts reported'));
        assert.equal(result.summary.level,n===10?'critical':n>5?'degraded':'stable');
        assert.deepEqual(result.allowedMentions,{parse:[]});
        const alerts=incidents(result.summary,now);
        assert.deepEqual(Object.keys(alerts),n>5?['pipes']:[]);
        if(n>5){
            const p=notice('pipes',alerts.pipes,now);
            assert.deepEqual(p.allowedMentions,{parse:[],roles:[roles.et]});
            assert.match(JSON.stringify(p.components),/Sector 2.*wrench/);
        }
    }
    for(const n of [undefined,'9',6.1,11,-1,null]){
        const result=sample(now,{Pipes:{BrokenCount:n}});
        assert.equal(result.brokenPipes,null);
        assert.deepEqual(incidents(result,now),{});
    }
    assert.deepEqual(incidents(summarizeSnapshot({UpdatedAt:now+60,Components:{Pipes:{BrokenCount:6}}},now),now),{});
});

test('pipe alerts survive restarts and missing reports, and rearm only after confirmed repairs',async()=>{
    const SQL=await require('sql.js')();
    const db={db:new SQL.Database(),save(){}};
    const main={guildId:'main',facilityStatus:{channelId:'feed',departmentAlerts:false}};
    const sent=[];
    const client={channels:{fetch:async()=>({guildId:'main',id:'feed',send:async p=>({id:String(sent.push(p))}),messages:{delete:async()=>{}}})}};
    const start=()=>Object.assign(new IncidentDispatch(client,db),{raid:async()=>0});
    const pipes=n=>sample(now,{Pipes:{BrokenCount:n}});
    let d=start();
    await d.run(main,pipes(6),now);
    assert.equal(sent.length,0);
    main.facilityStatus.departmentAlerts=true;
    await d.run(main,pipes(6),now);
    d=start();
    await d.run(main,pipes(undefined),now+5);
    await d.run(main,{...pipes(0),stale:true},now+10);
    await d.run(main,pipes(10),now+60);
    assert.equal(sent.length,1);
    await d.run(main,pipes(5),now+65);
    await d.run(main,pipes(6),now+965);
    await d.run(main,pipes(8),now+3900);
    assert.equal(sent.length,2);
    db.db.close();
});
test('drill refuses a public channel, uses six separate labelled messages and never repeats',async()=>{
    const SQL=await require('sql.js')();
    const db={db:new SQL.Database(),save(){}};
    const config={guildId:'1145951510807720006',facilityStatus:{channelId:'feed'}};
    let visible=true;
    const messages=[];
    const channel={guildId:config.guildId,id:'feed',guild:{roles:{}},isTextBased:()=>true,
        permissionsFor:()=>({has:()=>visible}),send:async p=>({id:String(messages.push(p))})};
    const client={channels:{fetch:async()=>channel}};
    const d=new IncidentDispatch(client,db);
    assert.equal((await d.drill(config,1,now)).status,'private-required');
    visible=false;
    assert.equal((await d.drill(config,2,now)).status,'complete');
    await new IncidentDispatch(client,db).drill(config,2,now);
    assert.equal(messages.length,6);
    assert.equal(Object.keys(d.state.deletions).length,6);
    assert.deepEqual(d.state.sent,{});
    for(const p of messages) assert.match(JSON.stringify(p.components),/Exercise only/);
    db.db.close();
});
const affected = {
    'SCP:SCP-173':{Status:'breached'}, AutoBreach:{SCP:'SCP-173',Location:'Sector 3',TriggeredAt:now},
    PaidRiot:{Active:true,EndsAt:5500}, Lights:{BrokenCount:40}, Cafeteria:{TotalCapacity:5,TotalStock:0},
    Casualties:{PeakCount:3,Count:0,TriggeredAt:now}
};
test('only the requested subscribed roles can be pinged',()=>{
    const targets = {raid:['sd','mtf','dea','iia'],riot:['mtf','sd'],breach:['mtf'],stock:['ld'],medical:['md'],damage:['et','ld']};
    const alerts = incidents(sample(now,affected),now);
    assert.equal(Object.keys(alerts).length,5);
    assert.match(alerts.breach[1],/Sector 3/);
    for(const [kind,keys] of Object.entries(targets)){
        const payload = notice(kind,alerts[kind]||['Raid','Respond'],now);
        assert.deepEqual(payload.allowedMentions,{parse:[],roles:keys.map(key=>roles[key])});
        const text=JSON.stringify(payload.components);
        assert.match(text,/30 minutes/);
        assert.doesNotMatch(text,/@everyone|@here/);
    }
});
test('no pings from stale, missing, low stock, expired or alarm-only reports',()=>{
    assert.deepEqual(incidents({...sample(now,affected),stale:true},now),{});
    assert.deepEqual(incidents(sample(now,{Cafeteria:{TotalCapacity:5}, PaidRiot:{Active:true,EndsAt:1},
        Casualties:{PeakCount:4,TriggeredAt:1},Alarms:{ActivePanelId:'Shelter'}}),now),{});
    assert.deepEqual(incidents(sample(now,{Cafeteria:{TotalCapacity:30,TotalStock:1}}),now),{});
});
test('cooldowns and cleanup survive restart, ongoing incidents stay quiet, manual raids independent of snapshot',async()=>{
    const SQL = await require('sql.js')();
    const db={db:new SQL.Database(),save(){}};
    const sent=[], deleted=[];
    const channel={guildId:'main',id:'feed',send:async p=>({id:String(sent.push(p))}),messages:{delete:async id=>deleted.push(id)}};
    const client={channels:{fetch:async()=>channel}};
    const main={guildId:'main',facilityStatus:{channelId:'feed'}};
    let d=new IncidentDispatch(client,db);
    d.raid=async()=>now;
    await d.run(main,undefined,now);
    assert.equal(sent.length,1);
    const breach=t=>sample(t,{'SCP:SCP-939':{Status:'displaced'}});
    await d.run(main,breach(now),now);
    d=new IncidentDispatch(client,db);
    d.raid=async()=>0;
    await d.run(main,sample(now+10,{}),now+10);
    await d.run(main,breach(now+20),now+20);
    assert.equal(sent.length,2);
    await d.run(null,null,now+1800);
    assert.deepEqual(deleted,['1','2']);
    await d.run(main,breach(now+1801),now+1801);
    await d.run(main,breach(now+3800),now+3800);
    assert.equal(sent.length,3);
    db.db.close();
});
