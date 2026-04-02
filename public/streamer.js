/**
 * GameLite Share — Streamer Logic
 *
 * Fluxo:
 *  1. Usuário clica em "Iniciar Transmissão"
 *  2. getDisplayMedia() captura tela/janela com restrições de performance
 *  3. Cria sala no servidor → recebe roomId
 *  4. Exibe link de convite
 *  5. Para cada viewer que entrar → cria RTCPeerConnection dedicada
 *  6. Monitora stats e adapta bitrate automaticamente
 */

'use strict';

// ─── Configuração de STUN/ICE ──────────────────────────────────────────────
const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  // Usar apenas relay se ICE direto falhar (ajuda conexões ruins/NAT)
  iceTransportPolicy: 'all',
};

// ─── Estado global ─────────────────────────────────────────────────────────
let socket = null;
let localStream = null;           // Stream capturada da tela
let roomId = null;
let isStreaming = false;

// Map<viewerId, RTCPeerConnection>
const peerConnections = new Map();

// Configurações de qualidade
let cfg = {
  fps: 30,
  resolution: 720,
  codec: 'H264',
  audio: false,
  ultraLight: false,
};

// Stats acumulados para cálculo de delta
const lastStats = new Map(); // viewerId -> { framesEncoded, bytesSent, timestamp }

// ─── Elementos DOM ─────────────────────────────────────────────────────────
const btnStart    = document.getElementById('btn-start');
const statusEl    = document.getElementById('status');
const inviteBox   = document.getElementById('invite-box');
const inviteLink  = document.getElementById('invite-link');
const btnCopy     = document.getElementById('btn-copy');
const statFps     = document.getElementById('stat-fps');
const statLatency = document.getElementById('stat-latency');
const statViewers = document.getElementById('stat-viewers');

// Inputs de configuração
const cfgFps        = document.getElementById('cfg-fps');
const cfgRes        = document.getElementById('cfg-res');
const cfgCodec      = document.getElementById('cfg-codec');
const cfgAudio      = document.getElementById('cfg-audio');
const cfgUltralight = document.getElementById('cfg-ultralight');

// ─── Inicialização ─────────────────────────────────────────────────────────
function init() {
  socket = io({ transports: ['websocket'] });

  socket.on('connect', () => setStatus('Conectado ao servidor', 'ok'));
  socket.on('disconnect', () => setStatus('Desconectado do servidor', 'err'));

  // Viewer entrou na sala
  socket.on('viewer-joined', ({ viewerId }) => {
    console.log(`[+] Viewer entrou: ${viewerId}`);
    updateViewerCount(+1);
    handleNewViewer(viewerId);
  });

  // Viewer saiu
  socket.on('viewer-left', ({ viewerId }) => {
    console.log(`[-] Viewer saiu: ${viewerId}`);
    updateViewerCount(-1);
    closePeer(viewerId);
  });

  // Receber answer de um viewer
  socket.on('answer', async ({ fromId, answer }) => {
    const pc = peerConnections.get(fromId);
    if (pc && pc.signalingState !== 'stable') {
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
    }
  });

  // ICE candidate de um viewer
  socket.on('ice-candidate', async ({ fromId, candidate }) => {
    const pc = peerConnections.get(fromId);
    if (pc && candidate) {
      try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); }
      catch (e) { /* ignorar candidatos obsoletos */ }
    }
  });

  // Botão principal
  btnStart.addEventListener('click', toggleStream);

  // Botão copiar link
  btnCopy.addEventListener('click', copyInviteLink);

  // Ultra leve muda qualidade dinamicamente
  cfgUltralight.addEventListener('change', () => {
    cfg.ultraLight = cfgUltralight.checked;
    if (isStreaming) applyQualityToAll();
  });
}

// ─── Toggle stream ─────────────────────────────────────────────────────────
async function toggleStream() {
  if (isStreaming) {
    stopStream();
  } else {
    await startStream();
  }
}

