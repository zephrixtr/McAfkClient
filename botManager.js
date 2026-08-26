// botManager.js
// Coklu hesap yonetimi + AFK korumasi + otomatik mesaj + HESAP BASI discord webhook koprusu
// + otomatik yeniden baglanma + giris sonrasi /login ve /skyblock otomasyonu.
//
// NOT: createBot() icindeki mineflayer.createBot(...) cagrisi ve temel baglanti
// mantigi (host/port/username/version/auth), orijinal "Zeinharde's AFK Client"
// index.js dosyasindan alinan GIRIS ALTYAPISIDIR. Geri kalan her sey bu panel
// icin yazilmistir.

const mineflayer = require('mineflayer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { SocksClient } = require('socks');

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
    autoMessage: { text: '', intervalSec: 60, enabled: false },
    afkProtection: { enabled: true },
    discordBot: { token: '', allowedUserIds: [], enabled: false }
};

// Baglanti/giris zamanlamalari (ms)
const RECONNECT_DELAY = 100000; // baglanti koptuktan 100sn sonra tekrar dene
const LOGIN_DELAY = 10000;      // spawn'dan 10sn sonra /login
const SKYBLOCK_DELAY = 25000;   // spawn'dan 25sn sonra (login'den 15sn sonra) /skyblock

class BotManager {
    constructor(io) {
        this.io = io;
        this.accounts = loadJSON(ACCOUNTS_FILE, []); // persisted config only (no live state)
        this.settings = { ...DEFAULT_SETTINGS, ...loadJSON(SETTINGS_FILE, {}) };
        this.runtime = new Map(); // id -> { bot, status, shouldRun, timers: {...}, logs: [] }
        for (const acc of this.accounts) {
            this.runtime.set(acc.id, { bot: null, status: 'stopped', shouldRun: false, timers: {}, logs: [] });
        }
    }

    // ---------- persistence ----------
    persistAccounts() {
        saveJSON(ACCOUNTS_FILE, this.accounts);
    }
    persistSettings() {
        saveJSON(SETTINGS_FILE, this.settings);
    }

    // ---------- logging / discord (hesap basi webhook) ----------
    // discordMessage verilirse Discord'a o metin gider (ornegin sifre gizlenmis hali),
    // panel konsolunda ise her zaman tam 'message' gosterilir.
    log(id, message, level = 'info', overrideUsername = null, discordMessage = null) {
        const acc = this.accounts.find(a => a.id === id);
        const rt = this.runtime.get(id);
        const entry = { id, username: overrideUsername || (acc ? acc.username : id), message, level, ts: Date.now() };
        if (rt) {
            rt.logs.push(entry);
            if (rt.logs.length > 300) rt.logs.shift();
        }
        this.io.emit('log', entry);
        if (acc && acc.webhook) {
            const discordEntry = discordMessage !== null ? { ...entry, message: discordMessage } : entry;
            this.relayToDiscord(acc.webhook, discordEntry);
        }
    }

    // oyun ici mesajdan gercek gonderen oyuncuyu ve mesaj icerigini ayirmaya calisir
    // (vanilla "<Name> mesaj", guild/rank formatlari "... Name » mesaj", "Name: mesaj").
    // eslesme bulunamazsa null doner ve hesap kullanici adi kullanilmaya devam eder.
    parseSenderAndMessage(text) {
        const patterns = [
            /^<([A-Za-z0-9_]{2,16})>\s*([\s\S]+)$/,      // <Name> mesaj (vanilla)
            /([A-Za-z0-9_]{3,16})\s*»\s*([\s\S]+)$/,     // ... Name » mesaj (rank/guild formatlari)
            /([A-Za-z0-9_]{3,16})\s*:\s*([\s\S]+)$/      // ... Name: mesaj (guild/parti/officer chat)
        ];
        for (const re of patterns) {
            const m = text.match(re);
            if (m && m[1] && m[2]) return { sender: m[1], content: m[2].trim() };
        }
        return null;
    }

