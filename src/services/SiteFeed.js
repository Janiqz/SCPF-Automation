const { ContainerBuilder, MessageFlags, TextDisplayBuilder, MediaGalleryBuilder, SeparatorBuilder, escapeMarkdown } = require('discord.js');
const { heading } = require('./Notices');

const marker = 'Area 37 · Site feed';
const clean = value => escapeMarkdown(String(value || '').replace(/[\r\n]+/g, ' ').replace(/@/g, '@\u200b').slice(0, 500));
const text = value => new TextDisplayBuilder().setContent(value);

function card({ title, body, detail, row, mention, banner }) {
    const box = new ContainerBuilder().setAccentColor(0xffffff)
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
    const status = { stable: '🟢 Stable', degraded: '🟡 Repairs needed', critical: '🔴 Emergency' }[s.level];
    const people = s.playerCount === 1 ? '1 person' : s.playerCount+' people';
    const action = s.level === 'critical' ? 'Check the alarm and follow site command when you arrive.'
        : s.level === 'degraded' ? 'Join the maintenance effort and help restore the site.'
        : s.playerCount ? 'Join the team on shift at Area 37.' : 'Start a shift at Area 37 and invite your team.';
    const body = [
        '**'+status+'**  ·  '+people+(s.stale ? ' at last report' : ' on site'),
        s.stale ? 'Waiting for a fresh report. Join Area 37 to find an available server.' : action,
        activity?.active && '\n**'+clean(activity.statusLabel || activity.displayName || activity.type)+'** · Started <t:'+Math.floor(activity.startedAt || 0)+':R>',
        activity?.active && clean(activity.reason),
        s.paidRiot.active && '**Paid riot active**'+(s.paidRiot.endsAt ? ' · Ends <t:'+s.paidRiot.endsAt+':R>' : '')
    ].filter(Boolean).join('\n');
    const incidents = [...s.scps.breached.map(name => name+' breached'), ...s.scps.incidents];
    const containment = incidents.length ? clean(incidents.join(', ')) : s.scps.tracked.length ? s.scps.tracked.length+' tracked, all contained' : 'No tracking data';
    const count = (n,total) => n+(total ? ' of '+total : '')+' broken';
    const detail = [
        '**Containment**  '+containment,
        '**Alarm**  '+clean(alarm),
        '', '**Lighting**  '+count(s.brokenLights,s.totalLights)+'  ·  **Scanners**  '+count(s.brokenScanners,s.totalScanners),
        '**Elevators**  '+count(s.brokenElevators,s.totalElevators)+'  ·  '+s.disabledElevators+' disabled',
        '**Cafeteria**  '+(s.capacity ? s.stock+' of '+s.capacity+' stocked' : 'No stock data'),
        '', '-# '+(s.updatedAt ? 'Last report <t:'+Math.floor(s.updatedAt)+':R>' : 'Waiting for the first report')+'  ·  Updates automatically'
    ].join('\n');
    return card({ title: marker, body, detail, row });
}

module.exports = { marker, clean, card, edit, feed };
