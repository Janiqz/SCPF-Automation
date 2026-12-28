const axios = require('axios');

class NotificationPreferenceService {
    constructor(options = {}) {
        this.apiUrl = String(options.apiUrl || process.env.QUOTA_API_URL || '').replace(/\/+$/, '');
        this.secret = String(options.secret || process.env.QUOTA_BOT_SECRET || '');
        this.http = options.httpClient || axios;
        this.cache = new Map();
        this.cacheMs = 60 * 1000;
    }

    isConfigured() {
        return /^https?:\/\//.test(this.apiUrl) && this.secret.length >= 16;
    }

    async canSend(discordId, category) {
        const id = String(discordId);
        if (!this.isConfigured() || !/^\d{16,20}$/.test(id)) throw Error('Notification preferences unavailable');
        const cached = this.cache.get(id);
        if (cached && cached.expiresAt > Date.now()) return cached.enabled || cached.required.includes(category);
        const { data } = await this.http.get(this.apiUrl+'/api/internal/notifications/preferences', {
            params: { discordId:id }, headers: { Authorization: 'Bearer '+this.secret },
            timeout: 10000, maxRedirects: 0
        });
        if (typeof data?.botDmsEnabled !== 'boolean' || !Array.isArray(data.required)) throw Error('Invalid notification preferences');
        if (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(id,{enabled:data.botDmsEnabled, required:data.required, expiresAt:Date.now()+this.cacheMs});
        return data.botDmsEnabled || data.required.includes(category);
    }
}
module.exports = NotificationPreferenceService;
