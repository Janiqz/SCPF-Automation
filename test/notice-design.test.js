const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MessageFlags}=require('discord.js');
const previews=require('../src/services/NoticePreviews');
const Preferences=require('../src/services/NotificationPreferenceService');
const Court=require('../src/services/CourtNoticeService');
const apiUrl='https://example.test';
const owner='1145537903183802368';
const id='12345678-1234-4234-8234-123456789abc';

test('owner gallery has no active buttons, recipient overrides or case effects',async()=>{
    const messages=[],acks=[];
    let discordId='100000000000000000';
    const service={apiUrl,request:()=>({}),http:{post:async(url,body)=>{
        if(body.claim)return {data:{id,discordId}};
        acks.push(body);
    }},client:{users:{fetch:async recipient=>{
        assert.equal(recipient,owner);
        return {id:owner,send:async payload=>messages.push(payload)};
    }}}};
    await previews.deliver(service);
    assert.equal(messages.length,0);
    discordId=owner;
    await previews.deliver({...service,nextPreviewCheck:0});
    assert.equal(messages.length,10);
    assert.equal(new Set(messages.map(m=>m.nonce)).size,10);
    assert.deepEqual(acks,[{id,sent:true,count:10}]);
    for(const message of messages){
        assert.equal(message.flags,MessageFlags.IsComponentsV2);
        assert.deepEqual(message.allowedMentions,{parse:[]});
        for(const card of message.components){
            assert.equal(card.accent_color,0xffffff);
            assert.match(card.components[0].content,/Design preview/);
            for(const row of card.components){
                for(const button of row.components||[])assert.equal(button.disabled,true);
            }
        }
    }
});

test('cached preferences use notice category and fail closed on an incomplete response',async()=>{
    let calls=0;
    const p=new Preferences({apiUrl,secret:'x'.repeat(20),httpClient:{get:async()=>{
        calls++;
        return {data:{botDmsEnabled:false,required:['security','warning']}};
    }}});
    assert.equal(await p.canSend(owner,'mention'),false);
    assert.equal(await p.canSend(owner,'security'),true);
    assert.equal(await p.canSend(owner,'warning'),true);
    assert.equal(calls,1);
    p.http.get=async()=>({data:{}});
    p.cache.clear();
    await assert.rejects(()=>p.canSend(owner,'mention'));
});

test('optional court notices do not establish service',async()=>{
    const receipts=[];
    const service=new Court({}, {apiUrl,notificationPreferences:{canSend:async()=>false},
        httpClient:{post:async(url,body)=>receipts.push(body)}});
    await service.deliver({id,kind:'serve',discord_id:owner});
    assert.equal(receipts[0].delivered,false);
    assert.equal(receipts[0].skipped,true);
});
