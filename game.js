// Office Rush - High-Performance Multiplayer & 10K Marathon Game Controller
(async () => {
  // Determine Socket.IO server target
  let socketTarget = undefined;
  try {
    const infoRes = await fetch('api.php?action=server_info&t=' + Date.now());
    const info = await infoRes.json();
    if (window.location.protocol === 'https:' && info && info.socketUrl) {
      socketTarget = info.socketUrl;
      console.log('Connected to Cloudflare game socket:', socketTarget);
    } else if (window.location.port !== '4000') {
      if (info && info.localSocketUrl) {
        socketTarget = info.localSocketUrl;
      } else if (info && info.socketUrl) {
        socketTarget = info.socketUrl;
      } else {
        socketTarget = `http://${window.location.hostname}:4000`;
      }
      console.log('Connected to game socket:', socketTarget);
    }
  } catch (e) {
    if (window.location.port !== '4000') {
      socketTarget = 'https://office-rush-server.onrender.com';
    }
    console.warn('Could not read server_info, fallback to:', socketTarget, e);
  }

  const socket = io(socketTarget, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 60,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 4000
  });

  // Persistent clientId per browser tab for seamless reconnect during races
  const CLIENT_ID_KEY = 'office_rush_client_id';
  let clientId = sessionStorage.getItem(CLIENT_ID_KEY);
  if (!clientId) {
    clientId = 'c_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(CLIENT_ID_KEY, clientId);
  }

  // Core Constants & State
  const DEFAULT_TRACK_LENGTH = 10000;
  let selfId = null;
  let selfPlayer = null;
  let serverGameState = null;
  let trackLength = DEFAULT_TRACK_LENGTH;
  let ceilingHeight = 475;
  let cameraX = 0;
  let runCycle = 0;
  let particles = [];
  let trailParticles = [];
  let confetti = [];
  let boardMode = 'org';
  let isAdmin = false;
  let adminIsPlaying = false;
  let hasJoinedRoom = false;
  let lastJoinedProfile = null;
  const ADMIN_AUTH_KEY = 'office_rush_admin_auth';

  // Separated static track data + player roster + smoothly interpolated render states
  let trackData = {
    trackLength: DEFAULT_TRACK_LENGTH,
    ceilingHeight: 475,
    obstacles: [],
    powerUps: [],
    trackPads: []
  };
  const rosterMap = new Map(); // id -> { id, name, org, avatar, laneOffset }
  const renderRunners = new Map(); // id -> interpolated visual runner object
  const collectedPowerUpIds = new Set(); // locally collected items for selfId in multiplayer

  // DOM Cache Maps (zero innerHTML thrashing for 50-200 concurrent players)
  const markerNodes = new Map(); // id -> DOM element
  const waitingCardNodes = new Map(); // id -> DOM element
  let lastHudDomUpdateAt = 0;
  let lastMarkerDomUpdateAt = 0;
  let lastNitroUiKey = '';
  let lastBuffsUiKey = '';

  // Live E-Sports Commentary & Spectator Cam State
  const playerEmojis = new Map();
  let camMode = 'auto';
  let sandParticles = [];
  let soloActiveChaos = null;
  let worldTime = 0; // seconds for synchronized obstacle animations

  // Customizer Avatar State
  const currentAvatar = {
    skinColor: '#FFDFC4',
    hairStyle: 'short',
    hairColor: '#2C3E50',
    eyeStyle: 'smile',
    outfit: 'suit',
    outfitColor: '#1B3B6F',
    accessory: 'none'
  };

  const PALETTES = {
    skin: ['#FFDFC4', '#F0D5BE', '#E0AC69', '#C68642', '#8D5524', '#A8E6CF', '#B3E5FC'],
    hair: ['#2C3E50', '#5D4037', '#F1C40F', '#E74C3C', '#00D2D3', '#8E44AD', '#FF9FF3'],
    outfit: ['#1B3B6F', '#E84118', '#44BD32', '#FBC531', '#8C7AE6', '#E67E22', '#2F3640', '#F5F6FA']
  };

  // Screens
  const lobbyScreen = document.getElementById('lobby-screen');
  const waitingScreen = document.getElementById('waiting-screen');
  const gameScreen = document.getElementById('game-screen');

  // Canvas elements
  const gameCanvas = document.getElementById('game-canvas');
  const gameCtx = gameCanvas.getContext('2d', { alpha: false });
  const previewCanvas = document.getElementById('preview-canvas');
  const previewCtx = previewCanvas.getContext('2d');

  // DOM elements - Lobby
  const inputName = document.getElementById('input-name');
  const inputOrg = document.getElementById('input-org');
  const selectParticipant = document.getElementById('select-participant');
  const participantsDatalist = document.getElementById('participants-datalist');
  const dynamicOrgPresets = document.getElementById('dynamic-org-presets');
  const previewName = document.getElementById('preview-name');
  const previewOrg = document.getElementById('preview-org');
  const btnJoin = document.getElementById('btn-join');
  const btnClaimAdmin = document.getElementById('btn-claim-admin');
  const btnRandomAvatar = document.getElementById('btn-random-avatar');
  const btnOpenAdminLogin = document.getElementById('btn-open-admin-login');
  const adminLoggedTag = document.getElementById('admin-logged-tag');
  const btnAdminLogout = document.getElementById('btn-admin-logout');
  const adminLoginModal = document.getElementById('admin-login-modal');
  const btnCloseAdminLogin = document.getElementById('btn-close-admin-login');
  const btnCancelAdminLogin = document.getElementById('btn-cancel-admin-login');
  const formAdminLogin = document.getElementById('form-admin-login');
  const adminLoginUser = document.getElementById('admin-login-user');
  const adminLoginPass = document.getElementById('admin-login-pass');
  const adminLoginError = document.getElementById('admin-login-error');
  const serverStatusPill = document.getElementById('server-status-pill');
  const serverStatusText = document.getElementById('server-status-text');

  // DOM elements - Waiting Room
  const adminBadgeIndicator = document.getElementById('admin-badge-indicator');
  const waitingStatusText = document.getElementById('waiting-status-text');
  const orgSummaryBar = document.getElementById('org-summary-bar');
  const waitingQrImg = document.getElementById('waiting-qr-img');
  const waitingQrUrl = document.getElementById('waiting-qr-url');
  const waitingPlayerCount = document.getElementById('waiting-player-count');
  const waitingPlayerGrid = document.getElementById('waiting-player-grid');
  const btnAdminStartRace = document.getElementById('btn-admin-start-race');
  const btnAdminTogglePlay = document.getElementById('btn-admin-toggle-play');
  const btnHudTogglePlay = document.getElementById('btn-hud-toggle-play');
  const playerWaitingNotice = document.getElementById('player-waiting-notice');
  const btnWaitingBackDress = document.getElementById('btn-waiting-back-dress');

  // DOM elements - In-Game & Modals
  const countdownOverlay = document.getElementById('countdown-overlay');
  const countdownNumber = document.getElementById('countdown-number');
  const runnerMarkersBar = document.getElementById('runner-markers-bar');
  const announcementBanner = document.getElementById('announcement-banner');
  const btnAdminForceStart = document.getElementById('btn-admin-force-start');
  const mobileTapZone = document.getElementById('mobile-tap-zone');
  const mobileJumpBtn = document.getElementById('mobile-jump-btn');
  const nitroControlBox = document.getElementById('nitro-control-box');
  const btnNitroBoost = document.getElementById('btn-nitro-boost');
  const nitroBtnLabel = document.getElementById('nitro-btn-label');
  const nitroBarFill = document.getElementById('nitro-bar-fill');
  const activeBuffsBar = document.getElementById('active-buffs-bar');
  const qrModal = document.getElementById('qr-modal');
  const qrCodeImg = document.getElementById('qr-code-img');
  const qrLinkText = document.getElementById('qr-link-text');
  const victoryModal = document.getElementById('victory-modal');
  const btnPlayAgain = document.getElementById('btn-play-again');
  const playerVictoryNotice = document.getElementById('player-victory-notice');

  // Solo Mode DOM Elements & State
  const btnPlaySolo = document.getElementById('btn-play-solo');
  const btnSoloRestart = document.getElementById('btn-solo-restart');
  const btnSoloExit = document.getElementById('btn-solo-exit');
  const soloVictoryModal = document.getElementById('solo-victory-modal');
  const btnSoloPlayAgain = document.getElementById('btn-solo-play-again');
  const btnSoloGoMulti = document.getElementById('btn-solo-go-multi');
  const btnSoloBackLobby = document.getElementById('btn-solo-back-lobby');
  const soloFinishTime = document.getElementById('solo-finish-time');
  const soloFinishScore = document.getElementById('solo-finish-score');
  const soloHudStats = document.getElementById('solo-hud-stats');
  const multiLeaderboardHeader = document.getElementById('multi-leaderboard-header');
  const leaderboardItems = document.getElementById('leaderboard-items');

  let isSoloMode = false;
  let soloPlayer = null;
  let soloState = null;
  let soloTimer = 0;

  function updateConnectionBadge(online) {
    if (!serverStatusPill || !serverStatusText) return;
    if (online) {
      serverStatusPill.style.borderColor = 'rgba(46, 213, 115, 0.5)';
      serverStatusPill.style.background = 'rgba(46, 213, 115, 0.15)';
      serverStatusPill.style.color = '#2ED573';
      serverStatusPill.style.cursor = 'default';
      serverStatusText.textContent = '🟢 เซิร์ฟเวอร์ออนไลน์ (พร้อมเล่น)';
    } else {
      serverStatusPill.style.borderColor = 'rgba(255, 71, 87, 0.5)';
      serverStatusPill.style.background = 'rgba(255, 71, 87, 0.15)';
      serverStatusPill.style.color = '#FF7675';
      serverStatusPill.style.cursor = 'pointer';
      serverStatusText.textContent = '🔴 ยังไม่เชื่อมต่อเซิร์ฟเวอร์ (คลิกเพื่อเชื่อมต่อใหม่ 🔄)';
    }
  }

  async function refreshServerConnection() {
    if (socket && socket.connected) return;
    if (serverStatusText) serverStatusText.textContent = '⏳ กำลังค้นหาเซิร์ฟเวอร์...';
    try {
      const infoRes = await fetch('api.php?action=server_info&t=' + Date.now());
      const info = await infoRes.json();
      let newTarget = undefined;
      if (window.location.protocol === 'https:' && info && info.socketUrl) {
        newTarget = info.socketUrl;
      } else if (window.location.port !== '4000') {
        newTarget = (info && info.localSocketUrl) || (info && info.socketUrl) || `http://${window.location.hostname}:4000`;
      }

      if (newTarget && newTarget !== socketTarget) {
        window.location.reload();
        return;
      }

      if (socket && !socket.connected) {
        socket.connect();
      }
    } catch (e) {
      updateConnectionBadge(false);
    }
  }

  if (serverStatusPill) {
    serverStatusPill.addEventListener('click', refreshServerConnection);
  }

  setInterval(() => {
    if (!socket || !socket.connected) {
      refreshServerConnection();
    }
  }, 4000);

  socket.on('connect', () => {
    console.log('🟢 Socket connected:', socket.id);
    updateConnectionBadge(true);
    if (sessionStorage.getItem(ADMIN_AUTH_KEY) === 'true') {
      socket.emit('claimAdmin', { user: 'admin', pass: 'adminnt' });
    }
    // Seamless auto-rejoin if user had already joined a multiplayer room/race
    if (hasJoinedRoom && lastJoinedProfile && !isSoloMode) {
      socket.emit('joinGame', { ...lastJoinedProfile, clientId });
    }
  });

  socket.on('connect_error', () => {
    updateConnectionBadge(false);
  });

  socket.on('disconnect', () => {
    updateConnectionBadge(false);
  });

  let registeredParticipants = [];

  async function loadTravelParticipants() {
    try {
      const endpoint = window.location.hostname.includes('pm.ntplc.site')
        ? 'api.php?action=participants'
        : '/api/travel-participants';

      const res = await fetch(endpoint);
      const data = await res.json();
      registeredParticipants = data.participants || [];

      if (selectParticipant) {
        selectParticipant.innerHTML = '<option value="">-- หรือเลือกชื่อที่ลงทะเบียนทริปไว้ (ระบบจะกรอกหน่วยงานให้อัตโนมัติ) --</option>';
        const frag = document.createDocumentFragment();
        const dlFrag = document.createDocumentFragment();
        data.participants.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.fullName;
          opt.textContent = `${p.fullName} (${p.department})`;
          opt.dataset.dept = p.department;
          frag.appendChild(opt);

          if (participantsDatalist) {
            const dOpt = document.createElement('option');
            dOpt.value = p.fullName;
            dlFrag.appendChild(dOpt);
          }
        });
        selectParticipant.appendChild(frag);
        if (participantsDatalist) participantsDatalist.appendChild(dlFrag);

        selectParticipant.addEventListener('change', () => {
          const selected = selectParticipant.options[selectParticipant.selectedIndex];
          if (selected && selected.value) {
            inputName.value = selected.value;
            inputOrg.value = selected.dataset.dept || 'ทั่วไป';
            updatePreviewLabels();
          }
        });
      }

      if (dynamicOrgPresets && data.departments && data.departments.length > 0) {
        dynamicOrgPresets.innerHTML = '';
        const frag = document.createDocumentFragment();
        data.departments.forEach(dept => {
          const chip = document.createElement('span');
          chip.className = 'preset-chip';
          chip.dataset.org = dept;
          chip.textContent = dept;
          chip.addEventListener('click', () => {
            inputOrg.value = dept;
            updatePreviewLabels();
          });
          frag.appendChild(chip);
        });
        dynamicOrgPresets.appendChild(frag);

        dynamicOrgPresets.addEventListener('wheel', (e) => {
          if (e.deltaY !== 0) {
            e.preventDefault();
            dynamicOrgPresets.scrollLeft += e.deltaY;
          }
        }, { passive: false });
      }
    } catch (err) {
      console.warn('Could not load travel participants:', err);
    }
  }

  inputName.addEventListener('input', () => {
    const val = inputName.value.trim().toLowerCase();
    const match = registeredParticipants.find(p => p.fullName.toLowerCase() === val);
    if (match) {
      inputOrg.value = match.department;
    }
    updatePreviewLabels();
  });

  // Check saved admin auth & URL params
  if (sessionStorage.getItem(ADMIN_AUTH_KEY) === 'true') {
    socket.emit('claimAdmin', { user: 'admin', pass: 'adminnt' });
  }

  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('admin') === 'true' || urlParams.get('admin') === '1' || urlParams.get('host') === 'true') {
    if (sessionStorage.getItem(ADMIN_AUTH_KEY) === 'true') {
      socket.emit('claimAdmin', { user: 'admin', pass: 'adminnt' });
    } else {
      setTimeout(openAdminLoginModal, 350);
    }
  }

  // ==========================================
  // INITIALIZE AVATAR CUSTOMIZER
  // ==========================================
  function initCustomizer() {
    const skinContainer = document.getElementById('skin-colors');
    PALETTES.skin.forEach(color => {
      const swatch = document.createElement('div');
      swatch.className = `color-swatch ${color === currentAvatar.skinColor ? 'selected' : ''}`;
      swatch.style.backgroundColor = color;
      swatch.addEventListener('click', () => {
        skinContainer.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
        swatch.classList.add('selected');
        currentAvatar.skinColor = color;
        renderPreview();
      });
      skinContainer.appendChild(swatch);
    });

    const hairContainer = document.getElementById('hair-colors');
    PALETTES.hair.forEach(color => {
      const swatch = document.createElement('div');
      swatch.className = `color-swatch ${color === currentAvatar.hairColor ? 'selected' : ''}`;
      swatch.style.backgroundColor = color;
      swatch.addEventListener('click', () => {
        hairContainer.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
        swatch.classList.add('selected');
        currentAvatar.hairColor = color;
        renderPreview();
      });
      hairContainer.appendChild(swatch);
    });

    const outfitContainer = document.getElementById('outfit-colors');
    PALETTES.outfit.forEach(color => {
      const swatch = document.createElement('div');
      swatch.className = `color-swatch ${color === currentAvatar.outfitColor ? 'selected' : ''}`;
      swatch.style.backgroundColor = color;
      swatch.addEventListener('click', () => {
        outfitContainer.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
        swatch.classList.add('selected');
        currentAvatar.outfitColor = color;
        renderPreview();
      });
      outfitContainer.appendChild(swatch);
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(btn.dataset.tab).classList.add('active');
      });
    });

    document.querySelectorAll('.dress-option').forEach(opt => {
      opt.addEventListener('click', () => {
        const prop = opt.dataset.prop;
        const val = opt.dataset.val;
        opt.parentElement.querySelectorAll('.dress-option').forEach(o => o.classList.remove('selected'));
        opt.classList.add('selected');
        currentAvatar[prop] = val;
        renderPreview();
      });
    });

    document.querySelectorAll('.preset-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        inputOrg.value = chip.dataset.org;
        updatePreviewLabels();
      });
    });

    inputName.addEventListener('input', updatePreviewLabels);
    inputOrg.addEventListener('input', updatePreviewLabels);
    btnRandomAvatar.addEventListener('click', randomizeAvatar);

    updatePreviewLabels();
    renderPreview();
    loadQrCode();
    loadTravelParticipants();
  }

  function updatePreviewLabels() {
    const name = inputName.value.trim() || 'ผู้เล่น';
    const org = inputOrg.value.trim() || 'หน่วยงาน';
    previewName.textContent = name;
    previewOrg.textContent = org;
    previewOrg.style.backgroundColor = AvatarRenderer.getOrgColor(org);
  }

  function renderPreview() {
    previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    AvatarRenderer.draw(
      previewCtx,
      previewCanvas.width / 2,
      previewCanvas.height / 2 + 10,
      44,
      currentAvatar,
      0,
      false,
      false
    );
  }

  function randomizeAvatar() {
    const hairStyles = ['short', 'side_part', 'bob', 'bun', 'afro', 'spiky', 'bald'];
    const eyeStyles = ['smile', 'sparkle', 'wink', 'shades'];
    const outfits = ['suit', 'polo', 'tshirt', 'hawaiian', 'sport', 'cape', 'doctor'];
    const accessories = ['none', 'duck_float', 'beach_hat', 'crown', 'hardhat', 'grad_cap', 'party_hat', 'cat_ears', 'cap', 'ribbon'];

    currentAvatar.skinColor = PALETTES.skin[Math.floor(Math.random() * PALETTES.skin.length)];
    currentAvatar.hairStyle = hairStyles[Math.floor(Math.random() * hairStyles.length)];
    currentAvatar.hairColor = PALETTES.hair[Math.floor(Math.random() * PALETTES.hair.length)];
    currentAvatar.eyeStyle = eyeStyles[Math.floor(Math.random() * eyeStyles.length)];
    currentAvatar.outfit = outfits[Math.floor(Math.random() * outfits.length)];
    currentAvatar.outfitColor = PALETTES.outfit[Math.floor(Math.random() * PALETTES.outfit.length)];
    currentAvatar.accessory = accessories[Math.floor(Math.random() * accessories.length)];

    document.querySelectorAll('.dress-option').forEach(opt => {
      const prop = opt.dataset.prop;
      const val = opt.dataset.val;
      if (currentAvatar[prop] === val) {
        opt.parentElement.querySelectorAll('.dress-option').forEach(o => o.classList.remove('selected'));
        opt.classList.add('selected');
      }
    });

    renderPreview();
  }

  // ==========================================
  // ADMIN AUTHENTICATION & LOGIN MODAL
  // ==========================================
  function openAdminLoginModal() {
    if (adminLoginModal) {
      if (adminLoginError) adminLoginError.style.display = 'none';
      if (adminLoginUser) adminLoginUser.value = 'admin';
      if (adminLoginPass) adminLoginPass.value = '';
      adminLoginModal.classList.add('active');
      setTimeout(() => {
        if (adminLoginPass) adminLoginPass.focus();
      }, 150);
    }
  }

  function closeAdminLoginModal() {
    if (adminLoginModal) {
      adminLoginModal.classList.remove('active');
      if (adminLoginError) adminLoginError.style.display = 'none';
    }
  }

  if (btnOpenAdminLogin) btnOpenAdminLogin.addEventListener('click', openAdminLoginModal);
  if (btnCloseAdminLogin) btnCloseAdminLogin.addEventListener('click', closeAdminLoginModal);
  if (btnCancelAdminLogin) btnCancelAdminLogin.addEventListener('click', closeAdminLoginModal);

  if (formAdminLogin) {
    formAdminLogin.addEventListener('submit', (e) => {
      e.preventDefault();
      const u = (adminLoginUser ? adminLoginUser.value : '').trim().toLowerCase();
      const p = (adminLoginPass ? adminLoginPass.value : '').trim();

      if (u === 'admin' && p === 'adminnt') {
        isAdmin = true;
        sessionStorage.setItem(ADMIN_AUTH_KEY, 'true');
        socket.emit('claimAdmin', { user: u, pass: p });
        closeAdminLoginModal();
        updateAdminUi();
        showAnnouncement('👑 ยินดีต้อนรับแอดมิน! กำลังเข้าสู่จอควบคุมการแข่งขัน...');

        adminIsPlaying = false;
        selfPlayer = null;
        hasJoinedRoom = true;
        lastJoinedProfile = {
          name: inputName.value.trim() || 'แอดมินพิธีกร',
          org: inputOrg.value.trim() || 'ADMIN',
          avatar: { ...currentAvatar },
          isSpectator: true,
          clientId
        };
        socket.emit('joinGame', lastJoinedProfile);
        switchScreen(waitingScreen);
        updateAdminPlayButtonUi();
      } else {
        if (adminLoginError) {
          adminLoginError.style.display = 'block';
          adminLoginError.textContent = '❌ ชื่อผู้ใช้งาน (User) หรือรหัสผ่าน (Pass) ไม่ถูกต้อง';
        }
        if (adminLoginPass) {
          adminLoginPass.value = '';
          adminLoginPass.focus();
        }
      }
    });
  }

  if (btnAdminLogout) {
    btnAdminLogout.addEventListener('click', () => {
      sessionStorage.removeItem(ADMIN_AUTH_KEY);
      socket.emit('logoutAdmin');
      isAdmin = false;
      adminIsPlaying = false;
      selfPlayer = null;
      updateAdminUi();
      showAnnouncement('🚪 ออกจากระบบแอดมินเรียบร้อยแล้ว');
    });
  }

  // ==========================================
  // NAVIGATION & ROLES
  // ==========================================
  btnJoin.addEventListener('click', () => {
    if (!socket.connected) {
      showAnnouncement('⚠️ ยังเชื่อมต่อเซิร์ฟเวอร์เกมไม่ได้ กรุณารอสักครู่ หรือตรวจว่ารัน start-game.bat');
    }
    window.soundFX.init();
    window.soundFX.playPickup();

    adminIsPlaying = true;
    hasJoinedRoom = true;
    lastJoinedProfile = {
      name: inputName.value.trim() || 'ผู้เล่น',
      org: inputOrg.value.trim() || 'ทบธ.2',
      avatar: { ...currentAvatar },
      isSpectator: false,
      clientId
    };

    socket.emit('joinGame', lastJoinedProfile);
    switchScreen(waitingScreen);

    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
      mobileTapZone.style.display = 'block';
    }
  });

  // ==========================================
  // SOLO TRACK GENERATOR (10,000m, 4 Zones, Pads & PowerUps)
  // ==========================================
  function generateSoloTrack(len = DEFAULT_TRACK_LENGTH) {
    const obstacles = [];
    const powerUps = [];
    const trackPads = [];
    let nextX = 420;
    let obsIdx = 0;
    let itemIdx = 0;
    let padIdx = 0;

    while (nextX < len - 260) {
      const progress = nextX / len;
      const spacing = (280 - progress * 45) + Math.random() * 170;
      nextX += spacing;
      if (nextX >= len - 220) break;

      let type;
      let width = 34;
      let height = 36;
      let y = 0;
      let moveAmp = 0;
      let moveSpeed = 0;

      if (nextX >= 8000) {
        const r = Math.random();
        if (r < 0.22) {
          type = 'seagull'; width = 40; height = 24; y = 66 + Math.round(Math.random() * 18); moveAmp = 26; moveSpeed = 2.6;
        } else if (r < 0.44) {
          type = 'crab'; width = 36; height = 26; moveAmp = 42; moveSpeed = 2.8;
        } else if (r < 0.64) {
          type = 'surfboard'; width = 34; height = 56;
        } else if (r < 0.82) {
          type = 'sandcastle'; width = 46; height = 38;
        } else {
          type = 'coconut'; width = 30; height = 24;
        }
      } else if (nextX >= 5600) {
        const r = Math.random();
        if (r < 0.20) {
          type = 'seagull'; width = 40; height = 24; y = 66 + Math.round(Math.random() * 16); moveAmp = 22; moveSpeed = 2.2;
        } else if (r < 0.45) {
          type = 'durian'; width = 34; height = 30;
        } else if (r < 0.68) {
          type = 'barricade'; width = 46; height = 54;
        } else if (r < 0.85) {
          type = 'oil'; width = 44; height = 14;
        } else {
          type = 'cone'; width = 32; height = 36;
        }
      } else if (nextX >= 2800) {
        const r = Math.random();
        if (r < 0.18) {
          type = 'drone'; width = 40; height = 26; y = 68 + Math.round(Math.random() * 16); moveAmp = 24; moveSpeed = 2.1;
        } else if (r < 0.42) {
          type = 'barricade'; width = 46; height = 54;
        } else if (r < 0.64) {
          type = 'tire'; width = 34; height = 32;
        } else if (r < 0.84) {
          type = 'oil'; width = 44; height = 14;
        } else {
          type = 'cone'; width = 32; height = 36;
        }
      } else {
        const r = Math.random();
        if (r < 0.16 && nextX > 900) {
          type = 'drone'; width = 40; height = 26; y = 68 + Math.round(Math.random() * 14); moveAmp = 20; moveSpeed = 1.9;
        } else if (r < 0.38) {
          type = 'chair'; width = 34; height = 38; moveAmp = 34; moveSpeed = 2.2;
        } else if (r < 0.60) {
          type = 'box'; width = 34; height = 36;
        } else if (r < 0.80) {
          type = 'copier'; width = 44; height = 48;
        } else {
          type = 'coffee'; width = 34; height = 15;
        }
      }

      const obsX = Math.round(nextX);
      obstacles.push({
        id: 'solo_obs_' + (++obsIdx),
        x: obsX,
        baseX: obsX,
        y,
        type,
        width,
        height,
        moveAmp,
        moveSpeed,
        phase: Math.random() * Math.PI * 2,
        hit: false,
        cleared: false
      });

      const padRoll = Math.random();
      if (padRoll < 0.17 && nextX + 125 < len - 240) {
        const padX = Math.round(nextX + 115);
        trackPads.push({
          id: 'solo_pad_' + (++padIdx),
          x: padX,
          type: 'speedpad',
          width: 72,
          used: false
        });
      } else if (padRoll < 0.28 && nextX + 140 < len - 320) {
        const padX = Math.round(nextX + 110);
        trackPads.push({
          id: 'solo_pad_' + (++padIdx),
          x: padX,
          type: 'trampoline',
          width: 46,
          used: false
        });
        for (let k = 0; k < 3; k++) {
          powerUps.push({
            id: 'solo_item_' + (++itemIdx),
            x: padX + 75 + k * 52,
            y: -(145 + (k === 1 ? 35 : 0)),
            type: k === 1 ? 'shrimp' : 'clip',
            collected: false
          });
        }
      }

      if (Math.random() < 0.66) {
        const rVal = Math.random();
        let itemType;
        if (rVal < 0.22) itemType = 'espresso';
        else if (rVal < 0.42) itemType = 'energy';
        else if (rVal < 0.54) itemType = 'rocket';
        else if (rVal < 0.68) itemType = 'donut';
        else if (rVal < 0.78) itemType = 'magnet';
        else if (rVal < 0.90) itemType = 'clip';
        else itemType = 'shrimp';

        const itemY = y > 0 ? -20 : (Math.random() < 0.45 ? -22 : -88);
        powerUps.push({
          id: 'solo_item_' + (++itemIdx),
          x: Math.round(nextX + 62 + Math.random() * 35),
          y: itemY,
          type: itemType,
          collected: false
        });
      }
    }

    return { obstacles, powerUps, trackPads };
  }

  // ==========================================
  // SOLO MODE (เล่นคนเดียวทันที 10,000m)
  // ==========================================
  function startSoloMode() {
    try {
      if (window.soundFX) {
        window.soundFX.init();
        window.soundFX.playPickup();
      }

      isSoloMode = true;
      soloTimer = 0;
      worldTime = 0;
      soloActiveChaos = null;
      cameraX = 0;
      particles = [];
      trailParticles = [];
      clearMarkerNodes();

      if (soloVictoryModal) {
        soloVictoryModal.classList.remove('show');
        soloVictoryModal.classList.remove('active');
      }

      const generated = generateSoloTrack(DEFAULT_TRACK_LENGTH);
      trackLength = DEFAULT_TRACK_LENGTH;
      trackData = {
        trackLength: DEFAULT_TRACK_LENGTH,
        ceilingHeight: 475,
        obstacles: generated.obstacles,
        powerUps: generated.powerUps,
        trackPads: generated.trackPads
      };

      const pName = (inputName && inputName.value ? inputName.value.trim() : '') || 'นักวิ่งเดี่ยว';
      const pOrg = (inputOrg && inputOrg.value ? inputOrg.value.trim() : '') || 'NT';

      soloPlayer = {
        id: 'solo_local_runner',
        name: pName,
        org: pOrg,
        avatar: { ...currentAvatar },
        distance: 0,
        speed: 7.8,
        baseSpeed: 7.8,
        jumpY: 0,
        jumpVy: 0,
        jumpCount: 0,
        isJumping: false,
        isFlipping: false,
        flipAngle: 0,
        bonusScore: 0,
        totalScore: 0,
        boostTimer: 0,
        boostMult: 1.75,
        rocketTimer: 0,
        shieldTimer: 0,
        magnetTimer: 0,
        stumbleTimer: 0,
        nitro: 25,
        combo: 0,
        drafting: false,
        boosted: false,
        rocketMode: false,
        shielded: false,
        magneted: false,
        stumbled: false,
        ceilingHitCooldown: 0,
        finished: false,
        finishTime: 0,
        laneOffset: 0
      };

      soloState = {
        gameState: 'RACING',
        countdown: 0,
        raceTimer: 0,
        trackLength: DEFAULT_TRACK_LENGTH,
        ceilingHeight: 475,
        players: [soloPlayer]
      };

      selfId = soloPlayer.id;
      selfPlayer = soloPlayer;

      const statusTag = document.getElementById('hud-status-tag');
      const instruction = document.getElementById('hud-instruction');
      if (statusTag) statusTag.textContent = '🏃‍♂️ โหมดซ้อมเดี่ยว 10,000m (4 โซน)';
      if (instruction) instruction.textContent = '🎮 Spacebar/แตะจอ = กระโดด • Shift/ปุ่ม 🔥 = ปล่อยไนโตร!';

      if (soloHudStats) soloHudStats.style.display = 'block';
      if (multiLeaderboardHeader) multiLeaderboardHeader.style.display = 'none';
      if (leaderboardItems) leaderboardItems.style.display = 'none';

      if (btnSoloRestart) btnSoloRestart.style.display = 'inline-flex';
      if (btnSoloExit) btnSoloExit.style.display = 'inline-flex';
      const qrBtn = document.getElementById('btn-show-qr-game');
      if (qrBtn) qrBtn.style.display = 'none';
      if (btnHudTogglePlay) btnHudTogglePlay.style.display = 'none';
      if (btnAdminForceStart) btnAdminForceStart.style.display = 'none';
      if (nitroControlBox) nitroControlBox.style.display = 'block';

      switchScreen(gameScreen);
      resizeCanvas();

      if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
        if (mobileTapZone) mobileTapZone.style.display = 'block';
      }

      if (countdownOverlay && countdownNumber) {
        countdownOverlay.classList.add('show');
        countdownNumber.textContent = '3';
        if (window.soundFX) window.soundFX.playCountdownTick();
        setTimeout(() => {
          countdownNumber.textContent = '2';
          if (window.soundFX) window.soundFX.playCountdownTick();
          setTimeout(() => {
            countdownNumber.textContent = '1';
            if (window.soundFX) window.soundFX.playCountdownTick();
            setTimeout(() => {
              countdownNumber.textContent = 'วิ่งงง! 💨';
              if (window.soundFX) window.soundFX.playRaceGo();
              setTimeout(() => {
                countdownOverlay.classList.remove('show');
              }, 550);
            }, 550);
          }, 550);
        }, 550);
      }
    } catch (err) {
      console.error('Error starting solo mode:', err);
      switchScreen(gameScreen);
    }
  }

  function onSoloFinished(player) {
    window.soundFX.playCheer();
    window.soundFX.playVictory();
    spawnCelebrationConfetti(120);

    const mins = Math.floor(player.finishTime / 60);
    const secs = (player.finishTime % 60).toFixed(1);
    const timeStr = `${mins > 0 ? mins + ' นาที ' : ''}${secs} วินาที`;

    if (soloFinishTime) soloFinishTime.textContent = timeStr;
    if (soloFinishScore) soloFinishScore.textContent = `${player.totalScore} แต้ม`;

    setTimeout(() => {
      if (soloVictoryModal) {
        soloVictoryModal.classList.add('active');
        soloVictoryModal.classList.add('show');
      }
    }, 650);
  }

  function exitSoloMode() {
    isSoloMode = false;
    soloPlayer = null;
    soloState = null;
    selfPlayer = null;
    clearMarkerNodes();

    if (soloVictoryModal) {
      soloVictoryModal.classList.remove('show');
      soloVictoryModal.classList.remove('active');
    }
    if (soloHudStats) soloHudStats.style.display = 'none';
    if (multiLeaderboardHeader) multiLeaderboardHeader.style.display = 'flex';
    if (leaderboardItems) leaderboardItems.style.display = 'flex';

    if (btnSoloRestart) btnSoloRestart.style.display = 'none';
    if (btnSoloExit) btnSoloExit.style.display = 'none';
    const qrBtn = document.getElementById('btn-show-qr-game');
    if (qrBtn) qrBtn.style.display = 'inline-flex';

    switchScreen(lobbyScreen);
  }

  if (btnPlaySolo) btnPlaySolo.addEventListener('click', startSoloMode);
  if (btnSoloRestart) btnSoloRestart.addEventListener('click', startSoloMode);
  if (btnSoloExit) btnSoloExit.addEventListener('click', exitSoloMode);
  if (btnSoloPlayAgain) btnSoloPlayAgain.addEventListener('click', startSoloMode);
  if (btnSoloGoMulti) {
    btnSoloGoMulti.addEventListener('click', () => {
      exitSoloMode();
      btnJoin.click();
    });
  }
  if (btnSoloBackLobby) btnSoloBackLobby.addEventListener('click', exitSoloMode);

  btnClaimAdmin.addEventListener('click', () => {
    if (!isAdmin) {
      openAdminLoginModal();
      return;
    }

    window.soundFX.init();
    window.soundFX.playPickup();

    adminIsPlaying = false;
    selfPlayer = null;
    hasJoinedRoom = true;
    lastJoinedProfile = {
      name: inputName.value.trim() || 'แอดมินพิธีกร',
      org: inputOrg.value.trim() || 'ADMIN',
      avatar: { ...currentAvatar },
      isSpectator: true,
      clientId
    };
    socket.emit('joinGame', lastJoinedProfile);
    switchScreen(waitingScreen);
    updateAdminPlayButtonUi();
  });

  function toggleAdminPlay() {
    if (!isAdmin) return;
    window.soundFX.init();

    if (!adminIsPlaying) {
      adminIsPlaying = true;
      lastJoinedProfile = {
        name: inputName.value.trim() || 'แอดมินพิธีกร',
        org: inputOrg.value.trim() || 'ADMIN',
        avatar: { ...currentAvatar },
        isSpectator: false,
        clientId
      };
      socket.emit('joinGame', lastJoinedProfile);
      showAnnouncement('🏃 แอดมินเข้าร่วมวิ่งแข่งขันแล้ว! กดกระโดดเพื่อเล่นได้เลย');
      window.soundFX.playPickup();
      if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
        mobileTapZone.style.display = 'block';
      }
    } else {
      adminIsPlaying = false;
      selfPlayer = null;
      lastJoinedProfile = {
        name: inputName.value.trim() || 'แอดมินพิธีกร',
        org: inputOrg.value.trim() || 'ADMIN',
        avatar: { ...currentAvatar },
        isSpectator: true,
        clientId
      };
      socket.emit('joinGame', lastJoinedProfile);
      showAnnouncement('👀 สลับเป็นจอแอดมินผู้ชม/ฉายจอใหญ่โปรเจกเตอร์เรียบร้อย');
    }
    updateAdminPlayButtonUi();
  }

  function updateAdminPlayButtonUi() {
    const playLabel = adminIsPlaying
      ? 'ออกจากการแข่ง (เป็นจอผู้ชมอย่างเดียว)'
      : 'กรณีอยากเล่น (กดเพื่อลงแข่งด้วย)';
    const hudLabel = adminIsPlaying ? 'จอผู้ชม' : 'กรณีอยากเล่น';

    if (btnAdminTogglePlay) {
      btnAdminTogglePlay.innerHTML = `<span>${adminIsPlaying ? '👀' : '🎮'}</span> ${playLabel}`;
      if (adminIsPlaying) {
        btnAdminTogglePlay.style.background = 'rgba(46, 213, 115, 0.2)';
        btnAdminTogglePlay.style.borderColor = 'var(--success)';
        btnAdminTogglePlay.style.color = '#FFF';
      } else {
        btnAdminTogglePlay.style.background = 'rgba(255, 255, 255, 0.08)';
        btnAdminTogglePlay.style.borderColor = 'rgba(241, 196, 15, 0.45)';
        btnAdminTogglePlay.style.color = 'var(--gold)';
      }
    }

    if (btnHudTogglePlay) {
      btnHudTogglePlay.innerHTML = `<span>${adminIsPlaying ? '👀' : '🎮'}</span> ${hudLabel}`;
    }
  }

  if (btnAdminTogglePlay) btnAdminTogglePlay.addEventListener('click', toggleAdminPlay);
  if (btnHudTogglePlay) btnHudTogglePlay.addEventListener('click', toggleAdminPlay);

  btnWaitingBackDress.addEventListener('click', () => {
    switchScreen(lobbyScreen);
  });

  btnAdminStartRace.addEventListener('click', () => {
    if (!isAdmin) {
      showAnnouncement('⚠️ เฉพาะเครื่องแอดมินเท่านั้นที่มีสิทธิ์กดปล่อยตัวนักวิ่ง!');
      return;
    }
    window.soundFX.init();
    window.soundFX.playPickup();
    showAnnouncement('🏁 แอดมินสั่งปล่อยตัวนักวิ่งแล้ว! กำลังเริ่มนับถอยหลัง...');
    socket.emit('startRace');
  });

  btnAdminForceStart.addEventListener('click', () => {
    if (!isAdmin) return;
    socket.emit('startRace');
  });

  btnPlayAgain.addEventListener('click', () => {
    victoryModal.classList.remove('active');
    if (isAdmin) {
      socket.emit('startRace');
    }
  });

  document.getElementById('btn-back-lobby').addEventListener('click', () => {
    victoryModal.classList.remove('active');
    if (isAdmin) {
      socket.emit('resetLobby');
    }
    switchScreen(waitingScreen);
  });

  function switchScreen(target) {
    [lobbyScreen, waitingScreen, gameScreen].forEach(s => s.classList.remove('active'));
    target.classList.add('active');
    if (target === gameScreen) {
      resizeCanvas();
    }
  }

  function updateAdminUi() {
    const adminChaosBar = document.getElementById('admin-chaos-bar');
    if (adminChaosBar) adminChaosBar.style.display = isAdmin ? 'flex' : 'none';

    if (isAdmin) {
      if (btnClaimAdmin) btnClaimAdmin.style.display = 'flex';
      if (adminLoggedTag) adminLoggedTag.style.display = 'inline-flex';
      if (btnOpenAdminLogin) btnOpenAdminLogin.style.display = 'none';
      if (adminBadgeIndicator) adminBadgeIndicator.style.display = 'inline-block';
      if (btnAdminStartRace) btnAdminStartRace.style.display = 'block';
      if (btnAdminTogglePlay) btnAdminTogglePlay.style.display = 'inline-flex';
      if (btnHudTogglePlay) btnHudTogglePlay.style.display = 'inline-flex';
      if (playerWaitingNotice) playerWaitingNotice.style.display = 'none';
      if (btnAdminForceStart) btnAdminForceStart.style.display = 'block';
      if (btnPlayAgain) btnPlayAgain.style.display = 'block';
      if (playerVictoryNotice) playerVictoryNotice.style.display = 'none';
      if (waitingStatusText) waitingStatusText.textContent = '👑 คุณคือแอดมิน: เมื่อนักวิ่งเข้าห้องครบแล้ว กดปุ่มเริ่มการแข่งขันด้านล่างได้เลย!';
      updateAdminPlayButtonUi();
    } else {
      if (btnClaimAdmin) btnClaimAdmin.style.display = 'none';
      if (adminLoggedTag) adminLoggedTag.style.display = 'none';
      if (btnOpenAdminLogin) btnOpenAdminLogin.style.display = 'inline-block';
      if (adminBadgeIndicator) adminBadgeIndicator.style.display = 'none';
      if (btnAdminStartRace) btnAdminStartRace.style.display = 'none';
      if (btnAdminTogglePlay) btnAdminTogglePlay.style.display = 'none';
      if (btnHudTogglePlay) btnHudTogglePlay.style.display = 'none';
      if (playerWaitingNotice) playerWaitingNotice.style.display = 'flex';
      if (btnAdminForceStart) btnAdminForceStart.style.display = 'none';
      if (btnPlayAgain) btnPlayAgain.style.display = 'none';
      if (playerVictoryNotice) playerVictoryNotice.style.display = 'block';
      if (waitingStatusText) waitingStatusText.textContent = '⏳ เข้าห้องเรียบร้อย! กรุณารอเครื่องแอดมินกดปล่อยตัวนักวิ่ง...';
    }
  }

  // ==========================================
  // QR CODE LOADING
  // ==========================================
  async function loadQrCode() {
    const officialTarget = 'https://pm.ntplc.site/travel/game';
    const qrSrc = 'img/qrcode.png?v=1';

    qrCodeImg.src = qrSrc;
    qrLinkText.textContent = officialTarget;
    waitingQrImg.src = qrSrc;
    waitingQrUrl.textContent = officialTarget;
  }

  document.getElementById('btn-show-qr-lobby').addEventListener('click', () => {
    loadQrCode();
    qrModal.classList.add('active');
  });
  document.getElementById('btn-show-qr-game').addEventListener('click', () => {
    loadQrCode();
    qrModal.classList.add('active');
  });
  document.getElementById('btn-close-qr').addEventListener('click', () => {
    qrModal.classList.remove('active');
  });

  const btnSound = document.getElementById('btn-sound-toggle');
  btnSound.addEventListener('click', () => {
    const isMuted = window.soundFX.toggleMute();
    btnSound.textContent = isMuted ? '🔇' : '🔊';
  });

  document.getElementById('btn-toggle-board-mode').addEventListener('click', (e) => {
    boardMode = boardMode === 'org' ? 'player' : 'org';
    e.target.textContent = boardMode === 'org' ? '🏢 หน่วยงาน' : '👤 ผู้เล่น';
    updateLeaderboardWidget(true);
  });

  // ==========================================
  // JUMP & NITRO INPUT HANDLING (FIXED MOBILE BUTTON!)
  // ==========================================
  function triggerJump() {
    window.soundFX.init();
    if (navigator.vibrate) {
      try { navigator.vibrate(16); } catch (e) {}
    }

    if (isSoloMode) {
      if (!soloPlayer || soloPlayer.finished) return;
      if (!soloPlayer.isJumping || soloPlayer.jumpY <= 1) {
        soloPlayer.isJumping = true;
        soloPlayer.jumpCount = 1;
        soloPlayer.jumpVy = 13.8;
        window.soundFX.playJump();
      } else if (soloPlayer.jumpCount === 1) {
        soloPlayer.jumpCount = 2;
        soloPlayer.jumpVy = 12.6;
        soloPlayer.isFlipping = true;
        soloPlayer.flipAngle = 0;
        window.soundFX.playDoubleJump();
        if (navigator.vibrate) {
          try { navigator.vibrate([12, 8, 20]); } catch (e) {}
        }
      }
      return;
    }

    // Client-side instant jump anticipation for ultra-responsive feel on mobile
    if (selfId && renderRunners.has(selfId)) {
      const me = renderRunners.get(selfId);
      if (!me.finished) {
        if (me.jumpY <= 2) {
          me.jumpY = Math.max(me.jumpY, 10);
        } else if (me.jumpCount === 1) {
          me.isFlipping = true;
          me.flipAngle = 0;
        }
      }
    }
    socket.emit('jump');
  }

  function triggerNitro() {
    window.soundFX.init();
    if (isSoloMode) {
      if (!soloPlayer || soloPlayer.finished || soloPlayer.nitro < 100) return;
      soloPlayer.nitro = 0;
      soloPlayer.boostTimer = Math.max(soloPlayer.boostTimer, 155);
      soloPlayer.boostMult = Math.max(soloPlayer.boostMult, 2.25);
      soloPlayer.rocketTimer = Math.max(soloPlayer.rocketTimer, 110);
      soloPlayer.shieldTimer = Math.max(soloPlayer.shieldTimer, 75);
      soloPlayer.stumbleTimer = 0;
      soloPlayer.bonusScore += 20;
      window.soundFX.playNitro();
      const groundY = Math.round(gameCanvas.height * 0.72);
      spawnFloatingText(soloPlayer.distance, groundY - 42 - soloPlayer.jumpY, '🔥 NITRO OVERDRIVE! +20', '#FFF200');
      showAnnouncement('🔥 ปล่อยไนโตรเต็มสูบ! พุ่งทะยานไร้เทียมทาน!');
      if (navigator.vibrate) {
        try { navigator.vibrate([30, 15, 45]); } catch (e) {}
      }
      return;
    }

    if (!selfPlayer || selfPlayer.finished || (selfPlayer.nitro || 0) < 100) return;
    socket.emit('useNitro');
    if (navigator.vibrate) {
      try { navigator.vibrate([30, 15, 45]); } catch (e) {}
    }
  }

  window.addEventListener('keydown', (e) => {
    if (!gameScreen || !gameScreen.classList.contains('active')) return;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      triggerJump();
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'KeyE') {
      e.preventDefault();
      triggerNitro();
    }
  });

  // Direct handler for the mobile Jump button (fixes previous bug where button taps were ignored!)
  if (mobileJumpBtn) {
    mobileJumpBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerJump();
    });
  }

  // Direct handler for Nitro Boost button
  if (btnNitroBoost) {
    btnNitroBoost.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerNitro();
    });
  }

  // Mobile Tap Anywhere else on canvas to Jump
  window.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, input, select, .modal-overlay, #admin-chaos-bar, #mobile-emoji-bar, #finished-cheer-bar, .podium-container, #nitro-control-box, #mobile-tap-zone')) {
      return;
    }
    if (gameScreen && gameScreen.classList.contains('active')) {
      triggerJump();
    }
  });

  // ==========================================
  // SOCKET LISTENERS (COMPACT HIGH-CONCURRENCY PROTOCOL)
  // ==========================================
  socket.on('adminStatus', (data) => {
    isAdmin = !!data.isAdmin;
    if (!isAdmin) {
      adminIsPlaying = false;
      sessionStorage.removeItem(ADMIN_AUTH_KEY);
    }
    updateAdminUi();
  });

  socket.on('joined', (data) => {
    selfId = data.selfId;
    selfPlayer = data.player;
    trackLength = data.trackLength || DEFAULT_TRACK_LENGTH;
    ceilingHeight = data.ceilingHeight || 475;
    if (data.isAdmin) {
      isAdmin = true;
      updateAdminUi();
    }
    if (data.isSpectator) {
      selfPlayer = null;
      adminIsPlaying = false;
    } else if (data.player) {
      rosterMap.set(data.player.id, data.player);
    }
    updateAdminPlayButtonUi();

    // If joining a room that is ALREADY racing or counting down, jump right into game screen!
    if (!isSoloMode && (data.gameState === 'RACING' || data.gameState === 'COUNTDOWN')) {
      switchScreen(gameScreen);
      if (data.gameState === 'RACING') {
        showAnnouncement('🏃 เข้าร่วมการแข่งขันกลางสนามสำเร็จ! วิ่งลุยเลย!');
      }
    }
  });

  socket.on('trackData', (data) => {
    if (isSoloMode || !data) return;
    trackLength = data.trackLength || DEFAULT_TRACK_LENGTH;
    ceilingHeight = data.ceilingHeight || 475;
    trackData = {
      trackLength,
      ceilingHeight,
      obstacles: data.obstacles || [],
      powerUps: data.powerUps || [],
      trackPads: data.trackPads || []
    };
    collectedPowerUpIds.clear();
  });

  socket.on('lobbyUpdate', (data) => {
    if (isSoloMode) return;
    waitingPlayerCount.textContent = data.totalPlayers;
    if (data.trackLength) trackLength = data.trackLength;

    // Sync rosterMap cleanly
    const activeIds = new Set();
    (data.players || []).forEach(p => {
      activeIds.add(p.id);
      rosterMap.set(p.id, p);
    });
    for (const id of rosterMap.keys()) {
      if (!activeIds.has(id)) {
        rosterMap.delete(id);
        renderRunners.delete(id);
      }
    }

    // 1. Department Summary Chips
    orgSummaryBar.innerHTML = '';
    const orgFrag = document.createDocumentFragment();
    for (const [orgName, count] of Object.entries(data.orgCount || {})) {
      const chip = document.createElement('div');
      chip.className = 'org-count-chip';
      const orgColor = AvatarRenderer.getOrgColor(orgName);
      chip.style.borderColor = orgColor;
      chip.innerHTML = `<span style="color:${orgColor}">●</span> <span>${orgName}</span> <span style="color:var(--gold)">(${count} คน)</span>`;
      orgFrag.appendChild(chip);
    }
    orgSummaryBar.appendChild(orgFrag);

    // 2. Incremental Roster Grid Updates (no canvas redraw thrash when 50+ join at once!)
    for (const [id, node] of waitingCardNodes.entries()) {
      if (!activeIds.has(id)) {
        node.remove();
        waitingCardNodes.delete(id);
      }
    }

    const cardFrag = document.createDocumentFragment();
    (data.players || []).forEach(p => {
      const existing = waitingCardNodes.get(p.id);
      if (existing) {
        const nameEl = existing.querySelector('.p-name');
        const orgEl = existing.querySelector('.p-org');
        if (nameEl && nameEl.textContent !== p.name) nameEl.textContent = p.name;
        if (orgEl && orgEl.textContent !== p.org) {
          orgEl.textContent = p.org;
          orgEl.style.background = AvatarRenderer.getOrgColor(p.org);
        }
        return;
      }

      const card = document.createElement('div');
      card.className = 'waiting-player-card';

      const canvas = document.createElement('canvas');
      canvas.width = 50;
      canvas.height = 50;
      const cctx = canvas.getContext('2d');
      AvatarRenderer.draw(cctx, 25, 28, 16, p.avatar, 0, false, false);

      const orgColor = AvatarRenderer.getOrgColor(p.org);
      const nameDiv = document.createElement('div');
      nameDiv.className = 'p-name';
      nameDiv.textContent = p.name;
      const orgDiv = document.createElement('div');
      orgDiv.className = 'p-org';
      orgDiv.style.background = orgColor;
      orgDiv.textContent = p.org;

      card.appendChild(canvas);
      card.appendChild(nameDiv);
      card.appendChild(orgDiv);
      waitingCardNodes.set(p.id, card);
      cardFrag.appendChild(card);
    });
    if (cardFrag.childNodes.length > 0) {
      waitingPlayerGrid.appendChild(cardFrag);
    }

    if (data.gameState === 'LOBBY' && gameScreen.classList.contains('active')) {
      switchScreen(waitingScreen);
    }
  });

  socket.on('countdownTick', (data) => {
    if (isSoloMode) return;
    victoryModal.classList.remove('active');
    switchScreen(gameScreen);
    countdownOverlay.classList.add('show');
    countdownNumber.textContent = data.countdown;
    window.soundFX.playCountdownTick();
  });

  socket.on('raceStarted', () => {
    if (isSoloMode) return;
    victoryModal.classList.remove('active');
    collectedPowerUpIds.clear();
    renderRunners.clear();
    clearMarkerNodes();
    cameraX = 0;
    worldTime = 0;
    switchScreen(gameScreen);
    countdownNumber.textContent = 'วิ่งงงง! 💨';
    window.soundFX.playRaceGo();
    setTimeout(() => {
      countdownOverlay.classList.remove('show');
    }, 900);
    showAnnouncement('🏁 ปล่อยตัวแล้ว! มาราธอน 10,000 เมตร เก็บไอเทมและปล่อยไนโตรให้มันส์!');
  });

  socket.on('gameState', (compact) => {
    if (isSoloMode || !compact) return;

    // Support both compact format (new) and legacy format
    const state = {
      gameState: compact.g || compact.gameState,
      countdown: compact.cd !== undefined ? compact.cd : compact.countdown,
      raceTimer: compact.t !== undefined ? compact.t : compact.raceTimer,
      postFinishTimer: compact.pf !== undefined ? compact.pf : compact.postFinishTimer,
      trackLength: compact.tl || compact.trackLength || trackLength,
      ceilingHeight: compact.ch || compact.ceilingHeight || ceilingHeight,
      activeChaos: compact.ac !== undefined ? compact.ac : compact.activeChaos,
      players: []
    };
    trackLength = state.trackLength;
    ceilingHeight = state.ceilingHeight;
    worldTime = state.raceTimer || 0;

    const rawPlayers = compact.p || compact.players || [];
    const presentIds = new Set();

    for (let i = 0; i < rawPlayers.length; i++) {
      const rp = rawPlayers[i];
      const id = rp.id;
      presentIds.add(id);
      const meta = rosterMap.get(id) || { id, name: rp.name || 'นักวิ่ง', org: rp.org || 'ทั่วไป', avatar: rp.avatar || {}, laneOffset: rp.laneOffset || 0 };

      const targetDist = rp.d !== undefined ? rp.d : (rp.distance || 0);
      const targetY = rp.y !== undefined ? rp.y : (rp.jumpY || 0);
      const speed = rp.v !== undefined ? rp.v : 7.8;
      const jumpCount = rp.jc !== undefined ? rp.jc : 0;
      const bt = rp.bt !== undefined ? rp.bt : (rp.boosted ? 1 : 0);

      let vis = renderRunners.get(id);
      if (!vis) {
        vis = {
          id,
          name: meta.name,
          org: meta.org,
          avatar: meta.avatar,
          laneOffset: meta.laneOffset || 0,
          distance: targetDist,
          targetDistance: targetDist,
          jumpY: targetY,
          targetJumpY: targetY,
          speed,
          jumpCount,
          isFlipping: false,
          flipAngle: 0,
          stumbled: false,
          boosted: false,
          rocketMode: false,
          shielded: false,
          magneted: false,
          drafting: false,
          nitro: 0,
          combo: 0,
          bonusScore: 0,
          finished: false,
          finishRank: 0
        };
        renderRunners.set(id, vis);
      } else {
        vis.name = meta.name;
        vis.org = meta.org;
        vis.avatar = meta.avatar;
        vis.laneOffset = meta.laneOffset || 0;
        // Snap if distance jumped dramatically (new race reset / teleport)
        if (Math.abs(targetDist - vis.distance) > 220) {
          vis.distance = targetDist;
        }
        vis.targetDistance = targetDist;
        vis.targetJumpY = targetY;
        vis.speed = speed;
        if (jumpCount === 2 && vis.jumpCount < 2) {
          vis.isFlipping = true;
          vis.flipAngle = 0;
        }
        vis.jumpCount = jumpCount;
      }

      vis.stumbled = !!(rp.st !== undefined ? rp.st : rp.stumbled);
      vis.boosted = bt > 0;
      vis.rocketMode = bt === 2;
      vis.shielded = !!(rp.sh !== undefined ? rp.sh : rp.shielded);
      vis.magneted = !!rp.mg;
      vis.drafting = !!rp.dr;
      vis.nitro = rp.ni !== undefined ? rp.ni : 0;
      vis.combo = rp.cb !== undefined ? rp.cb : 0;
      vis.bonusScore = rp.bs !== undefined ? rp.bs : (rp.bonusScore || 0);
      vis.finished = !!(rp.fn !== undefined ? rp.fn : rp.finished);
      vis.finishRank = rp.rk !== undefined ? rp.rk : (rp.finishRank || 0);

      state.players.push(vis);
      if (id === selfId) {
        selfPlayer = vis;
      }
    }

    for (const id of renderRunners.keys()) {
      if (!presentIds.has(id)) renderRunners.delete(id);
    }

    serverGameState = state;

    const now = performance.now();
    if (now - lastHudDomUpdateAt >= 200) {
      lastHudDomUpdateAt = now;
      updateHud(state);
    }
    if (now - lastMarkerDomUpdateAt >= 110) {
      lastMarkerDomUpdateAt = now;
      updateProgressMarkers(state);
    }
  });

  socket.on('playerJumped', (data) => {
    if (data.id === selfId) {
      window.soundFX.playJump();
    }
  });

  socket.on('playerDoubleJumped', (data) => {
    if (data.id === selfId) {
      window.soundFX.playDoubleJump();
    }
  });

  socket.on('nitroActivated', (data) => {
    if (data.playerId === selfId) {
      window.soundFX.playNitro();
      showAnnouncement('🔥 ปล่อยไนโตรเต็มสูบ! พุ่งทะยานไร้เทียมทาน +20 แต้ม!');
    }
    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      const runnerY = groundY - 24 - runner.jumpY + (runner.laneOffset || 0);
      spawnFloatingText(runner.distance, runnerY - 24, '🔥 NITRO OVERDRIVE!', '#FFF200');
      postCommentary(`🔥 ${data.name} (${data.org}) เปิดไนโตรพุ่งแซงสุดมันส์!`);
    }
  });

  socket.on('padTriggered', (data) => {
    if (data.playerId !== selfId) return;
    const runner = renderRunners.get(data.playerId);
    const groundY = Math.round(gameCanvas.height * 0.72);
    const ry = runner ? (groundY - 24 - runner.jumpY) : (groundY - 40);
    if (data.type === 'speedpad') {
      window.soundFX.playBoost();
      spawnFloatingText(data.x, ry - 18, '⏩ แถบเร่งสปีด x1.9!', '#00CEC9');
    } else if (data.type === 'trampoline') {
      window.soundFX.playSpring();
      spawnFloatingText(data.x, ry - 26, '🔼 เด้งดึ๋งทะยานฟ้า!', '#55EFC4');
    }
  });

  socket.on('comboBonus', (data) => {
    if (data.playerId !== selfId) return;
    window.soundFX.playCombo();
    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      spawnFloatingText(runner.distance, groundY - 56 - runner.jumpY, `🔥 คอมโบ x${data.combo}! +${data.bonus} แต้ม`, '#F1C40F');
    }
  });

  socket.on('obstacleSmashed', (data) => {
    if (data.playerId !== selfId) return;
    window.soundFX.playSmash();
    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      spawnFloatingText(data.x, groundY - 44 - runner.jumpY, `💥 พุ่งชนกระจุย! +${data.bonus}`, '#FF7675');
    }
  });

  socket.on('shieldBlocked', (data) => {
    if (data.playerId !== selfId) return;
    window.soundFX.playShieldBreak();
    showAnnouncement('🛡️ เกราะโดนัทช่วยรับแรงกระแทกไว้ได้!');
    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      spawnFloatingText(data.x, groundY - 44 - runner.jumpY, '🛡️ กันชนสำเร็จ!', '#A29BFE');
    }
  });

  socket.on('ceilingHit', (data) => {
    if (data.playerId === selfId) {
      window.soundFX.playBonk();
      showAnnouncement('💥 กระโดดชนเพดานออฟฟิศ! โดนตัด 5 คะแนน!');
    } else {
      postCommentary(`💥 ${data.name} (${data.org}) กระโดดชนเพดาน! -5 แต้ม`);
    }

    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      const ceilingY = groundY - 24 - ceilingHeight;
      spawnFloatingText(runner.distance, ceilingY + 14, '💥 -5 แต้ม! (ชนเพดาน)', '#FF4757');
    }
  });

  const OBS_HIT_NAMES = {
    box: 'สะดุดกองเอกสารด่วน! 📦',
    coffee: 'ลื่นคราบกาแฟหก! ☕',
    copier: 'ชนเครื่องถ่ายเอกสาร! 🖨️',
    chair: 'ชนเก้าอี้ออฟฟิศล้อเลื่อน! 🪑',
    drone: 'โดนโดรนส่งเอกสารเฉี่ยว! 🛸',
    cone: 'สะดุดกรวยเตือนพื้นเปียก! ⚠️',
    tire: 'สะดุดยางรถยนต์ทางด่วน! 🛞',
    barricade: 'ชนแผงกั้นจราจร! 🚧',
    oil: 'ลื่นคราบน้ำมันเครื่อง! 🛢️',
    durian: 'เหยียบทุเรียนหนามแหลม! 🍈',
    crab: 'โดนปูทะเลหัวหินหนีบเท้า! 🦀',
    coconut: 'สะดุดลูกมะพร้าวหล่น! 🥥',
    sandcastle: 'ชนปราสาททรายหัวหิน! 🏖️',
    surfboard: 'ชนกระดานโต้คลื่น! 🏄',
    seagull: 'โดนนกนางนวลโฉบหัว! 🦅'
  };

  socket.on('obstacleHit', (data) => {
    const obsName = OBS_HIT_NAMES[data.obsType] || 'สะดุดสิ่งกีดขวาง!';
    if (data.playerId === selfId) {
      window.soundFX.playTrip();
      showAnnouncement(`💥 คุณ${obsName}`);
      if (navigator.vibrate) {
        try { navigator.vibrate([60, 25, 60]); } catch (e) {}
      }
    }
    postCommentary(`💥 ${data.name} (${data.org}) ${obsName}`);

    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      const runnerY = groundY - 24 - runner.jumpY + (runner.laneOffset || 0);
      spawnFloatingText(runner.distance, runnerY - 18, '💥 ชะงัก!', '#FFA502');
    }
  });

  socket.on('itemCollected', (data) => {
    if (data.playerId === selfId) {
      if (data.itemId) collectedPowerUpIds.add(data.itemId);
      if (navigator.vibrate) {
        try { navigator.vibrate(28); } catch (e) {}
      }
      if (data.type === 'espresso') {
        window.soundFX.playBoost();
        showAnnouncement('⚡ ดื่มเอสเปรสโซ่เข้มข้น! สปีดติดเทอร์โบ!');
      } else if (data.type === 'energy') {
        window.soundFX.playBoost();
        showAnnouncement('🧋 ชาไทยซุปเปอร์เทอร์โบ! สปีดพุ่งทะยาน +30 แต้ม!');
      } else if (data.type === 'rocket') {
        window.soundFX.playRocket();
        showAnnouncement('🚀 ขี่จรวดไนโตร x2.45! ชนสิ่งกีดขวางกระจุย +40 แต้ม!');
        postCommentary(`🚀 ${data.name || 'คุณ'} คว้าจรวดไนโตรพุ่งฉีกฝูง!`);
      } else if (data.type === 'donut') {
        window.soundFX.playPickup();
        showAnnouncement('🍩 เกราะโดนัทเบรกประชุม! กันชนสิ่งกีดขวาง!');
      } else if (data.type === 'magnet') {
        window.soundFX.playPickup();
        showAnnouncement('🧲 แม่เหล็กดูดไอเทม! ดูดแต้มและบัฟรอบตัวอัตโนมัติ!');
      } else if (data.type === 'shrimp') {
        window.soundFX.playCombo();
        showAnnouncement('🦐 กุ้งเผาหัวหินทองคำ! +50 คะแนน!');
      } else {
        window.soundFX.playPickup();
        showAnnouncement('⭐ เก็บคลิปโบนัส! +25 คะแนน!');
      }
    } else if (data.type === 'rocket') {
      postCommentary(`🚀 ${data.name} คว้าจรวดไนโตร พุ่งนำลิ่ว!`);
    }

    const runner = renderRunners.get(data.playerId);
    if (runner) {
      const groundY = Math.round(gameCanvas.height * 0.72);
      const runnerY = groundY - 24 - runner.jumpY + (runner.laneOffset || 0);
      const labelMap = {
        espresso: ['⚡ สปีด x1.72!', '#00CEC9'],
        energy: ['🧋 ชาไทย x2.05 +30!', '#FF7F50'],
        rocket: ['🚀 จรวด x2.45 +40!', '#FF4757'],
        donut: ['🛡️ เกราะกันชน!', '#A29BFE'],
        magnet: ['🧲 แม่เหล็กดูดไอเทม!', '#FD79A8'],
        shrimp: ['🦐 กุ้งเผา +50 แต้ม!', '#F1C40F'],
        clip: ['⭐ +25 แต้ม!', '#FFEAA7']
      };
      const [txt, col] = labelMap[data.type] || ['⭐ +25!', '#F1C40F'];
      spawnFloatingText(runner.distance, runnerY - 18, txt, col);
    }
  });

  socket.on('playerEmoji', (data) => {
    playerEmojis.set(data.id, { emoji: data.emoji, offsetY: 0, alpha: 1.0 });
    window.soundFX.playPop();
    postCommentary(`${data.emoji} ${data.name} ส่งสติกเกอร์บลัฟเพื่อน!`);
  });

  socket.on('chaosEvent', (data) => {
    window.soundFX.playAlarm();
    showAnnouncement(`🚨 ${data.name}`);
    postCommentary(`🚨 ${data.name}`);
  });

  socket.on('chaosEnded', () => {
    postCommentary('✨ สภาพอากาศกลับมาปกติ มุ่งหน้าสู่หาดหัวหิน!');
  });

  socket.on('chaosObstacles', (newObs) => {
    if (Array.isArray(newObs)) {
      trackData.obstacles.push(...newObs);
    }
  });

  socket.on('chaosPowerUps', (newItems) => {
    if (Array.isArray(newItems)) {
      trackData.powerUps.push(...newItems);
    }
  });

  socket.on('playerCheer', (data) => {
    if (data.type === 'horn') window.soundFX.playAirHorn();
    else window.soundFX.playCheer();
    spawnCelebrationConfetti(data.type === 'firework' ? 75 : 35);
    postCommentary(`🎉 ${data.name} ส่งเสียงเชียร์ดังลั่นสนาม!`);
  });

  socket.on('firstPlaceFinished', (data) => {
    if (isSoloMode) return;
    window.soundFX.playCheer();
    const secs = data.secondsLeft || 25;
    showAnnouncement(`🏆 ${data.name} (${data.org}) เข้าเส้นชัยคนแรก! อีก ${secs} วินาทีปิดรอบ!`);
  });

  socket.on('raceFinished', (data) => {
    if (isSoloMode) return;
    window.soundFX.playVictory();
    spawnCelebrationConfetti(120);
    showVictoryScreen(data);
  });

  socket.on('announcement', (data) => {
    showAnnouncement(data.text);
  });

  function showAnnouncement(text) {
    announcementBanner.textContent = text;
    announcementBanner.classList.add('show');
    clearTimeout(announcementBanner._timer);
    announcementBanner._timer = setTimeout(() => {
      announcementBanner.classList.remove('show');
    }, 2200);
  }

  // ==========================================
  // OPTIMIZED HUD, NITRO UI & PROGRESS MARKERS
  // ==========================================
  function clearMarkerNodes() {
    markerNodes.clear();
    if (runnerMarkersBar) runnerMarkersBar.innerHTML = '';
  }

  function updateNitroAndBuffsUI(player) {
    if (!nitroControlBox || !btnNitroBoost) return;
    const canShow = !!(player && !player.finished && (isSoloMode || (serverGameState && serverGameState.gameState === 'RACING')));
    nitroControlBox.style.display = canShow ? 'block' : 'none';
    if (!canShow) return;

    const pct = Math.max(0, Math.min(100, Math.round(player.nitro || 0)));
    const ready = pct >= 100;
    const uiKey = `${pct}|${ready}`;
    if (uiKey !== lastNitroUiKey) {
      lastNitroUiKey = uiKey;
      if (nitroBarFill) nitroBarFill.style.width = `${pct}%`;
      if (nitroBtnLabel) nitroBtnLabel.textContent = ready ? 'กดปล่อย!' : `ไนโตร ${pct}%`;
      btnNitroBoost.disabled = !ready;
      btnNitroBoost.classList.toggle('ready', ready);
    }

    if (activeBuffsBar) {
      const pills = [];
      if (player.combo >= 2) pills.push(`<span class="buff-pill combo">🔥 คอมโบ x${player.combo}</span>`);
      if (player.rocketMode || (player.rocketTimer && player.rocketTimer > 0)) pills.push('<span class="buff-pill rocket">🚀 จรวดไร้เทียมทาน</span>');
      else if (player.boosted || (player.boostTimer && player.boostTimer > 0)) pills.push('<span class="buff-pill boost">⚡ เทอร์โบ</span>');
      if (player.shielded || (player.shieldTimer && player.shieldTimer > 0)) pills.push('<span class="buff-pill shield">🛡️ เกราะกันชน</span>');
      if (player.magneted || (player.magnetTimer && player.magnetTimer > 0)) pills.push('<span class="buff-pill magnet">🧲 แม่เหล็ก</span>');
      if (player.drafting) pills.push('<span class="buff-pill draft">💨 ลมดูดไล่กวด</span>');

      const buffKey = pills.join('');
      if (buffKey !== lastBuffsUiKey) {
        lastBuffsUiKey = buffKey;
        activeBuffsBar.innerHTML = buffKey;
      }
    }
  }

  function updateHud(state) {
    const statusTag = document.getElementById('hud-status-tag');
    const instruction = document.getElementById('hud-instruction');

    if (state.gameState === 'LOBBY') {
      statusTag.textContent = 'ห้องรอจุดสตาร์ท';
      instruction.textContent = 'รอแอดมินกดเริ่มการแข่งขัน!';
    } else if (state.gameState === 'COUNTDOWN') {
      statusTag.textContent = 'เตรียมตัว!';
      instruction.textContent = '3... 2... 1... เตรียมกระโดด!';
    } else if (state.gameState === 'RACING') {
      const distPct = selfPlayer ? Math.min(100, Math.round((selfPlayer.distance / state.trackLength) * 100)) : null;
      if (state.postFinishTimer > 0) {
        statusTag.textContent = `⏳ ปิดรอบใน ${state.postFinishTimer} วิ | 👥 ${state.players.length} คน`;
      } else {
        statusTag.textContent = `⏱️ ${state.raceTimer}s • 👥 ${state.players.length} คน${distPct !== null ? ` • 📏 ${distPct}%` : ''}`;
      }
      instruction.textContent = 'Space/แตะจอ = กระโดดหลบ (โดรน/นก ก้มวิ่งลอดได้!) • Shift/🔥 = ไนโตร!';
    } else {
      statusTag.textContent = 'เข้าเส้นชัยเรียบร้อย!';
    }

    updateLeaderboardWidget(false);
  }

  function updateProgressMarkers(state) {
    if (!state || !state.players || !runnerMarkersBar) return;
    const activeIds = new Set();

    // Limit max markers to 60 on ultra-crowded rooms (always include self + top leaders)
    let list = state.players;
    if (list.length > 60) {
      const sorted = [...list].sort((a, b) => b.distance - a.distance);
      list = sorted.slice(0, 59);
      if (selfPlayer && !list.includes(selfPlayer)) list.push(selfPlayer);
    }

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      activeIds.add(p.id);
      const pct = Math.min(100, Math.max(0, (p.distance / state.trackLength) * 100));
      let marker = markerNodes.get(p.id);
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'runner-marker';
        marker.style.backgroundColor = AvatarRenderer.getOrgColor(p.org);
        marker.textContent = (p.name || 'P')[0];
        marker.title = `${p.name} (${p.org})`;
        if (p.id === selfId) {
          marker.style.border = '2px solid #F1C40F';
          marker.style.zIndex = '5';
          marker.style.transform = 'translate(-50%, -50%) scale(1.25)';
        }
        markerNodes.set(p.id, marker);
        runnerMarkersBar.appendChild(marker);
      }
      marker.style.left = `${pct.toFixed(2)}%`;
    }

    for (const [id, node] of markerNodes.entries()) {
      if (!activeIds.has(id)) {
        node.remove();
        markerNodes.delete(id);
      }
    }
  }

  function updateLeaderboardWidget(force = false) {
    if (!serverGameState || !serverGameState.players) return;
    const container = document.getElementById('leaderboard-items');
    if (!container) return;

    const frag = document.createDocumentFragment();
    if (boardMode === 'org') {
      const orgMap = {};
      serverGameState.players.forEach(p => {
        const org = p.org || 'ทั่วไป';
        if (!orgMap[org]) orgMap[org] = { org, count: 0, maxDist: 0 };
        orgMap[org].count += 1;
        orgMap[org].maxDist = Math.max(orgMap[org].maxDist, p.distance);
      });

      const sortedOrgs = Object.values(orgMap).sort((a, b) => b.maxDist - a.maxDist).slice(0, 8);
      sortedOrgs.forEach((o, idx) => {
        const item = document.createElement('div');
        item.className = `board-item ${idx === 0 ? 'top1' : ''}`;
        const orgColor = AvatarRenderer.getOrgColor(o.org);
        item.innerHTML = `
          <div class="player-info">
            <span style="font-weight:800; color:${idx === 0 ? 'var(--gold)' : 'var(--text-muted)'};">#${idx + 1}</span>
            <span class="player-org-tag" style="background:${orgColor}">${o.org}</span>
          </div>
          <span style="font-weight:700; color:#FFF;">${Math.round(o.maxDist).toLocaleString()}m</span>
        `;
        frag.appendChild(item);
      });
    } else {
      const sortedPlayers = [...serverGameState.players].sort((a, b) => b.distance - a.distance);
      const topList = sortedPlayers.slice(0, 8);
      if (selfId) {
        const myIdx = sortedPlayers.findIndex(p => p.id === selfId);
        if (myIdx >= 8) topList.push(sortedPlayers[myIdx]);
      }

      topList.forEach((p) => {
        const rank = sortedPlayers.indexOf(p) + 1;
        const item = document.createElement('div');
        item.className = `board-item ${rank === 1 ? 'top1' : ''}`;
        if (p.id === selfId) {
          item.style.border = '1px solid rgba(241,196,15,0.65)';
        }
        const orgColor = AvatarRenderer.getOrgColor(p.org);
        item.innerHTML = `
          <div class="player-info">
            <span style="font-weight:800; color:${rank === 1 ? 'var(--gold)' : 'var(--text-muted)'};">#${rank}</span>
            <span style="font-weight:600;">${p.name}</span>
            <span class="player-org-tag" style="background:${orgColor}">${p.org}</span>
          </div>
          <span style="font-weight:700; color:#FFF;">${Math.round(p.distance).toLocaleString()}m</span>
        `;
        frag.appendChild(item);
      });
    }

    container.innerHTML = '';
    container.appendChild(frag);
  }

  // ==========================================
  // VICTORY SCREEN
  // ==========================================
  function showVictoryScreen(data) {
    victoryModal.classList.add('active');
    const topOrg = data.orgLeaderboard[0] || { org: 'ทุกคน', totalScore: 0 };
    document.getElementById('champion-org-text').textContent = `👑 หน่วยงานแชมป์เปี้ยน: ${topOrg.org} (${topOrg.totalScore} คะแนน)`;

    const podiumSlots = document.getElementById('podium-slots');
    podiumSlots.innerHTML = '';

    const topPlayers = data.leaderboard.slice(0, 3);
    topPlayers.forEach((player, idx) => {
      const slot = document.createElement('div');
      slot.className = `podium-slot rank-${idx + 1}`;

      const avatarCanvas = document.createElement('canvas');
      avatarCanvas.className = 'podium-avatar-canvas';
      avatarCanvas.width = 70;
      avatarCanvas.height = 70;
      const actx = avatarCanvas.getContext('2d');
      AvatarRenderer.draw(actx, 35, 38, 22, player.avatar, 0, false, false);

      slot.innerHTML = `
        <div class="podium-name">${player.name}</div>
        <div class="podium-org">${player.org}</div>
      `;
      slot.insertBefore(avatarCanvas, slot.firstChild);

      const bar = document.createElement('div');
      bar.className = 'podium-bar';
      bar.textContent = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : '🥉');
      slot.appendChild(bar);

      podiumSlots.appendChild(slot);
    });

    const orgRankContainer = document.getElementById('final-org-rankings');
    orgRankContainer.innerHTML = '';
    data.orgLeaderboard.forEach((o, idx) => {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.fontSize = '0.9rem';
      row.style.padding = '4px 8px';
      row.style.borderRadius = '6px';
      row.style.backgroundColor = idx === 0 ? 'rgba(241, 196, 15, 0.2)' : 'rgba(255,255,255,0.05)';
      row.innerHTML = `
        <span><strong>#${idx + 1}</strong> <span style="color:${AvatarRenderer.getOrgColor(o.org)}; font-weight:bold;">${o.org}</span> (${o.members} คน)</span>
        <span style="font-weight:bold; color:var(--gold);">${o.totalScore} คะแนน</span>
      `;
      orgRankContainer.appendChild(row);
    });

    updateAdminUi();
  }

  function spawnCelebrationConfetti(count = 70) {
    const colors = ['#E74C3C', '#2ECC71', '#3498DB', '#F1C40F', '#9B59B6', '#E67E22', '#1ABC9C'];
    const cap = Math.max(0, 180 - confetti.length);
    const actual = Math.min(count, cap);
    for (let i = 0; i < actual; i++) {
      confetti.push({
        x: Math.random() * window.innerWidth,
        y: -20 - Math.random() * 100,
        vx: (Math.random() - 0.5) * 4,
        vy: 2 + Math.random() * 5,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.15,
        w: 8 + Math.random() * 6,
        h: 12 + Math.random() * 8,
        color: colors[Math.floor(Math.random() * colors.length)]
      });
    }
  }

  function spawnFloatingText(worldX, worldY, text, color = '#FF7675') {
    if (particles.length > 40) particles.shift();
    particles.push({
      x: worldX,
      y: worldY,
      text,
      color,
      vy: -1.35,
      alpha: 1.0
    });
  }

  function spawnTrailDot(worldX, worldY, color, size = 6) {
    if (trailParticles.length > 75) trailParticles.shift();
    trailParticles.push({
      x: worldX,
      y: worldY + (Math.random() - 0.5) * 14,
      vx: -2.2 - Math.random() * 2,
      vy: (Math.random() - 0.5) * 1.2,
      size,
      color,
      alpha: 0.9
    });
  }

  // ==========================================
  // MAIN GAME LOOP (DELTA-TIME 60-144 FPS + INTERPOLATION)
  // ==========================================
  function resizeCanvas() {
    gameCanvas.width = window.innerWidth;
    gameCanvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resizeCanvas);

  let lastFrameTime = performance.now();
  let lastSoloDomAt = 0;

  function getObstacleWorldX(obs, tSec) {
    if (!obs.moveAmp) return obs.baseX !== undefined ? obs.baseX : obs.x;
    return (obs.baseX !== undefined ? obs.baseX : obs.x) + Math.sin(tSec * obs.moveSpeed + (obs.phase || 0)) * obs.moveAmp;
  }

  function updateSoloPhysics(dt, groundY) {
    if (soloState.gameState !== 'RACING') return;

    soloTimer += dt / 60;
    worldTime = soloTimer;
    soloState.raceTimer = soloTimer;

    if (soloActiveChaos) {
      soloActiveChaos.timer -= dt;
      if (soloActiveChaos.timer <= 0) {
        soloActiveChaos = null;
      }
    }

    if (soloPlayer.magnetTimer > 0) soloPlayer.magnetTimer = Math.max(0, soloPlayer.magnetTimer - dt);
    if (soloPlayer.rocketTimer > 0) soloPlayer.rocketTimer = Math.max(0, soloPlayer.rocketTimer - dt);
    if (soloPlayer.shieldTimer > 0) soloPlayer.shieldTimer = Math.max(0, soloPlayer.shieldTimer - dt);
    if (soloPlayer.ceilingHitCooldown > 0) soloPlayer.ceilingHitCooldown = Math.max(0, soloPlayer.ceilingHitCooldown - dt);

    if (soloPlayer.stumbleTimer <= 0 && soloPlayer.rocketTimer <= 0) {
      soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 0.13 * dt);
    }

    // 1. Speed
    let curSpeed = soloPlayer.baseSpeed * (1 + Math.min(soloPlayer.combo * 0.015, 0.12));
    if (soloActiveChaos && soloActiveChaos.type === 'sandstorm' && soloPlayer.shieldTimer <= 0 && soloPlayer.rocketTimer <= 0) {
      curSpeed *= 0.65;
    }
    if (soloPlayer.boostTimer > 0) {
      curSpeed *= (soloPlayer.boostMult || 1.85);
      soloPlayer.boostTimer = Math.max(0, soloPlayer.boostTimer - dt);
      if (soloPlayer.boostTimer <= 0) soloPlayer.boostMult = 1.75;
    } else if (soloPlayer.stumbleTimer > 0) {
      curSpeed *= 0.48;
      soloPlayer.stumbleTimer = Math.max(0, soloPlayer.stumbleTimer - dt);
    }

    soloPlayer.speed = curSpeed;
    soloPlayer.distance += curSpeed * dt;
    soloPlayer.boosted = soloPlayer.boostTimer > 0;
    soloPlayer.rocketMode = soloPlayer.rocketTimer > 0;
    soloPlayer.shielded = soloPlayer.shieldTimer > 0;
    soloPlayer.magneted = soloPlayer.magnetTimer > 0;
    soloPlayer.stumbled = soloPlayer.stumbleTimer > 0;

    // 2. Jump & Ceiling
    if (soloPlayer.jumpY > 0 || soloPlayer.jumpVy !== 0) {
      soloPlayer.jumpY += soloPlayer.jumpVy * dt;
      soloPlayer.jumpVy -= 0.65 * dt;

      const soloCeilH = soloState.ceilingHeight || 475;
      if (soloPlayer.jumpY >= soloCeilH) {
        soloPlayer.jumpY = soloCeilH;
        soloPlayer.jumpVy = -4.2;
        if (soloPlayer.ceilingHitCooldown <= 0) {
          soloPlayer.ceilingHitCooldown = 50;
          soloPlayer.bonusScore = (soloPlayer.bonusScore || 0) - 5;
          window.soundFX.playBonk();
          showAnnouncement('💥 กระโดดชนเพดานออฟฟิศ! โดนตัด 5 คะแนน!');
          const ceilY = groundY - 24 - soloCeilH;
          spawnFloatingText(soloPlayer.distance, ceilY + 14, '💥 -5 แต้ม! (ชนเพดาน)', '#FF4757');
        }
      }

      if (soloPlayer.jumpY <= 0) {
        soloPlayer.jumpY = 0;
        soloPlayer.jumpVy = 0;
        soloPlayer.isJumping = false;
        soloPlayer.jumpCount = 0;
        soloPlayer.isFlipping = false;
        soloPlayer.flipAngle = 0;
      }
    }

    const runnerY = groundY - 24 - soloPlayer.jumpY;

    // 3. Track Pads (Speed Pads & Trampolines)
    for (let i = 0; i < trackData.trackPads.length; i++) {
      const pad = trackData.trackPads[i];
      if (!pad.used) {
        const dx = soloPlayer.distance - pad.x;
        if (dx >= -14 && dx <= pad.width + 6 && soloPlayer.jumpY < 20) {
          pad.used = true;
          if (pad.type === 'speedpad') {
            soloPlayer.boostTimer = Math.max(soloPlayer.boostTimer, 90);
            soloPlayer.boostMult = Math.max(soloPlayer.boostMult, 1.9);
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 14);
            window.soundFX.playBoost();
            spawnFloatingText(pad.x, runnerY - 20, '⏩ แถบเร่งสปีด x1.9!', '#00CEC9');
          } else if (pad.type === 'trampoline') {
            soloPlayer.isJumping = true;
            soloPlayer.jumpCount = 1;
            soloPlayer.jumpVy = 18.8;
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 12);
            window.soundFX.playSpring();
            spawnFloatingText(pad.x, runnerY - 28, '🔼 เด้งดึ๋งทะยานฟ้า!', '#55EFC4');
          }
        }
      }
    }

    // 4. Obstacle Collision & Combo
    for (let i = 0; i < trackData.obstacles.length; i++) {
      const obs = trackData.obstacles[i];
      const obsX = getObstacleWorldX(obs, worldTime);
      const dx = soloPlayer.distance - obsX;

      if (dx > obs.width + 18 && !obs.cleared && !obs.hit) {
        obs.cleared = true;
        if (soloPlayer.stumbleTimer <= 0) {
          soloPlayer.combo++;
          soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 6);
          if (soloPlayer.combo % 3 === 0) {
            const comboBonus = Math.min(25, soloPlayer.combo * 3);
            soloPlayer.bonusScore += comboBonus;
            window.soundFX.playCombo();
            spawnFloatingText(soloPlayer.distance, runnerY - 36, `🔥 คอมโบ x${soloPlayer.combo}! +${comboBonus}`, '#F1C40F');
          }
        }
      }

      if (!obs.hit && dx >= -12 && dx <= obs.width + 4) {
        const playerBottom = soloPlayer.jumpY;
        const playerTop = soloPlayer.jumpY + 42;
        const obsBottom = obs.y || 0;
        const obsTop = obsBottom + obs.height;
        const hitVertical = obsBottom > 0
          ? (playerTop > obsBottom + 6 && playerBottom < obsTop - 4)
          : (playerBottom < obsTop - 4);

        if (hitVertical) {
          obs.hit = true;
          if (soloPlayer.rocketTimer > 0) {
            soloPlayer.bonusScore += 15;
            soloPlayer.combo++;
            window.soundFX.playSmash();
            spawnFloatingText(obsX, runnerY - 22, '💥 พุ่งชนกระจุย! +15', '#FF7675');
          } else if (soloPlayer.shieldTimer > 0) {
            soloPlayer.shieldTimer = 0;
            window.soundFX.playShieldBreak();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '🛡️ เกราะกันชนสำเร็จ!', '#A29BFE');
            showAnnouncement('🛡️ เกราะโดนัทช่วยป้องกันสิ่งกีดขวางไว้ได้!');
          } else {
            soloPlayer.stumbleTimer = 50;
            soloPlayer.combo = 0;
            window.soundFX.playTrip();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '💥 สะดุด!', '#FFA502');
            showAnnouncement(`💥 ${OBS_HIT_NAMES[obs.type] || 'สะดุดสิ่งกีดขวาง!'}`);
          }
        }
      }
    }

    // 5. Power-up Check (with Magnet!)
    const pullX = soloPlayer.magnetTimer > 0 ? 155 : 32;
    const pullY = soloPlayer.magnetTimer > 0 ? 155 : 42;
    for (let i = 0; i < trackData.powerUps.length; i++) {
      const item = trackData.powerUps[i];
      if (!item.collected) {
        const dx = Math.abs(soloPlayer.distance - item.x);
        const itemCenterY = groundY + item.y;
        if (dx < pullX && Math.abs(itemCenterY - runnerY) < pullY) {
          item.collected = true;
          if (item.type === 'espresso') {
            soloPlayer.boostTimer = Math.max(soloPlayer.boostTimer, 130);
            soloPlayer.boostMult = Math.max(soloPlayer.boostMult, 1.72);
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 18);
            window.soundFX.playBoost();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '⚡ สปีด x1.72!', '#00CEC9');
            showAnnouncement('⚡ ดื่มเอสเปรสโซ่เข้มข้น! สปีดติดเทอร์โบ!');
          } else if (item.type === 'energy') {
            soloPlayer.boostTimer = Math.max(soloPlayer.boostTimer, 175);
            soloPlayer.boostMult = Math.max(soloPlayer.boostMult, 2.05);
            soloPlayer.bonusScore += 30;
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 28);
            window.soundFX.playBoost();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '🧋 ชาไทย x2.05 +30!', '#FF7F50');
            showAnnouncement('🧋 ชาไทยพ่นไฟ! สปีดพุ่งทะยาน +30 คะแนน!');
          } else if (item.type === 'rocket') {
            soloPlayer.boostTimer = Math.max(soloPlayer.boostTimer, 195);
            soloPlayer.boostMult = Math.max(soloPlayer.boostMult, 2.45);
            soloPlayer.rocketTimer = Math.max(soloPlayer.rocketTimer, 195);
            soloPlayer.stumbleTimer = 0;
            soloPlayer.bonusScore += 40;
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 35);
            window.soundFX.playRocket();
            spawnFloatingText(soloPlayer.distance, runnerY - 22, '🚀 จรวด x2.45 +40!', '#FF4757');
            showAnnouncement('🚀 ขี่จรวดไนโตร x2.45! ชนสิ่งกีดขวางกระจุย!');
          } else if (item.type === 'donut') {
            soloPlayer.shieldTimer = Math.max(soloPlayer.shieldTimer, 360);
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 14);
            window.soundFX.playPickup();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '🛡️ เกราะกันชน!', '#A29BFE');
            showAnnouncement('🍩 กินโดนัทเบรกประชุม! ได้เกราะป้องกัน!');
          } else if (item.type === 'magnet') {
            soloPlayer.magnetTimer = Math.max(soloPlayer.magnetTimer, 360);
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 14);
            window.soundFX.playPickup();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '🧲 แม่เหล็กดูดไอเทม!', '#FD79A8');
            showAnnouncement('🧲 แม่เหล็กดูดไอเทมทำงาน 6 วินาที!');
          } else if (item.type === 'shrimp') {
            soloPlayer.bonusScore += 50;
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 24);
            window.soundFX.playCombo();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '🦐 กุ้งเผา +50 แต้ม!', '#F1C40F');
            showAnnouncement('🦐 เก็บกุ้งเผาหัวหินทองคำ! +50 คะแนน!');
          } else {
            soloPlayer.bonusScore += 25;
            soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 14);
            window.soundFX.playPickup();
            spawnFloatingText(soloPlayer.distance, runnerY - 18, '⭐ +25 แต้ม!', '#FFEAA7');
          }
        }
      }
    }

    soloPlayer.totalScore = Math.max(0, Math.floor(soloPlayer.distance / 15) + (soloPlayer.bonusScore || 0));

    // Throttled HUD DOM updates (8Hz) to keep 60-144 FPS silky smooth
    const now = performance.now();
    if (now - lastSoloDomAt >= 120) {
      lastSoloDomAt = now;
      const distEl = document.getElementById('solo-hud-dist');
      const scoreEl = document.getElementById('solo-hud-score');
      const timeEl = document.getElementById('solo-hud-time');
      if (distEl) distEl.textContent = `${Math.min(trackLength, Math.round(soloPlayer.distance)).toLocaleString()}m`;
      if (scoreEl) scoreEl.textContent = `${soloPlayer.totalScore} แต้ม`;
      if (timeEl) timeEl.textContent = `${soloTimer.toFixed(1)}s`;
      updateProgressMarkers(soloState);
    }

    if (soloPlayer.distance >= trackLength && !soloPlayer.finished) {
      soloPlayer.distance = trackLength;
      soloPlayer.finished = true;
      soloPlayer.finishTime = soloTimer;
      soloState.gameState = 'FINISHED';
      updateProgressMarkers(soloState);
      onSoloFinished(soloPlayer);
    }
  }

  function gameLoop(now) {
    requestAnimationFrame(gameLoop);

    const rawDt = (now - lastFrameTime) / 16.6667;
    lastFrameTime = now;
    const dt = Math.max(0.15, Math.min(2.5, rawDt));

    // Skip expensive canvas rendering if not on the game screen
    if (!gameScreen || !gameScreen.classList.contains('active')) {
      return;
    }

    runCycle += 0.25 * dt;
    const groundY = Math.round(gameCanvas.height * 0.72);

    if (isSoloMode && soloPlayer && soloState) {
      serverGameState = soloState;
      selfPlayer = soloPlayer;
      updateSoloPhysics(dt, groundY);
      updateNitroAndBuffsUI(soloPlayer);
    } else if (serverGameState && serverGameState.gameState === 'RACING') {
      // Smooth 60-144 FPS client-side extrapolation & spring interpolation between 20Hz server ticks
      worldTime += dt / 60;
      const distLerp = 1 - Math.pow(1 - 0.24, dt);
      const yLerp = 1 - Math.pow(1 - 0.35, dt);

      for (const r of renderRunners.values()) {
        if (!r.finished) {
          r.distance += (r.speed || 7.8) * dt;
          const err = r.targetDistance - r.distance;
          if (Math.abs(err) > 160) {
            r.distance = r.targetDistance;
          } else {
            r.distance += err * distLerp;
          }
        } else {
          r.distance += (r.targetDistance - r.distance) * distLerp;
        }
        r.jumpY += (r.targetJumpY - r.jumpY) * yLerp;
      }
      updateNitroAndBuffsUI(selfPlayer);
    } else {
      updateNitroAndBuffsUI(null);
    }

    // Smooth camera tracking
    let targetX = 0;
    let followedRunner = null;
    const shouldFollowLeader = (camMode === 'leader') || (isAdmin && !adminIsPlaying) || (!selfPlayer);
    if (shouldFollowLeader && serverGameState && serverGameState.players && serverGameState.players.length > 0) {
      let best = null;
      let fallback = null;
      for (let i = 0; i < serverGameState.players.length; i++) {
        const p = serverGameState.players[i];
        if (!fallback || p.distance > fallback.distance) fallback = p;
        if (!p.finished && (!best || p.distance > best.distance)) best = p;
      }
      followedRunner = best || fallback;
      targetX = followedRunner ? followedRunner.distance - 240 : 0;
    } else if (selfPlayer) {
      followedRunner = selfPlayer;
      targetX = selfPlayer.distance - Math.min(240, gameCanvas.width * 0.26);
    }

    const camEase = 1 - Math.pow(1 - 0.14, dt);
    cameraX += (targetX - cameraX) * camEase;

    // Toggle Finished Cheer Bar
    const finishedCheerBar = document.getElementById('finished-cheer-bar');
    if (finishedCheerBar) {
      const isDone = (selfPlayer && selfPlayer.finished) || (isSoloMode && soloPlayer && soloPlayer.finished);
      finishedCheerBar.style.display = isDone ? 'flex' : 'none';
    }

    // 1. Draw Background (4 Scenic Zones across 10,000m!)
    drawOfficeBackground(gameCtx, cameraX, groundY);

    // 2. Draw Track Pads (Speed Pads & Trampolines)
    if (trackData.trackPads) {
      for (let i = 0; i < trackData.trackPads.length; i++) {
        drawTrackPad(gameCtx, trackData.trackPads[i], cameraX, groundY);
      }
    }

    // 3. Draw Obstacles (with moving & aerial support)
    if (trackData.obstacles) {
      for (let i = 0; i < trackData.obstacles.length; i++) {
        drawObstacle(gameCtx, trackData.obstacles[i], cameraX, groundY);
      }
    }

    // 4. Draw PowerUps (skip collected ones!)
    if (trackData.powerUps) {
      for (let i = 0; i < trackData.powerUps.length; i++) {
        const item = trackData.powerUps[i];
        if (item.collected || collectedPowerUpIds.has(item.id)) continue;
        drawPowerUp(gameCtx, item, cameraX, groundY);
      }
    }

    // 5. Draw Finish Line
    drawFinishLine(gameCtx, trackLength, cameraX, groundY);

    // 6. Draw Trail Particles behind boosting/rocketing runners
    updateAndDrawTrails(gameCtx, cameraX, dt);

    // 7. Draw Visible Runners (viewport-culled for 50-200 concurrent players!)
    if (serverGameState && serverGameState.players) {
      const W = gameCanvas.width;
      const visible = [];
      for (let i = 0; i < serverGameState.players.length; i++) {
        const p = serverGameState.players[i];
        const sx = p.distance - cameraX;
        if (sx >= -120 && sx <= W + 120) {
          visible.push(p);
        }
      }
      visible.sort((a, b) => (a.laneOffset || 0) - (b.laneOffset || 0));

      // Keep floating name tags clean & readable when 15+ people bunch together
      const crowded = visible.length > 14;
      let lastTagX = -999;

      for (let i = 0; i < visible.length; i++) {
        const p = visible[i];
        const isSelf = p.id === selfId;
        const sx = p.distance - cameraX;
        let showTag = true;
        if (crowded && !isSelf && p !== followedRunner) {
          if (Math.abs(sx - lastTagX) < 75) {
            showTag = false;
          } else {
            lastTagX = sx;
          }
        }
        drawRunner(gameCtx, p, cameraX, groundY, isSelf, showTag, dt);
      }
    }

    // 8. High-Speed Anime Wind Lines when followed runner is boosting/rocketing
    if (followedRunner && (followedRunner.rocketMode || followedRunner.boosted)) {
      drawSpeedLines(gameCtx, followedRunner.rocketMode);
    }

    // 9. Weather / Sandstorm Effect
    if ((serverGameState && serverGameState.activeChaos && serverGameState.activeChaos.type === 'sandstorm') ||
        (isSoloMode && soloActiveChaos && soloActiveChaos.type === 'sandstorm')) {
      drawSandstormWeather(gameCtx, dt);
    }

    updateAndDrawParticles(gameCtx, cameraX, dt);
    updateAndDrawConfetti(gameCtx, dt);
  }

  // ==========================================
  // 4-ZONE BACKGROUND RENDERER (10,000m)
  // ==========================================
  function drawOfficeBackground(ctx, camX, groundY) {
    const W = gameCanvas.width;
    const H = gameCanvas.height;
    const totalLen = trackLength || DEFAULT_TRACK_LENGTH;
    const zone = camX >= totalLen * 0.80 ? 'beach'
      : (camX >= totalLen * 0.56 ? 'market'
        : (camX >= totalLen * 0.28 ? 'highway' : 'office'));

    // Sky gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, groundY);
    if (zone === 'beach') {
      skyGrad.addColorStop(0, '#FFA07A');
      skyGrad.addColorStop(0.5, '#FF6B81');
      skyGrad.addColorStop(1, '#70A1FF');
    } else if (zone === 'market') {
      skyGrad.addColorStop(0, '#1B1464');
      skyGrad.addColorStop(0.55, '#6F1E51');
      skyGrad.addColorStop(1, '#F79F1F');
    } else if (zone === 'highway') {
      skyGrad.addColorStop(0, '#2C3E50');
      skyGrad.addColorStop(0.6, '#8E44AD');
      skyGrad.addColorStop(1, '#E67E22');
    } else {
      skyGrad.addColorStop(0, '#1E2235');
      skyGrad.addColorStop(1, '#2B304C');
    }
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, W, groundY);

    if (zone === 'beach') {
      const sunX = W * 0.78;
      const sunGrad = ctx.createRadialGradient(sunX, 100, 10, sunX, 100, 75);
      sunGrad.addColorStop(0, '#FFF200');
      sunGrad.addColorStop(0.5, '#FF7F50');
      sunGrad.addColorStop(1, 'rgba(255, 127, 80, 0)');
      ctx.fillStyle = sunGrad;
      ctx.beginPath();
      ctx.arc(sunX, 100, 75, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0984E3';
      ctx.fillRect(0, groundY - 45, W, 45);
      ctx.fillStyle = 'rgba(0, 206, 201, 0.55)';
      const waveOffset = (camX * 0.2) % 48;
      for (let wx = -48; wx < W + 48; wx += 48) {
        ctx.beginPath();
        ctx.arc(wx - waveOffset, groundY - 40, 22, 0, Math.PI);
        ctx.fill();
      }

      const palmShift = camX * 0.35;
      for (let i = -1; i < W / 260 + 2; i++) {
        const px = (i * 260) - (palmShift % 260);
        ctx.fillStyle = '#E74C3C';
        ctx.beginPath();
        ctx.arc(px + 70, groundY - 45, 26, Math.PI, 0);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(px + 70, groundY - 45, 12, Math.PI, 0);
        ctx.fill();
        ctx.strokeStyle = '#D63031';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(px + 70, groundY - 45);
        ctx.lineTo(px + 70, groundY);
        ctx.stroke();

        ctx.strokeStyle = '#795548';
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(px + 200, groundY);
        ctx.quadraticCurveTo(px + 215, groundY - 80, px + 210, groundY - 140);
        ctx.stroke();
        ctx.fillStyle = '#2ED573';
        for (let a = -1.2; a <= 1.2; a += 0.6) {
          ctx.beginPath();
          ctx.ellipse(px + 210 + Math.cos(a) * 35, groundY - 140 + Math.sin(a) * 20, 34, 9, a, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (zone === 'market') {
      // 🌴 โซน 3: ตลาดโต้รุ่งหัวหิน — ไฟประดับเฟสติวัล & ซุ้มอาหาร
      const stallShift = camX * 0.35;
      const lanternColors = ['#FF4757', '#F1C40F', '#00CEC9', '#FD79A8', '#2ED573'];
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, groundY - 145);
      ctx.lineTo(W, groundY - 145);
      ctx.stroke();

      for (let i = -1; i < W / 180 + 2; i++) {
        const mx = (i * 180) - (stallShift % 180);
        // Market awning stall
        ctx.fillStyle = 'rgba(26, 28, 44, 0.72)';
        ctx.fillRect(mx + 20, groundY - 95, 120, 95);
        ctx.fillStyle = (i % 2 === 0) ? '#E74C3C' : '#F39C12';
        ctx.fillRect(mx + 14, groundY - 110, 132, 18);
        ctx.fillStyle = 'rgba(255, 234, 167, 0.25)';
        ctx.fillRect(mx + 32, groundY - 75, 96, 36);

        // Glowing festival lanterns
        for (let l = 0; l < 3; l++) {
          ctx.fillStyle = lanternColors[(Math.abs(i) * 3 + l) % lanternColors.length];
          ctx.beginPath();
          ctx.arc(mx + 30 + l * 55, groundY - 138 + Math.sin(runCycle + l) * 3, 7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (zone === 'highway') {
      // 🛣️ โซน 2: ทางด่วน — ภูเขาไกลๆ & เสาไฟทางด่วน
      const mtShift = camX * 0.12;
      ctx.fillStyle = 'rgba(44, 62, 80, 0.6)';
      for (let i = -1; i < W / 340 + 2; i++) {
        const mx = (i * 340) - (mtShift % 340);
        ctx.beginPath();
        ctx.moveTo(mx, groundY);
        ctx.lineTo(mx + 170, groundY - 165);
        ctx.lineTo(mx + 340, groundY);
        ctx.closePath();
        ctx.fill();
      }

      const lampShift = camX * 0.45;
      for (let i = -1; i < W / 260 + 2; i++) {
        const lx = (i * 260) - (lampShift % 260);
        ctx.fillStyle = '#576574';
        ctx.fillRect(lx, groundY - 165, 6, 165);
        ctx.fillRect(lx, groundY - 165, 28, 5);
        ctx.fillStyle = '#FFEAA7';
        ctx.beginPath();
        ctx.arc(lx + 24, groundY - 158, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // 🏢 โซน 1: ออฟฟิศ NT
      const farShift = camX * 0.1;
      ctx.fillStyle = '#22263C';
      for (let i = -1; i < W / 240 + 2; i++) {
        const bx = (i * 240) - (farShift % 240);
        ctx.fillRect(bx, 60, 180, groundY - 60);
      }

      const midShift = camX * 0.4;
      for (let i = -1; i < W / 320 + 2; i++) {
        const px = (i * 320) - (midShift % 320);
        ctx.fillStyle = 'rgba(108, 92, 231, 0.14)';
        ctx.fillRect(px, 120, 260, groundY - 120);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 2;
        ctx.strokeRect(px, 120, 260, groundY - 120);

        ctx.fillStyle = '#E67E22';
        ctx.fillRect(px + 280, groundY - 50, 24, 30);
        ctx.fillStyle = '#2ECC71';
        ctx.beginPath();
        ctx.arc(px + 292, groundY - 55, 18, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Ground Floor
    const carpetGrad = ctx.createLinearGradient(0, groundY, 0, H);
    if (zone === 'beach') {
      carpetGrad.addColorStop(0, '#F5CD79');
      carpetGrad.addColorStop(1, '#ECCC68');
    } else if (zone === 'market') {
      carpetGrad.addColorStop(0, '#3B2F4A');
      carpetGrad.addColorStop(1, '#1E1729');
    } else if (zone === 'highway') {
      carpetGrad.addColorStop(0, '#2F3640');
      carpetGrad.addColorStop(1, '#1E272E');
    } else {
      carpetGrad.addColorStop(0, '#34495E');
      carpetGrad.addColorStop(1, '#1A252F');
    }
    ctx.fillStyle = carpetGrad;
    ctx.fillRect(0, groundY, W, H - groundY);

    ctx.fillStyle = zone === 'beach' ? '#F7D794' : (zone === 'market' ? '#FD79A8' : '#F1C40F');
    ctx.fillRect(0, groundY - 4, W, 4);

    if (zone === 'highway' || zone === 'market') {
      ctx.strokeStyle = zone === 'highway' ? '#F1C40F' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 3;
      ctx.setLineDash([28, 22]);
      ctx.lineDashOffset = (camX * 0.9) % 50;
      ctx.beginPath();
      ctx.moveTo(0, groundY + 28);
      ctx.lineTo(W, groundY + 28);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }

    // Office Ceiling (Zone 1 only)
    if (zone === 'office') {
      const ceilingY = groundY - 24 - (ceilingHeight || 475);
      if (ceilingY > -30) {
        ctx.save();
        ctx.fillStyle = '#0F111D';
        ctx.fillRect(0, 0, W, Math.max(0, ceilingY));

        ctx.lineWidth = 4;
        ctx.strokeStyle = '#E74C3C';
        ctx.setLineDash([14, 10]);
        ctx.beginPath();
        ctx.moveTo(0, ceilingY);
        ctx.lineTo(W, ceilingY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = 'rgba(0, 206, 201, 0.85)';
        for (let lx = -((camX * 0.4) % 220); lx < W + 220; lx += 220) {
          ctx.fillRect(lx, ceilingY - 5, 80, 5);
        }

        ctx.fillStyle = '#FF7675';
        ctx.font = 'bold 11px "Kanit", sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        for (let tx = -((camX * 0.4) % 480); tx < W + 480; tx += 480) {
          ctx.fillText('⚠️ เพดานออฟฟิศ (กระโดดชนหัก 5 แต้ม!)', tx + 20, ceilingY - 8);
        }
        ctx.restore();
      }
    }

    // Distance floor marks (every 200m for clean 10K track)
    ctx.font = 'bold 12px "Prompt", sans-serif';
    ctx.fillStyle = zone === 'beach' ? 'rgba(45, 52, 54, 0.55)' : 'rgba(255, 255, 255, 0.26)';
    const firstMark = Math.max(200, Math.floor((camX - 100) / 200) * 200);
    const lastMark = Math.min(totalLen, camX + W + 100);
    for (let dist = firstMark; dist <= lastMark; dist += 200) {
      const screenX = dist - camX;
      ctx.fillRect(screenX, groundY, 2, 22);
      ctx.fillText(`${dist.toLocaleString()}m`, screenX - 18, groundY + 38);
    }

    drawMilestoneBanners(ctx, camX, groundY);
  }

  function drawMilestoneBanners(ctx, camX, groundY) {
    const len = trackLength || DEFAULT_TRACK_LENGTH;
    const banners = [
      { dist: Math.round(len * 0.15), title: `🏢 ${Math.round(len * 0.15).toLocaleString()}m`, text: '⚡ วอร์มเครื่อง! ระวังเก้าอี้ล้อเลื่อนและโดรน!', color: '#0984E3' },
      { dist: Math.round(len * 0.28), title: `🛣️ ${Math.round(len * 0.28).toLocaleString()}m`, text: '🚗 เข้าสู่ทางด่วนหัวหิน! เหยียบแถบเทอร์โบพุ่งเลย!', color: '#6C5CE7' },
      { dist: Math.round(len * 0.56), title: `🌴 ${Math.round(len * 0.56).toLocaleString()}m`, text: '🏮 โซนตลาดโต้รุ่งหัวหิน! ระวังทุเรียนและแผงกั้น!', color: '#E67E22' },
      { dist: Math.round(len * 0.80), title: `🏖️ ${Math.round(len * 0.80).toLocaleString()}m`, text: '🌊 ถึงหาดทรายทองหัวหินแล้ว! 2,000m สุดท้าย!', color: '#00B894' },
      { dist: Math.round(len * 0.93), title: `🦐 ${Math.round(len * 0.93).toLocaleString()}m`, text: '🔥 โค้งสุดท้าย! ปล่อยไนโตรสับเกียร์หมาไปกินกุ้งเผา!', color: '#D63031' }
    ];

    for (let i = 0; i < banners.length; i++) {
      const b = banners[i];
      if (b.dist >= len - 80) continue;
      const sx = b.dist - camX;
      if (sx < -220 || sx > gameCanvas.width + 220) continue;

      ctx.save();
      const poleH = 220;
      ctx.fillStyle = '#2D3436';
      ctx.fillRect(sx - 160, groundY - poleH, 12, poleH);
      ctx.fillRect(sx + 148, groundY - poleH, 12, poleH);

      ctx.fillStyle = b.color;
      ctx.fillRect(sx - 158, groundY - poleH + 10, 8, 40);
      ctx.fillRect(sx + 150, groundY - poleH + 10, 8, 40);

      const banW = 310;
      const banH = 68;
      const banY = groundY - poleH + 20;
      ctx.fillStyle = 'rgba(26, 37, 47, 0.94)';
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(sx - banW / 2, banY, banW, banH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = b.color;
      ctx.font = 'bold 15px "Kanit", sans-serif';
      ctx.fillText(b.title, sx, banY + 26);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 12px "Prompt", sans-serif';
      ctx.fillText(b.text, sx, banY + 50);
      ctx.restore();
    }
  }

  // Lightweight high-contrast Pill (NO expensive shadowBlur so 60-144 FPS stays rock-solid on mobile!)
  function drawCanvasPill(ctx, text, x, y, bgColor, textColor = '#FFFFFF') {
    ctx.save();
    ctx.font = 'bold 12px "Kanit", "Prompt", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const textW = ctx.measureText(text).width;
    const badgeW = Math.max(textW + 18, 62);
    const badgeH = 23;
    const bx = x - badgeW / 2;
    const by = y - badgeH / 2;
    const r = 11;

    ctx.fillStyle = bgColor;
    ctx.beginPath();
    ctx.roundRect(bx, by, badgeW, badgeH, r);
    ctx.fill();

    // Pointer triangle
    ctx.beginPath();
    ctx.moveTo(x - 5, by + badgeH - 1);
    ctx.lineTo(x + 5, by + badgeH - 1);
    ctx.lineTo(x, by + badgeH + 5);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(bx, by, badgeW, badgeH, r);
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  // ==========================================
  // INTERACTIVE TRACK PADS (SPEED PAD & TRAMPOLINE)
  // ==========================================
  function drawTrackPad(ctx, pad, camX, groundY) {
    const screenX = pad.x - camX;
    if (screenX < -120 || screenX > gameCanvas.width + 120) return;

    ctx.save();
    ctx.translate(screenX, groundY);

    if (pad.type === 'speedpad') {
      const pw = pad.width;
      ctx.fillStyle = '#0B172A';
      ctx.beginPath();
      ctx.roundRect(0, -10, pw, 12, 4);
      ctx.fill();
      ctx.strokeStyle = '#00CEC9';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Animated neon chevrons >>>
      const phase = Math.floor(runCycle * 4) % 3;
      for (let i = 0; i < 3; i++) {
        const cx = 14 + i * 20;
        ctx.strokeStyle = (i === phase) ? '#FFF200' : '#00CEC9';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(cx - 5, -8);
        ctx.lineTo(cx + 3, -4);
        ctx.lineTo(cx - 5, 0);
        ctx.stroke();
      }
      drawCanvasPill(ctx, '⏩ แถบเทอร์โบ!', pw / 2, -28, '#00A8CC');
    } else if (pad.type === 'trampoline') {
      const pw = pad.width;
      const bounce = Math.sin(runCycle * 5) * 2.5;
      // Spring coils
      ctx.strokeStyle = '#B2BEC3';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(pw - 10, -6 + bounce);
      ctx.lineTo(10, -12 + bounce);
      ctx.lineTo(pw - 10, -16 + bounce);
      ctx.stroke();

      // Green bouncy pad top
      ctx.fillStyle = '#00B894';
      ctx.strokeStyle = '#55EFC4';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(0, -22 + bounce, pw, 9, 5);
      ctx.fill();
      ctx.stroke();

      drawCanvasPill(ctx, '🔼 สปริงดีดตัว!', pw / 2, -40, '#00B894');
    }

    ctx.restore();
  }

  // ==========================================
  // OBSTACLE RENDERER (ALL 15 TYPES, GROUND + MOVING + AERIAL)
  // ==========================================
  function drawObstacle(ctx, obs, camX, groundY) {
    const worldX = getObstacleWorldX(obs, worldTime);
    const screenX = worldX - camX;
    if (screenX < -130 || screenX > gameCanvas.width + 130) return;

    const baseY = groundY - (obs.y || 0);
    ctx.save();
    ctx.translate(screenX, baseY);

    const bw = obs.width;
    const bh = obs.height;

    if (obs.type === 'box') {
      ctx.fillStyle = '#962D00';
      ctx.fillRect(0, -bh, bw, bh);
      ctx.fillStyle = '#D35400';
      ctx.fillRect(2, -bh + 2, bw - 4, bh - 4);
      ctx.fillStyle = '#F1C40F';
      ctx.fillRect(3, -bh + 4, bw - 6, 10);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(bw / 2 - 4, -bh + 16, 8, bh - 18);
      drawCanvasPill(ctx, '📦 กองเอกสาร', bw / 2, -bh - 20, '#C0392B');

    } else if (obs.type === 'coffee') {
      const pw = bw * 1.1;
      ctx.fillStyle = '#3E2723';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -3, pw, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6D4C41';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -3, pw * 0.65, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFF';
      ctx.fillRect(bw / 2 - 14, -14, 14, 10);
      drawCanvasPill(ctx, '☕ กาแฟหก (ลื่น!)', bw / 2, -34, '#D35400');

    } else if (obs.type === 'copier') {
      ctx.fillStyle = '#1E272C';
      ctx.fillRect(0, -bh, bw, bh);
      ctx.fillStyle = '#37474F';
      ctx.fillRect(2, -bh + 2, bw - 4, bh - 4);
      ctx.fillStyle = '#00CEC9';
      ctx.fillRect(4, -bh + 4, bw - 8, 8);
      ctx.fillStyle = (Math.floor(runCycle * 4) % 2 === 0) ? '#FF4757' : '#2ED573';
      ctx.beginPath();
      ctx.arc(bw - 8, -bh + 16, 3, 0, Math.PI * 2);
      ctx.fill();
      const pY = Math.sin(runCycle * 3) * 5;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bw / 2 - 10, -bh - 10 + pY, 20, 11);
      drawCanvasPill(ctx, '🖨️ เครื่องถ่ายเอกสาร', bw / 2, -bh - 26, '#263238');

    } else if (obs.type === 'chair') {
      // 🪑 เก้าอี้ออฟฟิศล้อเลื่อน (ขยับไปมา!)
      ctx.fillStyle = '#2C3E50';
      ctx.fillRect(6, -bh, 8, 22);
      ctx.fillStyle = '#0984E3';
      ctx.fillRect(6, -bh + 16, bw - 10, 8);
      ctx.fillStyle = '#636E72';
      ctx.fillRect(bw / 2 - 2, -16, 4, 12);
      ctx.fillRect(6, -5, bw - 12, 3);
      ctx.fillStyle = '#111';
      ctx.beginPath();
      ctx.arc(8, -2, 3, 0, Math.PI * 2);
      ctx.arc(bw - 8, -2, 3, 0, Math.PI * 2);
      ctx.fill();
      drawCanvasPill(ctx, '🪑 เก้าอี้เลื่อน!', bw / 2, -bh - 20, '#2980B9');

    } else if (obs.type === 'drone') {
      // 🛸 โดรนส่งเอกสารลอยฟ้า (วิ่งลอดใต้หรือกระโดดข้าม!)
      const hover = Math.sin(runCycle * 6) * 3;
      ctx.translate(0, hover);
      ctx.fillStyle = '#2D3436';
      ctx.beginPath();
      ctx.roundRect(6, -bh + 6, bw - 12, 13, 5);
      ctx.fill();
      ctx.fillStyle = '#FF4757';
      ctx.beginPath();
      ctx.arc(bw / 2, -bh + 12, 4, 0, Math.PI * 2);
      ctx.fill();
      // Spinning propellers
      const propW = 10 + Math.sin(runCycle * 25) * 4;
      ctx.strokeStyle = '#00CEC9';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(4 - propW / 2, -bh + 3);
      ctx.lineTo(4 + propW / 2, -bh + 3);
      ctx.moveTo(bw - 4 - propW / 2, -bh + 3);
      ctx.lineTo(bw - 4 + propW / 2, -bh + 3);
      ctx.stroke();
      drawCanvasPill(ctx, '🛸 โดรนบิน (ลอดได้!)', bw / 2, -bh - 18, '#E84393');

    } else if (obs.type === 'cone') {
      ctx.fillStyle = '#2C3E50';
      ctx.fillRect(0, -4, bw, 4);
      ctx.fillStyle = '#E67E22';
      ctx.beginPath();
      ctx.moveTo(bw / 2, -bh);
      ctx.lineTo(2, -4);
      ctx.lineTo(bw - 2, -4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bw / 2 - 6, -bh + 12, 12, 6);
      ctx.fillRect(bw / 2 - 10, -bh + 22, 20, 6);
      drawCanvasPill(ctx, '⚠️ กรวยเตือน', bw / 2, -bh - 20, '#E67E22');

    } else if (obs.type === 'barricade') {
      // 🚧 แผงกั้นจราจรสูง (ต้องกระโดดสองจังหวะ!)
      ctx.fillStyle = '#636E72';
      ctx.fillRect(4, -bh, 6, bh);
      ctx.fillRect(bw - 10, -bh, 6, bh);
      ctx.fillStyle = '#F1C40F';
      ctx.fillRect(0, -bh + 4, bw, 14);
      ctx.fillRect(0, -bh + 24, bw, 14);
      ctx.fillStyle = '#1E272E';
      for (let s = 4; s < bw - 6; s += 14) {
        ctx.fillRect(s, -bh + 4, 6, 14);
        ctx.fillRect(s, -bh + 24, 6, 14);
      }
      drawCanvasPill(ctx, '🚧 แผงกั้นสูง!', bw / 2, -bh - 20, '#D63031');

    } else if (obs.type === 'oil') {
      ctx.fillStyle = '#1E272E';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -3, bw * 0.6, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(155, 89, 182, 0.7)';
      ctx.beginPath();
      ctx.ellipse(bw / 2 - 4, -4, bw * 0.3, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      drawCanvasPill(ctx, '🛢️ น้ำมันลื่น!', bw / 2, -30, '#2C3E50');

    } else if (obs.type === 'durian') {
      // 🍈 ทุเรียนหนามแหลม!
      ctx.fillStyle = '#27AE60';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -14, 15, 13, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#F1C40F';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#795548';
      ctx.fillRect(bw / 2 - 2, -30, 4, 6);
      drawCanvasPill(ctx, '🍈 ทุเรียนหนาม!', bw / 2, -46, '#27AE60');

    } else if (obs.type === 'crab') {
      const clawWiggle = Math.sin(runCycle * 10) * 4;
      ctx.fillStyle = '#E74C3C';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -12, 14, 9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#E74C3C';
      ctx.beginPath();
      ctx.arc(bw / 2 - 14, -20 + clawWiggle, 5, 0, Math.PI * 2);
      ctx.arc(bw / 2 + 14, -20 - clawWiggle, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(bw / 2 - 5, -20, 3.5, 0, Math.PI * 2);
      ctx.arc(bw / 2 + 5, -20, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(bw / 2 - 4.5, -20, 1.8, 0, Math.PI * 2);
      ctx.arc(bw / 2 + 5.5, -20, 1.8, 0, Math.PI * 2);
      ctx.fill();
      drawCanvasPill(ctx, '🦀 ปูวิ่งหนีบ!', bw / 2, -bh - 22, '#E74C3C');

    } else if (obs.type === 'coconut') {
      ctx.fillStyle = '#5D4037';
      ctx.beginPath();
      ctx.arc(bw / 2, -12, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2ECC71';
      ctx.beginPath();
      ctx.ellipse(bw / 2 + 6, -22, 9, 4, 0.4, 0, Math.PI * 2);
      ctx.fill();
      drawCanvasPill(ctx, '🥥 มะพร้าวหล่น', bw / 2, -36, '#795548');

    } else if (obs.type === 'sandcastle') {
      ctx.fillStyle = '#E59866';
      ctx.fillRect(bw / 2 - 16, -22, 32, 22);
      ctx.fillStyle = '#F39C12';
      ctx.fillRect(bw / 2 - 18, -bh, 10, bh);
      ctx.fillRect(bw / 2 + 8, -bh, 10, bh);
      ctx.fillStyle = '#00CEC9';
      ctx.beginPath();
      ctx.moveTo(bw / 2 - 13, -bh - 8);
      ctx.lineTo(bw / 2 - 4, -bh - 4);
      ctx.lineTo(bw / 2 - 13, -bh);
      ctx.closePath();
      ctx.fill();
      drawCanvasPill(ctx, '🏖️ ปราสาททราย', bw / 2, -bh - 20, '#F39C12');

    } else if (obs.type === 'surfboard') {
      // 🏄 กระดานโต้คลื่นสูง
      ctx.fillStyle = '#00CEC9';
      ctx.beginPath();
      ctx.ellipse(bw / 2, -bh / 2, 12, bh / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FF7675';
      ctx.fillRect(bw / 2 - 3, -bh + 4, 6, bh - 8);
      drawCanvasPill(ctx, '🏄 กระดานโต้คลื่น!', bw / 2, -bh - 20, '#00A8CC');

    } else if (obs.type === 'seagull') {
      // 🦅 นกนางนวลโฉบกลางอากาศ
      const flap = Math.sin(runCycle * 8) * 7;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(2, -12 + flap);
      ctx.quadraticCurveTo(bw * 0.28, -24, bw / 2, -10);
      ctx.quadraticCurveTo(bw * 0.72, -24, bw - 2, -12 + flap);
      ctx.stroke();
      ctx.fillStyle = '#F39C12';
      ctx.beginPath();
      ctx.moveTo(bw / 2 - 12, -10);
      ctx.lineTo(bw / 2 - 18, -7);
      ctx.lineTo(bw / 2 - 12, -5);
      ctx.closePath();
      ctx.fill();
      drawCanvasPill(ctx, '🦅 นกโฉบ (ลอดได้!)', bw / 2, -bh - 18, '#0984E3');

    } else if (obs.type === 'tire') {
      ctx.fillStyle = '#212121';
      ctx.beginPath();
      ctx.arc(bw / 2, -16, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#757575';
      ctx.beginPath();
      ctx.arc(bw / 2, -16, 7, 0, Math.PI * 2);
      ctx.fill();
      drawCanvasPill(ctx, '🛞 ยางรถยนต์', bw / 2, -40, '#424242');
    }

    ctx.restore();
  }

  // ==========================================
  // POWER-UP RENDERER (7 TYPES!)
  // ==========================================
  function drawPowerUp(ctx, item, camX, groundY) {
    const screenX = item.x - camX;
    if (screenX < -120 || screenX > gameCanvas.width + 120) return;

    ctx.save();
    const bob = Math.sin(runCycle * 2.5 + item.x) * 6;
    ctx.translate(screenX, groundY + item.y + bob);

    const configs = {
      espresso: { bg: 'rgba(0,206,201,0.4)', ring: '#00CEC9', emoji: '☕', sub: '⚡', pill: '⚡ สปีด x1.72', pillBg: '#0984E3' },
      energy: { bg: 'rgba(230,126,34,0.45)', ring: '#FF7F50', emoji: '🧋', sub: '🔥', pill: '🔥 ชาไทย x2.05', pillBg: '#E67E22' },
      rocket: { bg: 'rgba(255,71,87,0.5)', ring: '#FFF200', emoji: '🚀', sub: '💥', pill: '🚀 จรวด x2.45!', pillBg: '#D63031' },
      donut: { bg: 'rgba(108,92,231,0.45)', ring: '#A29BFE', emoji: '🍩', sub: '🛡️', pill: '🛡️ เกราะกันชน', pillBg: '#6C5CE7' },
      magnet: { bg: 'rgba(232,67,147,0.45)', ring: '#FD79A8', emoji: '🧲', sub: '✨', pill: '🧲 ดูดไอเทม!', pillBg: '#E84393' },
      shrimp: { bg: 'rgba(241,196,15,0.5)', ring: '#FFEAA7', emoji: '🦐', sub: '👑', pill: '🦐 กุ้งเผา +50!', pillBg: '#F39C12' },
      clip: { bg: 'rgba(241,196,15,0.4)', ring: '#F1C40F', emoji: '📎', sub: '⭐', pill: '⭐ โบนัส +25', pillBg: '#F39C12' }
    };
    const cfg = configs[item.type] || configs.clip;

    const r = 22 + Math.sin(runCycle * 4) * 3;
    ctx.fillStyle = cfg.bg;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = cfg.ring;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, r + 2, 0, Math.PI * 2);
    ctx.stroke();

    ctx.font = '26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cfg.emoji, 0, 1);

    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(cfg.sub, 14, -12);

    drawCanvasPill(ctx, cfg.pill, 0, -34, cfg.pillBg);
    ctx.restore();
  }

  function drawFinishLine(ctx, length, camX, groundY) {
    const screenX = length - camX;
    if (screenX < -280 || screenX > gameCanvas.width + 280) return;

    ctx.save();
    ctx.translate(screenX, groundY);

    const archH = 220;
    const archW = 350;

    for (let sy = 0; sy < archH; sy += 25) {
      ctx.fillStyle = (sy % 50 === 0) ? '#E74C3C' : '#FFFFFF';
      ctx.fillRect(-archW / 2, -archH + sy, 22, 22);
      ctx.fillRect(archW / 2 - 22, -archH + sy, 22, 22);
    }
    ctx.strokeStyle = '#2D3436';
    ctx.lineWidth = 2;
    ctx.strokeRect(-archW / 2, -archH, 22, archH);
    ctx.strokeRect(archW / 2 - 22, -archH, 22, archH);

    const bannerH = 82;
    const banY = -archH - 24;
    ctx.fillStyle = 'rgba(230, 126, 34, 0.96)';
    ctx.strokeStyle = '#F1C40F';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-archW / 2 - 20, banY, archW + 40, bannerH, 16);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 22px "Kanit", sans-serif';
    ctx.fillText(`🏆 ${length.toLocaleString()}m FINISH LINE 🏆`, 0, banY + 35);

    ctx.fillStyle = '#FFF200';
    ctx.font = 'bold 13px "Prompt", sans-serif';
    ctx.fillText('🏖️ ยินดีต้อนรับสู่หาดหัวหิน ทริปพักผ่อน NT Season 3! 🌊', 0, banY + 65);

    const checkerW = 32;
    for (let c = 0; c < 2; c++) {
      for (let cy = 0; cy < 10; cy++) {
        ctx.fillStyle = (c + cy) % 2 === 0 ? '#FFFFFF' : '#000000';
        ctx.fillRect(-checkerW / 2 + c * 16, cy * 6 - 3, 16, 6);
      }
    }
    ctx.restore();
  }

  function drawRunner(ctx, p, camX, groundY, isSelf, showTag, dt) {
    const screenX = p.distance - camX;
    const runnerY = groundY - 24 - (p.jumpY || 0) + (p.laneOffset || 0);

    // Spawn lightweight boost/rocket fire trails
    if ((p.rocketMode || p.boosted) && Math.random() < (p.rocketMode ? 0.85 : 0.45)) {
      spawnTrailDot(
        p.distance - 22,
        runnerY + 4,
        p.rocketMode ? (Math.random() < 0.5 ? '#FF4757' : '#FFF200') : '#00CEC9',
        p.rocketMode ? 8 : 5
      );
    }

    ctx.save();

    if (p.rocketMode) {
      // Rocket flame ring behind runner
      ctx.fillStyle = 'rgba(255, 71, 87, 0.35)';
      ctx.beginPath();
      ctx.arc(screenX, runnerY, 32, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFF200';
      ctx.lineWidth = 3;
      ctx.stroke();
    } else if (p.boosted) {
      ctx.strokeStyle = 'rgba(0, 206, 201, 0.8)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(screenX, runnerY, 27, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (p.shielded) {
      ctx.beginPath();
      ctx.arc(screenX, runnerY, 30, 0, Math.PI * 2);
      ctx.strokeStyle = '#A29BFE';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    if (p.magneted) {
      ctx.save();
      ctx.translate(screenX, runnerY);
      ctx.rotate(runCycle * 1.4);
      ctx.strokeStyle = '#FD79A8';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 8]);
      ctx.beginPath();
      ctx.arc(0, 0, 35, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    let flip = 0;
    if (p.isFlipping) {
      p.flipAngle = (p.flipAngle || 0) + 0.35 * dt;
      if (p.flipAngle >= Math.PI * 2) {
        p.flipAngle = 0;
        p.isFlipping = false;
      }
      flip = p.flipAngle;
    }

    AvatarRenderer.draw(
      ctx,
      screenX,
      runnerY,
      22,
      p.avatar,
      runCycle,
      (p.jumpY || 0) > 2,
      p.stumbled,
      flip
    );

    if (showTag) {
      AvatarRenderer.drawFloatingTag(ctx, screenX, runnerY, p.name, p.org, 22, isSelf);
    }

    const emojiState = playerEmojis.get(p.id);
    if (emojiState && emojiState.alpha > 0) {
      emojiState.offsetY += 0.45 * dt;
      emojiState.alpha -= 0.012 * dt;
      AvatarRenderer.drawFloatingEmoji(ctx, screenX, runnerY, emojiState, 22);
      if (emojiState.alpha <= 0) {
        playerEmojis.delete(p.id);
      }
    }

    ctx.restore();
  }

  function drawSpeedLines(ctx, isRocket) {
    const W = gameCanvas.width;
    const H = gameCanvas.height;
    ctx.save();
    ctx.strokeStyle = isRocket ? 'rgba(255, 242, 0, 0.32)' : 'rgba(0, 206, 201, 0.24)';
    ctx.lineWidth = isRocket ? 2.5 : 1.5;
    const count = isRocket ? 14 : 8;
    for (let i = 0; i < count; i++) {
      const y = ((i * 97 + runCycle * 13) % H);
      const len = 70 + (i % 3) * 45;
      const x = W - (((runCycle * 55 + i * 173) % (W + len)));
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + len, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function updateAndDrawTrails(ctx, camX, dt) {
    for (let i = trailParticles.length - 1; i >= 0; i--) {
      const t = trailParticles[i];
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.alpha -= 0.055 * dt;
      if (t.alpha <= 0) {
        trailParticles.splice(i, 1);
        continue;
      }
      const sx = t.x - camX;
      ctx.globalAlpha = Math.max(0, t.alpha);
      ctx.fillStyle = t.color;
      ctx.beginPath();
      ctx.arc(sx, t.y, t.size * t.alpha, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function updateAndDrawParticles(ctx, camX, dt) {
    ctx.save();
    ctx.font = 'bold 16px "Kanit", "Prompt", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.y += p.vy * dt;
      p.alpha -= 0.018 * dt;
      if (p.alpha <= 0) {
        particles.splice(i, 1);
        continue;
      }
      const screenX = p.x - camX;
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.strokeText(p.text, screenX, p.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, screenX, p.y);
    }
    ctx.restore();
  }

  function updateAndDrawConfetti(ctx, dt) {
    for (let i = confetti.length - 1; i >= 0; i--) {
      const c = confetti[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.rot += c.vrot * dt;
      if (c.y > window.innerHeight + 50) {
        confetti.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
      ctx.restore();
    }
  }

  // ==========================================
  // LIVE COMMENTARY & WEATHER
  // ==========================================
  const commentaryTicker = document.getElementById('commentary-ticker');
  const tickerText = document.getElementById('ticker-text');
  let currentCommentary = '';

  function postCommentary(text) {
    if (!text || text === currentCommentary) return;
    currentCommentary = text;
    if (tickerText) tickerText.textContent = text;
    if (commentaryTicker) {
      commentaryTicker.style.transform = 'translateX(-50%) scale(1.05)';
      setTimeout(() => {
        if (commentaryTicker) commentaryTicker.style.transform = 'translateX(-50%) scale(1)';
      }, 220);
    }
  }

  function drawSandstormWeather(ctx, dt) {
    const W = gameCanvas.width;
    const H = gameCanvas.height;
    if (sandParticles.length < 48) {
      sandParticles.push({
        x: W + Math.random() * 50,
        y: Math.random() * H,
        vx: -(14 + Math.random() * 12),
        vy: (Math.random() - 0.5) * 3,
        size: 2 + Math.random() * 4,
        alpha: 0.35 + Math.random() * 0.45
      });
    }
    ctx.save();
    ctx.fillStyle = '#F39C12';
    for (let i = sandParticles.length - 1; i >= 0; i--) {
      const sp = sandParticles[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      ctx.globalAlpha = sp.alpha;
      ctx.fillRect(sp.x, sp.y, sp.size * 2, sp.size);
      if (sp.x < -20) {
        sandParticles.splice(i, 1);
      }
    }
    ctx.restore();
  }

  // Mobile Emoji Reactions
  document.querySelectorAll('.btn-emoji').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const emoji = btn.dataset.emoji;
      if (!emoji) return;
      window.soundFX.playPop();
      if (navigator.vibrate) {
        try { navigator.vibrate(20); } catch (e) {}
      }
      if (isSoloMode) {
        if (soloPlayer) {
          playerEmojis.set(soloPlayer.id, { emoji, offsetY: 0, alpha: 1.0 });
          postCommentary(`${emoji} คุณส่งสติกเกอร์บลัฟ!`);
        }
      } else {
        socket.emit('sendEmoji', { emoji });
      }
    });
  });

  // Finished Cheer Buttons
  document.querySelectorAll('.btn-cheer').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cheerType = btn.dataset.cheer;
      if (!cheerType) return;
      if (navigator.vibrate) {
        try { navigator.vibrate(25); } catch (e) {}
      }
      if (cheerType === 'horn') window.soundFX.playAirHorn();
      else window.soundFX.playCheer();
      spawnCelebrationConfetti(cheerType === 'firework' ? 80 : 40);

      if (!isSoloMode) {
        socket.emit('sendCheer', { type: cheerType });
      } else {
        postCommentary('🎉 กองเชียร์ส่งกำลังใจดังลั่นสนาม!');
      }
    });
  });

  // Admin Chaos Action Buttons
  const btnChaosSand = document.getElementById('btn-chaos-sandstorm');
  const btnChaosFever = document.getElementById('btn-chaos-fever');
  const btnChaosCrab = document.getElementById('btn-chaos-crab');
  const btnChaosItems = document.getElementById('btn-chaos-items');
  const btnToggleCam = document.getElementById('btn-toggle-cam-mode');

  if (btnChaosSand) {
    btnChaosSand.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isSoloMode) {
        soloActiveChaos = { type: 'sandstorm', name: '🌪️ พายุทรายหัวหินพัดกระหน่ำ!', timer: 240 };
        postCommentary('🌪️ แอดมินสั่งปล่อยพายุทรายหัวหิน!');
        window.soundFX.playAlarm();
      } else {
        socket.emit('adminChaos', { type: 'sandstorm' });
      }
    });
  }
  if (btnChaosFever) {
    btnChaosFever.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isSoloMode) {
        if (soloPlayer) {
          soloPlayer.boostTimer = 240;
          soloPlayer.boostMult = 2.0;
          soloPlayer.nitro = Math.min(100, soloPlayer.nitro + 35);
        }
        postCommentary('⚡ FEVER TIME! ชาไทยแจกทั้งสนาม สปีดติดจรวด!');
        window.soundFX.playBoost();
      } else {
        socket.emit('adminChaos', { type: 'fever' });
      }
    });
  }
  if (btnChaosCrab) {
    btnChaosCrab.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isSoloMode) {
        postCommentary('🦀 แอดมินปล่อยฝูงปูทะเลหัวหินขวางทาง!');
        window.soundFX.playTrip();
      } else {
        socket.emit('adminChaos', { type: 'crab_rain' });
      }
    });
  }
  if (btnChaosItems) {
    btnChaosItems.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isSoloMode) {
        if (soloPlayer) {
          const pool = ['rocket', 'energy', 'shrimp', 'magnet'];
          for (let i = 0; i < 4; i++) {
            trackData.powerUps.push({
              id: 'solo_rain_' + Date.now() + '_' + i,
              x: Math.round(soloPlayer.distance + 200 + i * 130),
              y: i % 2 === 0 ? -24 : -82,
              type: pool[i % pool.length],
              collected: false
            });
          }
        }
        postCommentary('🎁 ฝนไอเทมเทอร์โบ! แจกจรวดและกุ้งเผา!');
        window.soundFX.playPickup();
      } else {
        socket.emit('adminChaos', { type: 'item_rain' });
      }
    });
  }
  if (btnToggleCam) {
    btnToggleCam.addEventListener('click', (e) => {
      e.stopPropagation();
      camMode = (camMode === 'leader') ? 'self' : 'leader';
      btnToggleCam.textContent = (camMode === 'leader') ? '🎥 กล้อง: ผู้นำ' : '🎥 กล้อง: ตัวเอง';
      postCommentary(camMode === 'leader' ? '🎥 เปลี่ยนมุมกล้อง: ติดตามกลุ่มผู้นำ' : '🎥 เปลี่ยนมุมกล้อง: ติดตามตัวเอง');
    });
  }

  // ==========================================
  // BOOTSTRAP
  // ==========================================
  initCustomizer();
  requestAnimationFrame(gameLoop);
})();
