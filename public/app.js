const socket = io();

let state = { accounts: [], settings: {}, logs: [] };

const accountList = document.getElementById('accountList');
const consoleEl = document.getElementById('console');
const chatAccountSelect = document.getElementById('chatAccountSelect');
const accountForm = document.getElementById('accountForm');
const accountFormSubmit = document.getElementById('accountFormSubmit');
const cancelEditBtn = document.getElementById('cancelEditBtn');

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
                    <div class="account-target">${acc.hasPassword ? '🔑 Şifre kayıtlı' : 'Şifre yok'} · ${acc.hasWebhook ? '🔗 Webhook bağlı' : 'Webhook yok'} · ${acc.hasProxy ? '🌐 Proxy aktif' : 'Proxy yok'}</div>
                </div>
                <span class="status-pill">${statusLabels[acc.status] || acc.status}</span>
            </div>
            <div class="account-actions">
                <button class="btn btn-green btn-small" onclick="startAccount('${acc.id}')">Başlat</button>
                <button class="btn btn-outline-red btn-small" onclick="stopAccount('${acc.id}')">Durdur</button>
                <button class="btn btn-dark btn-small" onclick="editAccount('${acc.id}')">Düzenle</button>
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
    document.getElementById('autoMsgText').value = s.autoMessage?.text || '';
    document.getElementById('autoMsgInterval').value = s.autoMessage?.intervalSec || 60;
    document.getElementById('autoMsgEnabled').checked = !!s.autoMessage?.enabled;
    document.getElementById('afkProtectionEnabled').checked = s.afkProtection?.enabled !== false;

    document.getElementById('discordBotAllowedIds').value = (s.discordBot?.allowedUserIds || []).join(', ');
    document.getElementById('discordBotEnabled').checked = !!s.discordBot?.enabled;
    const statusText = document.getElementById('discordBotStatusText');
    if (s.discordBot?.enabled) {
        statusText.textContent = s.discordBot?.hasToken ? 'Durum: token kayıtlı, bot aktif olmalı.' : 'Durum: aktif ama token girilmemiş!';
    } else {
        statusText.textContent = s.discordBot?.hasToken ? 'Durum: token kayıtlı ama bot kapalı.' : 'Durum: kurulmadı.';
    }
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

window.editAccount = async (id) => {
    const res = await fetch(`/api/accounts/${id}/full`);
    if (!res.ok) return;
    const acc = await res.json();
    document.getElementById('f_editingId').value = acc.id;
    document.getElementById('f_username').value = acc.username || '';
    document.getElementById('f_password').value = acc.password || '';
    document.getElementById('f_host').value = acc.host || '';
    document.getElementById('f_port').value = acc.port || 25565;
    document.getElementById('f_auth').value = acc.authType || 'offline';
    document.getElementById('f_version').value = acc.version || '';
    document.getElementById('f_webhook').value = acc.webhook || '';
    document.getElementById('f_proxy').value = acc.proxy || '';
    accountFormSubmit.textContent = 'Hesabı Güncelle';
    cancelEditBtn.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

function resetForm() {
    accountForm.reset();
    document.getElementById('f_editingId').value = '';
    document.getElementById('f_port').value = 25565;
    accountFormSubmit.textContent = '+ Hesap Ekle';
    cancelEditBtn.style.display = 'none';
}

cancelEditBtn.addEventListener('click', resetForm);

accountForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const editingId = document.getElementById('f_editingId').value;
    const body = {
        username: document.getElementById('f_username').value.trim(),
        password: document.getElementById('f_password').value,
        host: document.getElementById('f_host').value.trim(),
        port: document.getElementById('f_port').value || 25565,
        authType: document.getElementById('f_auth').value,
        version: document.getElementById('f_version').value.trim(),
        webhook: document.getElementById('f_webhook').value.trim(),
        proxy: document.getElementById('f_proxy').value.trim()
    };
    if (!body.username || !body.host) return;

    let res;
    if (editingId) {
        res = await fetch(`/api/accounts/${editingId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } else {
        res = await fetch('/api/accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    }

    if (res.ok) {
        resetForm();
    } else {
        const err = await res.json();
        alert(err.error || 'İşlem başarısız oldu.');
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

// ---- discord bot ----
document.getElementById('saveDiscordBotBtn').addEventListener('click', async () => {
    const token = document.getElementById('discordBotToken').value.trim();
    const allowedUserIds = document.getElementById('discordBotAllowedIds').value.trim();
    const enabled = document.getElementById('discordBotEnabled').checked;
    const statusText = document.getElementById('discordBotStatusText');
    statusText.textContent = 'Kaydediliyor...';
    const res = await fetch('/api/settings/discord-bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, allowedUserIds, enabled })
    });
    const data = await res.json();
    if (res.ok) {
        statusText.textContent = data.running ? 'Bot başarıyla başlatıldı ✅' : 'Bot durduruldu.';
        document.getElementById('discordBotToken').value = '';
    } else {
        statusText.textContent = data.error || 'Bir hata oluştu.';
    }
});
