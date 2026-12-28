const QuotaNotificationService = require('./QuotaNotificationService');
const Notices = require('./Notices');

class SecurityNoticeService extends QuotaNotificationService {
    constructor(client, options = {}) {
        super(client, options);
        this.intervalMs = 30000;
    }
    endpoint() { return this.apiUrl + '/api/internal/security-notices'; }
    category() { return 'security'; }
    buildMessage(job) { return Notices.security(job,this.apiUrl); }
}
module.exports = SecurityNoticeService;