async function startStream() {
  // Ler configurações
  cfg.fps        = parseInt(cfgFps.value);
  cfg.resolution = parseInt(cfgRes.value);
  cfg.codec      = cfgCodec.value;
  cfg.audio      = cfgAudio.checked;
  cfg.ultraLight = cfgUltralight.checked;

  // Se ultra leve, forçar 15fps e 480p
  if (cfg.ultraLight) {
    cfg.fps        = 15;
    cfg.resolution = 480;
  }

  btnStart.disabled = true;
  setStatus('Selecionando janela/tela...');

  try {
    // ── Captura de tela ────────────────────────────────────────────────────
    const heightMap = { 480: 480, 720: 720, 1080: 1080 };
    const h = heightMap[cfg.resolution] || 720;
    const w = Math.round(h * (16 / 9));

    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate:   { ideal: cfg.fps, max: cfg.fps },
        width:       { ideal: w, max: w },
        height:      { ideal: h, max: h },
        // Preferências para menor latência
        latencyMode: 'quality', // 'quality' = menos CPU que 'disabled'
        cursor:      'never',   // sem cursor economiza encoding
      },
      audio: cfg.audio ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl:  false,
        sampleRate:       22050, // metade de CD — leve
      } : false,
      // Preferência por aba/janela ao invés de tela inteira
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      systemAudio: 'exclude',
    });

    // Usuário cancelou o seletor
    if (!localStream) {
      btnStart.disabled = false;
      setStatus('Captura cancelada');
      return;
    }

    // Detectar quando usuário para de compartilhar (botão "Parar" do browser)
    localStream.getVideoTracks()[0].addEventListener('ended', stopStream);

  } catch (err) {
    btnStart.disabled = false;
    setStatus(`Erro ao capturar tela: ${err.message}`, 'err');
    console.error(err);
    return;
  }

  // ── Criar sala no servidor ────────────────────────────────────────────────
  socket.emit('create-room', ({ roomId: id }) => {
    roomId = id;
    isStreaming = true;
    btnStart.disabled = false;
    btnStart.textContent = '⏹ PARAR TRANSMISSÃO';
    btnStart.classList.add('btn-stop');

    const url = `${location.origin}/watch?room=${roomId}`;
    inviteLink.value = url;
    inviteBox.classList.add('visible');
    setStatus(`Transmitindo — Sala ${roomId}`, 'ok');

    // Desabilitar alteração de configs durante stream
    [cfgFps, cfgRes, cfgCodec, cfgAudio].forEach(el => el.disabled = true);

    // Iniciar monitoramento de stats
    startStatsLoop();
  });
}

function stopStream() {
  if (!isStreaming) return;
  isStreaming = false;

  // Fechar todas as conexões
  for (const [viewerId] of peerConnections) closePeer(viewerId);
  peerConnections.clear();

  // Parar stream de captura
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }

  // Reset UI
  btnStart.textContent = '▶ INICIAR TRANSMISSÃO';
  btnStart.classList.remove('btn-stop');
  inviteBox.classList.remove('visible');
  statFps.textContent     = '—';
  statLatency.textContent = '—';
  statViewers.textContent = '0';
  setStatus('Transmissão encerrada');

  [cfgFps, cfgRes, cfgCodec, cfgAudio].forEach(el => el.disabled = false);
}

// ─── WebRTC: Criar conexão para novo viewer ────────────────────────────────
async function handleNewViewer(viewerId) {
  if (!localStream) return;

  const pc = new RTCPeerConnection(ICE_CONFIG);
  peerConnections.set(viewerId, pc);

  // Adicionar tracks da stream capturada
  localStream.getTracks().forEach(track => {
    pc.addTrack(track, localStream);
  });

  // Definir preferência de codec ANTES do offer
  setCodecPreference(pc, cfg.codec);

  // ICE candidates → enviar para o viewer via servidor
  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      socket.emit('ice-candidate', { targetId: viewerId, candidate });
    }
  };

  pc.onconnectionstatechange = () => {
    console.log(`[WebRTC] ${viewerId}: ${pc.connectionState}`);
    if (pc.connectionState === 'connected') {
      // Aplicar limite de bitrate após conexão estabelecida
      setTimeout(() => applyBitrateLimit(pc), 500);
    }
    if (['failed', 'closed'].includes(pc.connectionState)) {
      closePeer(viewerId);
      updateViewerCount(-1);
    }
  };

  // Criar offer
  try {
    const offer = await pc.createOffer({
      offerToReceiveAudio: false,
      offerToReceiveVideo: false,
    });
    await pc.setLocalDescription(offer);
    socket.emit('offer', { targetId: viewerId, offer: pc.localDescription });
  } catch (err) {
    console.error('Erro ao criar offer:', err);
    closePeer(viewerId);
  }
}

// ─── Codec Preference ──────────────────────────────────────────────────────
function setCodecPreference(pc, preferredCodec) {
  if (!RTCRtpSender.getCapabilities) return; // não suportado no browser

  const capabilities = RTCRtpSender.getCapabilities('video');
  if (!capabilities) return;

  const codecs = capabilities.codecs;

  // Ordenar: codec preferido primeiro
  const codecMime = {
    H264: 'video/H264',
    VP8:  'video/VP8',
    VP9:  'video/VP9',
  }[preferredCodec] || 'video/H264';

  const sorted = [
    ...codecs.filter(c => c.mimeType === codecMime),
    ...codecs.filter(c => c.mimeType !== codecMime),
  ];

  const transceiver = pc.getTransceivers().find(
    t => t.sender.track?.kind === 'video'
  );
  if (transceiver) {
    try { transceiver.setCodecPreferences(sorted); }
    catch (e) { /* browser pode não suportar */ }
  }
}

