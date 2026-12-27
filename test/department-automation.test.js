const assert=require('assert/strict');
const LeaveRoleService=require('../src/services/LeaveRoleService');
const LeaveNotificationService=require('../src/services/LeaveNotificationService');
const {ChannelType}=require('discord.js');
let count=0;function check(name,value){assert.ok(value,name);console.log('PASS '+name);count++;}
(async()=>{
 const acknowledgements=[],http={post:async(url,body)=>{acknowledgements.push(body);return {data:{}}}},options={apiUrl:'https://panel.example',secret:'fixture-secret-1234567890',httpClient:http};
 let role={id:'runtime-role-id',name:'  LEAVE   OF ABSENCE  ',managed:false},roleList=[role],hierarchy=1,present=true,added=0,removed=0;
 const cache=new Map(),member={roles:{cache,add:async id=>{added++;cache.set(id.id||id,role)},remove:async id=>{removed++;cache.delete(id.id||id)}}};
 const guild={roles:{fetch:async()=>new Map(roleList.map(r=>[r.id,r]))},members:{me:{permissions:{has:()=>true},roles:{highest:{comparePositionTo:()=>hierarchy}}},fetch:async()=>{if(!present)throw Object.assign(Error('Unknown member'),{code:10007});return member}}};
 const requestedGuilds=[],client={guilds:{fetch:async id=>{requestedGuilds.push(id);return guild},cache:new Map([['o5-server',{id:'o5-server',name:'SCPF O5 Council'}]])}};
 const roles=new LeaveRoleService(client,options),item={departmentId:'security',discordId:'111111111111111111',guildId:'department',active:true};
 await roles.reconcile(item);check('role resolved by normalised name',added===1&&cache.has('runtime-role-id'));await roles.reconcile(item);check('existing role not added twice',added===1);await roles.reconcile({...item,active:false});check('expired leave role removed',removed===1&&!cache.size);roleList=[];await roles.reconcile(item);check('missing role is reported',!acknowledgements.at(-1).success);roleList=[role,{...role,id:'duplicate'}];await roles.reconcile(item);check('ambiguous role names rejected',!acknowledgements.at(-1).success);roleList=[role];hierarchy=0;await roles.reconcile(item);check('role hierarchy respected',!acknowledgements.at(-1).success);hierarchy=1;present=false;await roles.reconcile(item);check('missing active member retried',!acknowledgements.at(-1).success);await roles.reconcile({...item,active:false});check('departed member tracking cleared',acknowledgements.at(-1).success);present=true;delete process.env.O5_GUILD_ID;await roles.reconcile({...item,departmentId:'o5',guildId:null});check('O5 role applies in O5 server',requestedGuilds.at(-1)==='o5-server'&&acknowledgements.at(-1).success);
 let dms=0;const notifications=new LeaveNotificationService({users:{fetch:async()=>({send:async()=>{dms++}})}},{...options,notificationPreferences:{canSend:async()=>false}});await notifications.deliver({id:'decision',discord_id:'test'});check('leave notifications respect DM preference',dms===0&&acknowledgements.at(-1).skipped);
 check('leave notifications poll every two minutes',notifications.intervalMs===120000);
console.log(count+' department automation checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