    async relayToDiscord(webhookUrl, entry) {
        if (!webhookUrl) return;
        const time = new Date(entry.ts).toLocaleTimeString('tr-TR', { hour12: false });
        const colorByLevel = {
            error: 0xef4444,
            warning: 0xeab308,
            success: 0x22c55e,
            system: 0x64748b,
            outgoing: 0x60a5fa,
            chat: 0x22c55e
        };
        try {
            await fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    embeds: [{
                        color: colorByLevel[entry.level] || 0x22c55e,
                        fields: [
                            { name: 'Username', value: String(entry.username).slice(0, 250) || '\u200b', inline: true },
                            { name: 'Time', value: time, inline: true },
                            { name: 'Message', value: String(entry.message).slice(0, 1000) || '\u200b', inline: false }
                        ]
                    }]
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
        const { discordBot, ...restSettings } = this.settings;
        return {
            accounts: this.accounts.map(a => ({
                ...a,
                password: undefined, // never send secrets in the broadcast state
                webhook: undefined,
                proxy: undefined,
                hasPassword: !!a.password,
                hasWebhook: !!a.webhook,
                hasProxy: !!a.proxy,
                status: this.runtime.get(a.id)?.status || 'stopped'
            })),
            settings: {
                ...restSettings,
                discordBot: {
                    enabled: discordBot?.enabled || false,
                    allowedUserIds: discordBot?.allowedUserIds || [],
                    hasToken: !!discordBot?.token
                }
            },
            logs: [].concat(...[...this.runtime.values()].map(r => r.logs)).sort((a, b) => a.ts - b.ts).slice(-300)
        };
    }

    // tam hesap bilgisini (sifre/webhook dahil) SADECE duzenleme formunu doldurmak icin dondurur
    getFullAccount(id) {
        const acc = this.accounts.find(a => a.id === id);
        return acc ? { ...acc } : null;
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
            version: cfg.version && cfg.version.trim() ? cfg.version.trim() : false, // false = mineflayer auto-detect
            webhook: cfg.webhook ? cfg.webhook.trim() : '',
            proxy: cfg.proxy ? cfg.proxy.trim() : '' // ornek: socks5://user:pass@ip:port veya http://ip:port
        };
        this.accounts.push(account);
        this.runtime.set(id, { bot: null, status: 'stopped', shouldRun: false, timers: {}, logs: [] });
        this.persistAccounts();
        return account;
    }

    editAccount(id, cfg) {
        const acc = this.accounts.find(a => a.id === id);
        if (!acc) return null;
        acc.username = cfg.username ?? acc.username;
        acc.host = cfg.host ?? acc.host;
        acc.port = cfg.port !== undefined ? (Number(cfg.port) || acc.port) : acc.port;
        acc.authType = cfg.authType === 'microsoft' ? 'microsoft' : 'offline';
        acc.version = cfg.version !== undefined ? (cfg.version.trim() ? cfg.version.trim() : false) : acc.version;
        // sifre/webhook/proxy bos gonderilirse mevcut deger korunur (kullanici degistirmek istemedigi surece)
        if (cfg.password !== undefined && cfg.password !== '') acc.password = cfg.password;
        if (cfg.clearPassword) acc.password = '';
        if (cfg.webhook !== undefined && cfg.webhook !== '') acc.webhook = cfg.webhook.trim();
        if (cfg.clearWebhook) acc.webhook = '';
        if (cfg.proxy !== undefined && cfg.proxy !== '') acc.proxy = cfg.proxy.trim();
        if (cfg.clearProxy) acc.proxy = '';
        this.persistAccounts();

        // calisiyorsa yeni ayarlarin gecerli olmasi icin yeniden baslat
        const rt = this.runtime.get(id);
        if (rt && (rt.status === 'running' || rt.status === 'connecting')) {
            const wasRunning = true;
            this.stopBot(id, { keepShouldRun: true });
            if (wasRunning) setTimeout(() => this.startBot(id), 500);
        }
        return acc;
    }

