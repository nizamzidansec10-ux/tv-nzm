let playlists = [];
try {
  playlists = JSON.parse(localStorage.getItem("my_tv_groups_v1")) || [];
} catch (e) {}

if (!playlists.length) {
  playlists = [
    {
      id: "default-demo",
      name: "Demo",
      url: "",
      channels: [
        { name: "Test Stream HD", group: "DEMO TV", logo: "", url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", referer: "", userAgent: "" }
      ]
    }
  ];
}

let favorites = [];
try {
  favorites = JSON.parse(localStorage.getItem("my_tv_favs_v1")) || [];
} catch (e) {}

let activeGroupId = "all";
let visibleChannels = [];
let displayLimit = 80;
let currentChannelUrl = "";
let focusedPos = 0;
let qualityMode = "auto";
let hls = null, hideTimer = null, isTouching = false, isScreenLocked = false, netRetryCount = 0;

const video = document.getElementById("videoPlayer");
const playerSection = document.getElementById("playerSection");
const playerHeaderOverlay = document.getElementById("playerHeaderOverlay");
const playerControls = document.getElementById("playerControls");
const groupSelect = document.getElementById("groupSelect");
const channelListEl = document.getElementById("channelList");
const searchBox = document.getElementById("searchBox");
const osdBadge = document.getElementById("osdBadge");

const ICON_EXPAND = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`;
const ICON_SHRINK = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>`;

document.getElementById("btnFullscreen").innerHTML = ICON_EXPAND;

// Ketuk badge LIVE di pojok kiri atas video untuk ganti mode hemat/HD
osdBadge.style.cursor = "pointer";
osdBadge.title = "Ketuk untuk ubah kualitas (Auto / Hemat / HD)";
osdBadge.addEventListener("click", (e) => {
  e.stopPropagation();
  cycleQuality();
});

function cycleQuality() {
  if (qualityMode === "auto") {
    qualityMode = "low";
    osdBadge.textContent = "HEMAT";
    if (hls) hls.currentLevel = 0;
  } else if (qualityMode === "low") {
    qualityMode = "high";
    osdBadge.textContent = "HD";
    if (hls && hls.levels && hls.levels.length) hls.currentLevel = hls.levels.length - 1;
  } else {
    qualityMode = "auto";
    osdBadge.textContent = "LIVE";
    if (hls) hls.currentLevel = -1;
  }
  showPlayerOverlays();
}

// === 1. EDITOR WARNA BACKGROUND & TEMA ===
const defaultTheme = {
  bgMain: "#062411",
  bgCard: "#113b20",
  accent: "#34d399",
  videoFit: "contain",
  ticker: "Selamat datang di TV NZMA • Ketuk badge LIVE untuk mode HEMAT kuota, atau ikon 🎨 untuk ganti warna."
};

const themePresets = {
  green:  { bgMain: "#062411", bgCard: "#113b20", accent: "#34d399" },
  amoled: { bgMain: "#09090b", bgCard: "#18181b", accent: "#e11d48" },
  blue:   { bgMain: "#08162b", bgCard: "#102749", accent: "#38bdf8" },
  red:    { bgMain: "#260812", bgCard: "#3f1120", accent: "#fb7185" },
  purple: { bgMain: "#190a2e", bgCard: "#2b134d", accent: "#c084fc" }
};

function applyTheme(cfg) {
  document.documentElement.style.setProperty("--bg-main", cfg.bgMain);
  document.documentElement.style.setProperty("--bg-card", cfg.bgCard);
  document.documentElement.style.setProperty("--accent", cfg.accent);
  document.documentElement.style.setProperty("--video-fit", cfg.videoFit || "contain");
  document.getElementById("tickerText").textContent = cfg.ticker || defaultTheme.ticker;
}

function applyPreset(key) {
  const p = themePresets[key];
  if (!p) return;
  document.getElementById("cfgBgMain").value = p.bgMain;
  document.getElementById("cfgBgCard").value = p.bgCard;
  document.getElementById("cfgAccent").value = p.accent;
  previewTheme();
}

function getFormTheme() {
  return {
    bgMain: document.getElementById("cfgBgMain").value,
    bgCard: document.getElementById("cfgBgCard").value,
    accent: document.getElementById("cfgAccent").value,
    videoFit: document.getElementById("cfgVideoFit").value,
    ticker: document.getElementById("cfgTicker").value.trim() || defaultTheme.ticker
  };
}

function previewTheme() { applyTheme(getFormTheme()); }

function loadSavedTheme() {
  let saved = defaultTheme;
  try {
    saved = { ...defaultTheme, ...(JSON.parse(localStorage.getItem("my_tv_theme_v2")) || {}) };
  } catch (e) {}
  applyTheme(saved);
  document.getElementById("cfgBgMain").value = saved.bgMain;
  document.getElementById("cfgBgCard").value = saved.bgCard;
  document.getElementById("cfgAccent").value = saved.accent;
  document.getElementById("cfgVideoFit").value = saved.videoFit;
  document.getElementById("cfgTicker").value = saved.ticker;
}

function saveTheme() {
  const cfg = getFormTheme();
  try { localStorage.setItem("my_tv_theme_v2", JSON.stringify(cfg)); } catch (e) {}
  applyTheme(cfg);
  closeThemeModal();
}

function resetTheme() {
  localStorage.removeItem("my_tv_theme_v2");
  loadSavedTheme();
}

function openThemeModal() { clearTimeout(hideTimer); document.getElementById("themeModal").style.display = "flex"; }
function closeThemeModal() { document.getElementById("themeModal").style.display = "none"; resetHideTimer(); }

// === 2. KONTROL PEMUTAR & AUTO FULLSCREEN LANDSCAPE ===
function showPlayerOverlays() {
  if (isScreenLocked) {
    document.getElementById("btnUnlock").style.display = "block";
    resetHideTimer();
    return;
  }
  playerHeaderOverlay.classList.remove("hidden");
  playerControls.classList.remove("hidden");
  resetHideTimer();
}

function hidePlayerOverlays() {
  if (isTouching || isAnyModalOpen()) return;
  playerHeaderOverlay.classList.add("hidden");
  playerControls.classList.add("hidden");
  document.getElementById("btnUnlock").style.display = "none";
}

function resetHideTimer() {
  clearTimeout(hideTimer);
  if (isTouching) return;
  hideTimer = setTimeout(hidePlayerOverlays, 3000);
}

function toggleLock() {
  isScreenLocked = !isScreenLocked;
  if (isScreenLocked) {
    playerHeaderOverlay.classList.add("hidden");
    playerControls.classList.add("hidden");
    document.getElementById("btnUnlock").style.display = "block";
    resetHideTimer();
  } else {
    document.getElementById("btnUnlock").style.display = "none";
    showPlayerOverlays();
  }
}

function toggleMute() {
  video.muted = !video.muted;
  if (!video.muted) video.volume = 1.0;
  document.getElementById("btnMute").textContent = video.muted ? "🔇" : "🔊";
  showPlayerOverlays();
}

function togglePlayPause() {
  if (video.paused) {
    video.play().catch(() => {});
    document.getElementById("btnPlayPause").textContent = "⏸";
  } else {
    video.pause();
    document.getElementById("btnPlayPause").textContent = "▶";
  }
  showPlayerOverlays();
}

async function toggleFullscreenMode() {
  const willBeFs = !document.body.classList.contains("is-fullscreen");
  const btn = document.getElementById("btnFullscreen");

  if (willBeFs) {
    document.body.classList.add("is-fullscreen");
    btn.innerHTML = ICON_SHRINK;

    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
    } catch (e) {}

    try {
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape");
      }
    } catch (e) {}

    setTimeout(() => {
      if (document.body.classList.contains("is-fullscreen") && window.innerHeight > window.innerWidth) {
        document.body.classList.add("force-landscape-rotate");
      }
    }, 300);
  } else {
    exitFullscreenMode();
  }
  showPlayerOverlays();
}

