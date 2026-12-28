const QuotaNotificationService = require('./QuotaNotificationService');
const Notices = require('./Notices');

class CourtNoticeService extends QuotaNotificationService {
    constructor(client, options = {}) {
        super(client, options);
        this.intervalMs = 120000;
    }
    endpoint() { return this.apiUrl + '/api/internal/court/notices'; }
    category() { return 'court'; }
    buildMessage(job) { return Notices.court(job,this.apiUrl); }
}
module.exports = CourtNoticeService;
