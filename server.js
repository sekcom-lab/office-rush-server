const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const QRCode = require('qrcode');
let cloudflared = null;
try {
  cloudflared = require('cloudflared');
} catch (e) {}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  perMessageDeflate: false,
  pingTimeout: 30000,
  pingInterval: 15000,
  connectTimeout: 45000,
  maxHttpBufferSize: 1e6
});

const PORT = process.env.PORT || 4000;
const OFFICIAL_URL = 'https://pm.ntplc.site/travel/game';
const SERVER_INFO_FILE = path.join(__dirname, 'server_info.json');

app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

// Path to travel outing registration database
const TRAVEL_DATA_FILE = path.join(__dirname, '..', 'data', 'registrations.json');

// Cache participants in memory for 30s to avoid synchronous disk reads when 50+ users open the page at once
let cachedParticipants = null;
let cachedParticipantsAt = 0;

function getTravelParticipants() {
  const now = Date.now();
  if (cachedParticipants && (now - cachedParticipantsAt) < 30000) {
    return cachedParticipants;
  }
  try {
    if (fs.existsSync(TRAVEL_DATA_FILE)) {
      const raw = fs.readFileSync(TRAVEL_DATA_FILE, 'utf-8');
      const list = JSON.parse(raw);
      cachedParticipants = list.map(item => ({
        fullName: (item.fullName || '').trim(),
        department: (item.department || 'ทั่วไป').trim()
      })).filter(item => item.fullName.length > 0);
      cachedParticipantsAt = now;
      return cachedParticipants;
    }
  } catch (err) {
    console.warn('Could not read travel registrations.json:', err.message);
  }
  return cachedParticipants || [];
}

// API endpoint to get registered participants (without sensitive info)
app.get('/api/travel-participants', (req, res) => {
  const participants = getTravelParticipants();
  const departments = Array.from(new Set(participants.map(p => p.department))).filter(Boolean);
  res.json({
    total: participants.length,
    participants,
    departments
  });
});

// Helper to get local IP address
function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

const localIp = getLocalIp();
let publicTunnelUrl = null;

