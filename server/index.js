/**
 * GameLite Share — Servidor de Sinalização WebRTC
 * Responsabilidade: conectar streamer e viewers via Socket.io
 * Não processa vídeo — apenas troca mensagens de sinalização
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  // Configurações para conexões ruins
  pingTimeout: 10000,
  pingInterval: 5000,
});

// Servir arquivos estáticos do frontend
app.use(express.static(path.join(__dirname, '../public')));

// Rota catch-all para SPA
app.get('/watch', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/watch.html'));
});

// ─── Estado das Salas ───────────────────────────────────────────────────────
// Map<roomId, { streamerId: string, viewers: Set<string>, createdAt: Date }>
const rooms = new Map();

// Limpar salas antigas a cada 1 hora
setInterval(() => {
  const oneHourAgo = Date.now() - 3600000;
  for (const [roomId, room] of rooms) {
    if (room.createdAt < oneHourAgo) {
      rooms.delete(roomId);
      console.log(`Sala expirada removida: ${roomId}`);
    }
  }
}, 3600000);

// ─── Handlers de Socket ─────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[+] Conectado: ${socket.id}`);

  // ── STREAMER: Criar sala ──────────────────────────────────────────────────
  socket.on('create-room', (callback) => {
    // ID curto e legível: ex "AB12CD34"
    const roomId = uuidv4().replace(/-/g, '').substring(0, 8).toUpperCase();
    rooms.set(roomId, {
      streamerId: socket.id,
      viewers: new Set(),
      createdAt: Date.now(),
    });
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = 'streamer';
    console.log(`[SALA] Criada: ${roomId} por ${socket.id}`);
    callback({ roomId });
  });

  // ── VIEWER: Entrar na sala ────────────────────────────────────────────────
  socket.on('join-room', (roomId, callback) => {
    const room = rooms.get(roomId);
    if (!room) {
      callback({ error: 'Sala não encontrada. Verifique o link.' });
      return;
    }
    if (!io.sockets.sockets.has(room.streamerId)) {
      callback({ error: 'O streamer se desconectou.' });
      rooms.delete(roomId);
      return;
    }

    room.viewers.add(socket.id);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = 'viewer';

    // Avisar streamer que um novo viewer chegou
    io.to(room.streamerId).emit('viewer-joined', { viewerId: socket.id });

    console.log(`[SALA] Viewer ${socket.id} entrou em ${roomId}`);
    callback({ success: true, streamerId: room.streamerId });
  });

  // ── SINALIZAÇÃO WebRTC (relay puro) ──────────────────────────────────────
  socket.on('offer', ({ targetId, offer }) => {
    io.to(targetId).emit('offer', { fromId: socket.id, offer });
  });

  socket.on('answer', ({ targetId, answer }) => {
    io.to(targetId).emit('answer', { fromId: socket.id, answer });
  });

  socket.on('ice-candidate', ({ targetId, candidate }) => {
    io.to(targetId).emit('ice-candidate', { fromId: socket.id, candidate });
  });

  // ── Ping/Pong para medir latência no cliente ──────────────────────────────
  socket.on('ping-check', (callback) => {
    if (typeof callback === 'function') callback();
  });

  // ── Desconexão ────────────────────────────────────────────────────────────
  socket.on('disconnect', (reason) => {
    console.log(`[-] Desconectado: ${socket.id} (${reason})`);
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room) return;

    if (socket.data.role === 'streamer') {
      // Avisar todos os viewers que o streamer saiu
      socket.to(roomId).emit('streamer-disconnected');
      rooms.delete(roomId);
      console.log(`[SALA] Fechada: ${roomId}`);
    } else {
      // Viewer saiu: avisar streamer para limpar a RTCPeerConnection
      room.viewers.delete(socket.id);
      io.to(room.streamerId).emit('viewer-left', { viewerId: socket.id });
    }
  });
});

// ─── Iniciar servidor ───────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🎮 GameLite Share rodando em http://localhost:${PORT}\n`);
  console.log(`   Streamer: http://localhost:${PORT}`);
  console.log(`   Viewers:  http://localhost:${PORT}/watch?room=<SALA_ID>\n`);
});
