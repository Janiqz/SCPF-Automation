const QuotaNotificationService = require('./QuotaNotificationService');

const notices = {
    serve: 'A written notice has been issued to you. Open your court file to read the charge, evidence, proposed sanction and response deadline.',
    filed: 'A notice of charge has been recorded. Open the court file to review it.',
    decision: 'A decision has been recorded. Open the court file for the written ruling and any available next steps.',
    referred: 'A case has been referred to the Court.',
    appeal: 'An appeal has been entered on the court docket.',
    iia_review: 'A case has moved to IIA review.',
    bench: 'The bench has been appointed. Open the court file to see the assignment.',
    bench_reset: 'A recusal has been recorded and the bench will be reassigned.',
    counsel: 'The accused has designated you as counsel. You can now access the court file.',
};

class CourtNoticeService extends QuotaNotificationService {
    constructor(client, options = {}) {
        super(client, options);
        this.intervalMs = 120_000;
    }

    endpoint() {
        return `${this.apiUrl}/api/internal/court/notices`;
    }

    buildMessage(job) {
        return {
            content: `**Foundation Court | Private notice**\n${notices[job.kind] || 'Your court file has been updated.'}\n${this.apiUrl}/court?case=${encodeURIComponent(job.case_id)}`,
            allowedMentions: { parse: [] },
            nonce: job.id.replaceAll('-', '').slice(0, 24),
            enforceNonce: true,
        };
    }
}

module.exports = CourtNoticeService;
