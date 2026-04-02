/**
 * GameLite Share — Viewer Logic
 *
 * Fluxo:
 *  1. Extrair roomId da URL (?room=XXXX)
 *  2. Conectar ao servidor de sinalização
 *  3. Entrar na sala → servidor avisa o streamer
 *  4. Receber offer do streamer → responder com answer
 *  5. Trocar ICE candidates → conexão P2P estabelecida
 *  6. Receber stream no elemento <video>
 */

'use strict';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceTransportPolicy: 'all',
};

// ─── Estado ────────────────────────────────────────────────────────────────
let socket = null;
let pc     = null;
let streamerId = null;

// Stats
let lastBytesReceived  = 0;
let lastFramesDecoded  = 0;
let lastStatTimestamp  = 0;

// ─── DOM ───────────────────────────────────────────────────────────────────
const video       = document.getElementById('remote-video');
const overlay     = document.getElementById('overlay');
const overlayText = document.getElementById('overlay-text');
const statusEl    = document.getElementById('status');
const statFps     = document.getElementById('stat-fps');
const statLatency = document.getElementById('stat-latency');
const statBitrate = document.getElementById('stat-bitrate');
const volumeSlider = document.getElementById('volume');

// ─── Init ──────────────────────────────────────────────────────────────────
function init() {
  const params = new URLSearchParams(location.search);
  const roomId = params.get('room');

  if (!roomId) {
    showOverlay('Link inválido. Peça um novo ao streamer.');
    setStatus('Sala não encontrada', 'err');
    return;
  }

  document.title = `GameLite — Sala ${roomId}`;
  showOverlay(`Conectando à sala ${roomId}...`);

  socket = io({ transports: ['websocket'] });

  socket.on('connect', () => {
    setStatus(`Entrando na sala ${roomId}...`);
    joinRoom(roomId);
  });

  socket.on('disconnect', () => {
    setStatus('Desconectado do servidor', 'err');
  });

  // ── Signaling ─────────────────────────────────────────────────────────
  // Receber offer do streamer
  socket.on('offer', async ({ fromId, offer }) => {
    streamerId = fromId;
    await handleOffer(offer, fromId);
  });

  // ICE candidate do streamer
  socket.on('ice-candidate', async ({ fromId, candidate }) => {
    if (pc && candidate) {
      try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
      catch (e) { /* ignorar candidatos obsoletos */ }
    }
  });

  // Streamer desconectou
  socket.on('streamer-disconnected', () => {
    showOverlay('O streamer encerrou a transmissão.');
    setStatus('Transmissão encerrada', 'err');
    cleanupPeer();
    statFps.textContent     = '—';
    statLatency.textContent = '—';
    statBitrate.textContent = '—';
  });

  // Volume slider
  volumeSlider.addEventListener('input', () => {
    video.volume = volumeSlider.value;
    video.muted  = (video.volume === 0);
  });
}

// ─── Entrar na sala ────────────────────────────────────────────────────────
function joinRoom(roomId) {
  socket.emit('join-room', roomId, ({ success, error }) => {
    if (error) {
      showOverlay(error);
      setStatus(error, 'err');
      return;
    }
    setStatus('Aguardando stream do streamer...');
    showOverlay('Aguardando streamer iniciar...');
  });
}

// ─── Receber Offer e Criar Answer ─────────────────────────────────────────
async function handleOffer(offer, fromId) {
  cleanupPeer(); // Fechar pc anterior se existir

  pc = new RTCPeerConnection(ICE_CONFIG);

  // Receber tracks de vídeo/áudio
  pc.ontrack = (event) => {
    console.log('[WebRTC] Track recebida:', event.track.kind);
    if (event.streams && event.streams[0]) {
      video.srcObject = event.streams[0];
      video.volume    = parseFloat(volumeSlider.value);
      video.muted     = (video.volume === 0);
      hideOverlay();
      setStatus('Transmissão ao vivo 🟢', 'ok');
      startStatsLoop();
    }
  };

  // Enviar ICE candidates ao streamer
  pc.onicecandidate = ({ candidate }) => {
    if (candidate && streamerId) {
      socket.emit('ice-candidate', { targetId: streamerId, candidate });
    }
  };

  pc.onconnectionstatechange = () => {
    console.log('[WebRTC] Estado:', pc.connectionState);
    if (pc.connectionState === 'connected') {
      setStatus('Conectado P2P 🟢', 'ok');
    }
    if (pc.connectionState === 'failed') {
      setStatus('Conexão falhou — tentando reconectar...', 'err');
      showOverlay('Conexão perdida. Recarregue a página.');
    }
  };

  // Handshake
  try {
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('answer', { targetId: fromId, answer: pc.localDescription });
    setStatus('Conectando P2P...');
  } catch (err) {
    console.error('Erro no handshake WebRTC:', err);
    setStatus('Erro ao conectar. Tente recarregar.', 'err');
  }
}

// ─── Stats: FPS, Bitrate, Latência ────────────────────────────────────────
let statsInterval = null;

function startStatsLoop() {
  if (statsInterval) clearInterval(statsInterval);
  statsInterval = setInterval(updateStats, 2000);
}

async function updateStats() {
  if (!pc || pc.connectionState !== 'connected') return;

  try {
    const stats = await pc.getStats();

    stats.forEach(report => {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        const now      = report.timestamp;
        const bytes    = report.bytesReceived;
        const frames   = report.framesDecoded;

        if (lastStatTimestamp) {
          const dt = (now - lastStatTimestamp) / 1000;

          // FPS
          const fps = dt > 0 ? Math.round((frames - lastFramesDecoded) / dt) : 0;
          statFps.textContent   = fps;
          statFps.className     = 'stat-value' + (fps < 10 ? ' danger' : fps < 20 ? ' warn' : '');

          // Bitrate em Kbps
          const kbps = dt > 0 ? Math.round(((bytes - lastBytesReceived) * 8) / dt / 1000) : 0;
          statBitrate.textContent = kbps;
          statBitrate.className   = 'stat-value' + (kbps < 100 ? ' danger' : '');
        }

        lastBytesReceived  = bytes;
        lastFramesDecoded  = frames;
        lastStatTimestamp  = now;
      }
    });
  } catch (e) { /* stats indisponíveis */ }

  // Latência via servidor (aproximação de RTT)
  const t0 = performance.now();
  socket.emit('ping-check', () => {
    const ms = Math.round(performance.now() - t0);
    statLatency.textContent = ms;
    statLatency.className   = 'stat-value' + (ms > 150 ? ' danger' : ms > 80 ? ' warn' : '');
  });
}

// ─── Helpers ───────────────────────────────────────────────────────────────
function cleanupPeer() {
  if (statsInterval) { clearInterval(statsInterval); statsInterval = null; }
  if (pc) { pc.close(); pc = null; }
  lastBytesReceived = lastFramesDecoded = lastStatTimestamp = 0;
}

function showOverlay(msg) {
  overlayText.textContent = msg;
  overlay.classList.remove('hidden');
}

function hideOverlay() {
  overlay.classList.add('hidden');
}

function setStatus(msg, type = '') {
  statusEl.textContent = msg;
  statusEl.className   = 'status-bar' + (type ? ` ${type}` : '');
}

// ─── Start ────────────────────────────────────────────────────────────────
init();
