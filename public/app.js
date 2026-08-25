const socket = io();

let state = { accounts: [], settings: {}, logs: [] };

const accountList = document.getElementById('accountList');
const consoleEl = document.getElementById('console');
const chatAccountSelect = document.getElementById('chatAccountSelect');

const statusLabels = {
    stopped: 'Durduruldu',
    connecting: 'Bağlanıyor',
    running: 'Bağlı'
};

function renderAccounts() {
    if (!state.accounts.length) {
        accountList.innerHTML = '<p class="empty-hint">Henüz hesap eklenmedi. Yukarıdan bir hesap ekleyerek başlayın.</p>';
        chatAccountSelect.innerHTML = '';
        return;
    }
    accountList.innerHTML = state.accounts.map(acc => `
        <div class="account-card" data-id="${acc.id}">
            <div class="account-card-top">
                <div>
                    <div class="account-name"><span class="status-dot status-${acc.status}"></span>${escapeHtml(acc.username)}</div>
                    <div class="account-target">${escapeHtml(acc.host)}:${acc.port} · ${acc.authType === 'microsoft' ? 'Microsoft' : 'Cracked/Offline'}</div>
                </div>
                <span class="status-pill">${statusLabels[acc.status] || acc.status}</span>
            </div>
            <div class="account-actions">
                <button class="btn btn-green btn-small" onclick="startAccount('${acc.id}')">Başlat</button>
                <button class="btn btn-outline-red btn-small" onclick="stopAccount('${acc.id}')">Durdur</button>
                <button class="btn btn-dark btn-small" onclick="deleteAccount('${acc.id}')">Sil</button>
            </div>
        </div>
    `).join('');

    const prevSelected = chatAccountSelect.value;
    chatAccountSelect.innerHTML = state.accounts.map(acc => `<option value="${acc.id}">${escapeHtml(acc.username)}</option>`).join('');
    if ([...chatAccountSelect.options].some(o => o.value === prevSelected)) {
        chatAccountSelect.value = prevSelected;
    }
}

function renderSettings() {
    const s = state.settings;
    if (!s) return;
    document.getElementById('discordWebhook').value = s.discordWebhook || '';
    document.getElementById('autoMsgText').value = s.autoMessage?.text || '';
    document.getElementById('autoMsgInterval').value = s.autoMessage?.intervalSec || 60;
    document.getElementById('autoMsgEnabled').checked = !!s.autoMessage?.enabled;
    document.getElementById('afkProtectionEnabled').checked = s.afkProtection?.enabled !== false;
}

function renderLogs() {
    consoleEl.innerHTML = state.logs.map(logLineHtml).join('');
    consoleEl.scrollTop = consoleEl.scrollHeight;
}

function logLineHtml(entry) {
    const time = new Date(entry.ts).toLocaleTimeString('tr-TR');
    return `<div class="log-line log-${entry.level}"><span class="log-system">[${time}]</span> <span class="log-user">[${escapeHtml(entry.username)}]</span> ${escapeHtml(entry.message)}</div>`;
}

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

// ---- socket events ----
socket.on('state', (s) => {
    state = s;
    renderAccounts();
    renderSettings();
    renderLogs();
});

socket.on('log', (entry) => {
    state.logs.push(entry);
    if (state.logs.length > 300) state.logs.shift();
    consoleEl.insertAdjacentHTML('beforeend', logLineHtml(entry));
    consoleEl.scrollTop = consoleEl.scrollHeight;
});

socket.on('status', ({ id, status }) => {
    const acc = state.accounts.find(a => a.id === id);
    if (acc) acc.status = status;
    renderAccounts();
});

// ---- account actions ----
window.startAccount = (id) => fetch(`/api/accounts/${id}/start`, { method: 'POST' });
window.stopAccount = (id) => fetch(`/api/accounts/${id}/stop`, { method: 'POST' });
window.deleteAccount = (id) => {
    if (confirm('Bu hesabı silmek istediğine emin misin?')) {
        fetch(`/api/accounts/${id}`, { method: 'DELETE' });
    }
};

document.getElementById('accountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
        username: document.getElementById('f_username').value.trim(),
        password: document.getElementById('f_password').value,
        host: document.getElementById('f_host').value.trim(),
        port: document.getElementById('f_port').value || 25565,
        authType: document.getElementById('f_auth').value,
        version: document.getElementById('f_version').value.trim()
    };
    if (!body.username || !body.host) return;
    const res = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (res.ok) {
        e.target.reset();
        document.getElementById('f_port').value = 25565;
    } else {
        const err = await res.json();
        alert(err.error || 'Hesap eklenemedi.');
    }
});

// ---- top bar ----
document.getElementById('startAllBtn').addEventListener('click', () => fetch('/api/start-all', { method: 'POST' }));
document.getElementById('stopAllBtn').addEventListener('click', () => fetch('/api/stop-all', { method: 'POST' }));

// ---- console send ----
document.getElementById('sendChatBtn').addEventListener('click', sendChat);
document.getElementById('chatMessage').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendChat();
});
function sendChat() {
    const id = chatAccountSelect.value;
    const msgEl = document.getElementById('chatMessage');
    const message = msgEl.value.trim();
    if (!id || !message) return;
    fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, message })
    });
    msgEl.value = '';
}

// ---- discord webhook ----
document.getElementById('saveDiscordBtn').addEventListener('click', () => {
    const webhook_url = document.getElementById('discordWebhook').value.trim();
    fetch('/api/settings/discord', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url })
    });
});

// ---- otomatik mesaj ----
document.getElementById('saveAutoMsgBtn').addEventListener('click', () => {
    const text = document.getElementById('autoMsgText').value;
    const intervalSec = document.getElementById('autoMsgInterval').value;
    const enabled = document.getElementById('autoMsgEnabled').checked;
    fetch('/api/settings/auto-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, intervalSec, enabled })
    });
});

// ---- afk koruması ----
document.getElementById('afkProtectionEnabled').addEventListener('change', (e) => {
    fetch('/api/settings/afk-protection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: e.target.checked })
    });
});
