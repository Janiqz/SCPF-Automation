const assert = require('assert');
const FacilityStateService = require('../src/services/FacilityStateService');
const FacilityStatusPublisher = require('../src/services/FacilityStatusPublisher');
const {
    summarizeSnapshot,
    buildMessage,
    formatAlarmName
} = require('../src/services/FacilityStatusPublisher');
const facilityCommand = require('../src/commands/facility');
const SessionAnnouncementService = require('../src/services/SessionAnnouncementService');

function snapshot(overrides = {}) {
    return {
        SchemaVersion: 1,
        Revision: 12,
        UpdatedAt: 1_000,
        PlaceId: 5161073653,
        JobId: 'job-id',
        PlayerCount: 18,
        Components: {
            Lights: { BrokenCount: 2, TotalLights: 389 },
            Cafeteria: { TotalStock: 24, TotalCapacity: 30 },
            Alarms: { ActivePanelId: null },
            Elevators: { BrokenCount: 0, DisabledCount: 0, TotalElevators: 12 },
            Scanners: { BrokenCount: 0, TotalScanners: 3 },
            'SCP:SCP-173': { Status: 'contained' }
        },
        ...overrides
    };
}

(async () => {
    const minorDamage = summarizeSnapshot(snapshot(), 1_030);
    assert.strictEqual(minorDamage.level, 'stable');
    assert.strictEqual(minorDamage.scps.tracked.length, 1);
    const severeDamageData = snapshot();
    severeDamageData.Components = { ...severeDamageData.Components, Lights: { BrokenCount: 40, TotalLights: 389 } };
    assert.strictEqual(summarizeSnapshot(severeDamageData, 1_030).level, 'degraded');
    const brokenElevatorData = snapshot();
    brokenElevatorData.Components = {
        ...brokenElevatorData.Components,
        Elevators: { BrokenCount: 1, DisabledCount: 0, TotalElevators: 12 }
    };
    assert.strictEqual(summarizeSnapshot(brokenElevatorData, 1_030).level, 'degraded');
    const disabledElevatorData = snapshot();
    disabledElevatorData.Components = {
        ...disabledElevatorData.Components,
        Elevators: { BrokenCount: 0, DisabledCount: 12, TotalElevators: 12 }
    };
    assert.strictEqual(summarizeSnapshot(disabledElevatorData, 1_030).level, 'stable');
    assert.strictEqual(formatAlarmName('BreachAlarmPanel'), 'Breach Alarm');
    assert.strictEqual(formatAlarmName('CodeYellowAlarmPanel'), 'Code Yellow Alarm');

    const persistedConfig = { guildId: 'guild', facilityStatus: { enabled: false } };
    let statusEdits = 0;
    let statusSends = 0;
    const persistedRecord = {
        guild_id: 'guild',
        channel_id: 'saved-channel',
        message_id: 'saved-message',
        enabled: 1
    };
    const persistentPublisher = new FacilityStatusPublisher({
        user: { id: 'bot' },
        channels: { fetch: async () => ({
            guildId: 'guild',
            isTextBased: () => true,
            messages: { fetch: async messageId => {
                assert.strictEqual(messageId, 'saved-message');
                return { id: messageId, author: { id: 'bot' }, edit: async () => { statusEdits += 1; } };
            } },
            send: async () => { statusSends += 1; throw new Error('A restored feed must not be reposted.'); }
        }) }
    }, {}, {
        getAllServerConfigs: () => [persistedConfig],
        addOrUpdateServer: () => ({ success: true })
    }, {
        getFacilityStatusMessage: () => persistedRecord,
        setFacilityStatusMessage: () => { throw new Error('Unchanged message data should not be rewritten.'); }
    });
    persistentPublisher.restorePersistentSettings();
    assert.deepStrictEqual(persistedConfig.facilityStatus, {
        enabled: true,
        channelId: 'saved-channel',
        messageId: 'saved-message'
    });
    await persistentPublisher.publish(persistedConfig, snapshot());
    assert.strictEqual(statusEdits, 1);
    assert.strictEqual(statusSends, 0);
    await assert.rejects(persistentPublisher.publish({ ...persistedConfig, guildId: 'wrong-guild' },snapshot()),/unavailable/);
    await assert.rejects(persistentPublisher.findStatusMessage({messages:{fetch:async()=>({author:{id:'other'}})}},'saved-message'),/different author/);
    assert.strictEqual(statusEdits, 1);

    const emergencyData = snapshot();
    emergencyData.Components = { ...emergencyData.Components, Alarms: { ActivePanelId: 'BreachAlarm' } };
    assert.strictEqual(summarizeSnapshot(emergencyData, 1_030).level, 'critical');

    const displacedData = snapshot();
    displacedData.Components = { ...displacedData.Components, 'SCP:SCP-173': { Status: 'displaced' } };
    assert.strictEqual(summarizeSnapshot(displacedData, 1_030).level, 'critical');

    assert.strictEqual(summarizeSnapshot(snapshot(), 1_500).level, 'stable');
    const payload = buildMessage(snapshot(), 1_030);
    const card = payload.components[0].toJSON();
    assert.strictEqual(card.accent_color, 0xffffff);
    assert.strictEqual(payload.flags, require('discord.js').MessageFlags.IsComponentsV2);
    assert(card.components[0].content.includes('SCP Foundation Authority Notification'));
    const sections = payload.components.map(box=>box.toJSON());
    assert.equal(sections.length,6);
    assert(sections[2].components[0].content.includes('3 of 3 operational'));
    assert.equal(payload.files[0].name,'ThumbnailCoverAnnouncement.png');
    const buttons = sections.at(-1).components[1].components;
    assert(buttons[0].url.includes('gameInstanceId=job-id'));
    assert(buttons.some(b => b.custom_id === 'facility_toggle_session_notifications'));
    const lastKnownPayload = buildMessage(snapshot(), 1_500);
    assert.strictEqual(lastKnownPayload.summary.stale, true);
    const stale = lastKnownPayload.components[0].toJSON().components;
    assert(stale[0].content.includes('at last report'));
    assert(!lastKnownPayload.components.at(-1).toJSON().components[1].components[0].url.includes('gameInstanceId'));
    assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
    const activityPayload = buildMessage(snapshot(), 1_030, {
        active: true,
        statusLabel: 'Paid Riot Active',
        reason: 'Commissioned event',
        startedAt: 1_020
    });
    assert(activityPayload.components.at(-1).toJSON().components[0].content.includes('Paid Riot Active'));
    const sessionService = new SessionAnnouncementService({}, {}, {}, {
        configPath: require('path').join(__dirname, '../config/activity.json')
    });
    assert.strictEqual(sessionService.isAuthorized({
        guild: { ownerId: 'owner' },
        user: { id: 'member' },
        member: { roles: { cache: [{ name: 'O5 Council' }] } }
    }), true);
    assert.strictEqual(sessionService.isAuthorized({
        guild: { ownerId: 'owner' },
        user: { id: 'member' },
        member: { roles: { cache: [{ name: 'Executive Personnel' }] } }
    }), true);
    assert.strictEqual(sessionService.isAuthorized({
        guild: { ownerId: 'owner' },
        user: { id: 'member' },
        member: { roles: { cache: [{ name: 'Site Director' }] } }
    }), true);
    assert.strictEqual(sessionService.isAuthorized({
        guild: { ownerId: 'owner' },
        user: { id: 'member' },
        member: { roles: { cache: [{ name: 'Foundation Personnel' }] } }
    }), false);
    assert.strictEqual(sessionService.buildMention({notifyMode:'everyone'}).content,'');
    const roleMention = sessionService.buildMention({ notifyMode: 'role', notifyRoleId: '123456789012345678' });
    assert.strictEqual(roleMention.content, '<@&123456789012345678>');
    assert.deepStrictEqual(roleMention.allowedMentions.roles, ['123456789012345678']);
    assert.strictEqual(sessionService.buildMention({ notifyMode: 'none' }).content, '');


    const subscriberRoleId = sessionService.loadConfig().subscriberRoleId;
    const roleChanges = [];
    let subscribed = false;
    const notificationInteraction = {
        user: { id: 'member' },
        guild: {
            members: {
                fetch: async () => ({
                    roles: {
                        cache: { has: () => subscribed },
                        add: async roleId => {
                            roleChanges.push(['add', roleId]);
                            subscribed = true;
                        },
                        remove: async roleId => {
                            roleChanges.push(['remove', roleId]);
                            subscribed = false;
                        }
                    }
                })
            }
        }
    };
    assert.strictEqual(await sessionService.toggleNotifications(notificationInteraction), true);
    assert.strictEqual(await sessionService.toggleNotifications(notificationInteraction), false);
    assert.deepStrictEqual(roleChanges, [
        ['add', subscriberRoleId],
        ['remove', subscriberRoleId]
    ]);

    let request;
    let resetRequest;
    const service = new FacilityStateService({
        apiKey: 'not-a-real-key',
        universeId: '1234',
        httpClient: {
            get: async (url, options) => {
                request = { url, options };
                return { data: { value: snapshot() } };
            },
            patch: async (url, data, options) => {
                resetRequest = { url, data, options };
                return { data: {} };
            }
        }
    });
    const result = await service.fetchSnapshot();
    assert.strictEqual(result.Revision, 12);
    assert(request.url.endsWith('/universes/1234/data-stores/FacilityState_v1/entries/canonical'));
    assert.strictEqual(request.options.headers['x-api-key'], 'not-a-real-key');
    const resetCommand = await service.requestReset('owner');
    assert.strictEqual(resetCommand.Action, 'reset');
    assert(resetRequest.url.endsWith('/entries/control?allowMissing=true'));
    assert.strictEqual(resetRequest.data.value.RequestedBy, 'owner');

    let editedSession;
    const endedActivity = {
        active: true,
        type: 'standard',
        displayName: 'Facility Session',
        reason: 'Test',
        announcementChannelId: 'channel',
        announcementMessageId: 'message'
    };
    const sessionConfig = {
        guildId: 'guild',
        facilityStatus: { enabled: true, channelId: 'channel', activity: endedActivity }
    };
    const lifecycleService = new SessionAnnouncementService({
        channels: {
            fetch: async () => ({
                isTextBased: () => true,
                messages: {
                    fetch: async () => ({ edit: async payload => { editedSession = payload; } })
                }
            })
        }
    }, {
        getServerConfig: () => sessionConfig,
        getAllServerConfigs: () => [sessionConfig],
        addOrUpdateServer: () => ({ success: true })
    }, {
        refreshGuild: async () => {}
    }, {
        configPath: require('path').join(__dirname, '../config/activity.json')
    });
    await lifecycleService.end({ guildId: 'guild', user: { id: 'owner' } });
    assert.strictEqual(endedActivity.active, false);
    assert(endedActivity.deleteAt - endedActivity.endedAt === 30 * 60);
    const ended = editedSession.components[0].toJSON();
    assert.strictEqual(ended.accent_color, 0xffffff);
    assert.deepStrictEqual(editedSession.embeds, []);
    assert.strictEqual(ended.components.at(-1).items[0].media.url, 'attachment://ThumbnailCoverAnnouncement.png');
    assert.strictEqual(editedSession.files[0].name, 'ThumbnailCoverAnnouncement.png');
    lifecycleService.stopCleanup();

    const reminderNow = Math.floor(Date.now() / 1000);
    const reminderActivity = {
        active: true,
        displayName: 'Facility Session',
        reason: 'Activity test',
        startedAt: reminderNow - (2 * 60 * 60),
        startedBy: 'starter',
        reminderAt: reminderNow - 1
    };
    const reminderConfig = {
        guildId: 'guild',
        facilityStatus: { enabled: true, channelId: 'channel', activity: reminderActivity }
    };
    let reminderDm = null;
    const reminderService = new SessionAnnouncementService({
        users: { fetch: async () => ({ send: async payload => { reminderDm = payload; } }) }
    }, {
        getServerConfig: () => reminderConfig,
        addOrUpdateServer: () => ({ success: true })
    }, {}, {
        configPath: require('path').join(__dirname, '../config/activity.json')
    });
    assert.strictEqual(await reminderService.sendSessionReminder('guild'), true);
    assert(reminderDm.components[0].toJSON().components[0].content.includes('/session end'));
    assert(reminderActivity.reminderSentAt);
    assert.strictEqual(await reminderService.sendSessionReminder('guild'), false);

    let unauthorizedReply;
    await facilityCommand.execute({
        guild: { ownerId: 'owner' },
        user: { id: 'not-owner' },
        reply: async payload => { unauthorizedReply = payload; }
    }, {});
    assert(unauthorizedReply.content.includes('Only the Discord server owner'));

    let alertsValue = null;
    let authorizedReply;
    await facilityCommand.execute({
        guild: { ownerId: 'owner' },
        guildId: 'guild',
        user: { id: 'owner' },
        deferReply: async () => {},
        editReply: async payload => { authorizedReply = payload; },
        options: {
            getSubcommand: () => 'alerts',
            getBoolean: () => true
        }
    }, {
        facilityState: { isConfigured: () => false },
        facilityStatus: { setAlerts: (_guildId, enabled) => { alertsValue = enabled; } }
    });
    assert.strictEqual(alertsValue, true);
    assert(authorizedReply.includes('enabled'));

    console.log('Facility status tests passed.');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
