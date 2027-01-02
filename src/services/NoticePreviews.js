const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const N = require('./Notices');
const { formatDuration } = require('./QuotaNotificationService').prototype;
const OWNER = '1145537903183802368';

function samples(url){
    const dept = {departmentName:'Security Department',department_id:'security'};
    const examples = [
        ['OFFER','Promotion offer','You have been offered the rank of Corporal. You would lead patrols with Level 2 clearance. The weekly requirement is 90 minutes.'],
        ['APPOINTED','Promotion confirmed','You are now a Corporal with Level 2 clearance. You will lead patrols.'],
        ['APPOINTED','Council appointment','You are now an Overseer with Level 7 clearance.'],
        ['APPOINTED','Department admission','You joined the Security Department as a Recruit. Your clearance is Level 1.'],
        ['RELEASED','Appointment ended','Your term as department lead has ended.'],
        ['QUOTA_WARNING','Activity warning','Your weekly target was missed. Review your quota before the next assessment.'],
        ['MENTION','Department mention','A colleague mentioned you in patrol coordination.'],
        ['DEPT_REVIEW','Department review','A new review is open for discussion.'],
        ['SANCTION','Restriction applied','Promotions are on hold pending review.'],
        ['RESTORED','Restriction ended','Your promotion hold has ended.'],
    ];
    return [
        ...examples.map(([kind,title,description])=>N.live({...dept,kind,payload:{title,description}},url)),
        ...['missed','reminder'].map(notification_type=>N.quota({...dept,notification_type,week_start:'2026-12-14',earned_seconds:3600,required_seconds:5400},url,formatDuration)),
        ...Object.keys(N.courtTitles).map(kind=>N.court({kind,case_id:'preview'},url)),
        ...Object.keys(N.leaveTitles).map(outcome=>N.leave({...dept,outcome,startDate:'2026-12-14',endDate:'2026-12-21'},url)),
        ...Object.keys(N.securityTitles).map(action=>N.security({action,reason:'Example administrative action.'},url)),
        ...[true,false].flatMap(ok=>[N.application(ok,'Field training',dept.departmentName,ok?'':'Prerequisites incomplete.'),N.verification(ok,'Verified adult')]),
        N.rank(dept.departmentName,'Recruit','Officer'),
        N.session({displayName:'Patrol briefing',startedAt:Math.floor(Date.now()/1000)-7200},url),
        N.host('Training','Patrol procedures','Scheduled','19:00 UTC',url,new ActionRowBuilder().addComponents(
            ...['Start session','Delay','Cancel'].map((label,i)=>new ButtonBuilder().setCustomId('preview'+i)
                .setLabel(label).setStyle([ButtonStyle.Success,ButtonStyle.Secondary,ButtonStyle.Danger][i]))))
    ];
}

function gallery(id,url){
    const cards = samples(url).map(sample=>{
        const card = sample.components[0].toJSON();
        card.components[0].content=card.components[0].content.replace(N.heading,N.heading+' (Design preview)');
        for (const row of card.components) for (const button of row.components || []) button.disabled=true;
        return card;
    });
    const messages=[];
    while(cards.length) messages.push({
        flags:MessageFlags.IsComponentsV2,components:cards.splice(0,4),allowedMentions:{parse:[]},
        nonce:id.replaceAll('-','').slice(0,20)+'p'+messages.length,enforceNonce:true
    });
    return messages;
}

async function deliver(service){
    if (Date.now()<service.nextPreviewCheck) return;
    service.nextPreviewCheck=Date.now()+180000;
    const post = body=>service.http.post(service.apiUrl+'/api/internal/notifications/previews',body,service.request());
    try {
        const {data}=await post({claim:true});
        if (data?.discordId!==OWNER || !/^[0-9a-f-]{36}$/i.test(data.id)) return;
        let count=0, sent=false;
        try {
            const owner=await service.client.users.fetch(OWNER);
            if (owner.id!==OWNER || owner.bot) throw Error('Recipient mismatch');
            for (const message of gallery(data.id,service.apiUrl)){
                await owner.send(message);
                count++;
            }
            sent=true;
        } finally { await post({id:data.id,sent,count}); }
    } catch(error){ console.warn('[Notices] Preview delivery held',error.code||error.response?.status||'offline'); }
}
// This is an Administrator-requested preview, independent of the sample gallery.
// Persist the claim before sending. A lost Discord response must not cause a
// second DM on restart, even after Discord's nonce window expires.
async function resetPreview(client,database) {
    const db=database.db;
    db.run('CREATE TABLE IF NOT EXISTS personnel_reset_preview (recipient TEXT PRIMARY KEY, message_id TEXT)');
    if (db.exec('SELECT 1 FROM personnel_reset_preview WHERE recipient=?',[OWNER]).length) return;
    const owner=await client.users.fetch(OWNER);
    if (owner.id !== OWNER || owner.bot) throw Error('Recipient mismatch');
    const message=N.personnelReset({},'https://janiqzscpf.info','a37personnelresetpreview',true);
    db.run('INSERT OR IGNORE INTO personnel_reset_preview (recipient) VALUES (?)',[OWNER]);
    if (!db.getRowsModified()) return;
    database.save();
    try {
        const sent=await owner.send(message);
        db.run('UPDATE personnel_reset_preview SET message_id=? WHERE recipient=?',[sent.id,OWNER]);
        database.save();
    } catch (error) {
        // Discord definitively refused delivery. Only this case can retry on startup.
        if (Number(error.code) === 50007) {
            db.run('DELETE FROM personnel_reset_preview WHERE recipient=? AND message_id IS NULL',[OWNER]);
            database.save();
        }
        throw error;
    }
}
module.exports={gallery,deliver,resetPreview};
