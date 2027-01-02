const { MessageFlags, ContainerBuilder, TextDisplayBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, escapeMarkdown } = require('discord.js');
const base = () => (process.env.QUOTA_API_URL || 'https://janiqzscpf.info').replace(/\/+$/, '');
const clean = value => escapeMarkdown(String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/@/g, '@\u200b').replace(/https?:\/\//gi,'').slice(0,1200));
const department = (url,id,section) => id && id !== 'foundation'
    ? url+'/?department='+encodeURIComponent(id)+(section?'&section='+section:'') : url+'/';
const sentence = title => /^[^a-z]+$/.test(title) ? title[0]+title.slice(1).toLowerCase() : title;

const heading = 'SCP Foundation Authority Notification';
function notice(title, lines, label, url, id) {
    const container = new ContainerBuilder().setAccentColor(0xffffff)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            ['-# '+heading, '### '+clean(title), ...lines.filter(Boolean)].join('\n').slice(0,3000)));
    if (label && /^https:\/\//.test(url)) container.addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(label)
    ));
    return {flags:MessageFlags.IsComponentsV2,components:[container],allowedMentions:{parse:[]},
        ...(id ? {nonce:String(id).replaceAll('-','').slice(0,25),enforceNonce:true} : {})};
}

const courtTitles = {
    serve:['Notice of charge','Review the charge, evidence and response deadline.'],
    filed:['Charge filed','The notice is on the court record.'],
    decision:['Court decision','The written ruling is available.'],
    referred:['Referral to court','The court has received the case.'],
    appeal:['Appeal filed','The appeal is on the docket.'],
    iia_review:['IIA review','The Internal Investigation Agency has received the case.'],
    bench:['Bench appointed','Review the judicial assignment.'],
    bench_reset:['Judicial recusal','The bench will be reassigned.'],
    counsel:['Counsel appointed','The accused has designated you as counsel.'],
};
const securityTitles = {ban_account:'Account banned',ban_account_and_ip:'Panel access blocked',logout:'Sessions terminated',
    data_erased:'Panel data erased',ip_data_erased:'Stored IP data erased'};
const leaveTitles = {submitted:'submitted',approved:'approved',declined:'declined',ended:'ended early',cancelled:'cancelled',deleted:'deleted',revoked:'revoked'};
const categories = {PERSONNEL_RESET:'rank',DISCHARGE:'rank',OFFER:'promotion',MENTION:'mention',DEPT_REVIEW:'discipline',QUOTA_WARNING:'warning',
    CLEARANCE:'rank',APPOINTED:'rank',RELEASED:'rank',SANCTION:'discipline',RESTORED:'discipline'};