// ─── Limite de Bitrate ────────────────────────────────────────────────────
async function applyBitrateLimit(pc) {
  const bitrateKbps = getBitrateForConfig();
  const sender = pc.getSenders().find(s => s.track?.kind === 'video');
  if (!sender) return;

  try {
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = bitrateKbps * 1000;
    // Para H264, sugerir baseline profile (mais leve)
    if (cfg.codec === 'H264') {
      params.encodings[0].scalabilityMode = undefined;
    }
    await sender.setParameters(params);
  } catch (e) {
    console.warn('Não foi possível definir bitrate:', e.message);
  }
}

function getBitrateForConfig() {
  // Ultra leve = menos bitrate
  if (cfg.ultraLight) return 400;

  const table = {
    480:  { 15: 300,  24: 500,  30: 700,  60: 1000 },
    720:  { 15: 600,  24: 900,  30: 1500, 60: 2500 },
    1080: { 15: 1200, 24: 1800, 30: 3000, 60: 5000 },
  };
  return (table[cfg.resolution] || table[720])[cfg.fps] || 1500;
}

// Aplicar qualidade a todas as conexões ativas
async function applyQualityToAll() {
  for (const [, pc] of peerConnections) {
    await applyBitrateLimit(pc);
  }
}

// ─── Fechar peer ──────────────────────────────────────────────────────────
function closePeer(viewerId) {
  const pc = peerConnections.get(viewerId);
  if (pc) {
    pc.close();
    peerConnections.delete(viewerId);
  }
  lastStats.delete(viewerId);
}

// ─── Stats Loop (FPS, latência) ────────────────────────────────────────────
let statsInterval = null;

function startStatsLoop() {
  statsInterval = setInterval(updateStats, 2000);
}

async function updateStats() {
  if (!isStreaming || peerConnections.size === 0) return;

  let totalFps = 0;
  let count = 0;

  for (const [viewerId, pc] of peerConnections) {
    if (pc.connectionState !== 'connected') continue;

    try {
      const stats = await pc.getStats();
      stats.forEach(report => {
        if (report.type === 'outbound-rtp' && report.kind === 'video') {
          const prev = lastStats.get(viewerId);
          const now  = report.timestamp;

          if (prev) {
            const dt = (now - prev.timestamp) / 1000; // segundos
            const df = report.framesEncoded - prev.framesEncoded;
            const fps = dt > 0 ? df / dt : 0;
            totalFps += fps;
            count++;
          }

          lastStats.set(viewerId, {
            framesEncoded: report.framesEncoded,
            bytesSent:     report.bytesSent,
            timestamp:     now,
          });
        }
      });
    } catch (e) { /* stats indisponíveis */ }
  }

  if (count > 0) {
    const fps = Math.round(totalFps / count);
    statFps.textContent = fps;
    // Colorir por saúde
    statFps.className = 'stat-value' + (fps < 10 ? ' danger' : fps < 20 ? ' warn' : '');
  }

  // Latência via ping no socket (sinalização — aproximação)
  measureLatency();
}

function measureLatency() {
  const t0 = performance.now();
  socket.emit('ping-check', () => {
    const ms = Math.round(performance.now() - t0);
    statLatency.textContent = ms;
    statLatency.className = 'stat-value' + (ms > 150 ? ' danger' : ms > 80 ? ' warn' : '');
  });
}

// ─── Helpers ───────────────────────────────────────────────────────────────
let viewerCount = 0;

function updateViewerCount(delta) {
  viewerCount = Math.max(0, viewerCount + delta);
  statViewers.textContent = viewerCount;
}

function setStatus(msg, type = '') {
  statusEl.textContent = msg;
  statusEl.className   = 'status-bar' + (type ? ` ${type}` : '');
}

function copyInviteLink() {
  navigator.clipboard.writeText(inviteLink.value).then(() => {
    btnCopy.textContent = 'Copiado!';
    btnCopy.classList.add('copied');
    setTimeout(() => {
      btnCopy.textContent = 'Copiar';
      btnCopy.classList.remove('copied');
    }, 2000);
  });
}

// ─── Start ────────────────────────────────────────────────────────────────
init();