function exitFullscreenMode() {
  document.body.classList.remove("is-fullscreen", "force-landscape-rotate");
  document.getElementById("btnFullscreen").innerHTML = ICON_EXPAND;

  try {
    if (screen.orientation && screen.orientation.unlock) {
      screen.orientation.unlock();
    }
  } catch (e) {}

  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch (e) {}
}

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && document.body.classList.contains("is-fullscreen")) {
    exitFullscreenMode();
  }
});

window.addEventListener("resize", () => {
  if (document.body.classList.contains("is-fullscreen") && window.innerWidth > window.innerHeight) {
    document.body.classList.remove("force-landscape-rotate");
  }
});

function prevChannel() {
  if (!visibleChannels.length) return;
  const total = visibleChannels.length;
  playVisibleIndex((focusedPos - 1 + total) % total);
}

function nextChannel() {
  if (!visibleChannels.length) return;
  const total = visibleChannels.length;
  playVisibleIndex((focusedPos + 1) % total);
}

// === 3. GRUP, FAVORIT & DAFTAR KARTU CHANNEL RINGAN ===
function savePlaylistsToStorage() {
  try {
    const slim = playlists.map(g => ({ ...g, channels: g.channels.slice(0, 400) }));
    localStorage.setItem("my_tv_groups_v1", JSON.stringify(slim));
  } catch (e) {}
}