// Jobs already queued by older panels may still use the original rank summary.
function liveDescription(kind, description) {
    const value = String(description ?? '').replace(/^Appointment confirmed\. /,'').replace(/^AUTOMATED HOLD \/ /,'');
    const [summary, ...details] = value.split(/(?<= · Level \d+\.)\s+/);
    const duties = details.join(' ');
    const parts = summary.split(' · ');
    const level = parts.at(-1);
    if (['APPOINTED', 'OFFER'].includes(kind) && [2,3].includes(parts.length) && /^Level \d+\.$/.test(level)) {
        const rank = parts.at(-2);
        const action = kind === 'OFFER' ? 'You have been offered the rank of '+rank :
            parts.length === 3 ? 'You joined '+parts[0]+'. Your rank is '+rank : 'Your new rank is '+rank;
        return action+'. '+(kind === 'OFFER' ? 'The clearance for this rank is ' : 'Your clearance is ')+level+
            (duties ? ' '+duties.replace(/Weekly upkeep (\d+) minutes\./, 'You need $1 minutes on duty each week.') : '');
    }
    return value.replace(/(\d)–(?=\d)/g, '$1 to ').replace(/\s*[·•—–]\s*/g, '. ');
}
function personnelReset(payload,url,id,preview=false) {
    const change=payload.removedDepartments === false ? 'We reset your clearance' : 'We removed your department memberships and clearance';
    const note=String(payload.description || '').trim();
    return notice('Personnel reset',[
        preview && '**Preview only. Your account has not changed.**',
        'Your rank is now Class D. '+change+' so everyone starts under the same rules when AUTO launches. This is not a disciplinary action.',
        'Send a join request to your chosen department’s Roblox group, then take the assessment under **Join a department** on the panel. AUTO checks your duty time, XP and exam results and offers promotions when you qualify.',
        note && '**From the Administrator**\n'+clean(note)
    ],'Open panel',url+'/',id);
}
function live(j,url){
    const p=j.payload;
    if (j.kind === 'PERSONNEL_RESET') return personnelReset(p,url,j.id);
    const [label,section]=({
        DISCHARGE:['View discharge','discharge'],OFFER:['Review promotion','promotions'],MENTION:['Open communication'],DEPT_REVIEW:['Review case','discipline'],
        QUOTA_WARNING:['View quota','quota'],APPOINTED:['View department'],SANCTION:['Review record','discipline'],
    })[j.kind] || ['Open panel'];
    const title=sentence(String(p.title || 'Personnel notice').trim() || 'Personnel notice').replace(/^Iia /,'IIA ').replace(/\s*[·•—–]\s*/g, ' for ');
    const quote = j.kind==='MENTION' && p.excerpt ? '> '+clean(p.excerpt)+(p.excerpt.length>1200?'…':'') : '';
    return notice(title,[clean(liveDescription(j.kind,p.description)),quote],label,
        department(url,j.department_id,section),j.id);
}
function quota(j,url,duration){
    return notice(j.notification_type==='missed'?'Weekly quota missed':'Weekly quota reminder',
        ['**'+clean(j.departmentName)+'**\nWeek of '+clean(j.week_start),
        duration(j.earned_seconds)+' of '+duration(j.required_seconds)+' recorded.'],
        'View quota',department(url,j.department_id,'quota'),j.id);
}
function court(j,url){
    const [title,line]=courtTitles[j.kind]||['Court update','Your case file has changed.'];
    return notice(title,[line],'Open court file',url+'/court?case='+encodeURIComponent(j.case_id),j.id);
}
function security(j,url){
    return notice(securityTitles[j.action]||'Account security update',[clean(j.reason || 'Administrative action'),
        '-# A record of this action is retained.'],'Open panel',url+'/',j.id);
}
function leave(j,url){
    return notice('Leave '+(leaveTitles[j.outcome]||'updated'),[clean(j.departmentName),
        clean(j.startDate)+' to '+clean(j.endDate)+' (UTC)',clean(j.reason)],'View leave',department(url,j.department_id,'leave'),j.id);
}
function application(accepted,name,dept,reason,reapply){
    return notice(accepted?'Application accepted':'Application declined',[clean(name)+' ('+clean(dept)+')',clean(reason),
        reapply && 'You can reapply in three days.'],'Open departments',base()+'/');
}
function verification(verified,role){
    return notice(verified?'Age verified':'Verification required',
        [verified?'18+ check complete. Your role is '+clean(role)+'.':clean(role)+' was removed because no valid 18+ record was found. Contact staff if this is incorrect.'],
        'View account',base()+'/account');
}
function demotions(lines) {
    return notice('Department demotion',lines.map(clean),'View departments',base()+'/');
}
function rank(name,previous,current,demotion=false){
    return notice(demotion?'Demotion confirmed':'Rank updated',[clean(name), previous && current ? 'Your rank changed from '+clean(previous)+' to '+clean(current)+'.' : clean(current || previous)],'View departments',base()+'/');
}
function session(activity,url){
    return notice('Session reminder',[clean(activity.displayName||'Area 37')+' started <t:'+activity.startedAt+':R>',
        'If the session has finished, run `/session end`.'],'Facility status',url);
}
function host(type,title,status,time,url,row){
    const message=notice(type+' controls',[clean(title),status,time],'View post',url);
    if (row) message.components[0].addActionRowComponents(row);
    return message;
}
module.exports = {heading,host,notice,live,personnelReset,quota,court,security,leave,application,verification,rank,demotions,session,categories,courtTitles,securityTitles,leaveTitles};
