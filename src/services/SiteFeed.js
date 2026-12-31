const { ContainerBuilder, MessageFlags, TextDisplayBuilder, MediaGalleryBuilder, SeparatorBuilder, escapeMarkdown } = require('discord.js');
const { heading } = require('./Notices');

const marker = 'Area 37 · Site feed';
const clean = value => escapeMarkdown(String(value || '').replace(/[\r\n]+/g, ' ').replace(/@/g, '@\u200b').slice(0, 500));
const text = value => new TextDisplayBuilder().setContent(value);

function card({ title, body, detail, row, mention, banner, accent = 0xffffff }) {
    const box = new ContainerBuilder().setAccentColor(accent)
        .addTextDisplayComponents(text(['-# '+heading, mention?.content, '## '+title, body].filter(Boolean).join('\n')));
    if (detail) box.addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(text(detail));
    if (banner?.url) box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: banner.url } }));
    if (row?.components.length) box.addActionRowComponents(row);
    return {
        flags: MessageFlags.IsComponentsV2, components: [box],
        allowedMentions: mention?.allowedMentions || { parse: [] },
        ...(banner?.files ? { files: banner.files } : {})
    };
}

// Discord requires legacy content and embeds to be cleared on conversion.
const edit = payload => ({ ...payload, embeds: [], content: null, attachments: [] });

function feed(s, activity, alarm, row) {
    const accent = s.stale ? 0x8994a1 : {stable:0xffffff, degraded:0xd5a056, critical:0xd95858}[s.level];
    const incidents = [...s.scps.breached.map(name => name+' breached'), ...s.scps.incidents];
    const status = s.stale ? 'Awaiting telemetry' : {stable:'Operational', degraded:'Support required', critical:'Emergency'}[s.level];
    const section = (title,body,colour=0x465365) => new ContainerBuilder().setAccentColor(colour)
        .addTextDisplayComponents(text('### '+title+'\n'+body));
    const report = s.updatedAt ? '<t:'+Math.floor(s.updatedAt)+':f>  ·  <t:'+Math.floor(s.updatedAt)+':R>' : 'No report received';
    const count = s.playerCount+' '+(s.playerCount===1?'person':'people');
    const header = new ContainerBuilder().setAccentColor(accent)
        .addTextDisplayComponents(text([
            '-# '+heading, '## '+marker, '**'+status+'**  ·  '+count+(s.stale?' at last report':' on site'),
            s.stale ? 'Live contact is pending. The following figures reflect the last recorded conditions.' : null,
            '-# '+report
        ].filter(Boolean).join('\n')))
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems({media:{url:'attachment://ThumbnailCoverAnnouncement.png'}}));
    const duty = activity?.active ? '**'+clean(activity.statusLabel||activity.displayName||activity.type)+'**'+
        (activity.startedAt?'  ·  Started <t:'+Math.floor(activity.startedAt)+':R>':'')+'\n'+clean(activity.reason) :
        'No organised session is currently scheduled on this feed.';
    const security = [
        '**Alarm status**  ·  '+clean(alarm),
        incidents.length ? clean(incidents.join(', ')) : s.scps.tracked.length ?
            'All '+s.scps.tracked.length+' monitored anomalies were contained at the time of reporting.' : 'Containment records are unavailable.',
        s.paidRiot.active && '**Class-D riot in progress**'+(s.paidRiot.endsAt?'  ·  Ends <t:'+s.paidRiot.endsAt+':R>':'')
    ].filter(Boolean).join('\n');
    const systems = (name,broken,total)=>'**'+name+'**  ·  '+(total?(total-broken)+' of '+total+' operational':broken?broken+' out of service':'Awaiting inspection');
    const engineering = [systems('Lighting',s.brokenLights,s.totalLights),
        systems('Security scanners',s.brokenScanners,s.totalScanners),
        systems('Elevators',s.brokenElevators,s.totalElevators)+(s.disabledElevators?'  ·  '+s.disabledElevators+' disabled':'')].join('\n');
    const ratio = s.capacity ? Math.max(0,Math.min(10,Math.round(10*s.stock/s.capacity))) : 0;
    const food = s.capacity ? '**Cafeteria reserves**  ·  '+s.stock+' of '+s.capacity+' units\n'+
        '▰'.repeat(ratio)+'▱'.repeat(10-ratio)+'   '+Math.round(100*s.stock/s.capacity)+'%' : 'Cafeteria inventory is awaiting confirmation.';
    const medical = s.casualties.Count==null ? 'No medical report was received for this interval.' :
        Number(s.casualties.Count)===0 ? 'No fatalities recorded in the preceding minute.' :
        '**'+Number(s.casualties.Count)+' '+(Number(s.casualties.Count)===1?'fatality':'fatalities')+'** recorded in the preceding minute.';
    const operations = section('Personnel deployment',duty);
    if (row?.components.length) operations.addActionRowComponents(row);
    operations.addTextDisplayComponents(text('-# Session alerts include callouts for your assigned departments.'));
    return {
        flags:MessageFlags.IsComponentsV2,allowedMentions:{parse:[]},
        components:[header,section('Security and containment',security,incidents.length?accent:undefined),
            section('Engineering  /  '+(s.damage||'Facilities'),engineering),
            section('Logistics',food),section('Medical report',medical),operations],
        files:require('../utils/embedImage').resolveEmbedImage({imageFile:'assets/ThumbnailCoverAnnouncement.png'}).files
    };
}

module.exports = { marker, clean, card, edit, feed };