    removeAccount(id) {
        this.stopBot(id);
        this.accounts = this.accounts.filter(a => a.id !== id);
        this.runtime.delete(id);
        this.persistAccounts();
    }

    // ---------- ayarlar (otomatik mesaj + afk korumasi tum hesaplarda ortak) ----------
    setAutoMessage({ text, intervalSec, enabled }) {
        this.settings.autoMessage = {
            text: text ?? this.settings.autoMessage.text,
            intervalSec: Math.max(5, Number(intervalSec) || this.settings.autoMessage.intervalSec),
            enabled: !!enabled
        };
        this.persistSettings();
        // her zaman ONCE tum hesaplarin zamanlayicisini durdur (durum ne olursa olsun),
        // sonra sadece aktifse ve gercekten bagliysa yeniden baslat. Boylece 'kapat'
        // her sartta gercekten durdurmus olur.
        for (const acc of this.accounts) {
            const rt = this.runtime.get(acc.id);
            if (!rt) continue;
            this.stopAutoMessage(acc.id);
            if (this.settings.autoMessage.enabled && rt.status === 'running') {
                this.startAutoMessage(acc.id);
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

    setDiscordBotSettings({ token, allowedUserIds, enabled }) {
        const current = this.settings.discordBot || { token: '', allowedUserIds: [], enabled: false };
        let ids = current.allowedUserIds;
        if (Array.isArray(allowedUserIds)) {
            ids = allowedUserIds.map(s => String(s).trim()).filter(Boolean);
        } else if (typeof allowedUserIds === 'string') {
            ids = allowedUserIds.split(',').map(s => s.trim()).filter(Boolean);
        }
        this.settings.discordBot = {
            token: token !== undefined && token !== '' ? token.trim() : current.token,
            allowedUserIds: ids,
            enabled: !!enabled
        };
        this.persistSettings();
    }

    // ---------- proxy destegi (SOCKS4/5 ve HTTP CONNECT) ----------
    // proxyUrl ornekleri: 'socks5://kullanici:sifre@ip:port', 'socks4://ip:port', 'http://ip:port'
    async createProxyStream(proxyUrl, destHost, destPort) {
        const u = new URL(proxyUrl);
        const proxyPort = Number(u.port) || (u.protocol.startsWith('socks') ? 1080 : 8080);
        const username = u.username ? decodeURIComponent(u.username) : undefined;
        const password = u.password ? decodeURIComponent(u.password) : undefined;

        if (u.protocol === 'socks5:' || u.protocol === 'socks4:' || u.protocol === 'socks:') {
            const type = u.protocol === 'socks4:' ? 4 : 5;
            const info = await SocksClient.createConnection({
                proxy: { host: u.hostname, port: proxyPort, type, userId: username, password },
                command: 'connect',
                destination: { host: destHost, port: destPort }
            });
            return info.socket;
        }

        if (u.protocol === 'http:' || u.protocol === 'https:') {
            return new Promise((resolve, reject) => {
                const socket = net.connect(proxyPort, u.hostname, () => {
                    let authHeader = '';
                    if (username) {
                        const creds = Buffer.from(`${username}:${password || ''}`).toString('base64');
                        authHeader = `Proxy-Authorization: Basic ${creds}\r\n`;
                    }
                    socket.write(`CONNECT ${destHost}:${destPort} HTTP/1.1\r\nHost: ${destHost}:${destPort}\r\n${authHeader}\r\n`);
                });
                let buffer = '';
                const onData = (chunk) => {
                    buffer += chunk.toString('latin1');
                    if (buffer.includes('\r\n\r\n')) {
                        socket.removeListener('data', onData);
                        const statusLine = buffer.split('\r\n')[0];
                        if (/\s200\s/.test(statusLine) || /\s200$/.test(statusLine)) {
                            resolve(socket);
                        } else {
                            reject(new Error(`Proxy CONNECT basarisiz: ${statusLine}`));
                        }
                    }
                };
                socket.on('data', onData);
                socket.on('error', reject);
            });
        }

        throw new Error(`Desteklenmeyen proxy turu: ${u.protocol} (socks5://, socks4:// veya http:// kullan)`);
    }

    // ---------- bot lifecycle ----------
    startBot(id) {
        const acc = this.accounts.find(a => a.id === id);
        const rt = this.runtime.get(id);
        if (!acc || !rt) return;
        if (rt.status === 'running' || rt.status === 'connecting') return;

        // manuel/otomatik yeniden baglanma niyetini isaretle ve bekleyen reconnect timer'ini iptal et
        rt.shouldRun = true;
        if (rt.timers.reconnect) {
            clearTimeout(rt.timers.reconnect);
            rt.timers.reconnect = null;
        }

        rt.status = 'connecting';
        this.emitStatus(id);
        this.log(id, `Sunucuya baglaniliyor: ${acc.host}:${acc.port}${acc.proxy ? ' (proxy uzerinden)' : ''}`, 'system');

        this._connectAndCreateBot(id, acc, rt).catch((err) => {
            this.log(id, `Baglanti hatasi: ${err.message}`, 'error');
            rt.status = 'stopped';
            this.emitStatus(id);
            if (rt.shouldRun) {
                rt.timers.reconnect = setTimeout(() => this.startBot(id), RECONNECT_DELAY);
            }
        });
    }

    async _connectAndCreateBot(id, acc, rt) {
        const botOptions = {
            host: acc.host,
            port: acc.port,
            username: acc.username,
            version: acc.version, // false => otomatik surum tespiti
            auth: acc.authType === 'microsoft' ? 'microsoft' : 'offline'
        };

        // proxy tanimliysa once proxy uzerinden ham TCP baglantisini kur,
        // sonucu 'stream' olarak mineflayer'a veriyoruz (handshake host/port bilgisi hala korunur)
        if (acc.proxy) {
            const stream = await this.createProxyStream(acc.proxy, acc.host, acc.port);
            // kullanici bu arada 'Durdur' dediyse baglanma islemini burada iptal et
            if (!rt.shouldRun) {
                stream.destroy();
                return;
            }
            botOptions.stream = stream;
        }

        // ---- GIRIS ALTYAPISI (orijinal index.js'ten alinan baglanti mantigi) ----
        const bot = mineflayer.createBot(botOptions);
        // ---------------------------------------------------------------------

        if (!rt.shouldRun) {
            try { bot.quit(); } catch { /* yoksay */ }
            return;
        }

        rt.bot = bot;

        bot.on('spawn', () => {
            rt.status = 'running';
            this.emitStatus(id);
            this.log(id, `Sunucuya giris yapildi (${bot.username}).`, 'success');

            // ayni baglanti icinde 'spawn' birden fazla kez tetiklenirse (respawn, boyut gecisi vb.)
            // onceki login/skyblock zamanlayicilarini temizle, tekrar tekrar komut gitmesin
            if (rt.timers.login) clearTimeout(rt.timers.login);
            if (rt.timers.skyblock) clearTimeout(rt.timers.skyblock);

            // 10 saniye sonra /login sifre (sifre tanimliysa)
            if (acc.password) {
                rt.timers.login = setTimeout(() => {
                    if (rt.bot) {
                        rt.bot.chat(`/login ${acc.password}`);
                        // panel konsolunda sifre gorunur, Discord'a giden versiyonda gizlenir
                        this.log(
                            id,
                            `(otomatik) /login ${acc.password} komutu gonderildi.`,
                            'outgoing',
                            null,
                            '(otomatik) /login komutu gonderildi (sifre gizlendi).'
                        );
                    }
                }, LOGIN_DELAY);
            }

            // spawn'dan 25 saniye sonra (login'den 15sn sonra) /skyblock
            rt.timers.skyblock = setTimeout(() => {
                if (rt.bot) {
                    rt.bot.chat('/skyblock');
                    this.log(id, `(otomatik) /skyblock komutu gonderildi.`, 'outgoing');
                }
            }, SKYBLOCK_DELAY);

            this.startAfkProtection(id);
            if (this.settings.autoMessage.enabled) this.startAutoMessage(id);
        });

        bot.on('message', (jsonMsg) => {
            try {
                const raw = jsonMsg.toString();
                const parsed = this.parseSenderAndMessage(raw);
                if (parsed) {
                    // gercek gonderen oyuncu adiyla logla (Discord'da Username = oyuncu, Message = attigi mesaj)
                    this.log(id, parsed.content, 'chat', parsed.sender);
                } else {
                    // ayristirilamayan (sistem/duyuru vb.) mesajlarda hesap kullanici adi kullanilir
                    this.log(id, raw, 'chat');
                }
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
            this.clearTimers(id, { keepReconnect: false });
            this.emitStatus(id);
            this.log(id, 'Baglanti sonlandi.', 'system');

            // shouldRun hala true ise (kullanici manuel durdurmadiysa) 100sn sonra tekrar dene
            if (rt.shouldRun) {
                this.log(id, `${RECONNECT_DELAY / 1000} saniye sonra yeniden baglanmayi deneyecek.`, 'system');
                rt.timers.reconnect = setTimeout(() => {
                    this.startBot(id);
                }, RECONNECT_DELAY);
            }
        });
    }

    stopBot(id, opts = {}) {
        const rt = this.runtime.get(id);
        if (!rt) return;
        if (!opts.keepShouldRun) rt.shouldRun = false; // kullanicinin bilincli durdurmasi -> otomatik reconnect kapansin
        this.clearTimers(id);
        if (rt.bot) {
            try { rt.bot.quit(); } catch { /* yoksay */ }
        }
        rt.bot = null;
        rt.status = 'stopped';
        this.emitStatus(id);
        if (!opts.keepShouldRun) this.log(id, 'Bot durduruldu.', 'system');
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

    clearTimers(id, opts = {}) {
        const rt = this.runtime.get(id);
        if (!rt) return;
        if (rt.timers.afk) clearTimeout(rt.timers.afk);
        if (rt.timers.ad) clearInterval(rt.timers.ad);
        if (rt.timers.login) clearTimeout(rt.timers.login);
        if (rt.timers.skyblock) clearTimeout(rt.timers.skyblock);
        if (!opts.keepReconnect && rt.timers.reconnect) clearTimeout(rt.timers.reconnect);
        const keepReconnect = opts.keepReconnect ? rt.timers.reconnect : null;
        rt.timers = { reconnect: keepReconnect };
    }

    // ---------- AFK koruması: rastgele ziplama / bakis / sneak ----------
    startAfkProtection(id) {
        if (!this.settings.afkProtection.enabled) return;
        const rt = this.runtime.get(id);
        if (!rt) return;
        // ayni baglanti icinde 'spawn' birden fazla kez tetiklenirse (respawn, boyut gecisi vb.)
        // eski zamanlayiciyi once temizle, ust uste binmesin
        if (rt.timers.afk) {
            clearTimeout(rt.timers.afk);
            rt.timers.afk = null;
        }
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
            rt.timers.afk = null;
        }
    }

    // ---------- otomatik mesaj ----------
    startAutoMessage(id) {
        const rt = this.runtime.get(id);
        const { text, intervalSec } = this.settings.autoMessage;
        if (!rt || !text) return;
        // ayni baglanti icinde 'spawn' birden fazla kez tetiklenirse eski interval'i once temizle
        if (rt.timers.ad) {
            clearInterval(rt.timers.ad);
            rt.timers.ad = null;
        }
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
