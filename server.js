const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);

// Ngrok ve dış bağlantılar için CORS ayarları
const io = new Server(server, {
    cors: {
        origin: "*", // Tüm dış bağlantılara izin ver (Ngrok için gerekli)
        methods: ["GET", "POST"]
    }
});

// Yapılandırma
const PORT = process.env.PORT || 3000;
const USERS_FILE = path.join(__dirname, 'users.json');
const BANS_FILE = path.join(__dirname, 'bans.json');

// Dosya Kontrolleri
if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, JSON.stringify({}));
if (!fs.existsSync(BANS_FILE)) fs.writeFileSync(BANS_FILE, JSON.stringify({ ips: [], users: [] }));

let activeUsers = {}; 
let slowMode = false;
const lastMessageTime = {};

app.use(express.static('public'));

io.on('connection', (socket) => {
    // Ngrok üzerinden gelen gerçek IP'yi almak için 'x-forwarded-for' kontrolü
    const userIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;

    socket.on('check-auth', (userData) => {
        const bans = JSON.parse(fs.readFileSync(BANS_FILE, 'utf-8'));
        
        if (bans.ips.includes(userIp) || bans.users.includes(userData.username)) {
            return socket.emit('login-error', 'Yasaklandınız (Banned)!');
        }

        const users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
        const { username, password } = userData;
        const isAdmin = (password === 'frontman'); 

        if (username.length > 15) return socket.emit('login-error', 'Max 15 karakter!');

        if (users[username] && users[username].password !== password) {
            return socket.emit('login-error', 'Hatalı şifre!');
        }

        if (!users[username]) {
            users[username] = { password, isAdmin, status: "Yeni katıldı" };
            fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
        }

        activeUsers[socket.id] = { 
            username, 
            isAdmin, 
            status: users[username].status,
            socketId: socket.id 
        };
        
        socket.username = username;
        socket.isAdmin = isAdmin;

        socket.emit('login-success', { username, isAdmin });
        io.emit('user-list', Object.values(activeUsers));
    });

    socket.on('chat message', (msg) => {
        if (!socket.username || !msg.trim()) return;

        if (slowMode && !socket.isAdmin) {
            const now = Date.now();
            if (lastMessageTime[socket.username] && now - lastMessageTime[socket.username] < 3000) {
                return socket.emit('system-msg', 'Yavaş mod aktif. 3 saniye bekleyin.');
            }
            lastMessageTime[socket.username] = now;
        }

        if (socket.isAdmin && msg.startsWith('/')) {
            handleAdminCommand(socket, msg);
            return;
        }

        io.emit('chat message', {
            username: socket.username,
            message: msg,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            isAdmin: socket.isAdmin
        });
    });

    socket.on('set-status', (status) => {
        if (activeUsers[socket.id]) {
            activeUsers[socket.id].status = status;
            io.emit('user-list', Object.values(activeUsers));
        }
    });

    socket.on('typing', (isTyping) => {
        socket.broadcast.emit('typing', { username: socket.username, isTyping });
    });

    socket.on('disconnect', () => {
        delete activeUsers[socket.id];
        io.emit('user-list', Object.values(activeUsers));
    });
});

function handleAdminCommand(socket, msg) {
    const parts = msg.split(' ');
    const cmd = parts[0].toLowerCase();
    const target = parts[1];
    const bans = JSON.parse(fs.readFileSync(BANS_FILE, 'utf-8'));

    switch (cmd) {
        case '/ipban':
            const targetSocket = [...io.sockets.sockets.values()].find(s => s.username === target);
            if (targetSocket) {
                const targetIp = targetSocket.handshake.headers['x-forwarded-for'] || targetSocket.handshake.address;
                bans.ips.push(targetIp);
                fs.writeFileSync(BANS_FILE, JSON.stringify(bans));
                targetSocket.disconnect();
                socket.emit('system-msg', `${target} IP adresi banlandı.`);
            }
            break;
        case '/ban':
            bans.users.push(target);
            fs.writeFileSync(BANS_FILE, JSON.stringify(bans));
            socket.emit('system-msg', `${target} kullanıcı adıyla yasaklandı.`);
            break;
        case '/yavasmod':
            slowMode = !slowMode;
            io.emit('chat message', { username: 'SİSTEM', message: `Yavaş mod ${slowMode ? 'AÇILDI' : 'KAPATILDI'}`, isAdmin: true });
            break;
        case '/kick':
            const kSocket = [...io.sockets.sockets.values()].find(s => s.username === target);
            if (kSocket) kSocket.disconnect();
            break;
        case '/duyuru':
            const duyuru = parts.slice(1).join(' ');
            io.emit('chat message', { username: '📢 SİSTEM', message: duyuru, isAdmin: true, isAnnouncement: true });
            break;
    }
}

server.listen(PORT, '0.0.0.0', () => {
    console.log(`
    ✅ Sunucu Hazır!
    🌐 Yerel Erişim: http://localhost:${PORT}
    🔗 Ngrok Komutu: ngrok http ${PORT}
    `);
});