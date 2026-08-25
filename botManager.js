// botManager.js
// Coklu hesap yonetimi + AFK korumasi + otomatik mesaj + discord webhook koprusu.
//
// NOT: createBot() icindeki mineflayer.createBot(...) cagrisi ve temel baglanti
// mantigi (host/port/username/version/auth), orijinal "Zeinharde's AFK Client"
// index.js dosyasindan alinan GIRIS ALTYAPISIDIR. Geri kalan her sey
// (coklu hesap yonetimi, rastgele AFK korumasi, otomatik mesaj, discord
// webhook koprusu, web paneli entegrasyonu) bu panel icin yeni yazilmistir.

const mineflayer = require('mineflayer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function loadJSON(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return fallback;
    }
}
function saveJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const DEFAULT_SETTINGS = {
    discordWebhook: '',
    autoMessage: { text: '', intervalSec: 60, enabled: false },
    afkProtection: { enabled: true }
};

class BotManager {
    constructor(io) {
        this.io = io;
        this.accounts = loadJSON(ACCOUNTS_FILE, []); // persisted config only (no live state)
        this.settings = { ...DEFAULT_SETTINGS, ...loadJSON(SETTINGS_FILE, {}) };
        this.runtime = new Map(); // id -> { bot, status, timers: {afk, ad}, logs: [] }
        for (const acc of this.accounts) {
            this.runtime.set(acc.id, { bot: null, status: 'stopped', timers: {}, logs: [] });
        }
    }

    // ---------- persistence ----------
    persistAccounts() {
        saveJSON(ACCOUNTS_FILE, this.accounts);
    }
    persistSettings() {
        saveJSON(SETTINGS_FILE, this.settings);
    }

    // ---------- logging / discord ----------
    log(id, message, level = 'info') {
        const acc = this.accounts.find(a => a.id === id);
        const rt = this.runtime.get(id);
        const entry = { id, username: acc ? acc.username : id, message, level, ts: Date.now() };
        if (rt) {
            rt.logs.push(entry);
            if (rt.logs.length > 300) rt.logs.shift();
        }
        this.io.emit('log', entry);
        this.relayToDiscord(entry);
    }