function saveFavorites() {
  try { localStorage.setItem("my_tv_favs_v1", JSON.stringify(favorites)); } catch (e) {}
}

function toggleFavorite(ch, e) {
  if (e) e.stopPropagation();
  const idx = favorites.findIndex(f => f.url === ch.url);
  if (idx >= 0) favorites.splice(idx, 1);
  else favorites.push(ch);
  saveFavorites();
  renderGroupDropdown();
  renderChannelList(true);
}

function renderGroupDropdown() {
  groupSelect.innerHTML = "";

  const optAll = document.createElement("option");
  optAll.value = "all";
  optAll.textContent = "SEMUA";
  groupSelect.appendChild(optAll);

  const optFav = document.createElement("option");
  optFav.value = "fav";
  optFav.textContent = `★ FAVORIT (${favorites.length})`;
  groupSelect.appendChild(optFav);

  playlists.forEach(grp => {
    const opt = document.createElement("option");
    opt.value = grp.id;
    opt.textContent = `${grp.name.toUpperCase()} (${grp.channels.length})`;
    groupSelect.appendChild(opt);
  });

  groupSelect.value = activeGroupId;
  const delBtn = document.getElementById("btnDelGroup");
  if (activeGroupId !== "all" && activeGroupId !== "fav" && playlists.length > 1) {
    delBtn.classList.remove("hidden");
  } else {
    delBtn.classList.add("hidden");
  }
}

function onGroupSelectChange() {
  activeGroupId = groupSelect.value;
  focusedPos = 0;
  displayLimit = 80;
  renderGroupDropdown();
  renderChannelList();
  showPlayerOverlays();
}

function deleteActiveGroup() {
  playlists = playlists.filter(g => g.id !== activeGroupId);
  activeGroupId = "all";
  displayLimit = 80;
  savePlaylistsToStorage();
  renderGroupDropdown();
  renderChannelList();
}

function toggleSearch() {
  const wrap = document.getElementById("searchWrap");
  wrap.classList.toggle("hidden");
  if (!wrap.classList.contains("hidden")) searchBox.focus();
  else { searchBox.value = ""; displayLimit = 80; renderChannelList(); }
}

