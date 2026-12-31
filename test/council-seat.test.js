const {test} = require('node:test');
const assert = require('node:assert/strict');
const ConfigManager = require('../src/config/ConfigManager');
const RankSync = require('../src/services/RankSyncService');
const {councilPrefix} = require('../src/services/DepartmentRoles');
const guild = '1145951510807720006';
const seats = [5465286,8441931,5464330,6459529,5460476,6648925,6448879,5459441,5459069];
const seat = id=>({group:{id},role:{rank:10,name:'Overseer'}});
test('Administrator has an exact entry, council ranks use only a verified seat',()=>{
    const cfg = new ConfigManager().getServerConfig(guild);
    assert.equal(cfg.rankMappings[255].roleName,'The Administrator');
    assert.equal(cfg.rankMappings[13],undefined);
    assert.equal(councilPrefix(255,[]),'[O5-1] ');
    seats.forEach((id,i)=>assert.equal(councilPrefix(10,[seat(id)]),'[O5-'+(i+2)+'] '));
    assert.equal(councilPrefix(10,seats.map(seat)),null);
    assert.equal(councilPrefix(10,[{group:{id:5460476},role:{rank:1,name:'Suspended'}}]),null);
    assert.equal(councilPrefix(11,[seat(seats[0])]),null);
});
test('background sync replaces placeholder but leaves owners alone',async()=>{
    const cfg = new ConfigManager();
    const service = new RankSync({}, {}, cfg);
    const member = {id:'user',nickname:'[O5-#] RobloxUsername',user:{tag:'example'},roles:{highest:{position:1}},
        guild:{id:guild,members:{fetchMe:async()=>({permissions:{has:()=>true},roles:{highest:{position:2}}})}},
        setNickname:async value=>{member.nickname=value}};
    await service.syncNickname(member,cfg.getServerConfig(guild),'RobloxUsername',10,{updateNickname:false,seat:councilPrefix(10,[seat(5460476)])});
    assert.equal(member.nickname,'[O5-6] RobloxUsername');
    member.guild.ownerId=member.id;
    const result=await service.syncNickname(member,cfg.getServerConfig(guild),'Janiqz',255,{seat:'[O5-1] '});
    assert.match(result.error,/owner/);
});
