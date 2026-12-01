(() => {
  const APP_CFG = window.NEON_ARENA_CONFIG || {};
  const DEFAULT_AWS_WS_URL = "wss://YOUR_API_ID.execute-api.us-east-1.amazonaws.com/dev";
  const AWS_WS_URL = APP_CFG.AWS_WS_URL || DEFAULT_AWS_WS_URL;
  const AWS_HTTP_API_URL = APP_CFG.AWS_HTTP_API_URL || "";
  const VPS_HOST = APP_CFG.VPS_HOST || "";
  const SAME_ORIGIN_WS_URL =
    window.location.host && window.location.protocol !== "file:"
      ? `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`
      : "";
  const VPS_WS_URL = APP_CFG.VPS_WS_URL || SAME_ORIGIN_WS_URL;
  const ARENA_W = 960;
  const ARENA_H = 600;
  const PLAYER_RADIUS = 18;
  const PICKUP_RADIUS = 30;
  const BASE_SPEED = 275;
  const DASH_SPEED = 560;
  const TURBO_MULT = 1.48;
  const DASH_DURATION_MS = 210;
  const DASH_COOLDOWN_MS = 1800;
  const MOVE_SEND_INTERVAL_MS = 90;

  const COLORS = [
    "#38bdf8",
    "#f472b6",
    "#34d399",
    "#fbbf24",
    "#a78bfa",
    "#fb7185",
    "#22d3ee",
    "#f97316",
  ];

  const COIN_STYLE = {
    gold: { color: "#fbbf24", glow: "rgba(251, 191, 36, 0.55)", r: 10, label: "+10" },
    gem: { color: "#34d399", glow: "rgba(52, 211, 153, 0.6)", r: 12, label: "+25" },
    boost: { color: "#22d3ee", glow: "rgba(34, 211, 238, 0.65)", r: 12, label: "⚡+15" },
    star: { color: "#f472b6", glow: "rgba(244, 114, 182, 0.7)", r: 14, label: "★+50" },
  };

  // DOM Elements
  const canvas = document.getElementById("arenaCanvas");
  const ctx = canvas.getContext("2d");
  const lobbyOverlay = document.getElementById("lobbyOverlay");
  const joinForm = document.getElementById("joinForm");
  const nameInput = document.getElementById("nameInput");
  const colorPicker = document.getElementById("colorPicker");
  const lobbyError = document.getElementById("lobbyError");
  const downloadAppLink = document.getElementById("downloadAppLink");
  const connectBtn = document.getElementById("connectBtn");
  const disconnectBtn = document.getElementById("disconnectBtn");
  const statusPill = document.getElementById("statusPill");
  const statusText = document.getElementById("statusText");
  const pingPill = document.getElementById("pingPill");
  const onlinePill = document.getElementById("onlinePill");
  const soundBtn = document.getElementById("soundBtn");
  const soundBtnText = document.getElementById("soundBtnText");
  const dashFill = document.getElementById("dashFill");
  const dashReadyState = document.getElementById("dashReadyState");
  const turboBadge = document.getElementById("turboBadge");
  const dashBtn = document.getElementById("dashBtn");
  const comboBadge = document.getElementById("comboBadge");
  const comboCountText = document.getElementById("comboCountText");
  const avatarPreviewOrb = document.getElementById("avatarPreviewOrb");
  const avatarPreviewTag = document.getElementById("avatarPreviewTag");
  const selfScoreBadge = document.getElementById("selfScoreBadge");
  const leaderboardList = document.getElementById("leaderboardList");
  const tabLiveLb = document.getElementById("tabLiveLb");
  const tabHofLb = document.getElementById("tabHofLb");
  const hofStatsRow = document.getElementById("hofStatsRow");
  const chatMessages = document.getElementById("chatMessages");
  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");
  const chatSendBtn = document.getElementById("chatSendBtn");
  const quickChatBtns = document.querySelectorAll("[data-chat]");

  // State
  let ws = null;
  let selfId = null;
  let activeWsUrl = "";
  let connectAttemptId = 0;
  let activeRouting = {
    mode: "auto",
    primaryWsUrl: AWS_WS_URL,
    fallbackWsUrl: VPS_WS_URL,
    httpApiUrl: AWS_HTTP_API_URL,
  };
  let selectedColor = COLORS[0];
  let soundEnabled = true;
  let audioCtx = null;
  let pingTimer = null;
  let presenceTimer = null;
  const presenceSessionId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let lastFrameTime = performance.now();
  let lastMoveSentAt = 0;
  let lastSentPos = { x: -1, y: -1, boosting: false };
  let dashUntil = 0;
  let dashCooldownUntil = 0;
  let turboUntil = 0;
  let comboCount = 0;
  let comboUntil = 0;
  let shakeTime = 0;
  let shakeMag = 0;

  const players = new Map();
  const coins = new Map();
  const pendingCollects = new Map();
  const particles = [];
  const rings = [];
  const popups = [];
  const keys = new Set();
  const touchDirs = new Set();

  // Ambient stardust & demo coins for atmospheric arena & lobby backdrop
  const ambientStars = Array.from({ length: 42 }, (_, idx) => ({
    x: ((idx * 173 + 47) % ARENA_W),
    y: ((idx * 127 + 83) % ARENA_H),
    r: 0.9 + (idx % 3) * 0.55,
    spd: 8 + (idx % 5) * 4,
    phase: idx * 0.7,
  }));
  const demoCoins = [
    { kind: "gold", x: 155, y: 120 },
    { kind: "gem", x: 810, y: 140 },
    { kind: "star", x: 775, y: 470 },
    { kind: "boost", x: 185, y: 460 },
    { kind: "gold", x: 480, y: 95 },
    { kind: "gem", x: 855, y: 310 },
    { kind: "gold", x: 110, y: 295 },
  ];

  function setPillText(pillEl, text) {
    if (!pillEl) return;
    const span = pillEl.querySelector("span");
    if (span) {
      span.textContent = text;
    } else {
      pillEl.textContent = text;
    }
  }

  function updateAvatarPreview() {
    if (avatarPreviewOrb) {
      avatarPreviewOrb.style.setProperty("--pac-color", selectedColor);
    }
    if (avatarPreviewTag) {
      const label = nameInput.value.trim() || "Player";
      avatarPreviewTag.textContent = label;
    }
  }

  // Initialize Lobby Defaults
  const isEmbeddedApp =
    window.location.search.includes("app=1") ||
    navigator.userAgent.includes("NeonCoinArenaApp") ||
    window.location.protocol === "file:";
  if (isEmbeddedApp && downloadAppLink) {
    downloadAppLink.classList.add("hidden");
  }

  function showLobbyError(message) {
    lobbyError.textContent = message;
    lobbyError.classList.remove("hidden");
  }

  function isValidEndpoint(url) {
    return (
      typeof url === "string" &&
      (url.startsWith("wss://") || url.startsWith("ws://")) &&
      !url.includes("YOUR_API_ID")
    );
  }

  function isLocalhostHost(hostname) {
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  }

  function resolveControlBaseHttp() {
    if (
      !isEmbeddedApp &&
      window.location.protocol.startsWith("http") &&
      !isLocalhostHost(window.location.hostname)
    ) {
      return window.location.origin;
    }
    if (VPS_WS_URL) {
      return VPS_WS_URL
        .replace(/^ws:/i, "http:")
        .replace(/^wss:/i, "https:")
        .replace(/\/ws$/, "");
    }
    if (window.location.protocol.startsWith("http")) {
      return window.location.origin;
    }
    return "";
  }

  async function fetchRoutingPolicy() {
    const base = resolveControlBaseHttp();
    if (!base) return activeRouting;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 1600) : null;
    try {
      const res = await fetch(`${base}/api/routing`, {
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (res.ok) {
        const data = await res.json();
        activeRouting = {
          mode: data.mode || "auto",
          primaryWsUrl: data.primaryWsUrl || AWS_WS_URL,
          fallbackWsUrl: data.fallbackWsUrl || VPS_WS_URL,
          httpApiUrl: data.httpApiUrl || AWS_HTTP_API_URL,
        };
      }
    } catch {
      // Fallback cleanly to embedded config.js routing
    } finally {
      if (timer) clearTimeout(timer);
    }
    return activeRouting;
  }

  function normalizeFallbackForPageProtocol(url) {
    const isHttpsPage = window.location.protocol === "https:";
    const isStaticHost = window.location.hostname.endsWith(".vercel.app");
    const canUseSameOriginWs =
      !isEmbeddedApp &&
      !isStaticHost &&
      SAME_ORIGIN_WS_URL &&
      !isLocalhostHost(window.location.hostname);

    if (isHttpsPage && typeof url === "string" && url.startsWith("ws://")) {
      if (typeof APP_CFG.VPS_WS_URL === "string" && APP_CFG.VPS_WS_URL.startsWith("wss://")) {
        return APP_CFG.VPS_WS_URL;
      }
      return canUseSameOriginWs ? SAME_ORIGIN_WS_URL : "";
    }
    return url || (canUseSameOriginWs ? SAME_ORIGIN_WS_URL : "");
  }

  function buildFailoverCandidates(policy) {
    const list = [];
    const pushUnique = (u) => {
      if (isValidEndpoint(u) && !list.includes(u)) list.push(u);
    };
    const safeFallback = normalizeFallbackForPageProtocol(policy.fallbackWsUrl);
    if (policy.mode === "aws") {
      pushUnique(policy.primaryWsUrl);
    } else if (policy.mode === "vps") {
      pushUnique(safeFallback);
    } else {
      // Automatic Load Balancer: AWS Primary first -> VPS Fallback
      pushUnique(policy.primaryWsUrl);
      pushUnique(safeFallback);
    }
    return list;
  }

  const randomTag = Math.floor(100 + Math.random() * 900);
  nameInput.value = localStorage.getItem("ws_game_name") || `Cyber-${randomTag}`;
  fetchRoutingPolicy();

  COLORS.forEach((c, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "color-swatch" + (idx === 0 ? " active" : "");
    btn.style.background = c;
    btn.dataset.color = c;
    btn.setAttribute("aria-label", `Pilih warna ${c}`);
    btn.addEventListener("click", () => {
      selectedColor = c;
      colorPicker.querySelectorAll(".color-swatch").forEach((el) => el.classList.remove("active"));
      btn.classList.add("active");
      updateAvatarPreview();
    });
    colorPicker.appendChild(btn);
  });

  nameInput.addEventListener("input", updateAvatarPreview);
  updateAvatarPreview();

  function ensureAudio() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, duration = 0.09, type = "sine", gainVal = 0.08) {
    const ac = ensureAudio();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.35, now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  soundBtn.addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    if (soundBtnText) {
      soundBtnText.textContent = soundEnabled ? "Sound On" : "Muted";
    } else {
      soundBtn.textContent = soundEnabled ? "Sound On" : "Muted";
    }
    soundBtn.style.opacity = soundEnabled ? "1" : "0.65";
  });

  function appendLog() {
    // Technical traffic log is disabled for standard player UI
  }

  quickChatBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const text = btn.dataset.chat;
      if (text) sendWs({ action: "chat", text });
    });
  });

  function appendChat(author, color, text, isSystem = false, senderId = null, ts = Date.now()) {
    const emptyEl = chatMessages.querySelector(".chat-empty");
    if (emptyEl) emptyEl.remove();

    const line = document.createElement("div");
    if (isSystem) {
      line.className = "chat-sys";
      line.textContent = text;
    } else {
      const isSelf = Boolean(senderId && selfId && senderId === selfId);
      line.className = "chat-bubble" + (isSelf ? " is-self" : "");

      const meta = document.createElement("div");
      meta.className = "chat-meta";

      const authorWrap = document.createElement("span");
      authorWrap.className = "chat-author";
      authorWrap.style.color = color || "#38bdf8";

      const dot = document.createElement("span");
      dot.className = "chat-author-dot";
      dot.style.background = color || "#38bdf8";

      const nameText = document.createElement("span");
      nameText.textContent = isSelf ? `${author} (Kamu)` : author;
      authorWrap.append(dot, nameText);

      const timeEl = document.createElement("span");
      timeEl.className = "chat-time";
      timeEl.textContent = new Date(ts).toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      });

      meta.append(authorWrap, timeEl);

      const bodyEl = document.createElement("div");
      bodyEl.className = "chat-body";
      bodyEl.textContent = text;

      line.append(meta, bodyEl);
    }

    chatMessages.appendChild(line);
    while (chatMessages.children.length > 60) chatMessages.removeChild(chatMessages.firstChild);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function setConnectionStatus(state, label) {
    statusPill.classList.remove("pill-online", "pill-connecting", "pill-offline");
    statusPill.classList.add(`pill-${state}`);
    statusText.textContent = label;
    const isOnline = state === "online";
    disconnectBtn.classList.toggle("hidden", !isOnline);
    chatInput.disabled = !isOnline;
    chatSendBtn.disabled = !isOnline;
    quickChatBtns.forEach((btn) => {
      btn.disabled = !isOnline;
    });
  }

  function sendWs(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const raw = JSON.stringify(payload);
    ws.send(raw);
    if (payload.action !== "move" && payload.action !== "ping") {
      appendLog("out", raw);
    }
    return true;
  }

  let leaderboardMode = "live";

  function renderLeaderboardMessage(msg) {
    leaderboardList.innerHTML = "";
    const li = document.createElement("li");
    li.className = "empty-msg";
    li.textContent = msg;
    leaderboardList.appendChild(li);
  }

  function renderLeaderboardRows(rows, emptyMsg, scoreSelector) {
    leaderboardList.innerHTML = "";
    if (!rows.length) {
      renderLeaderboardMessage(emptyMsg);
      return;
    }

    const maxScore = Math.max(1, ...rows.map((r) => Number(scoreSelector(r) || 0)));

    rows.forEach((p, idx) => {
      const isSelf = p.id && p.id === selfId;
      const val = Number(scoreSelector(p) || 0);
      const pct = val > 0 ? Math.max(8, Math.round((val / maxScore) * 100)) : 0;

      const li = document.createElement("li");
      li.className = "lb-item" + (isSelf ? " is-self" : "");
      li.style.setProperty("--fill", `${pct}%`);

      const left = document.createElement("div");
      left.className = "lb-left";

      const rank = document.createElement("span");
      rank.className = "lb-rank" + (idx < 3 ? ` rank-${idx + 1}` : "");
      rank.textContent = `#${idx + 1}`;

      const dot = document.createElement("span");
      dot.className = "lb-dot";
      dot.style.background = p.color || "#38bdf8";
      dot.style.color = p.color || "#38bdf8";

      const name = document.createElement("span");
      name.className = "lb-name";
      name.textContent = isSelf ? `${p.name} (Kamu)` : p.name || "Player";

      left.append(rank, dot, name);

      const score = document.createElement("span");
      score.className = "lb-score";
      score.textContent = `${val} pts`;

      li.append(left, score);
      leaderboardList.appendChild(li);
    });
  }

  function updateLeaderboard() {
    const sorted = Array.from(players.values()).sort((a, b) => b.score - a.score);
    setPillText(onlinePill, `Pemain: ${sorted.length}`);
    const me = selfId ? players.get(selfId) : null;
    selfScoreBadge.textContent = `Skor: ${me ? me.score : 0}`;
    if (leaderboardMode === "hof") return;
    if (hofStatsRow) hofStatsRow.classList.add("hidden");
    renderLeaderboardRows(sorted, "Belum ada pemain terhubung.", (p) => p.score ?? 0);
  }

  function resolveHttpLeaderboardUrl() {
    const httpApi = activeRouting.httpApiUrl || AWS_HTTP_API_URL;
    const hasAwsHttp = httpApi && !httpApi.includes("YOUR_HTTP_API_ID");
    if (hasAwsHttp && activeWsUrl.includes(".amazonaws.com")) {
      return `${httpApi.replace(/\/$/, "")}/leaderboard`;
    }
    const base = resolveControlBaseHttp();
    return base ? `${base}/api/leaderboard` : "";
  }

  async function refreshHallOfFame() {
    if (leaderboardMode !== "hof") return;
    const url = resolveHttpLeaderboardUrl();
    if (!url) {
      renderLeaderboardMessage("Endpoint Hall of Fame belum dikonfigurasi.");
      return;
    }

    renderLeaderboardMessage("Memuat Hall of Fame...");
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (leaderboardMode !== "hof") return;

      const rows = Array.isArray(data.hallOfFame) ? data.hallOfFame.slice(0, 10) : [];
      renderLeaderboardRows(
        rows,
        "Belum ada rekor Hall of Fame tersimpan.",
        (entry) => entry.highestScore ?? 0
      );

      if (hofStatsRow && data.stats) {
        hofStatsRow.textContent = `Total Event: ${data.stats.totalEvents || 0} • Koin Terkumpul: ${data.stats.totalCoinsCollected || 0}`;
        hofStatsRow.classList.remove("hidden");
      }
    } catch {
      if (leaderboardMode !== "hof") return;
      renderLeaderboardMessage("Hall of Fame sementara belum dapat dimuat.");
      if (hofStatsRow) hofStatsRow.classList.add("hidden");
    }
  }

  if (tabLiveLb && tabHofLb) {
    tabLiveLb.addEventListener("click", () => {
      leaderboardMode = "live";
      tabLiveLb.classList.add("active");
      tabLiveLb.setAttribute("aria-selected", "true");
      tabHofLb.classList.remove("active");
      tabHofLb.setAttribute("aria-selected", "false");
      updateLeaderboard();
    });
    tabHofLb.addEventListener("click", () => {
      leaderboardMode = "hof";
      tabHofLb.classList.add("active");
      tabHofLb.setAttribute("aria-selected", "true");
      tabLiveLb.classList.remove("active");
      tabLiveLb.setAttribute("aria-selected", "false");
      refreshHallOfFame();
    });
  }

  function triggerShake(durationSec = 0.12, magnitude = 3.5) {
    shakeTime = Math.max(shakeTime, durationSec);
    shakeMag = Math.max(shakeMag, magnitude);
  }

  function spawnRing(x, y, color, maxRadius = 46, duration = 0.42) {
    rings.push({ x, y, color, radius: 10, maxRadius, life: duration, maxLife: duration });
  }

  function spawnBurst(x, y, color, label = "", isBig = false) {
    const count = isBig ? 24 : 15;
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.35;
      const spd = (isBig ? 90 : 65) + Math.random() * (isBig ? 185 : 135);
      particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        size: isBig ? 3.8 : 3.0,
        life: isBig ? 0.58 : 0.46,
        maxLife: isBig ? 0.58 : 0.46,
        color,
      });
    }
    spawnRing(x, y, color, isBig ? 66 : 42, isBig ? 0.5 : 0.38);
    if (isBig) {
      spawnRing(x, y, "#ffffff", 48, 0.34);
    }
    if (label) {
      popups.push({ x, y: y - 12, text: label, color, life: 0.95, scale: isBig ? 1.22 : 1 });
    }
  }

  function upsertPlayer(p, isSelf = false) {
    const existing = players.get(p.id);
    if (existing) {
      existing.name = p.name;
      existing.color = p.color;
      existing.score = p.score ?? existing.score;
      existing.coinsCollected = p.coinsCollected ?? existing.coinsCollected;
      if (!isSelf) {
        existing.tx = p.x;
        existing.ty = p.y;
        existing.dir = p.dir ?? existing.dir;
        existing.boosting = Boolean(p.boosting);
      }
    } else {
      players.set(p.id, {
        ...p,
        tx: p.x,
        ty: p.y,
        dir: p.dir ?? 0,
        boosting: Boolean(p.boosting),
        trail: [],
      });
    }
  }

  function resolveClientPlatform() {
    if (window.location.protocol === "file:") return "android";
    if (isEmbeddedApp) {
      return /Android/i.test(navigator.userAgent) ? "android" : "desktop";
    }
    return "web";
  }

  function resolveActiveBackend() {
    if (!activeWsUrl) return "aws";
    if (activeWsUrl.includes(".amazonaws.com")) return "aws";
    if (
      activeRouting.primaryWsUrl &&
      activeWsUrl === activeRouting.primaryWsUrl &&
      activeWsUrl !== activeRouting.fallbackWsUrl
    ) {
      return "aws";
    }
    return "vps";
  }

  function sendPresence(offline = false) {
    const base = resolveControlBaseHttp();
    if (!base) return;
    const url = `${base}/api/presence`;
    const me = selfId ? players.get(selfId) : null;
    const payload = offline
      ? { sessionId: presenceSessionId, offline: true }
      : {
          sessionId: presenceSessionId,
          name: (me && me.name) || nameInput.value.trim() || "Player",
          color: (me && me.color) || selectedColor,
          score: (me && me.score) || 0,
          backend: resolveActiveBackend(),
          platform: resolveClientPlatform(),
        };
    const body = JSON.stringify(payload);
    if (offline && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
        return;
      } catch {
        // fall through to fetch
      }
    }
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: offline,
    }).catch(() => {});
  }

  function startPresenceHeartbeat() {
    if (presenceTimer) clearInterval(presenceTimer);
    sendPresence(false);
    presenceTimer = setInterval(() => {
      if (selfId && ws && ws.readyState === WebSocket.OPEN) {
        sendPresence(false);
      }
    }, 12000);
  }

  function stopPresenceHeartbeat(notifyOffline = true) {
    if (presenceTimer) {
      clearInterval(presenceTimer);
      presenceTimer = null;
    }
    if (notifyOffline && selfId) {
      sendPresence(true);
    }
  }

  window.addEventListener("pagehide", () => {
    if (selfId) sendPresence(true);
  });

  function handleServerMessage(msg) {
    switch (msg.type) {
      case "welcome": {
        selfId = msg.selfId;
        players.clear();
        coins.clear();
        pendingCollects.clear();
        (msg.players || []).forEach((p) => upsertPlayer(p, p.id === selfId));
        (msg.coins || []).forEach((c) => coins.set(c.id, c));
        lobbyOverlay.classList.add("hidden");
        setConnectionStatus("online", "Connected");
        appendChat("System", null, "Berhasil masuk arena! Kumpulkan koin & bintang sebanyak mungkin.", true);
        playTone(520, 0.14, "triangle", 0.08);
        updateLeaderboard();
        startPresenceHeartbeat();
        break;
      }
      case "player_joined": {
        if (msg.player && msg.player.id !== selfId) {
          upsertPlayer(msg.player, false);
          appendChat("System", null, `${msg.player.name} bergabung ke arena.`, true);
          updateLeaderboard();
        }
        break;
      }
      case "player_moved": {
        if (msg.id && msg.id !== selfId) {
          const p = players.get(msg.id);
          if (p) {
            p.tx = msg.x;
            p.ty = msg.y;
            p.dir = msg.dir ?? p.dir;
            p.boosting = Boolean(msg.boosting);
          }
        }
        break;
      }
      case "player_left": {
        const gone = players.get(msg.id);
        if (gone) {
          players.delete(msg.id);
          appendChat("System", null, `${gone.name} keluar dari arena.`, true);
          updateLeaderboard();
        }
        break;
      }
      case "coin_collected": {
        const oldCoin = coins.get(msg.coinId);
        coins.delete(msg.coinId);
        pendingCollects.delete(msg.coinId);
        if (msg.spawnedCoin) {
          coins.set(msg.spawnedCoin.id, msg.spawnedCoin);
        }
        const collector = players.get(msg.playerId);
        if (collector) {
          collector.score = msg.newScore;
          collector.coinsCollected = msg.coinsCollected;
          collector.eatPulseUntil = performance.now() + 280;
        }
        const style = COIN_STYLE[msg.kind] || COIN_STYLE.gold;
        const isBigLoot = msg.kind === "star" || msg.kind === "boost";
        if (oldCoin) {
          spawnBurst(oldCoin.x, oldCoin.y, style.color, style.label, isBigLoot);
        }
        if (msg.playerId === selfId) {
          const nowTs = performance.now();
          comboCount = nowTs < comboUntil ? comboCount + 1 : 1;
          comboUntil = nowTs + 3500;
          if (comboBadge && comboCountText) {
            if (comboCount >= 2) {
              comboCountText.textContent = `x${comboCount}`;
              comboBadge.classList.remove("hidden");
              comboBadge.style.animation = "none";
              void comboBadge.offsetWidth;
              comboBadge.style.animation = "";
            } else {
              comboBadge.classList.add("hidden");
            }
          }
          const baseFreq = msg.kind === "star" ? 780 : msg.kind === "gem" ? 640 : 520;
          const comboBoost = Math.min(240, (comboCount - 1) * 45);
          playTone(baseFreq + comboBoost, 0.11, "sine", 0.09);
          if (msg.kind === "star") {
            triggerShake(0.16, 4.2);
          }
          if (msg.kind === "boost") {
            turboUntil = nowTs + 3500;
            triggerShake(0.12, 3.0);
            appendChat("System", null, "Turbo aktif selama 3.5 detik!", true);
          }
        }
        if (msg.kind === "star") {
          appendChat("System", null, `${msg.playerName} meraih Mega Star (+50 pts)!`, true);
        }
        updateLeaderboard();
        break;
      }
      case "coin_missed": {
        coins.delete(msg.coinId);
        pendingCollects.delete(msg.coinId);
        break;
      }
      case "chat": {
        appendChat(msg.name, msg.color, msg.text, false, msg.id, msg.ts || Date.now());
        break;
      }
      case "pong": {
        const rtt = Math.max(1, Math.round(Date.now() - Number(msg.clientTs || Date.now())));
        setPillText(pingPill, `Ping: ${rtt} ms`);
        break;
      }
      case "error": {
        appendLog("err", msg.message || "Server error");
        break;
      }
      default:
        break;
    }
  }

  function disconnectClean() {
    connectAttemptId += 1;
    stopPresenceHeartbeat(true);
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.onopen = null;
      ws.close(1000, "Player left");
      ws = null;
    }
    selfId = null;
    activeWsUrl = "";
    comboCount = 0;
    comboUntil = 0;
    if (comboBadge) comboBadge.classList.add("hidden");
    players.clear();
    coins.clear();
    setConnectionStatus("offline", "Disconnected");
    setPillText(pingPill, "Ping: -- ms");
    lobbyOverlay.classList.remove("hidden");
    connectBtn.disabled = false;
    updateLeaderboard();
  }

  function tryConnectCandidate(attemptId, nickname, candidates, idx) {
    if (attemptId !== connectAttemptId) return;
    if (idx >= candidates.length) {
      disconnectClean();
      showLobbyError("Tidak dapat terhubung ke server game saat ini. Silakan coba lagi sebentar.");
      return;
    }

    const url = candidates[idx];
    let joined = false;
    let failedOver = false;
    let socket;

    const failOverNext = () => {
      if (failedOver || attemptId !== connectAttemptId) return;
      failedOver = true;
      clearTimeout(handshakeTimer);
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
      if (ws === socket) ws = null;
      tryConnectCandidate(attemptId, nickname, candidates, idx + 1);
    };

    const handshakeTimer = setTimeout(() => {
      if (!joined) failOverNext();
    }, 7000);

    try {
      socket = new WebSocket(url);
      ws = socket;
    } catch {
      failOverNext();
      return;
    }

    socket.onopen = () => {
      if (attemptId !== connectAttemptId) {
        socket.close();
        return;
      }
      activeWsUrl = url;
      sendWs({ action: "join", name: nickname, color: selectedColor });
      sendWs({ action: "ping", clientTs: Date.now() });
      pingTimer = setInterval(() => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ action: "ping", clientTs: Date.now() }));
        }
      }, 8000);
    };

    socket.onmessage = (evt) => {
      if (attemptId !== connectAttemptId) return;
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "welcome") {
          joined = true;
          clearTimeout(handshakeTimer);
        }
        handleServerMessage(msg);
      } catch {
        // ignore malformed frame
      }
    };

    socket.onerror = () => {
      if (!joined) {
        failOverNext();
      }
    };

    socket.onclose = () => {
      if (attemptId !== connectAttemptId) return;
      clearTimeout(handshakeTimer);
      if (!joined) {
        failOverNext();
      } else {
        disconnectClean();
      }
    };
  }

  joinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    ensureAudio();
    const nickname = nameInput.value.trim();
    if (!nickname) return;

    lobbyError.classList.add("hidden");
    localStorage.setItem("ws_game_name", nickname);

    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
    connectBtn.disabled = true;
    setConnectionStatus("connecting", "Connecting...");

    const attemptId = ++connectAttemptId;
    const policy = await fetchRoutingPolicy();
    if (attemptId !== connectAttemptId) return;

    const candidates = buildFailoverCandidates(policy);
    if (candidates.length === 0) {
      disconnectClean();
      showLobbyError("Server game belum tersedia saat ini.");
      return;
    }

    tryConnectCandidate(attemptId, nickname, candidates, 0);
  });

  disconnectBtn.addEventListener("click", () => {
    disconnectClean();
  });

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    sendWs({ action: "chat", text });
    chatInput.value = "";
    chatInput.blur();
  });

  function triggerDash() {
    const now = performance.now();
    if (!selfId || now < dashCooldownUntil) return;
    dashUntil = now + DASH_DURATION_MS;
    dashCooldownUntil = now + DASH_COOLDOWN_MS;
    const me = players.get(selfId);
    if (me) {
      spawnRing(me.x, me.y, "#22d3ee", 52, 0.34);
    }
    triggerShake(0.09, 2.4);
    playTone(320, 0.08, "sawtooth", 0.05);
  }

  dashBtn.addEventListener("click", triggerDash);

  window.addEventListener("keydown", (e) => {
    if (document.activeElement === chatInput || document.activeElement === nameInput) {
      if (e.key === "Escape") document.activeElement.blur();
      return;
    }
    const k = e.key.toLowerCase();
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) {
      e.preventDefault();
    }
    if (k === " " || e.key === "Shift") {
      triggerDash();
      return;
    }
    keys.add(k);
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.key.toLowerCase());
  });

  document.querySelectorAll("[data-dir]").forEach((btn) => {
    const dir = btn.dataset.dir;
    const start = (e) => {
      e.preventDefault();
      touchDirs.add(dir);
    };
    const end = (e) => {
      e.preventDefault();
      touchDirs.delete(dir);
    };
    btn.addEventListener("mousedown", start);
    btn.addEventListener("touchstart", start, { passive: false });
    btn.addEventListener("mouseup", end);
    btn.addEventListener("mouseleave", end);
    btn.addEventListener("touchend", end);
    btn.addEventListener("touchcancel", end);
  });

  function updateSimulation(dt, now) {
    const me = selfId ? players.get(selfId) : null;
    if (me) {
      let dx = 0;
      let dy = 0;
      if (keys.has("w") || keys.has("arrowup") || touchDirs.has("up")) dy -= 1;
      if (keys.has("s") || keys.has("arrowdown") || touchDirs.has("down")) dy += 1;
      if (keys.has("a") || keys.has("arrowleft") || touchDirs.has("left")) dx -= 1;
      if (keys.has("d") || keys.has("arrowright") || touchDirs.has("right")) dx += 1;

      const isDashing = now < dashUntil;
      const isTurbo = now < turboUntil;
      turboBadge.classList.toggle("hidden", !isTurbo);

      const cdRemain = Math.max(0, dashCooldownUntil - now);
      const chargePct = Math.round((1 - cdRemain / DASH_COOLDOWN_MS) * 100);
      dashFill.style.width = `${chargePct}%`;
      if (dashReadyState) {
        const isReady = cdRemain <= 0;
        dashReadyState.textContent = isReady ? "READY" : `${chargePct}%`;
        dashReadyState.classList.toggle("charging", !isReady);
      }

      if (comboCount > 0 && now >= comboUntil) {
        comboCount = 0;
        if (comboBadge) comboBadge.classList.add("hidden");
      }

      if (dx !== 0 || dy !== 0) {
        const len = Math.hypot(dx, dy);
        dx /= len;
        dy /= len;
        const speed = (isDashing ? DASH_SPEED : BASE_SPEED) * (isTurbo ? TURBO_MULT : 1);
        me.x = Math.max(22, Math.min(ARENA_W - 22, me.x + dx * speed * dt));
        me.y = Math.max(22, Math.min(ARENA_H - 22, me.y + dy * speed * dt));
        me.dir = Math.atan2(dy, dx);
        me.boosting = isDashing || isTurbo;
      } else {
        me.boosting = false;
      }

      const movedEnough =
        Math.hypot(me.x - lastSentPos.x, me.y - lastSentPos.y) > 2 ||
        me.boosting !== lastSentPos.boosting;

      if (movedEnough && now - lastMoveSentAt >= MOVE_SEND_INTERVAL_MS && ws?.readyState === WebSocket.OPEN) {
        lastMoveSentAt = now;
        lastSentPos = { x: me.x, y: me.y, boosting: me.boosting };
        ws.send(
          JSON.stringify({
            action: "move",
            x: Math.round(me.x),
            y: Math.round(me.y),
            dir: Number(me.dir.toFixed(2)),
            boosting: me.boosting,
          })
        );
      }

      // Coin collision check
      for (const coin of coins.values()) {
        const pendingAt = pendingCollects.get(coin.id) || 0;
        if (now - pendingAt < 1400) continue;
        if (Math.hypot(me.x - coin.x, me.y - coin.y) <= PICKUP_RADIUS) {
          pendingCollects.set(coin.id, now);
          sendWs({
            action: "collect",
            coinId: coin.id,
            x: Math.round(me.x),
            y: Math.round(me.y),
          });
        }
      }
    }

    // Smooth remote player interpolation, Pac-Man chomp phase & neon motion trails
    const alpha = Math.min(1, dt * 14);
    for (const p of players.values()) {
      if (p.id !== selfId) {
        p.x += (p.tx - p.x) * alpha;
        p.y += (p.ty - p.y) * alpha;
      }
      const stepDist = Math.hypot(p.x - (p.prevX ?? p.x), p.y - (p.prevY ?? p.y));
      p.prevX = p.x;
      p.prevY = p.y;
      p.isMoving = stepDist > 0.35;
      const chompSpeed = p.isMoving ? (p.boosting ? 24 : 15) : 5.5;
      p.chompPhase = (p.chompPhase || 0) + dt * chompSpeed;

      if (!p.trail) p.trail = [];
      const last = p.trail[p.trail.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 4.5) {
        p.trail.push({ x: p.x, y: p.y, boosting: p.boosting });
        const maxLen = p.boosting ? 13 : 8;
        while (p.trail.length > maxLen) p.trail.shift();
      } else if (p.trail.length > 0 && !p.boosting) {
        p.trail.shift();
      }
    }

    // Drift ambient stars
    for (const st of ambientStars) {
      st.y -= st.spd * dt;
      if (st.y < -4) st.y = ARENA_H + 4;
    }

    // Screen shake decay
    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
      if (shakeTime === 0) shakeMag = 0;
    }

    // Particles, shockwave rings & popups
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.94;
      pt.vy *= 0.94;
      pt.life -= dt;
      if (pt.life <= 0) particles.splice(i, 1);
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      const rg = rings[i];
      rg.life -= dt;
      if (rg.life <= 0) {
        rings.splice(i, 1);
      } else {
        const progress = 1 - rg.life / rg.maxLife;
        rg.radius = 10 + (rg.maxRadius - 10) * (1 - Math.pow(1 - progress, 3));
      }
    }
    for (let i = popups.length - 1; i >= 0; i--) {
      const pp = popups[i];
      pp.y -= 38 * dt;
      pp.life -= dt;
      if (pp.life <= 0) popups.splice(i, 1);
    }
  }

  function drawStar(x, y, spikes, outerR, innerR) {
    let rot = (Math.PI / 2) * 3;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(x, y - outerR);
    for (let i = 0; i < spikes; i++) {
      ctx.lineTo(x + Math.cos(rot) * outerR, y + Math.sin(rot) * outerR);
      rot += step;
      ctx.lineTo(x + Math.cos(rot) * innerR, y + Math.sin(rot) * innerR);
      rot += step;
    }
    ctx.closePath();
  }

  function drawLightningIcon(x, y, size) {
    ctx.beginPath();
    ctx.moveTo(x + size * 0.15, y - size * 0.65);
    ctx.lineTo(x - size * 0.45, y + size * 0.08);
    ctx.lineTo(x - size * 0.02, y + size * 0.08);
    ctx.lineTo(x - size * 0.2, y + size * 0.65);
    ctx.lineTo(x + size * 0.45, y - size * 0.08);
    ctx.lineTo(x + size * 0.02, y - size * 0.08);
    ctx.closePath();
  }

  function drawCrown(x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = "#fbbf24";
    ctx.shadowColor = "rgba(251, 191, 36, 0.85)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(-8, 4);
    ctx.lineTo(-9, -4);
    ctx.lineTo(-4, 0);
    ctx.lineTo(0, -6);
    ctx.lineTo(4, 0);
    ctx.lineTo(9, -4);
    ctx.lineTo(8, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawCollectible(coin, now, pulse) {
    const style = COIN_STYLE[coin.kind] || COIN_STYLE.gold;
    ctx.save();
    ctx.translate(coin.x, coin.y);
    ctx.shadowColor = style.glow;
    ctx.shadowBlur = 20;

    if (coin.kind === "star") {
      ctx.rotate(now * 0.002);
      const outer = style.r + pulse * 0.55;
      drawStar(0, 0, 5, outer, outer * 0.48);
      ctx.fillStyle = style.color;
      ctx.fill();
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Orbiting sparkles
      ctx.shadowBlur = 0;
      for (let i = 0; i < 3; i++) {
        const a = now * 0.004 + (i * Math.PI * 2) / 3;
        ctx.fillStyle = "#fdf2f8";
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (outer + 6), Math.sin(a) * (outer + 6), 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (coin.kind === "gem") {
      ctx.rotate(Math.PI / 4 + Math.sin(now * 0.003) * 0.18);
      const s = style.r + pulse * 0.4;
      ctx.fillStyle = style.color;
      ctx.fillRect(-s * 0.72, -s * 0.72, s * 1.44, s * 1.44);
      ctx.strokeStyle = "#a7f3d0";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-s * 0.72, -s * 0.72, s * 1.44, s * 1.44);
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.fillRect(-s * 0.45, -s * 0.45, s * 0.45, s * 0.45);
    } else if (coin.kind === "boost") {
      const r = style.r + pulse * 0.35;
      ctx.beginPath();
      ctx.arc(0, 0, r + 4.5, now * 0.004, now * 0.004 + Math.PI * 1.35);
      ctx.strokeStyle = "rgba(34, 211, 238, 0.75)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = style.color;
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.fillStyle = "#04131e";
      drawLightningIcon(0, 0, r * 1.05);
      ctx.fill();
    } else {
      const r = style.r + pulse * 0.35;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = style.color;
      ctx.fill();
      ctx.strokeStyle = "#fef3c7";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(-r * 0.25, -r * 0.25, r * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx.fill();
    }
    ctx.restore();
  }

  function renderArena(now) {
    ctx.save();
    if (shakeTime > 0) {
      const ox = (Math.random() - 0.5) * 2 * shakeMag;
      const oy = (Math.random() - 0.5) * 2 * shakeMag;
      ctx.translate(ox, oy);
    }

    // Deep space radial background
    const bgGrad = ctx.createRadialGradient(
      ARENA_W * 0.5,
      ARENA_H * 0.45,
      40,
      ARENA_W * 0.5,
      ARENA_H * 0.5,
      ARENA_W * 0.7
    );
    bgGrad.addColorStop(0, "#0b142c");
    bgGrad.addColorStop(0.55, "#060b19");
    bgGrad.addColorStop(1, "#03060f");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);

    // Subtle drifting stardust
    for (const st of ambientStars) {
      const twinkle = 0.22 + 0.28 * Math.sin(now * 0.002 + st.phase);
      ctx.fillStyle = `rgba(148, 197, 255, ${twinkle.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Layered cyber grid + glowing intersection nodes
    ctx.lineWidth = 1;
    for (let gx = 48; gx < ARENA_W; gx += 48) {
      ctx.strokeStyle = gx % 192 === 0 ? "rgba(56, 189, 248, 0.13)" : "rgba(56, 189, 248, 0.055)";
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, ARENA_H);
      ctx.stroke();
    }
    for (let gy = 48; gy < ARENA_H; gy += 48) {
      ctx.strokeStyle = gy % 192 === 0 ? "rgba(56, 189, 248, 0.13)" : "rgba(56, 189, 248, 0.055)";
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(ARENA_W, gy);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(56, 189, 248, 0.24)";
    for (let gx = 96; gx < ARENA_W; gx += 96) {
      for (let gy = 96; gy < ARENA_H; gy += 96) {
        ctx.fillRect(gx - 1.5, gy - 1.5, 3, 3);
      }
    }

    // Arena corner brackets
    ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
    ctx.lineWidth = 2;
    const bLen = 22;
    const pad = 12;
    [
      [pad, pad, 1, 1],
      [ARENA_W - pad, pad, -1, 1],
      [pad, ARENA_H - pad, 1, -1],
      [ARENA_W - pad, ARENA_H - pad, -1, -1],
    ].forEach(([cx, cy, sx, sy]) => {
      ctx.beginPath();
      ctx.moveTo(cx + sx * bLen, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * bLen);
      ctx.stroke();
    });

    // Draw Coins (or ambient demo coins behind lobby)
    const pulse = Math.sin(now * 0.0055) * 2.2;
    const coinsToRender = coins.size > 0 ? Array.from(coins.values()) : !selfId ? demoCoins : [];
    for (const coin of coinsToRender) {
      drawCollectible(coin, now, pulse);
    }

    // Draw Shockwave Rings
    for (const rg of rings) {
      const alpha = Math.max(0, rg.life / rg.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha * 0.75;
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = 2.6 * alpha + 0.6;
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, rg.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw Particles
    for (const pt of particles) {
      const ratio = Math.max(0, pt.life / pt.maxLife);
      ctx.save();
      ctx.globalAlpha = ratio;
      ctx.shadowColor = pt.color;
      ctx.shadowBlur = 10;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (pt.size || 3.2) * (0.4 + 0.6 * ratio), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Identify #1 leader (score > 0) for crown emblem
    let leaderId = null;
    let topScore = 0;
    for (const p of players.values()) {
      if (p.score > topScore) {
        topScore = p.score;
        leaderId = p.id;
      }
    }

    // Draw Players
    for (const p of players.values()) {
      const isSelf = p.id === selfId;

      // Motion comet trail
      if (p.trail && p.trail.length > 1) {
        for (let i = 0; i < p.trail.length; i++) {
          const t = p.trail[i];
          const frac = (i + 1) / p.trail.length;
          ctx.save();
          ctx.globalAlpha = frac * (t.boosting ? 0.42 : 0.22);
          ctx.fillStyle = t.boosting ? "#22d3ee" : p.color;
          ctx.beginPath();
          ctx.arc(t.x, t.y, PLAYER_RADIUS * (0.38 + 0.45 * frac), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      ctx.save();

      if (p.boosting) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, PLAYER_RADIUS + 7 + Math.sin(now * 0.03) * 1.5, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(34, 211, 238, 0.85)";
        ctx.lineWidth = 3;
        ctx.shadowColor = "#22d3ee";
        ctx.shadowBlur = 16;
        ctx.stroke();
      }

      // Animated Neon Pac-Man character (mouth opens & closes)
      const osc = 0.5 - 0.5 * Math.cos(p.chompPhase || 0);
      const isEating = Boolean(p.eatPulseUntil && now < p.eatPulseUntil);
      const mouthAngle = isEating
        ? 0.1 + 0.62 * osc
        : p.isMoving
          ? 0.05 + 0.6 * osc
          : 0.14 + 0.24 * osc;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.dir || 0);

      ctx.shadowColor = p.color;
      ctx.shadowBlur = isSelf ? 24 : 14;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, PLAYER_RADIUS, mouthAngle, Math.PI * 2 - mouthAngle);
      ctx.closePath();
      ctx.fill();

      // Inner radial specular highlight
      ctx.shadowBlur = 0;
      const orbShine = ctx.createRadialGradient(-4, -5, 2, 0, 0, PLAYER_RADIUS);
      orbShine.addColorStop(0, "rgba(255, 255, 255, 0.52)");
      orbShine.addColorStop(0.55, "rgba(255, 255, 255, 0.06)");
      orbShine.addColorStop(1, "rgba(0, 0, 0, 0.28)");
      ctx.fillStyle = orbShine;
      ctx.fill();

      ctx.lineWidth = isSelf ? 2.6 : 1.9;
      ctx.strokeStyle = isSelf ? "#ffffff" : "rgba(255,255,255,0.62)";
      ctx.lineJoin = "round";
      ctx.stroke();

      // Expressive Pac-Man eye (always upright on the upper half of head)
      const facingLeft = Math.cos(p.dir || 0) < 0;
      const eyeY = facingLeft ? 7.2 : -7.2;
      ctx.fillStyle = "#060b18";
      ctx.beginPath();
      ctx.arc(3.2, eyeY, 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
      ctx.beginPath();
      ctx.arc(4.2, eyeY + (facingLeft ? 1.0 : -1.0), 1.05, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Leader Crown
      if (p.id === leaderId && topScore > 0) {
        drawCrown(p.x, p.y - PLAYER_RADIUS - 27);
      }

      // High-contrast Pill Label
      const tag = `${p.name} · ${p.score}`;
      ctx.font = isSelf ? "700 12px 'Space Grotesk', sans-serif" : "600 11.5px 'Space Grotesk', sans-serif";
      const tw = ctx.measureText(tag).width;
      const pillW = tw + 14;
      const pillH = 20;
      const px = p.x - pillW / 2;
      const py = p.y - PLAYER_RADIUS - 25;
      ctx.fillStyle = isSelf ? "rgba(8, 17, 36, 0.88)" : "rgba(6, 11, 24, 0.78)";
      ctx.strokeStyle = isSelf ? "rgba(56, 189, 248, 0.65)" : "rgba(148, 163, 184, 0.3)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(px, py, pillW, pillH, 999);
      } else {
        const rr = pillH / 2;
        ctx.moveTo(px + rr, py);
        ctx.lineTo(px + pillW - rr, py);
        ctx.arcTo(px + pillW, py, px + pillW, py + rr, rr);
        ctx.arcTo(px + pillW, py + pillH, px + pillW - rr, py + pillH, rr);
        ctx.lineTo(px + rr, py + pillH);
        ctx.arcTo(px, py + pillH, px, py + rr, rr);
        ctx.arcTo(px, py, px + rr, py, rr);
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(tag, p.x, py + pillH / 2 + 0.5);

      ctx.restore();
    }

    // Draw Score Popups
    for (const pp of popups) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, Math.max(0, pp.life * 1.2));
      ctx.shadowColor = pp.color;
      ctx.shadowBlur = 12;
      ctx.font = `800 ${Math.round(15 * (pp.scale || 1))}px 'Orbitron', sans-serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = pp.color;
      ctx.fillText(pp.text, pp.x, pp.y);
      ctx.restore();
    }

    ctx.restore();
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    updateSimulation(dt, now);
    renderArena(now);
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
})();