function saveServerInfo() {
  try {
    const info = {
      officialUrl: OFFICIAL_URL,
      socketUrl: publicTunnelUrl,
      localSocketUrl: `http://${localIp}:${PORT}`,
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(SERVER_INFO_FILE, JSON.stringify(info, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Could not write server_info.json:', err.message);
  }
}

// Start Cloudflare Tunnel automatically for instant 4G/5G/Wi-Fi mobile access
function initTunnel() {
  if (process.env.DISABLE_TUNNEL === '1') {
    console.log('Running in test mode (tunnel & server_info write disabled).');
    return;
  }
  if (process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || !cloudflared || !cloudflared.bin) {
    console.log('Running in direct public mode (Render / Cloud environment).');
    return;
  }
  saveServerInfo();
  try {
    const cf = spawn(cloudflared.bin, ['tunnel', '--url', `http://localhost:${PORT}`]);

    const onData = (chunk) => {
      const text = chunk.toString();
      const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match && !publicTunnelUrl) {
        publicTunnelUrl = match[0];
        saveServerInfo();
        console.log(`=========================================`);
        console.log(`🌟 Official Web Link: ${OFFICIAL_URL}`);
        console.log(`🌐 Cloudflare Socket: ${publicTunnelUrl}`);
        console.log(`👉 Local Network IP:  http://${localIp}:${PORT}`);
        console.log(`=========================================`);
        io.emit('tunnelReady', {
          officialUrl: OFFICIAL_URL,
          publicUrl: publicTunnelUrl,
          localUrl: `http://${localIp}:${PORT}`
        });
      }
    };

    cf.stdout.on('data', onData);
    cf.stderr.on('data', onData);
    cf.on('error', (err) => {
      console.log('Tunnel warning, using local network IP:', err.message);
    });
  } catch (err) {
    console.log('Cloudflare tunnel not available, using local network IP.');
  }
}

// API endpoint for QR code
app.get('/api/qr', async (req, res) => {
  try {
    const type = req.query.type;
    let targetUrl = OFFICIAL_URL;
    if (type === 'tunnel' && publicTunnelUrl) targetUrl = publicTunnelUrl;
    if (type === 'local') targetUrl = `http://${localIp}:${PORT}`;

    const qrDataUrl = await QRCode.toDataURL(targetUrl, { width: 280, margin: 2 });
    res.json({
      url: targetUrl,
      officialUrl: OFFICIAL_URL,
      publicUrl: publicTunnelUrl,
      localUrl: `http://${localIp}:${PORT}`,
      qrDataUrl,
      ip: localIp,
      port: PORT
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// OFFICE RUSH - HIGH-CONCURRENCY RACE ENGINE
// ==========================================
const TRACK_LENGTH = 15000; // ขยายระยะทางเป็น 15,000 เมตร มาราธอนสุดมันส์ 4 โซน (~35-45 วิ)!
const BASE_SPEED = 5.2;     // ความเร็วระดับ Arcade อ่านอุปสรรคทัน กดกระโดด/สไลด์มันส์มือ!
const CEILING_HEIGHT = 475;
const POST_FINISH_SECONDS = 25;
const MAX_PLAYERS = 200;

const GAME_STATES = {
  LOBBY: 'LOBBY',
  COUNTDOWN: 'COUNTDOWN',
  RACING: 'RACING',
  FINISHED: 'FINISHED'
};

class OfficeRaceManager {
  constructor() {
    this.players = new Map(); // socketId -> player
    this.disconnectedCache = new Map(); // clientId -> { player, expiresAt }
    this.adminSocketIds = new Set();
    this.gameState = GAME_STATES.LOBBY;
    this.countdown = 3;
    this.raceTimer = 0;
    this.postFinishTimer = 0;
    this.obstacles = [];
    this.powerUps = [];
    this.trackPads = []; // speedpad & trampoline (shared reusable pads)
    this.finishedCount = 0;
    this.activeChaos = null;
    this.laneCounter = 0;

    // Broadcast throttling for high concurrency (50-200 players)
    this._lobbyDebounceTimer = null;
    this._lastGlobalFeedAt = 0;
    this._trackVersion = 1;

    this.generateTrack();
  }

  generateTrack() {
    this.obstacles = [];
    this.powerUps = [];
    this.trackPads = [];
    this._trackVersion++;

    let nextX = 520;
    let obsIdx = 0;
    let itemIdx = 0;
    let padIdx = 0;

    while (nextX < TRACK_LENGTH - 360) {
      // ระยะห่างพอเหมาะ (430-650px = มีเวลาอ่านเกมและกระโดด/สไลด์ 1.4-2.1 วินาที!)
      const progress = nextX / TRACK_LENGTH;
      const spacing = (470 - progress * 55) + Math.random() * 190;
      nextX += spacing;
      if (nextX >= TRACK_LENGTH - 320) break;

      let type;
      let width = 34;
      let height = 36;
      let y = 0; // y > 0 = อุปสรรคลอยฟ้า!
      let moveAmp = 0;
      let moveSpeed = 0;

      if (nextX >= 11800) {
        // 🏖️ โซน 4: หาดทรายทองหัวหิน (11,800 - 15,000m)
        const r = Math.random();
        if (r < 0.22) {
          type = 'seagull'; width = 42; height = 24; y = 46 + Math.round(Math.random() * 16); moveAmp = 28; moveSpeed = 2.4;
        } else if (r < 0.44) {
          type = 'crab'; width = 36; height = 26; moveAmp = 42; moveSpeed = 2.4;
        } else if (r < 0.64) {
          type = 'surfboard'; width = 34; height = 52;
        } else if (r < 0.82) {
          type = 'sandcastle'; width = 46; height = 38;
        } else {
          type = 'coconut'; width = 30; height = 24;
        }
      } else if (nextX >= 8000) {
        // 🌴 โซน 3: ถนนตลาดโต้รุ่งหัวหิน (8,000 - 11,800m)
        const r = Math.random();
        if (r < 0.22) {
          type = 'seagull'; width = 42; height = 24; y = 46 + Math.round(Math.random() * 16); moveAmp = 24; moveSpeed = 2.1;
        } else if (r < 0.46) {
          type = 'durian'; width = 34; height = 30;
        } else if (r < 0.68) {
          type = 'barricade'; width = 46; height = 50;
        } else if (r < 0.85) {
          type = 'oil'; width = 46; height = 14;
        } else {
          type = 'cone'; width = 32; height = 36;
        }
      } else if (nextX >= 4000) {
        // 🛣️ โซน 2: ทางด่วนสู่หัวหิน (4,000 - 8,000m)
        const r = Math.random();
        if (r < 0.20) {
          type = 'drone'; width = 42; height = 26; y = 46 + Math.round(Math.random() * 16); moveAmp = 22; moveSpeed = 2.0;
        } else if (r < 0.42) {
          type = 'barricade'; width = 46; height = 50;
        } else if (r < 0.64) {
          type = 'tire'; width = 34; height = 32;
        } else if (r < 0.84) {
          type = 'oil'; width = 46; height = 14;
        } else {
          type = 'cone'; width = 32; height = 36;
        }
      } else {
        // 🏢 โซน 1: ออฟฟิศ NT (0 - 4,000m)
        const r = Math.random();
        if (r < 0.18 && nextX > 1200) {
          type = 'drone'; width = 42; height = 26; y = 46 + Math.round(Math.random() * 14); moveAmp = 18; moveSpeed = 1.8;
        } else if (r < 0.40) {
          type = 'chair'; width = 34; height = 38; moveAmp = 34; moveSpeed = 2.0;
        } else if (r < 0.62) {
          type = 'box'; width = 34; height = 36;
        } else if (r < 0.82) {
          type = 'copier'; width = 44; height = 46;
        } else {
          type = 'coffee'; width = 34; height = 15;
        }
      }

      const obsX = Math.round(nextX);
      this.obstacles.push({
        id: 'obs_' + (++obsIdx),
        x: obsX,
        baseX: obsX,
        y,
        type,
        width,
        height,
        moveAmp,
        moveSpeed,
        phase: Math.round(Math.random() * 628) / 100
      });

      // วางแถวเหรียญโบนัสนำทางโค้งกระโดด (ช่วยไกด์จังหวะกระโดดให้สนุกและลื่นมือ!)
      if (y === 0 && Math.random() < 0.48) {
        const arcH = height + 48;
        for (let k = -1; k <= 1; k++) {
          this.powerUps.push({
            id: 'item_' + (++itemIdx),
            x: Math.round(obsX + width / 2 + k * 42),
            y: -(arcH + (k === 0 ? 18 : 0)),
            type: 'clip',
            collectedBy: new Set()
          });
        }
      }

      // สุ่มวางแถบเร่งความเร็ว (Speed Pad) หรือแท่นสปริงดีดตัว (Trampoline) ระหว่างอุปสรรค
      const padRoll = Math.random();
      if (padRoll < 0.22 && nextX + 185 < TRACK_LENGTH - 300) {
        const padX = Math.round(nextX + 175);
        this.trackPads.push({
          id: 'pad_' + (++padIdx),
          x: padX,
          type: 'speedpad',
          width: 82,
          usedBy: new Set()
        });
      } else if (padRoll < 0.36 && nextX + 200 < TRACK_LENGTH - 380) {
        const padX = Math.round(nextX + 170);
        this.trackPads.push({
          id: 'pad_' + (++padIdx),
          x: padX,
          type: 'trampoline',
          width: 50,
          usedBy: new Set()
        });
        // วางแถวไอเทมโบนัสลอยฟ้าเหนือแท่นสปริงเพื่อความมันส์!
        for (let k = 0; k < 4; k++) {
          this.powerUps.push({
            id: 'item_' + (++itemIdx),
            x: padX + 68 + k * 48,
            y: -(130 + (k === 1 || k === 2 ? 32 : 0)),
            type: (k === 1 || k === 2) ? 'shrimp' : 'clip',
            collectedBy: new Set()
          });
        }
      }

      // สุ่มวางไอเทมตัวช่วยวิ่งเร็วและพาวเวอร์อัปหลากหลาย
      if (Math.random() < 0.72) {
        const rVal = Math.random();
        let itemType;
        if (rVal < 0.24) itemType = 'espresso';
        else if (rVal < 0.44) itemType = 'energy';
        else if (rVal < 0.56) itemType = 'rocket';
        else if (rVal < 0.70) itemType = 'donut';
        else if (rVal < 0.82) itemType = 'magnet';
        else if (rVal < 0.91) itemType = 'clip';
        else itemType = 'shrimp';

        const itemY = y > 0 ? -18 : (Math.random() < 0.55 ? -24 : -92);
        this.powerUps.push({
          id: 'item_' + (++itemIdx),
          x: Math.round(nextX + 150 + Math.random() * 75),
          y: itemY,
          type: itemType,
          collectedBy: new Set()
        });
      }
    }
  }

  getTrackDataPayload() {
    return {
      version: this._trackVersion,
      trackLength: TRACK_LENGTH,
      ceilingHeight: CEILING_HEIGHT,
      obstacles: this.obstacles,
      trackPads: this.trackPads.map(p => ({
        id: p.id,
        x: p.x,
        type: p.type,
        width: p.width
      })),
      powerUps: this.powerUps.map(p => ({
        id: p.id,
        x: p.x,
        y: p.y,
        type: p.type
      }))
    };
  }

  getObstacleCurrentX(obs) {
    if (!obs.moveAmp) return obs.baseX;
    return obs.baseX + Math.sin(this.raceTimer * obs.moveSpeed + obs.phase) * obs.moveAmp;
  }

  addPlayer(socketId, profile, isSpectator = false) {
    if (isSpectator) {
      if (this.players.has(socketId)) {
        this.players.delete(socketId);
        this.scheduleLobbyUpdate();
      }
      return null;
    }

    // Check reconnect cache by clientId
    const clientId = (profile && profile.clientId) ? String(profile.clientId).slice(0, 64) : null;
    if (clientId && this.disconnectedCache.has(clientId)) {
      const cached = this.disconnectedCache.get(clientId);
      this.disconnectedCache.delete(clientId);
      if (cached && cached.expiresAt > Date.now()) {
        const restored = cached.player;
        restored.id = socketId;
        restored.name = (profile.name || restored.name || 'ผู้เล่น').slice(0, 28);
        restored.org = (profile.org || restored.org || 'บุคคลทั่วไป').slice(0, 28);
        if (profile.avatar) restored.avatar = profile.avatar;
        this.players.set(socketId, restored);
        this.scheduleLobbyUpdate();
        return restored;
      }
    }

    // If same socket updates profile/re-joins, preserve progress if racing
    const existing = this.players.get(socketId);
    if (existing) {
      existing.name = (profile.name || existing.name || 'ผู้เล่น').slice(0, 28);
      existing.org = (profile.org || existing.org || 'บุคคลทั่วไป').slice(0, 28);
      if (profile.avatar) existing.avatar = profile.avatar;
      this.scheduleLobbyUpdate();
      return existing;
    }

    if (this.players.size >= MAX_PLAYERS) {
      return null;
    }

    // Spread players across 8 clean lanes so 50+ players remain readable
    const laneSlots = [-28, -20, -12, -4, 4, 12, 20, 28];
    const laneOffset = laneSlots[this.laneCounter++ % laneSlots.length];

    // If joining mid-race (early enough), place near back of active pack so they can play right away!
    let startDist = 0;
    if (this.gameState === GAME_STATES.RACING && this.players.size > 0) {
      let minDist = TRACK_LENGTH;
      let maxDist = 0;
      for (const p of this.players.values()) {
        if (p.distance < minDist) minDist = p.distance;
        if (p.distance > maxDist) maxDist = p.distance;
      }
      if (maxDist < TRACK_LENGTH * 0.72) {
        startDist = Math.max(0, Math.round(minDist - 80));
      }
    }

    const player = {
      id: socketId,
      clientId,
      name: (profile.name || 'ผู้เล่น').slice(0, 28),
      org: (profile.org || 'บุคคลทั่วไป').slice(0, 28),
      avatar: profile.avatar || {},
      distance: startDist,
      laneOffset,
      speed: BASE_SPEED,
      currentSpeed: BASE_SPEED,
      isJumping: false,
      jumpCount: 0,
      jumpY: 0,
      jumpVy: 0,
      duckTimer: 0,
      stumbleTimer: 0,
      boostTimer: 0,
      boostMult: 1.45,
      rocketTimer: 0,
      shieldTimer: 0,
      magnetTimer: 0,
      nitro: 0,
      combo: 0,
      drafting: false,
      clearedObs: new Set(),
      ceilingHitCooldown: 0,
      bonusScore: 0,
      totalScore: 0,
      finishRank: 0,
      finished: false,
      finishTime: 0
    };

    this.players.set(socketId, player);
    this.scheduleLobbyUpdate();
    return player;
  }

  removePlayer(socketId) {
    const player = this.players.get(socketId);
    if (player && player.clientId && this.gameState === GAME_STATES.RACING) {
      // Allow 25s seamless reconnect during an active race
      this.disconnectedCache.set(player.clientId, {
        player,
        expiresAt: Date.now() + 25000
      });
    }
    this.players.delete(socketId);
    this.adminSocketIds.delete(socketId);
    this.scheduleLobbyUpdate();

    if (this.players.size === 0) {
      this.resetToLobby();
    }
  }

  setAdmin(socketId, isAdmin = true) {
    if (isAdmin) {
      this.adminSocketIds.add(socketId);
    } else {
      this.adminSocketIds.delete(socketId);
    }
    this.scheduleLobbyUpdate();
  }

  isAdmin(socketId) {
    return this.adminSocketIds.has(socketId);
  }

  // Debounced broadcast so 50+ users scanning QR simultaneously don't trigger O(N^2) broadcast storms
  scheduleLobbyUpdate(immediate = false) {
    if (immediate) {
      if (this._lobbyDebounceTimer) {
        clearTimeout(this._lobbyDebounceTimer);
        this._lobbyDebounceTimer = null;
      }
      this.broadcastLobbyUpdate();
      return;
    }
    if (this._lobbyDebounceTimer) return;
    this._lobbyDebounceTimer = setTimeout(() => {
      this._lobbyDebounceTimer = null;
      this.broadcastLobbyUpdate();
    }, 100);
  }

  broadcastLobbyUpdate() {
    const playerList = Array.from(this.players.values()).map(p => ({
      id: p.id,
      name: p.name,
      org: p.org,
      avatar: p.avatar,
      laneOffset: p.laneOffset
    }));

    const orgCount = {};
    playerList.forEach(p => {
      const org = p.org || 'บุคคลทั่วไป';
      orgCount[org] = (orgCount[org] || 0) + 1;
    });

    io.emit('lobbyUpdate', {
      totalPlayers: playerList.length,
      players: playerList,
      orgCount,
      gameState: this.gameState,
      trackLength: TRACK_LENGTH
    });
  }

  startCountdown(socketId) {
    if (!this.isAdmin(socketId)) return false;

    if (this.gameState === GAME_STATES.LOBBY || this.gameState === GAME_STATES.FINISHED) {
      this.gameState = GAME_STATES.COUNTDOWN;
      this.countdown = 3;
      this.raceTimer = 0;
      this.activeChaos = null;
      this.disconnectedCache.clear();
      this.generateTrack();
      this.finishedCount = 0;
      this.postFinishTimer = 0;

      for (const player of this.players.values()) {
        player.distance = 0;
        player.jumpY = 0;
        player.jumpVy = 0;
        player.isJumping = false;
        player.jumpCount = 0;
        player.duckTimer = 0;
        player.stumbleTimer = 0;
        player.boostTimer = 0;
        player.boostMult = 1.45;
        player.rocketTimer = 0;
        player.shieldTimer = 0;
        player.magnetTimer = 0;
        player.nitro = 25; // เริ่มต้นมีเกจไนโตรให้ 25% เพื่อความสนุก!
        player.combo = 0;
        player.drafting = false;
        player.clearedObs = new Set();
        player.ceilingHitCooldown = 0;
        player.bonusScore = 0;
        player.totalScore = 0;
        player.finishRank = 0;
        player.finished = false;
        player.finishTime = 0;
      }

      // Send static track data ONCE to all clients before race begins
      io.emit('trackData', this.getTrackDataPayload());
      this.broadcastLobbyUpdate();
      return true;
    }
    return false;
  }

  handlePlayerJump(socketId) {
    const player = this.players.get(socketId);
    if (!player || player.finished || this.gameState !== GAME_STATES.RACING) return;

    player.duckTimer = 0;
    if (player.jumpY <= 0.5 || !player.isJumping) {
      player.isJumping = true;
      player.jumpCount = 1;
      player.jumpVy = 12.2;
      io.to(player.id).emit('playerJumped', { id: player.id });
    } else if (player.jumpCount === 1) {
      player.jumpCount = 2;
      player.jumpVy = 10.6;
      io.to(player.id).emit('playerDoubleJumped', { id: player.id });
    }
  }

  handlePlayerDuck(socketId) {
    const player = this.players.get(socketId);
    if (!player || player.finished || this.gameState !== GAME_STATES.RACING) return;
    if (player.jumpY > 2) {
      // Fast-fall slam in mid-air for crisp control!
      player.jumpVy = Math.min(player.jumpVy, -12.5);
    }
    player.duckTimer = 34; // ~0.55s slide/duck on ground
  }

  handlePlayerNitro(socketId) {
    const player = this.players.get(socketId);
    if (!player || player.finished || this.gameState !== GAME_STATES.RACING) return;
    if (player.nitro < 100) return;

    player.nitro = 0;
    player.boostTimer = Math.max(player.boostTimer, 170);
    player.boostMult = Math.max(player.boostMult, 1.95);
    player.rocketTimer = Math.max(player.rocketTimer, 130);
    player.shieldTimer = Math.max(player.shieldTimer, 80);
    player.stumbleTimer = 0;
    player.bonusScore += 25;

    io.to(player.id).emit('nitroActivated', { playerId: player.id, name: player.name, org: player.org });
    this.emitGlobalFeed('nitroActivated', { playerId: player.id, name: player.name, org: player.org }, player.id);
  }

  // Rate-limited global feed so 50+ simultaneous players don't flood every socket
  emitGlobalFeed(event, payload, excludeId = null) {
    const now = Date.now();
    if (now - this._lastGlobalFeedAt < 350) return;
    this._lastGlobalFeedAt = now;
    if (excludeId) {
      io.except(excludeId).emit(event, payload);
    } else {
      io.emit(event, payload);
    }
  }

  triggerChaos(type) {
    if (this.gameState !== GAME_STATES.RACING) return;
    if (type === 'sandstorm') {
      this.activeChaos = { type: 'sandstorm', name: '🌪️ พายุทรายหัวหินพัดกระหน่ำ! วิ่งต้านลม!', timer: 240, maxTimer: 240 };
      io.emit('chaosEvent', this.activeChaos);
    } else if (type === 'fever') {
      this.activeChaos = { type: 'fever', name: '⚡ FEVER TIME! ชาไทยแจกทั้งสนาม สปีดติดจรวด!', timer: 260, maxTimer: 260 };
      for (const p of this.players.values()) {
        if (!p.finished) {
          p.boostTimer = Math.max(p.boostTimer, 240);
          p.boostMult = Math.max(p.boostMult, 2.0);
          p.nitro = Math.min(100, p.nitro + 35);
        }
      }
      io.emit('chaosEvent', this.activeChaos);
    } else if (type === 'crab_rain') {
      let leadX = 0;
      for (const p of this.players.values()) {
        if (!p.finished && p.distance > leadX) leadX = p.distance;
      }
      const extraObs = [];
      for (let i = 0; i < 6; i++) {
        const obsX = Math.round(leadX + 200 + i * 130 + Math.random() * 50);
        if (obsX < TRACK_LENGTH - 150) {
          const isCrab = Math.random() < 0.7;
          const o = {
            id: 'chaos_crab_' + Date.now() + '_' + i,
            x: obsX,
            baseX: obsX,
            y: 0,
            type: isCrab ? 'crab' : 'coconut',
            width: isCrab ? 36 : 30,
            height: isCrab ? 26 : 24,
            moveAmp: isCrab ? 38 : 0,
            moveSpeed: isCrab ? 3.0 : 0,
            phase: i
          };
          this.obstacles.push(o);
          extraObs.push(o);
        }
      }
      this.activeChaos = { type: 'crab_rain', name: '🦀 ฝูงปูทะเลหัวหินบุกขวางทางวิ่ง!', timer: 200, maxTimer: 200 };
      io.emit('chaosEvent', this.activeChaos);
      if (extraObs.length > 0) {
        io.emit('chaosObstacles', extraObs);
      }
    } else if (type === 'item_rain') {
      let leadX = 0;
      for (const p of this.players.values()) {
        if (!p.finished && p.distance > leadX) leadX = p.distance;
      }
      const extraItems = [];
      const pool = ['rocket', 'energy', 'espresso', 'shrimp', 'donut', 'magnet'];
      for (let i = 0; i < 8; i++) {
        const ix = Math.round(Math.max(300, leadX - 250) + i * 140 + Math.random() * 40);
        if (ix < TRACK_LENGTH - 120) {
          const it = {
            id: 'chaos_item_' + Date.now() + '_' + i,
            x: ix,
            y: i % 2 === 0 ? -24 : -82,
            type: pool[i % pool.length],
            collectedBy: new Set()
          };
          this.powerUps.push(it);
          extraItems.push({ id: it.id, x: it.x, y: it.y, type: it.type });
        }
      }
      this.activeChaos = { type: 'item_rain', name: '🎁 ฝนไอเทมเทอร์โบ! แจกจรวดและกุ้งเผาทั้งสนาม!', timer: 200, maxTimer: 200 };
      io.emit('chaosEvent', this.activeChaos);
      if (extraItems.length > 0) {
        io.emit('chaosPowerUps', extraItems);
      }
    }
  }

  update() {
    if (this.gameState !== GAME_STATES.RACING) return;

    this.raceTimer += 1 / 60;
    let allFinished = true;

    // Clean expired reconnect cache occasionally
    if (this.disconnectedCache.size > 0) {
      const now = Date.now();
      for (const [cid, entry] of this.disconnectedCache.entries()) {
        if (entry.expiresAt <= now) this.disconnectedCache.delete(cid);
      }
    }

    if (this.activeChaos) {
      this.activeChaos.timer--;
      if (this.activeChaos.timer <= 0) {
        this.activeChaos = null;
        io.emit('chaosEnded');
      }
    }

    // Find leader distance for subtle comeback slipstream
    let leaderDist = 0;
    let activeCount = 0;
    for (const p of this.players.values()) {
      if (!p.finished) activeCount++;
      if (p.distance > leaderDist) leaderDist = p.distance;
    }

    for (const player of this.players.values()) {
      if (!player.finished) {
        allFinished = false;

        // 1. Jump Physics (snappy arcade gravity 0.72)
        if (player.jumpY > 0 || player.jumpVy !== 0) {
          player.jumpY += player.jumpVy;
          player.jumpVy -= 0.72;

          if (player.jumpY >= CEILING_HEIGHT) {
            player.jumpY = CEILING_HEIGHT;
            player.jumpVy = -4.2;

            if (!player.ceilingHitCooldown || player.ceilingHitCooldown <= 0) {
              player.ceilingHitCooldown = 50;
              player.bonusScore = (player.bonusScore || 0) - 5;
              const payload = {
                playerId: player.id,
                name: player.name,
                org: player.org,
                penalty: 5,
                bonusScore: player.bonusScore
              };
              io.to(player.id).emit('ceilingHit', payload);
              this.emitGlobalFeed('ceilingHit', payload, player.id);
            }
          }

          if (player.jumpY <= 0) {
            player.jumpY = 0;
            player.jumpVy = 0;
            player.isJumping = false;
            player.jumpCount = 0;
          }
        }

        if (player.ceilingHitCooldown > 0) player.ceilingHitCooldown--;
        if (player.magnetTimer > 0) player.magnetTimer--;
        if (player.rocketTimer > 0) player.rocketTimer--;
        if (player.duckTimer > 0) player.duckTimer--;

        // Passive Nitro charge while running cleanly
        if (player.stumbleTimer <= 0 && player.rocketTimer <= 0) {
          player.nitro = Math.min(100, player.nitro + 0.08);
        }

        // 2. Speed Calculation (Base + Combo + Slipstream + Boost/Rocket/Stumble + Sandstorm)
        let currentSpeed = player.speed * (1 + Math.min(player.combo * 0.015, 0.12));

        // Catch-up slipstream if trailing significantly in multiplayer
        const gap = leaderDist - player.distance;
        if (this.players.size > 1 && gap > 550 && player.stumbleTimer <= 0) {
          const catchupBonus = Math.min(0.22, (gap - 550) / 3500);
          currentSpeed *= (1 + catchupBonus);
          player.drafting = true;
        } else {
          player.drafting = false;
        }

        if (this.activeChaos && this.activeChaos.type === 'sandstorm' && player.shieldTimer <= 0 && player.rocketTimer <= 0) {
          currentSpeed *= 0.65;
        }

        if (player.boostTimer > 0) {
          player.boostTimer--;
          currentSpeed *= (player.boostMult || 1.45);
          if (player.boostTimer <= 0) {
            player.boostMult = 1.45;
          }
        } else if (player.stumbleTimer > 0) {
          player.stumbleTimer--;
          currentSpeed *= 0.48;
        }

        player.currentSpeed = currentSpeed;
        player.distance += currentSpeed;

        // 3. Track Pads (Speed Pads & Trampolines)
        for (const pad of this.trackPads) {
          const dx = player.distance - pad.x;
          if (dx >= -14 && dx <= pad.width + 6 && player.jumpY < 20) {
            if (!pad.usedBy.has(player.id)) {
              pad.usedBy.add(player.id);
              if (pad.type === 'speedpad') {
                player.boostTimer = Math.max(player.boostTimer, 100);
                player.boostMult = Math.max(player.boostMult, 1.58);
                player.nitro = Math.min(100, player.nitro + 12);
                io.to(player.id).emit('padTriggered', { playerId: player.id, type: 'speedpad', x: pad.x });
              } else if (pad.type === 'trampoline') {
                player.isJumping = true;
                player.jumpCount = 1;
                player.duckTimer = 0;
                player.jumpVy = 16.5;
                player.nitro = Math.min(100, player.nitro + 10);
                io.to(player.id).emit('padTriggered', { playerId: player.id, type: 'trampoline', x: pad.x });
              }
            }
          }
        }

        // 4. Obstacle Collision & Dodge Combo
        if (player.shieldTimer > 0) {
          player.shieldTimer--;
        }

        for (const obs of this.obstacles) {
          const obsX = this.getObstacleCurrentX(obs);
          const dx = player.distance - obsX;

          // Check clean dodge for combo bonus
          if (dx > obs.width + 18 && dx < obs.width + 40 && !player.clearedObs.has(obs.id)) {
            player.clearedObs.add(obs.id);
            if (player.stumbleTimer <= 0) {
              player.combo++;
              player.nitro = Math.min(100, player.nitro + 6);
              if (player.combo % 3 === 0) {
                const comboBonus = Math.min(25, player.combo * 3);
                player.bonusScore += comboBonus;
                io.to(player.id).emit('comboBonus', {
                  playerId: player.id,
                  combo: player.combo,
                  bonus: comboBonus
                });
              }
            }
          }

          if (dx >= -12 && dx <= obs.width + 4) {
            // Aerial obstacle vs Ground obstacle vertical collision (sliding lowers height to 22px!)
            const playerBottom = player.jumpY;
            const playerHeight = (player.duckTimer > 0 && player.jumpY < 4) ? 22 : 42;
            const playerTop = player.jumpY + playerHeight;
            const obsBottom = obs.y || 0;
            const obsTop = obsBottom + obs.height;
            const hitVertical = obsBottom > 0
              ? (playerTop > obsBottom + 5 && playerBottom < obsTop - 4)
              : (playerBottom < obsTop - 4);

            if (hitVertical) {
              if (player.rocketTimer > 0) {
                // Rocket smashes right through obstacles for bonus points!
                if (!player.clearedObs.has(obs.id)) {
                  player.clearedObs.add(obs.id);
                  player.bonusScore += 15;
                  player.combo++;
                  io.to(player.id).emit('obstacleSmashed', {
                    playerId: player.id,
                    obsType: obs.type,
                    x: obsX,
                    bonus: 15
                  });
                }
              } else if (player.shieldTimer > 0) {
                // Shield absorbs hit cleanly!
                if (!player.clearedObs.has(obs.id)) {
                  player.clearedObs.add(obs.id);
                  player.shieldTimer = 0;
                  io.to(player.id).emit('shieldBlocked', {
                    playerId: player.id,
                    obsType: obs.type,
                    x: obsX
                  });
                }
              } else if (player.stumbleTimer <= 0) {
                player.stumbleTimer = 46;
                player.combo = 0;
                player.clearedObs.add(obs.id);
                const payload = {
                  playerId: player.id,
                  name: player.name,
                  org: player.org,
                  obsType: obs.type,
                  x: obsX
                };
                io.to(player.id).emit('obstacleHit', payload);
                this.emitGlobalFeed('obstacleHit', payload, player.id);
                break;
              }
            }
          }
        }

        // 5. Power-up Check (with Magnet pull radius!)
        const pullX = player.magnetTimer > 0 ? 155 : 32;
        const pullY = player.magnetTimer > 0 ? 155 : 38;
        for (const item of this.powerUps) {
          if (!item.collectedBy.has(player.id)) {
            const dx = Math.abs(player.distance - item.x);
            const dy = Math.abs((-player.jumpY - 18) - item.y);
            if (dx < pullX && dy < pullY) {
              item.collectedBy.add(player.id);
              this.applyPowerUp(player, item);
            }
          }
        }

        // 6. Finish Line Check
        if (player.distance >= TRACK_LENGTH) {
          player.distance = TRACK_LENGTH;
          player.finished = true;
          this.finishedCount++;
          player.finishRank = this.finishedCount;
          player.finishTime = Math.round(this.raceTimer * 10) / 10;

          const placementPoints = [200, 165, 140, 120, 105, 90, 80, 70, 60, 50];
          const pts = placementPoints[player.finishRank - 1] || 40;
          player.totalScore = Math.max(0, pts + player.bonusScore);

          io.emit('playerFinished', {
            id: player.id,
            name: player.name,
            org: player.org,
            rank: player.finishRank,
            finishTime: player.finishTime,
            points: player.totalScore
          });

          if (this.finishedCount === 1) {
            this.postFinishTimer = POST_FINISH_SECONDS;
            io.emit('firstPlaceFinished', {
              name: player.name,
              org: player.org,
              secondsLeft: POST_FINISH_SECONDS
            });
          }
        }
      }
    }

    if (this.finishedCount > 0 && !allFinished) {
      this.postFinishTimer -= 1 / 60;
      if (this.postFinishTimer <= 0) {
        // Rank remaining players by distance traveled
        const unfinished = Array.from(this.players.values())
          .filter(p => !p.finished)
          .sort((a, b) => b.distance - a.distance);
        for (const player of unfinished) {
          player.finished = true;
          this.finishedCount++;
          player.finishRank = this.finishedCount;
          player.totalScore = Math.max(0, 25 + Math.floor(player.distance / 400) + player.bonusScore);
        }
        allFinished = true;
      }
    }

    if (allFinished && this.players.size > 0) {
      this.endRace();
    }
  }

  applyPowerUp(player, item) {
    const type = item.type;
    let bonus = 0;

    if (type === 'espresso') {
      player.boostTimer = Math.max(player.boostTimer, 140);
      player.boostMult = Math.max(player.boostMult, 1.45);
      player.nitro = Math.min(100, player.nitro + 14);
    } else if (type === 'energy') {
      player.boostTimer = Math.max(player.boostTimer, 180);
      player.boostMult = Math.max(player.boostMult, 1.65);
      bonus = 30;
      player.bonusScore += bonus;
      player.nitro = Math.min(100, player.nitro + 22);
    } else if (type === 'rocket') {
      player.boostTimer = Math.max(player.boostTimer, 200);
      player.boostMult = Math.max(player.boostMult, 1.95);
      player.rocketTimer = Math.max(player.rocketTimer, 200);
      player.stumbleTimer = 0;
      bonus = 40;
      player.bonusScore += bonus;
      player.nitro = Math.min(100, player.nitro + 28);
    } else if (type === 'donut') {
      player.shieldTimer = Math.max(player.shieldTimer, 360);
      player.nitro = Math.min(100, player.nitro + 12);
    } else if (type === 'magnet') {
      player.magnetTimer = Math.max(player.magnetTimer, 360);
      player.nitro = Math.min(100, player.nitro + 12);
    } else if (type === 'shrimp') {
      bonus = 50;
      player.bonusScore += bonus;
      player.nitro = Math.min(100, player.nitro + 16);
    } else {
      bonus = 15;
      player.bonusScore += bonus;
      player.nitro = Math.min(100, player.nitro + 7);
    }

    const payload = {
      playerId: player.id,
      itemId: item.id,
      name: player.name,
      type,
      bonus
    };
    io.to(player.id).emit('itemCollected', payload);
    if (type === 'rocket' || type === 'energy' || type === 'shrimp') {
      this.emitGlobalFeed('itemCollected', payload, player.id);
    }
  }

  endRace() {
    this.gameState = GAME_STATES.FINISHED;
    const leaderboard = this.getLeaderboardData();
    const orgLeaderboard = this.getOrgLeaderboardData();

    io.emit('gameState', this.getCompactSnapshot());
    io.emit('raceFinished', {
      leaderboard,
      orgLeaderboard
    });
  }

  resetToLobby() {
    this.gameState = GAME_STATES.LOBBY;
    this.countdown = 3;
    this.finishedCount = 0;
    this.activeChaos = null;
    this.disconnectedCache.clear();
    for (const player of this.players.values()) {
      player.distance = 0;
      player.finished = false;
      player.finishRank = 0;
      player.bonusScore = 0;
      player.totalScore = 0;
      player.jumpCount = 0;
      player.jumpY = 0;
      player.jumpVy = 0;
      player.nitro = 0;
      player.combo = 0;
      player.boostTimer = 0;
      player.rocketTimer = 0;
      player.shieldTimer = 0;
      player.magnetTimer = 0;
      player.stumbleTimer = 0;
    }
    this.broadcastLobbyUpdate();
    io.emit('returnedToLobby');
  }

  getLeaderboardData() {
    return Array.from(this.players.values())
      .map(p => ({
        id: p.id,
        name: p.name,
        org: p.org,
        avatar: p.avatar,
        rank: p.finishRank,
        finishTime: p.finishTime,
        totalScore: p.totalScore,
        bonusScore: p.bonusScore
      }))
      .sort((a, b) => {
        if (a.rank && b.rank) return a.rank - b.rank;
        return b.totalScore - a.totalScore;
      });
  }

  getOrgLeaderboardData() {
    const orgMap = new Map();
    for (const p of this.players.values()) {
      const orgName = p.org || 'บุคคลทั่วไป';
      if (!orgMap.has(orgName)) {
        orgMap.set(orgName, { org: orgName, totalScore: 0, members: 0 });
      }
      const entry = orgMap.get(orgName);
      entry.totalScore += p.totalScore;
      entry.members += 1;
    }
    return Array.from(orgMap.values()).sort((a, b) => b.totalScore - a.totalScore);
  }

  // Ultra-compact dynamic snapshot (sent at 20Hz ONLY during active races!)
  // Static track data and player avatars/names are synced separately on join/start.
  getCompactSnapshot() {
    const playersArr = [];
    for (const p of this.players.values()) {
      playersArr.push({
        id: p.id,
        d: Math.round(p.distance * 10) / 10,
        y: Math.round(p.jumpY * 10) / 10,
        v: Math.round(p.currentSpeed * 10) / 10,
        jc: p.jumpCount,
        dk: p.duckTimer > 0 ? 1 : 0,
        st: p.stumbleTimer > 0 ? 1 : 0,
        bt: p.rocketTimer > 0 ? 2 : (p.boostTimer > 0 ? 1 : 0),
        sh: p.shieldTimer > 0 ? 1 : 0,
        mg: p.magnetTimer > 0 ? 1 : 0,
        dr: p.drafting ? 1 : 0,
        ni: Math.round(p.nitro),
        cb: p.combo,
        bs: p.bonusScore,
        fn: p.finished ? 1 : 0,
        rk: p.finishRank
      });
    }

    return {
      g: this.gameState,
      cd: this.countdown,
      t: Math.round(this.raceTimer * 10) / 10,
      pf: Math.max(0, Math.ceil(this.postFinishTimer)),
      tl: TRACK_LENGTH,
      ch: CEILING_HEIGHT,
      ac: this.activeChaos,
      p: playersArr
    };
  }
}

const raceGame = new OfficeRaceManager();

// Fixed-timestep physics loop (60Hz simulation, 20Hz compact network broadcast during active race)
const FIXED_STEP_MS = 1000 / 60;
const BROADCAST_INTERVAL_MS = 50; // 20Hz network sync — client smoothly interpolates at 60-144 FPS
let lastTickMs = Date.now();
let physicsAccumulator = 0;
let lastBroadcastMs = Date.now();

setInterval(() => {
  const now = Date.now();
  const elapsed = Math.min(100, now - lastTickMs); // cap spiral of death
  lastTickMs = now;

  if (raceGame.gameState === GAME_STATES.RACING) {
    physicsAccumulator += elapsed;
    let steps = 0;
    while (physicsAccumulator >= FIXED_STEP_MS && steps < 5) {
      raceGame.update();
      physicsAccumulator -= FIXED_STEP_MS;
      steps++;
    }
  } else {
    physicsAccumulator = 0;
  }

  if (raceGame.gameState === GAME_STATES.RACING || raceGame.gameState === GAME_STATES.COUNTDOWN) {
    if (now - lastBroadcastMs >= BROADCAST_INTERVAL_MS) {
      lastBroadcastMs = now;
      io.emit('gameState', raceGame.getCompactSnapshot());
    }
  }
}, 16);

let countdownInterval = null;
function triggerCountdown() {
  raceGame.countdown = 3;
  io.emit('countdownTick', { countdown: 3 });

  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(() => {
    raceGame.countdown--;
    if (raceGame.countdown > 0) {
      io.emit('countdownTick', { countdown: raceGame.countdown });
    } else {
      clearInterval(countdownInterval);
      countdownInterval = null;
      raceGame.gameState = GAME_STATES.RACING;
      raceGame.raceTimer = 0;
      io.emit('raceStarted', { trackLength: TRACK_LENGTH });
      io.emit('gameState', raceGame.getCompactSnapshot());
    }
  }, 1000);
}

io.on('connection', (socket) => {
  if (publicTunnelUrl) {
    socket.emit('tunnelReady', {
      officialUrl: OFFICIAL_URL,
      publicUrl: publicTunnelUrl,
      localUrl: `http://${localIp}:${PORT}`
    });
  }

  socket.on('claimAdmin', (data) => {
    let u = '';
    let p = '';
    if (typeof data === 'object' && data !== null) {
      u = (data.user || data.username || '').toString().trim().toLowerCase();
      p = (data.pass || data.password || '').toString().trim();
    } else if (typeof data === 'string') {
      const parts = data.split(':');
      if (parts.length === 2) {
        u = parts[0].trim().toLowerCase();
        p = parts[1].trim();
      } else {
        const val = data.trim();
        if (val === 'adminnt' || val === 'admin') {
          u = 'admin';
          p = 'adminnt';
        }
      }
    }

    if (u === 'admin' && p === 'adminnt') {
      raceGame.setAdmin(socket.id, true);
      socket.emit('adminStatus', { isAdmin: true, success: true });
      socket.emit('announcement', { text: '👑 ยืนยันสิทธิ์แอดมิน (admin) สำเร็จเรียบร้อยแล้ว!' });
    } else {
      raceGame.setAdmin(socket.id, false);
      socket.emit('adminStatus', { isAdmin: false, success: false, message: 'ชื่อผู้ใช้ (User) หรือรหัสผ่าน (Pass) ไม่ถูกต้อง' });
      socket.emit('announcement', { text: '❌ เข้าสู่ระบบแอดมินไม่สำเร็จ: user หรือ pass ไม่ถูกต้อง' });
    }
  });

  socket.on('logoutAdmin', () => {
    raceGame.setAdmin(socket.id, false);
    socket.emit('adminStatus', { isAdmin: false });
    socket.emit('announcement', { text: '🚪 ออกจากระบบแอดมินเรียบร้อยแล้ว' });
  });

  socket.on('joinGame', (profile) => {
    const safeProfile = (profile && typeof profile === 'object') ? profile : {};
    const isSpectator = !!safeProfile.isSpectator;
    const player = raceGame.addPlayer(socket.id, safeProfile, isSpectator);

    socket.emit('joined', {
      selfId: socket.id,
      player: player ? {
        id: player.id,
        name: player.name,
        org: player.org,
        avatar: player.avatar,
        laneOffset: player.laneOffset,
        distance: player.distance
      } : null,
      isSpectator,
      gameState: raceGame.gameState,
      trackLength: TRACK_LENGTH,
      ceilingHeight: CEILING_HEIGHT,
      activeChaos: raceGame.activeChaos,
      isAdmin: raceGame.isAdmin(socket.id)
    });

    // Always send static track layout & current snapshot to the joining client
    socket.emit('trackData', raceGame.getTrackDataPayload());
    if (raceGame.gameState === GAME_STATES.RACING || raceGame.gameState === GAME_STATES.COUNTDOWN) {
      socket.emit('gameState', raceGame.getCompactSnapshot());
    }

    raceGame.scheduleLobbyUpdate();
  });

  socket.on('jump', () => {
    raceGame.handlePlayerJump(socket.id);
  });

  socket.on('duck', () => {
    raceGame.handlePlayerDuck(socket.id);
  });

  socket.on('useNitro', () => {
    raceGame.handlePlayerNitro(socket.id);
  });

  // Rate limit emoji & cheer per socket to prevent spam lag with 50+ users
  let lastEmojiAt = 0;
  socket.on('sendEmoji', (data) => {
    const now = Date.now();
    if (now - lastEmojiAt < 600) return;
    lastEmojiAt = now;
    const player = raceGame.players.get(socket.id);
    if (!player || !data || !data.emoji) return;
    io.emit('playerEmoji', { id: player.id, name: player.name, emoji: String(data.emoji).slice(0, 8) });
  });

  let lastCheerAt = 0;
  socket.on('sendCheer', (data) => {
    const now = Date.now();
    if (now - lastCheerAt < 700) return;
    lastCheerAt = now;
    const player = raceGame.players.get(socket.id);
    io.emit('playerCheer', {
      id: socket.id,
      name: player ? player.name : 'กองเชียร์',
      type: (data && data.type) ? data.type : 'clap'
    });
  });

  socket.on('adminChaos', (data) => {
    if (!raceGame.isAdmin(socket.id)) {
      socket.emit('announcement', { text: '⚠️ เฉพาะแอดมินเท่านั้นที่มีสิทธิ์กดใช้งานระบบอีเวนต์พิเศษ!' });
      return;
    }
    if (data && data.type) {
      raceGame.triggerChaos(data.type);
    }
  });

  socket.on('startRace', () => {
    const isAdm = raceGame.isAdmin(socket.id);
    console.log(`[START RACE REQUEST] socket: ${socket.id}, isAdmin: ${isAdm}, players: ${raceGame.players.size}`);
    if (!isAdm) {
      socket.emit('announcement', { text: '⚠️ เฉพาะเครื่องแอดมินเท่านั้นที่มีสิทธิ์กดเริ่มการแข่งขัน!' });
      return;
    }

    if (raceGame.players.size === 0) {
      socket.emit('announcement', { text: '⚠️ ยังไม่มีผู้เล่นเข้าร่วม กรุณารอผู้เล่นเข้าห้องก่อน!' });
      return;
    }

    const started = raceGame.startCountdown(socket.id);
    if (started) {
      console.log(`[START RACE SUCCESS] Race countdown started by admin ${socket.id} (${raceGame.players.size} players)!`);
      triggerCountdown();
    }
  });

  socket.on('resetLobby', () => {
    if (raceGame.isAdmin(socket.id)) {
      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
      raceGame.resetToLobby();
    }
  });

  socket.on('disconnect', () => {
    raceGame.removePlayer(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`=========================================`);
  console.log(`🏃 Office Rush Race Server Running!`);
  console.log(`📏 Track Length: ${TRACK_LENGTH.toLocaleString()}m (4 Zones)`);
  console.log(`👥 Capacity: Up to ${MAX_PLAYERS} concurrent players`);
  console.log(`🌟 Official Web Link: ${OFFICIAL_URL}`);
  console.log(`👉 Local:   http://localhost:${PORT}`);
  console.log(`👉 Network: http://${localIp}:${PORT}`);
  console.log(`📂 Travel Database: ${TRAVEL_DATA_FILE}`);
  console.log(`=========================================`);
  initTunnel();
});
