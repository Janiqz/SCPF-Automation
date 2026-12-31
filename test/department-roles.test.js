const test = require('node:test');
const assert = require('node:assert/strict');
const roles = require('../config/departmentRoles.json');
const {reconcile} = require('../src/services/DepartmentRoles');
const RankSync = require('../src/services/RankSyncService');
const group = (id,rank,name='Rank '+rank) => ({group:{id},role:{rank,name}});
function fixture() {
    const held = new Set(['unrelated',roles.md]), sent = [];
    let ranks = {};
    const db = {enabled:true, getVerification:()=>({roblox_id:'37'}),
        areSessionNotificationsEnabled:()=>db.enabled,
        recordDepartmentRanks:(_,id,current)=>{const old=ranks; ranks=current; return old;}};
    const member = {id:'x', client:{notificationPreferences:{canSend:async (_,kind)=>kind==='rank'}},
        send:async m=>sent.push(m.components[0].toJSON().components[0].content),
        guild:{id:'main',roles:{cache:new Set(Object.values(roles))}},
        roles:{cache:held,add:async r=>held.add(r),remove:async r=>held.delete(r)}};
    member.guild.members={fetch:async()=>member};
    return {db,member,held,sent,run:(snapshot,skip)=>reconcile(db,member,'37',snapshot,skip)};
}
test('main sync grants admitted memberships only and opt-out immediately removes managed IDs without any Roblox call',async()=>{
    const {db,member,held,run}=fixture();
    await run([group(5459069,3),group(6459529,1),group(5459441,6)]);
    assert.deepEqual(held,new Set(['unrelated',roles.mtf,roles.sd]));
    db.enabled=false;
    const service=new RankSync(db,{}, {getServerConfig:()=>({serverMemberDefaults:true})});
    service.mainScpGuildId='main';
    await service.updateSubscriptions(member.guild,member.id);
    assert.deepEqual(held,new Set(['unrelated']));
    assert.equal(await service.updateSubscriptions({id:'council'},'x'),undefined);
});
test('incomplete memberships and changed identities leave existing roles intact',async()=>{
    const {db,held,run}=fixture();
    await assert.rejects(run([group(5459069,0)]));
    db.getVerification=()=>({roblox_id:'99'});
    await assert.rejects(run([]));
    assert.deepEqual(held,new Set(['unrelated',roles.md]));
});
test('demotions are detected once regardless of session preference and panel release notices are not duplicated',async()=>{
    const {db,sent,run}=fixture();
    db.enabled=false;
    await run([group(5459069,8)]);
    await run([group(5459069,7)]);
    await run([group(5459069,7)]);
    await run([group(5459069,5)],'5459069');
    await run([group(5459069,8)]);
    assert.equal(sent.length,1);
    assert.match(sent[0],/MTF .*Rank 8 .*Rank 7/);
});
test('manual, live and background writes are serialized per member only',async()=>{
    const service=new RankSync({}, {}, {});
    let release;
    const first = service.withMember('g','x',()=>new Promise(resolve=>{release=resolve;}));
    let finished=false;
    const second = service.withMember('g','x',async()=>{finished=true;});
    await service.withMember('g','y',async()=>{});
    assert.equal(finished,false);
    release();
    await Promise.all([first,second]);
    assert.equal(finished,true);
    assert.equal(service.memberJobs.size,0);
});
