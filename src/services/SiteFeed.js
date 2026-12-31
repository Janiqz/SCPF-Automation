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

function feed(summary, activity, alarm, row) {
    const s = summary;
    const incidents = [...s.scps.breached.map(name => name+' breached'), ...s.scps.incidents];
    const status = s.stale ? 'Awaiting telemetry' : { stable:'Operational', degraded:'Support needed', critical:'Emergency' }[s.level];
    const body = [
        '**'+status+'**  ·  '+s.playerCount+(s.playerCount===1?' person':' people')+(s.stale?' at last report':' on site'),
        s.stale ? 'The information below is from the last report.' :
            incidents.length ? '**Containment team needed** · '+clean(incidents.join(', ')) :
            s.paidRiot.active ? 'Report to Security for riot response.' :
            s.damage ? 'Engineering and Logistics can help restore the site.' :
            s.level==='critical' ? 'Follow site command and the active alarm.' :
            s.level==='degraded' ? 'Logistics can help replenish supplies.' :
            s.playerCount ? 'Join the current shift or invite your department.' : 'Open the site for a new shift.',
        activity?.active && '\n**'+clean(activity.statusLabel || activity.displayName || activity.type)+'** · Started <t:'+Math.floor(activity.startedAt || 0)+':R>',
        activity?.active && clean(activity.reason),
        s.paidRiot.active && '**Paid riot active**'+(s.paidRiot.endsAt ? ' · Ends <t:'+s.paidRiot.endsAt+':R>' : '')
    ].filter(Boolean).join('\n');
    const count = (n,total) => n+(total ? ' of '+total : '')+' broken';
    const ratio = s.capacity ? Math.max(0,Math.min(10,Math.round(10*s.stock/s.capacity))) : 0;
    const detail = [
        '### Site operations',
        '**Alarm**  ·  '+clean(alarm),
        '**Containment**  ·  '+(incidents.length ? incidents.length+' active' : s.scps.tracked.length ? s.scps.tracked.length+' tracked, all contained' : 'No tracking data'),
        '**Medical**  ·  '+(s.casualties.Count==null?'Awaiting report':Number(s.casualties.Count)+' deaths in the last minute'),
        '### Infrastructure  ·  '+(s.damage||'Stable'),
        'Lighting  ·  '+count(s.brokenLights,s.totalLights)+'\nScanners  ·  '+count(s.brokenScanners,s.totalScanners),
        'Elevators  ·  '+count(s.brokenElevators,s.totalElevators)+'  ·  '+s.disabledElevators+' disabled',
        '**Cafeteria**  '+(s.capacity ? '▰'.repeat(ratio)+'▱'.repeat(10-ratio)+'  '+s.stock+' / '+s.capacity : 'No stock data'),
        '', '-# '+(s.updatedAt ? 'Report <t:'+Math.floor(s.updatedAt)+':R>' : 'Waiting for first report')+'  ·  Session alerts include your departments.'
    ].join('\n');
    const accent = s.stale ? 0x8994a1 : {stable:0xffffff, degraded:0xefad4c, critical:0xe55555}[s.level];
    return card({ title: marker, body, detail, row, accent });
}

module.exports = { marker, clean, card, edit, feed };