function renderChannelList(keepLimit = false) {
  if (!keepLimit) displayLimit = 80;
  const q = searchBox.value.toLowerCase().trim();
  visibleChannels = [];

  if (activeGroupId === "fav") {
    favorites.forEach(ch => {
      if (!q || ch.name.toLowerCase().includes(q)) visibleChannels.push({ ...ch, parentGroup: "FAVORIT" });
    });
  } else {
    const targets = activeGroupId === "all" ? playlists : playlists.filter(g => g.id === activeGroupId);
    targets.forEach(grp => {
      grp.channels.forEach(ch => {
        if (!q || ch.name.toLowerCase().includes(q) || (ch.group && ch.group.toLowerCase().includes(q))) {
          visibleChannels.push({ ...ch, parentGroup: grp.name });
        }
      });
    });
  }

  const frag = document.createDocumentFragment();
  const limit = Math.min(visibleChannels.length, displayLimit);

  for (let pos = 0; pos < limit; pos++) {
    const ch = visibleChannels[pos];
    const li = document.createElement("li");
    li.className = "channel-card";
    li.dataset.pos = pos;
    li.dataset.url = ch.url;

    const logoBox = document.createElement("div");
    logoBox.className = "ch-logo-box";
    if (ch.logo) {
      const img = document.createElement("img");
      img.src = ch.logo;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => { logoBox.innerHTML = `<span class="ch-logo-fallback">📺<br>TV</span>`; };
      logoBox.appendChild(img);
    } else {
      logoBox.innerHTML = `<span class="ch-logo-fallback">📺<br>${String(pos + 1).padStart(2, "0")}</span>`;
    }

    const meta = document.createElement("div");
    meta.className = "ch-meta";
    const subText = ch.group || ch.parentGroup || "LIVE TV";
    meta.innerHTML = `<div class="ch-name">${ch.name}</div><div class="ch-sub">${subText}</div>`;

    const isFav = favorites.some(f => f.url === ch.url);
    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = "fav-btn" + (isFav ? " is-fav" : "");
    favBtn.textContent = isFav ? "★" : "☆";
    favBtn.onclick = (e) => toggleFavorite(ch, e);

    li.appendChild(logoBox);
    li.appendChild(meta);
    li.appendChild(favBtn);
    li.onclick = () => { focusedPos = pos; playVisibleIndex(pos); };
    frag.appendChild(li);
  }

  if (visibleChannels.length > limit) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.style.cssText = "width:100%;padding:12px;border-radius:12px;border:1px solid var(--accent);background:var(--bg-card);color:#fff;font-weight:700;cursor:pointer;margin-top:4px;";
    moreBtn.textContent = `Muat lebih banyak (${visibleChannels.length - limit} channel lagi)`;
    moreBtn.onclick = () => {
      displayLimit += 80;
      renderChannelList(true);
    };
    frag.appendChild(moreBtn);
  }

  channelListEl.innerHTML = "";
  channelListEl.appendChild(frag);
  updateHighlight();
}

function updateHighlight() {
  const items = channelListEl.children;
  for (let i = 0; i < items.length; i++) {
    const el = items[i];
    if (!el.dataset.pos) continue;
    const isFocused = Number(el.dataset.pos) === focusedPos;
    el.classList.toggle("active", el.dataset.url === currentChannelUrl);
    el.classList.toggle("focused", isFocused);
    if (isFocused) el.scrollIntoView({ block: "nearest" });
  }
}

// === 4. PARSER & TAMBAH PLAYLIST ===
function normalizeUrl(raw) {
  let u = raw.trim().replace(/^https?:\/\//i, m => m.toLowerCase());
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  return u;
}

function parseM3U(rawText) {
  const lines = rawText.split(/\r?\n/);
  const parsed = [];
  let name = null, group = "", logo = "", referer = "", userAgent = "";
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const gm = line.match(/group-title="([^"]*)"/i);
      group = gm ? gm[1].trim() : "";
      const lm = line.match(/tvg-logo="([^"]*)"/i);
      logo = lm ? lm[1].trim() : "";
      const ci = line.lastIndexOf(",");
      name = ci !== -1 ? line.slice(ci + 1).trim() : "";
    } else if (line.startsWith("#EXTVLCOPT:http-referrer=")) {
      referer = line.split("=").slice(1).join("=").trim();
    } else if (line.startsWith("#EXTVLCOPT:http-user-agent=")) {
      userAgent = line.split("=").slice(1).join("=").trim();
    } else if (line.startsWith("#")) {
      continue;
    } else if (/^https?:\/\//i.test(line)) {
      parsed.push({ name: name || `Channel ${parsed.length + 1}`, group, logo, url: normalizeUrl(line), referer, userAgent });
      name = null; group = ""; logo = ""; referer = ""; userAgent = "";
    }
  }
  return parsed;
}

function showM3uFeedback(msg) {
  const fb = document.getElementById("m3uFeedback");
  fb.textContent = msg;
  fb.style.display = "block";
}

function openM3uModal() {
  clearTimeout(hideTimer);
  document.getElementById("m3uGroupName").value = "";
  document.getElementById("m3uUrlInput").value = "";
  document.getElementById("m3uTextInput").value = "";
  document.getElementById("m3uFeedback").style.display = "none";
  document.getElementById("m3uModal").style.display = "flex";
}
function closeM3uModal() { document.getElementById("m3uModal").style.display = "none"; resetHideTimer(); }

