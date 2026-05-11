const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const bcrypt = require('bcrypt');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const USERS_FILE = './users.json';
let onlineUsers = {}; 

// 1. BEZPIECZNE ŁADOWANIE BAZY (Naprawia błędy z Twoich zdjęć)
function loadUsers() {
    try {
        if (!fs.existsSync(USERS_FILE)) return {};
        const data = fs.readFileSync(USERS_FILE, 'utf8');
        return data ? JSON.parse(data) : {};
    } catch (e) {
        console.log("Błąd odczytu pliku, tworzę nową strukturę...");
        return {};
    }
}

function saveUsers(users) {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}

// 2. FUNKCJA NAPRAWCZA - dodaje brakujące listy do starych kont
function fixUser(u) {
    if (!u.friends) u.friends = [];
    if (!u.incomingRequests) u.incomingRequests = [];
    if (!u.chats) u.chats = {}; // Tu trzymamy historię wiadomości
    return u;
}

io.on('connection', (socket) => {
    
    // LOGOWANIE I REJESTRACJA
    socket.on('auth action', async (data) => {
        const { type, nick, pass } = data;
        let users = loadUsers();

        if (type === 'register') {
            if (users[nick]) return socket.emit('auth error', 'Ten nick jest już zajęty!');
            const hashedPass = await bcrypt.hash(pass, 10);
            users[nick] = { password: hashedPass, friends: [], incomingRequests: [], chats: {} };
            saveUsers(users);
            socket.emit('auth success', nick);
        } 
        else if (type === 'login') {
            if (!users[nick]) return socket.emit('auth error', 'Użytkownik nie istnieje!');
            const match = await bcrypt.compare(pass, users[nick].password);
            if (match) socket.emit('auth success', nick);
            else socket.emit('auth error', 'Błędne hasło!');
        }
    });

    // WEJŚCIE UŻYTKOWNIKA DO APLIKACJI
    socket.on('user join', (userName) => {
        socket.userName = userName;
        onlineUsers[socket.id] = userName;
        
        let users = loadUsers();
        users[userName] = fixUser(users[userName]); // Napraw konto przy logowaniu
        saveUsers(users);

        socket.emit('update social', { 
            friends: users[userName].friends, 
            requests: users[userName].incomingRequests 
        });
        console.log(`Użytkownik ${userName} dołączył do czatu`);
    });

    // WYSYŁANIE PRYWATNEJ WIADOMOŚCI
    socket.on('send private message', (data) => {
        const { to, msg } = data;
        const me = socket.userName;
        let users = loadUsers();

        if (!users[me] || !users[to]) return;

        users[me] = fixUser(users[me]);
        users[to] = fixUser(users[to]);

        if (!users[me].chats[to]) users[me].chats[to] = [];
        if (!users[to].chats[me]) users[to].chats[me] = [];

        const newMsg = {
            from: me,
            text: msg,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };

        users[me].chats[to].push(newMsg);
        users[to].chats[me].push(newMsg);
        saveUsers(users);

        // Wyślij do obu uczestników
        socket.emit('new message', { partner: to, msg: newMsg });
        const targetId = Object.keys(onlineUsers).find(id => onlineUsers[id] === to);
        if (targetId) {
            io.to(targetId).emit('new message', { partner: me, msg: newMsg });
        }
    });

    // POBIERANIE HISTORII ROZMOWY
    socket.on('get chat history', (partner) => {
        let users = loadUsers();
        const me = socket.userName;
        const history = (users[me] && users[me].chats && users[me].chats[partner]) ? users[me].chats[partner] : [];
        socket.emit('chat history', { partner, history });
    });

    // ZAPROSZENIA DO ZNAJOMYCH (Logika z poprawką błędu includes)
    socket.on('send friend request', (targetNick) => {
        let users = loadUsers();
        const me = socket.userName;

        if (!users[targetNick] || targetNick === me) return socket.emit('social error', 'Niepoprawny nick!');
        
        users[targetNick] = fixUser(users[targetNick]);
        users[me] = fixUser(users[me]);

        if (users[targetNick].incomingRequests.includes(me)) return socket.emit('social error', 'Już wysłałeś zaproszenie!');
        if (users[me].friends.includes(targetNick)) return socket.emit('social error', 'To już Twój znajomy!');

        users[targetNick].incomingRequests.push(me);
        saveUsers(users);
        socket.emit('social success', 'Wysłano zaproszenie!');
        
        const targetId = Object.keys(onlineUsers).find(id => onlineUsers[id] === targetNick);
        if (targetId) {
            io.to(targetId).emit('update social', { 
                friends: users[targetNick].friends, 
                requests: users[targetNick].incomingRequests 
            });
        }
    });

    // AKCEPTOWANIE ZNAJOMEGO
    socket.on('accept friend', (fromNick) => {
        let users = loadUsers();
        const me = socket.userName;

        users[me] = fixUser(users[me]);
        users[fromNick] = fixUser(users[fromNick]);

        users[me].incomingRequests = users[me].incomingRequests.filter(n => n !== fromNick);
        users[me].friends.push(fromNick);
        users[fromNick].friends.push(me);
        
        saveUsers(users);
        
        socket.emit('update social', { friends: users[me].friends, requests: users[me].incomingRequests });
        const fromId = Object.keys(onlineUsers).find(id => onlineUsers[id] === fromNick);
        if (fromId) {
            io.to(fromId).emit('update social', { friends: users[fromNick].friends, requests: users[fromNick].incomingRequests });
        }
    });

    socket.on('disconnect', () => {
        delete onlineUsers[socket.id];
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`Serwer Tomeczka działa na http://localhost:${PORT}`);
});