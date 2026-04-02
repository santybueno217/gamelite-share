# 🎮 GameLite Share

Compartilhamento de tela leve para jogadores com PCs fracos. Usa WebRTC P2P — o servidor só faz sinalização, não processa vídeo.

---

## 🚀 Deploy na Nuvem (Railway — Recomendado)

### Passo a passo

1. **Crie uma conta** em [railway.app](https://railway.app) (grátis)

2. **Suba o código no GitHub**
   ```bash
   git init
   git add .
   git commit -m "first commit"
   git remote add origin https://github.com/SEU_USER/gamelite-share.git
   git push -u origin main
   ```

3. **No Railway:**
   - Clique em **"New Project"**
   - Selecione **"Deploy from GitHub Repo"**
   - Escolha o repositório `gamelite-share`
   - Railway detecta Node.js automaticamente e faz o deploy

4. **Pronto!** Railway vai gerar uma URL pública tipo:
   ```
   https://gamelite-share-production.up.railway.app
   ```

---

## 🌐 Outras opções de hospedagem

| Plataforma | Custo | Observação |
|---|---|---|
| **Railway** | ~$5/mês ou free tier | ✅ Mais fácil |
| **Render** | Grátis (dorme após 15min) | Bom para testes |
| **Fly.io** | Grátis até certo limite | Boa performance |
| **VPS (Hetzner)** | ~€4/mês | Mais controle |

### Deploy no Render

1. Acesse [render.com](https://render.com)
2. "New" → "Web Service" → conecte o repositório GitHub
3. **Build Command:** `npm install`
4. **Start Command:** `node server/index.js`
5. Deploy!

---

## 🔧 Rodar localmente

```bash
npm install
npm start
# Acesse http://localhost:3000
```

---

## 📡 Sobre TURN Server (conexões difíceis)

WebRTC funciona P2P na maioria dos casos. Em redes corporativas ou NAT restrito, pode falhar.

Para maior compatibilidade, adicione um TURN server em `public/streamer.js` e `public/viewer.js`:

```js
const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    {
      urls: 'turn:SEU_TURN_SERVER.com:3478',
      username: 'seu_usuario',
      credential: 'sua_senha',
    },
  ],
};
```

Serviços gratuitos de TURN: [Metered.ca](https://www.metered.ca/tools/openrelay/)

---

## 🏗️ Arquitetura

```
Streamer (browser)
      │  WebSocket (sinalização)
      ▼
 Servidor na Nuvem
 (Express + Socket.io)
      │  WebSocket (sinalização)
      ▼
Viewer (browser)
      ↕
  WebRTC P2P (vídeo direto, bypassa o servidor)
```

O servidor **não processa vídeo** — apenas conecta as partes. Isso mantém o custo de hospedagem mínimo.