function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!document.getElementById("m3uGroupName").value.trim()) {
    document.getElementById("m3uGroupName").value = file.name.replace(/\.[^/.]+$/, "");
  }
  const reader = new FileReader();
  reader.onload = ev => {
    document.getElementById("m3uTextInput").value = ev.target.result;
    showM3uFeedback(`File "${file.name}" terbaca. Klik Buat Grup.`);
  };
  reader.readAsText(file);
}

async function addNewGroup() {
  let customName = document.getElementById("m3uGroupName").value.trim();
  let urlInput = document.getElementById("m3uUrlInput").value.trim();
  const textInput = document.getElementById("m3uTextInput").value.trim();

  if (!urlInput && /^https?:\/\/\S+$/i.test(textInput)) urlInput = textInput;

  let parsed = [], isSingleStream = false;

  if (urlInput) {
    urlInput = normalizeUrl(urlInput);
    const looksLikeM3u8 = /\.m3u8(\?|$)/i.test(urlInput);
    const fallbackName = customName || urlInput.split("/").pop().split("?")[0].replace(/\.m3u8?$/i, "") || `Grup ${playlists.length + 1}`;

    showM3uFeedback("Memeriksa link siaran...");
    try {
      const res = await fetch(urlInput);
      if (!res.ok) return showM3uFeedback(`Link mati atau ditolak server (Error ${res.status}).`);
      const rawM3u = await res.text();
      if (/#EXT-X-(STREAM-INF|TARGETDURATION|VERSION)/i.test(rawM3u)) {
        isSingleStream = true;
        parsed = [{ name: fallbackName, group: fallbackName, logo: "", url: urlInput, referer: "", userAgent: "" }];
      } else {
        parsed = parseM3U(rawM3u);
        if (!parsed.length && looksLikeM3u8) {
          isSingleStream = true;
          parsed = [{ name: fallbackName, group: fallbackName, url: urlInput, referer: "", userAgent: "" }];
        }
      }
    } catch (err) {
      if (looksLikeM3u8) {
        isSingleStream = true;
        parsed = [{ name: fallbackName, group: fallbackName, url: urlInput, referer: "", userAgent: "" }];
      } else {
        return showM3uFeedback("Gagal mengunduh link (pastikan URL utuh & aktif).");
      }
    }
    if (!customName) customName = fallbackName;
  } else {
    if (!textInput) return showM3uFeedback("Masukkan link .m3u/.m3u8 atau tempel teks #EXTM3U.");
    parsed = parseM3U(textInput);
    if (!customName) customName = `Grup ${playlists.length + 1}`;
  }

  if (!parsed.length) return showM3uFeedback("Tidak ditemukan daftar channel di dalamnya.");
  if (playlists.length === 1 && playlists[0].id === "default-demo") playlists = [];

  const newGroup = {
    id: "grp-" + Date.now(),
    name: customName,
    url: urlInput || "",
    isSingleStream,
    channels: parsed
  };

  playlists.push(newGroup);
  savePlaylistsToStorage();
  closeM3uModal();
  activeGroupId = newGroup.id;
  displayLimit = 80;
  renderGroupDropdown();
  renderChannelList();
  if (visibleChannels.length > 0) playVisibleIndex(0);
}

async function syncGroups() {
  const targets = playlists.filter(g => g.url && !g.isSingleStream);
  if (!targets.length) return;
  document.getElementById("osdStatus").textContent = "Memperbarui...";
  showPlayerOverlays();
  for (const grp of targets) {
    try {
      const res = await fetch(grp.url + "?t=" + Date.now());
      const parsed = parseM3U(await res.text());
      if (parsed.length > 0) grp.channels = parsed;
    } catch (e) {}
  }
  savePlaylistsToStorage();
  renderGroupDropdown();
  renderChannelList();
  document.getElementById("osdStatus").textContent = "● LIVE";
}

// === 5. PEMUTAR HLS FAST-START (ANTI BUFFERING LAMA) ===
function destroyHls() {
  if (hls) {
    try {
      hls.stopLoad();
      hls.detachMedia();
      hls.destroy();
    } catch (e) {}
    hls = null;
  }
}

