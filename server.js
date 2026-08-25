// server.js — AFK Komuta Merkezi
// Web paneli + REST API + socket.io canli log akisi.

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const BotManager = require('./botManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const manager = new BotManager(io);

io.on('connection', (socket) => {
    socket.emit('state', manager.getState());
});

// ---- Hesaplar ----
app.get('/api/state', (req, res) => {
    res.json(manager.getState());
});

app.post('/api/accounts', (req, res) => {
    const { username, host, port } = req.body || {};
    if (!username || !host) {
        return res.status(400).json({ error: 'Kullanici adi ve sunucu adresi zorunludur.' });
    }
    const account = manager.addAccount(req.body);
    io.emit('state', manager.getState());
    res.json(account);
});

app.get('/api/accounts/:id/full', (req, res) => {
    const acc = manager.getFullAccount(req.params.id);
    if (!acc) return res.status(404).json({ error: 'Hesap bulunamadi.' });
    res.json(acc);
});

app.put('/api/accounts/:id', (req, res) => {
    const acc = manager.editAccount(req.params.id, req.body || {});
    if (!acc) return res.status(404).json({ error: 'Hesap bulunamadi.' });
    io.emit('state', manager.getState());
    res.json({ ok: true });
});

app.delete('/api/accounts/:id', (req, res) => {
    manager.removeAccount(req.params.id);
    io.emit('state', manager.getState());
    res.json({ ok: true });
});

app.post('/api/accounts/:id/start', (req, res) => {
    manager.startBot(req.params.id);
    res.json({ ok: true });
});

app.post('/api/accounts/:id/stop', (req, res) => {
    manager.stopBot(req.params.id);
    res.json({ ok: true });
});

app.post('/api/start-all', (req, res) => {
    manager.startAll();
    res.json({ ok: true });
});

app.post('/api/stop-all', (req, res) => {
    manager.stopAll();
    res.json({ ok: true });
});

app.post('/api/chat', (req, res) => {
    const { id, message } = req.body || {};
    if (!id || !message) return res.status(400).json({ error: 'id ve message zorunlu.' });
    manager.sendChat(id, message);
    res.json({ ok: true });
});

// ---- Ayarlar ----
app.post('/api/settings/auto-message', (req, res) => {
    manager.setAutoMessage(req.body || {});
    res.json({ ok: true, settings: manager.settings });
});

app.post('/api/settings/afk-protection', (req, res) => {
    manager.setAfkProtection(!!req.body?.enabled);
    res.json({ ok: true, settings: manager.settings });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`AFK Komuta Merkezi http://localhost:${PORT} adresinde calisiyor.`);
});
