const QuotaNotificationService = require('./QuotaNotificationService');
const Notices = require('./Notices');

class LeaveNotificationService extends QuotaNotificationService {
    constructor(client, options = {}) {
        super(client, options);
        this.intervalMs = 120000;
    }
    endpoint() { return this.apiUrl + '/api/internal/leave/notifications'; }
    category() { return 'leave'; }
    buildMessage(job) { return Notices.leave(job,this.apiUrl); }
}
module.exports = LeaveNotificationService;