function playVisibleIndex(pos) {
  const ch = visibleChannels[pos];
  if (!ch) return;
  focusedPos = pos;
  currentChannelUrl = ch.url;
  netRetryCount = 0;

  if (window.AndroidBridge && window.AndroidBridge.setHeaders) {
    window.AndroidBridge.setHeaders(ch.referer || "", ch.userAgent || "");
  }

  updateHighlight();
  document.getElementById("osdChannelName").textContent = ch.name;
  document.getElementById("osdStatus").textContent = "Memuat cepat...";
  showPlayerOverlays();

  destroyHls();
  video.pause();
  video.removeAttribute("src");

  if (Hls.isSupported()) {
    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      startLevel: 0,
      startFragPrefetch: true,
      maxBufferLength: 6,
      maxMaxBufferLength: 14,
      backBufferLength: 4,
      abrEwmaDefaultEstimate: 350000,
      manifestLoadingTimeOut: 6000,
      manifestLoadingMaxRetry: 1,
      levelLoadingTimeOut: 6000,
      fragLoadingTimeOut: 8000,
      fragLoadingMaxRetry: 2
    });

    hls.loadSource(ch.url);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (qualityMode === "low") hls.currentLevel = 0;
      else if (qualityMode === "high" && hls.levels.length) hls.currentLevel = hls.levels.length - 1;

      video.muted = false;
      video.play().catch(() => { video.muted = true; video.play(); });
      document.getElementById("btnPlayPause").textContent = "⏸";
      document.getElementById("btnMute").textContent = video.muted ? "🔇" : "🔊";
      document.getElementById("osdStatus").textContent = "● LIVE";
      resetHideTimer();
    });

    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) {
        if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR && hls) {
          document.getElementById("osdStatus").textContent = "⏳ Menyesuaikan...";
          hls.startLoad();
        }
        return;
      }

      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetryCount < 1) {
        netRetryCount++;
        document.getElementById("osdStatus").textContent = "🔄 Menyambung ulang...";
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        document.getElementById("osdStatus").textContent = "⚠️ Link mati / server sibuk";
        destroyHls();
      }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = ch.url;
    video.onloadedmetadata = () => {
      video.play();
      document.getElementById("osdStatus").textContent = "● LIVE";
      resetHideTimer();
    };
  }
}

video.addEventListener("waiting", () => {
  if (hls) document.getElementById("osdStatus").textContent = "⏳ Buffering...";
});

video.addEventListener("playing", () => {
  document.getElementById("osdStatus").textContent = "● LIVE";
});

playerSection.addEventListener("click", (e) => {
  if (e.target.closest("button")) return;
  if (video.muted) {
    video.muted = false;
    video.volume = 1.0;
    document.getElementById("btnMute").textContent = "🔊";
  }
  showPlayerOverlays();
});

window.addEventListener("touchstart", () => { isTouching = true; showPlayerOverlays(); }, { passive: true });
window.addEventListener("touchmove", () => { isTouching = true; showPlayerOverlays(); }, { passive: true });
window.addEventListener("touchend", () => { isTouching = false; resetHideTimer(); }, { passive: true });
window.addEventListener("touchcancel", () => { isTouching = false; resetHideTimer(); }, { passive: true });

channelListEl.addEventListener("touchmove", (e) => {
  e.stopPropagation();
  isTouching = true;
  showPlayerOverlays();
}, { passive: true });

function isAnyModalOpen() {
  return document.getElementById("themeModal").style.display === "flex" ||
         document.getElementById("m3uModal").style.display === "flex";
}

document.addEventListener("keydown", (e) => {
  if (isAnyModalOpen()) {
    if (e.key === "Escape") { closeThemeModal(); closeM3uModal(); }
    return;
  }
  if (document.activeElement === searchBox && e.key !== "Escape") return;
  showPlayerOverlays();

  const maxIdx = Math.min(visibleChannels.length, displayLimit) - 1;
  if (e.key === "ArrowDown" && focusedPos < maxIdx) { e.preventDefault(); focusedPos++; updateHighlight(); }
  else if (e.key === "ArrowUp" && focusedPos > 0) { e.preventDefault(); focusedPos--; updateHighlight(); }
  else if (e.key === "Enter") { e.preventDefault(); playVisibleIndex(focusedPos); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); prevChannel(); }
  else if (e.key === "ArrowRight") { e.preventDefault(); nextChannel(); }
});

loadSavedTheme();
renderGroupDropdown();
renderChannelList();
if (visibleChannels.length > 0) playVisibleIndex(0);