    async relayToDiscord(entry) {
        const url = this.settings.discordWebhook;
        if (!url) return;
        try {
            await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    content: `**[${entry.username}]** ${entry.message}`.slice(0, 1900)
                })
            });
        } catch (err) {
            console.log(`[discord webhook error] ${err.message}`);
        }
    }

    emitStatus(id) {
        const rt = this.runtime.get(id);
        if (!rt) return;
        this.io.emit('status', { id, status: rt.status });
    }

    getState() {
        return {
            accounts: this.accounts.map(a => ({
                ...a,
                password: undefined, // never send password to client
                status: this.runtime.get(a.id)?.status || 'stopped'
            })),
            settings: this.settings,
            logs: [].concat(...[...this.runtime.values()].map(r => r.logs)).sort((a, b) => a.ts - b.ts).slice(-300)
        };
    }

    // ---------- account CRUD ----------
    addAccount(cfg) {
        const id = crypto.randomUUID();
        const account = {
            id,
            username: cfg.username,
            password: cfg.password || '',
            host: cfg.host,
            port: Number(cfg.port) || 25565,
            authType: cfg.authType === 'microsoft' ? 'microsoft' : 'offline',
            version: cfg.version && cfg.version.trim() ? cfg.version.trim() : false // false = mineflayer auto-detect
        };
        this.accounts.push(account);
        this.runtime.set(id, { bot: null, status: 'stopped', timers: {}, logs: [] });
        this.persistAccounts();
        return account;
    }

    removeAccount(id) {
        this.stopBot(id);
        this.accounts = this.accounts.filter(a => a.id !== id);
        this.runtime.delete(id);
        this.persistAccounts();
    }

    // ---------- settings ----------
    setDiscordWebhook(url) {
        this.settings.discordWebhook = url || '';
        this.persistSettings();
    }

    setAutoMessage({ text, intervalSec, enabled }) {
        this.settings.autoMessage = {
            text: text ?? this.settings.autoMessage.text,
            intervalSec: Math.max(5, Number(intervalSec) || this.settings.autoMessage.intervalSec),
            enabled: !!enabled
        };
        this.persistSettings();
        // apply live to all running bots
        for (const acc of this.accounts) {
            const rt = this.runtime.get(acc.id);
            if (rt && rt.status === 'running') {
                this.stopAutoMessage(acc.id);
                if (this.settings.autoMessage.enabled) this.startAutoMessage(acc.id);
            }
        }
    }

    setAfkProtection(enabled) {
        this.settings.afkProtection = { enabled: !!enabled };
        this.persistSettings();
        for (const acc of this.accounts) {
            const rt = this.runtime.get(acc.id);
            if (rt && rt.status === 'running') {
                this.stopAfkProtection(acc.id);
                if (enabled) this.startAfkProtection(acc.id);
            }
        }
    }

    // ---------- bot lifecycle ----------
    startBot(id) {
        const acc = this.accounts.find(a => a.id === id);
        const rt = this.runtime.get(id);
        if (!acc || !rt) return;
        if (rt.status === 'running' || rt.status === 'connecting') return;

        rt.status = 'connecting';
        this.emitStatus(id);
        this.log(id, `Sunucuya baglaniliyor: ${acc.host}:${acc.port}`, 'system');

        // ---- GIRIS ALTYAPISI (orijinal index.js'ten alinan baglanti mantigi) ----
        const bot = mineflayer.createBot({
            host: acc.host,
            port: acc.port,
            username: acc.username,
            version: acc.version, // false => otomatik surum tespiti
            auth: acc.authType === 'microsoft' ? 'microsoft' : 'offline'
        });
        // ---------------------------------------------------------------------

        rt.bot = bot;

        bot.on('spawn', () => {
            rt.status = 'running';
            this.emitStatus(id);
            this.log(id, `Sunucuya giris yapildi (${bot.username}).`, 'success');
            if (acc.password && acc.authType === 'offline') {
                // yaygin login eklentileri icin otomatik giris denemesi
                bot.chat(`/login ${acc.password}`);
            }
            this.startAfkProtection(id);
            if (this.settings.autoMessage.enabled) this.startAutoMessage(id);
        });

        bot.on('message', (jsonMsg) => {
            try {
                this.log(id, jsonMsg.toString(), 'chat');
            } catch {
                // yoksay
            }
        });

        bot.on('kicked', (reason) => {
            this.log(id, `Sunucudan atildi: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`, 'warning');
        });

        bot.on('error', (err) => {
            this.log(id, `Hata: ${err.message}`, 'error');
        });

        bot.on('end', () => {
            rt.status = 'stopped';
            rt.bot = null;
            this.clearTimers(id);
            this.emitStatus(id);
            this.log(id, 'Baglanti sonlandi.', 'system');
        });
    }

    stopBot(id) {
        const rt = this.runtime.get(id);
        if (!rt) return;
        this.clearTimers(id);
        if (rt.bot) {
            try { rt.bot.quit(); } catch { /* yoksay */ }
        }
        rt.bot = null;
        rt.status = 'stopped';
        this.emitStatus(id);
        this.log(id, 'Bot durduruldu.', 'system');
    }

    startAll() {
        for (const acc of this.accounts) this.startBot(acc.id);
    }
    stopAll() {
        for (const acc of this.accounts) this.stopBot(acc.id);
    }

    sendChat(id, message) {
        const rt = this.runtime.get(id);
        if (rt && rt.bot) {
            rt.bot.chat(message);
            this.log(id, `(konsol) ${message}`, 'outgoing');
        }
    }

    clearTimers(id) {
        const rt = this.runtime.get(id);
        if (!rt) return;
        if (rt.timers.afk) clearInterval(rt.timers.afk);
        if (rt.timers.ad) clearInterval(rt.timers.ad);
        rt.timers = {};
    }

    // ---------- AFK koruması: rastgele ziplama / bakis / sneak ----------
    startAfkProtection(id) {
        if (!this.settings.afkProtection.enabled) return;
        const rt = this.runtime.get(id);
        if (!rt) return;
        const tick = () => {
            const bot = rt.bot;
            if (!bot || !bot.entity) return;
            const action = Math.floor(Math.random() * 3);
            if (action === 0) {
                bot.setControlState('jump', true);
                setTimeout(() => bot.setControlState('jump', false), 400 + Math.random() * 300);
            } else if (action === 1) {
                const yaw = Math.random() * Math.PI * 2 - Math.PI;
                const pitch = (Math.random() * 0.6 - 0.3);
                bot.look(yaw, pitch, true);
            } else {
                bot.setControlState('sneak', true);
                setTimeout(() => bot.setControlState('sneak', false), 500 + Math.random() * 500);
            }
        };
        const schedule = () => {
            const delay = 20000 + Math.random() * 20000; // 20-40sn rastgele
            rt.timers.afk = setTimeout(() => {
                tick();
                schedule();
            }, delay);
        };
        schedule();
    }
    stopAfkProtection(id) {
        const rt = this.runtime.get(id);
        if (rt && rt.timers.afk) {
            clearTimeout(rt.timers.afk);
            clearInterval(rt.timers.afk);
            rt.timers.afk = null;
        }
    }

    // ---------- otomatik mesaj ----------
    startAutoMessage(id) {
        const rt = this.runtime.get(id);
        const { text, intervalSec } = this.settings.autoMessage;
        if (!rt || !text) return;
        rt.timers.ad = setInterval(() => {
            if (rt.bot) {
                rt.bot.chat(text);
                this.log(id, `(otomatik mesaj) ${text}`, 'outgoing');
            }
        }, intervalSec * 1000);
    }
    stopAutoMessage(id) {
        const rt = this.runtime.get(id);
        if (rt && rt.timers.ad) {
            clearInterval(rt.timers.ad);
            rt.timers.ad = null;
        }
    }
}

module.exports = BotManager;
