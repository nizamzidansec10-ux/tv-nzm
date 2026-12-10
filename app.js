const PROXY_URL = "https://tv-proxy.nizamzidansec10.workers.dev/?url=";

const STORAGE_KEYS = {
  PLAYLIST_URL: "tvnzma_playlist_url",
  CHANNELS: "tvnzma_channels",
  FAVORITES: "tvnzma_favorites",
  USE_PROXY: "tvnzma_use_proxy",
  LAST_CHANNEL: "tvnzma_last_channel",
  THEME: "tvnzma_theme",
  STATUS: "tvnzma_status",
  STATUS_TIME: "tvnzma_status_time",
};

const STATUS_MAX_AGE = 6 * 60 * 60 * 1000; // hasil pemeriksaan berlaku 6 jam

const DEFAULT_THEME = {
  bgColor: "#0b0f19",
  cardColor: "#141b2d",
  accentColor: "#ef4444",
  layoutMode: "side",
  marqueeText:
    "Selamat menonton di TV NZMA — Tempel link playlist .m3u, .m3u8, atau .mpd di bawah untuk mulai menonton.",
};

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

const state = {
  channels: [],
  filteredChannels: [],
  favorites: readJSON(STORAGE_KEYS.FAVORITES, []),
  status: readJSON(STORAGE_KEYS.STATUS, {}),
  currentChannel: null,
  selectedGroup: "ALL",
  searchQuery: "",
  useProxy: localStorage.getItem(STORAGE_KEYS.USE_PROXY) !== "false",
  hls: null,
  shaka: null,
  shakaReady: false,
  hideTimer: null,
};

const $ = (id) => document.getElementById(id);

/* ---------- Proxy ---------- */

function pakaiProxy(url, forceProxy = state.useProxy, ref = "", ua = "") {
  if (!url) return "";
  const cleanUrl = url.trim();
  if (!forceProxy) return cleanUrl;
  if (cleanUrl.startsWith(PROXY_URL)) return cleanUrl;
  let out = PROXY_URL + encodeURIComponent(cleanUrl);
  if (ref) out += "&ref=" + encodeURIComponent(ref);
  if (ua) out += "&ua=" + encodeURIComponent(ua);
  return out;
}

// Jika sebuah link ternyata sudah dibungkus proxy, kembalikan ke link aslinya
function unwrapProxy(url) {
  if (!url || !url.startsWith(PROXY_URL)) return { url: url || "", ref: "", ua: "" };
  try {
    const u = new URL(url);
    return {
      url: u.searchParams.get("url") || url,
      ref: u.searchParams.get("ref") || "",
      ua: u.searchParams.get("ua") || "",
    };
  } catch (_) {
    return { url, ref: "", ua: "" };
  }
}

/* ---------- Tampilan umum ---------- */

function showStatus(message, autoHide = true) {
  const statusEl = $("statusText");
  if (!statusEl) return;

  statusEl.textContent = message;
  statusEl.style.opacity = "1";

  clearTimeout(state.hideTimer);
  if (autoHide) {
    state.hideTimer = setTimeout(() => {
      statusEl.style.opacity = "0";
    }, 3000);
  }
}

function applyTheme(themeObj) {
  const theme = { ...DEFAULT_THEME, ...themeObj };
  const root = document.documentElement;

  root.style.setProperty("--bg-color", theme.bgColor);
  root.style.setProperty("--card-color", theme.cardColor);
  root.style.setProperty("--accent-color", theme.accentColor);

  const workspace = $("appWorkspace");
  if (workspace) {
    workspace.classList.remove("layout-side", "layout-bottom");
    workspace.classList.add(
      theme.layoutMode === "bottom" ? "layout-bottom" : "layout-side"
    );
  }

  const marqueeEl = $("marqueeText");
  if (marqueeEl && theme.marqueeText) {
    marqueeEl.textContent = theme.marqueeText;
  }

  if ($("bgColorPicker")) $("bgColorPicker").value = theme.bgColor;
  if ($("cardColorPicker")) $("cardColorPicker").value = theme.cardColor;
  if ($("accentColorPicker")) $("accentColorPicker").value = theme.accentColor;
  if ($("layoutModeSelect")) $("layoutModeSelect").value = theme.layoutMode;
  if ($("marqueeInput")) $("marqueeInput").value = theme.marqueeText;

  localStorage.setItem(STORAGE_KEYS.THEME, JSON.stringify(theme));
}

function getSavedTheme() {
  return readJSON(STORAGE_KEYS.THEME, null) || DEFAULT_THEME;
}

/* ---------- Membaca playlist ---------- */

function parseM3U(content) {
  const lines = content.split(/\r?\n/);
  const result = [];
  let pendingMeta = null;
  let pendingRef = "";
  let pendingUa = "";
  let pendingLicenseType = "";
  let pendingLicenseKey = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const commaIndex = line.lastIndexOf(",");
      const name =
        commaIndex !== -1 ? line.slice(commaIndex + 1).trim() : "Channel TV";

      pendingMeta = {
        name: name || "Channel TV",
        group: groupMatch && groupMatch[1] ? groupMatch[1].trim() : "Umum",
        logo: logoMatch && logoMatch[1] ? logoMatch[1].trim() : "",
      };
      pendingRef = "";
      pendingUa = "";
      pendingLicenseType = "";
      pendingLicenseKey = "";
    } else if (line.toUpperCase().startsWith("#EXTVLCOPT:")) {
      // Syarat header khusus channel (Referer & User-Agent)
      const opt = line.slice(line.indexOf(":") + 1);
      const eq = opt.indexOf("=");
      if (eq !== -1) {
        const key = opt.slice(0, eq).trim().toLowerCase();
        const val = opt.slice(eq + 1).trim().replace(/^"|"$/g, "");
        if (key === "http-referrer" || key === "http-referer") pendingRef = val;
        if (key === "http-user-agent") pendingUa = val;
      }
    } else if (line.toUpperCase().startsWith("#KODIPROP:")) {
      // Syarat DRM / DASH untuk stream .mpd (ClearKey / Widevine)
      const prop = line.slice(line.indexOf(":") + 1);
      const eq = prop.indexOf("=");
      if (eq !== -1) {
        const key = prop.slice(0, eq).trim().toLowerCase();
        const val = prop.slice(eq + 1).trim().replace(/^"|"$/g, "");
        if (key === "inputstream.adaptive.license_type") {
          pendingLicenseType = val.toLowerCase();
        } else if (key === "inputstream.adaptive.license_key") {
          pendingLicenseKey = val;
        }
      }
    } else if (!line.startsWith("#")) {
      const un = unwrapProxy(line);
      result.push({
        id: `${result.length}-${un.url}`,
        name: pendingMeta ? pendingMeta.name : `Channel ${result.length + 1}`,
        group: pendingMeta ? pendingMeta.group : "Umum",
        logo: pendingMeta ? pendingMeta.logo : "",
        url: un.url,
        ref: pendingRef || un.ref,
        ua: pendingUa || un.ua,
        licenseType: pendingLicenseType,
        licenseKey: pendingLicenseKey,
      });
      pendingMeta = null;
      pendingRef = "";
      pendingUa = "";
      pendingLicenseType = "";
      pendingLicenseKey = "";
    }
  }

  return result;
}

async function loadPlaylistSource(rawInput) {
  const input = (rawInput || "").trim();
  if (!input) {
    showStatus("Masukkan link .m3u / .m3u8 / .mpd terlebih dahulu");
    return;
  }

  showStatus("Memuat daftar saluran...", false);

  try {
    // Jika menempel teks #EXTINF langsung
    if (input.includes("#EXTINF")) {
      const parsed = parseM3U(input);
      if (!parsed.length) throw new Error("Format playlist tidak valid");
      saveAndRenderChannels(parsed, "");
      showStatus(`Berhasil memuat ${parsed.length} saluran`);
      return;
    }

    // Jika input langsung link stream tunggal (.m3u8 atau .mpd)
    if (/\.(m3u8|mpd)(\?|#|$)/i.test(input)) {
      const singleChannel = [
        {
          id: `0-${input}`,
          name: "Live Stream",
          group: "Langsung",
          logo: "",
          url: input,
          ref: "",
          ua: "",
          licenseType: "",
          licenseKey: "",
        },
      ];
      saveAndRenderChannels(singleChannel, input);
      playChannel(singleChannel[0]);
      return;
    }

    // Ambil playlist .m3u: coba langsung dulu, kalau gagal baru lewat proxy
    let response;
    try {
      response = await fetch(input);
      if (!response.ok) throw new Error("direct failed");
    } catch (_) {
      response = await fetch(pakaiProxy(input, true));
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const text = await response.text();
    const parsed = parseM3U(text);

    if (!parsed.length && input.startsWith("http")) {
      const fallbackChannel = [
        {
          id: `0-${input}`,
          name: "Live Stream",
          group: "Langsung",
          logo: "",
          url: input,
          ref: "",
          ua: "",
          licenseType: "",
          licenseKey: "",
        },
      ];
      saveAndRenderChannels(fallbackChannel, input);
      playChannel(fallbackChannel[0]);
      return;
    }

    saveAndRenderChannels(parsed, input);
    showStatus(`Berhasil memuat ${parsed.length} saluran`);
  } catch (err) {
    showStatus(`Gagal memuat playlist: ${err.message}`);
  }
}

function saveAndRenderChannels(channels, sourceUrl) {
  state.channels = channels;
  state.selectedGroup = "ALL";
  state.status = {};
  localStorage.setItem(STORAGE_KEYS.CHANNELS, JSON.stringify(channels));
  localStorage.setItem(STORAGE_KEYS.STATUS, "{}");
  localStorage.setItem(STORAGE_KEYS.STATUS_TIME, String(Date.now()));
  if (sourceUrl) {
    localStorage.setItem(STORAGE_KEYS.PLAYLIST_URL, sourceUrl);
  }
  populateGroups();
  renderChannelList();
  runChecks();
}

/* ---------- Pemeriksaan otomatis channel ---------- */

let checkRunId = 0;
let refreshTimer = null;

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    localStorage.setItem(STORAGE_KEYS.STATUS, JSON.stringify(state.status));
    populateGroups();
    renderChannelList();
  }, 600);
}

function isDashChannel(ch) {
  return Boolean(ch && ch.url && /\.mpd(\?|#|$)/i.test(ch.url));
}

async function checkChannel(ch) {
  const lower = ch.url.toLowerCase();
  const isDash = isDashChannel(ch);

  // Widevine tanpa alamat license server tidak dapat diputar di browser
  if (
    isDash &&
    ch.licenseType &&
    ch.licenseType.includes("widevine") &&
    !ch.licenseKey
  ) {
    return "fail";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(pakaiProxy(ch.url, true, ch.ref, ch.ua), {
      signal: controller.signal,
    });
    if (!res.ok) return "fail";

    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (isDash || type.includes("dash+xml")) {
      const text = await res.text();
      return text.includes("<MPD") ? "ok" : "fail";
    }

    const looksPlaylist = lower.includes(".m3u") || type.includes("mpegurl");
    if (!looksPlaylist) {
      controller.abort();
      return "ok";
    }
    const text = await res.text();
    return text.includes("#EXTM3U") ? "ok" : "fail";
  } catch (_) {
    return "fail";
  } finally {
    clearTimeout(timer);
  }
}

async function runChecks(force = false) {
  const runId = ++checkRunId;
  const queue = state.channels.filter((ch) => force || !state.status[ch.url]);
  if (!queue.length) return;

  showStatus(`Memeriksa ${queue.length} saluran di latar belakang...`, true);

  let idx = 0;
  const worker = async () => {
    while (idx < queue.length && runId === checkRunId) {
      const ch = queue[idx++];
      const result = await checkChannel(ch);
      if (runId !== checkRunId) return;
      state.status[ch.url] = result;
      scheduleRefresh();
    }
  };

  await Promise.all([worker(), worker(), worker(), worker()]);

  if (runId === checkRunId) {
    const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;
    showStatus(`Pemeriksaan selesai: ${okCount} saluran bisa diputar`);
    scheduleRefresh();
  }
}

/* ---------- Daftar channel ---------- */

function populateGroups() {
  const groupSelect = $("groupFilter");
  if (!groupSelect) return;

  const groups = new Set(["ALL", "ONLINE", "FAVORITES"]);
  state.channels.forEach((ch) => {
    if (ch.group) groups.add(ch.group);
  });

  const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;

  groupSelect.innerHTML = "";
  groups.forEach((group) => {
    const opt = document.createElement("option");
    opt.value = group;
    if (group === "ALL") opt.textContent = `Semua Grup (${state.channels.length})`;
    else if (group === "ONLINE") opt.textContent = `✔ Bisa diputar (${okCount})`;
    else if (group === "FAVORITES") opt.textContent = `★ Favorit (${state.favorites.length})`;
    else opt.textContent = group;
    groupSelect.appendChild(opt);
  });

  groupSelect.value = state.selectedGroup;
}

function toggleFavorite(url, event) {
  if (event) event.stopPropagation();
  const idx = state.favorites.indexOf(url);
  if (idx === -1) {
    state.favorites.push(url);
    showStatus("Ditambahkan ke favorit");
  } else {
    state.favorites.splice(idx, 1);
    showStatus("Dihapus dari favorit");
  }
  localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify(state.favorites));
  populateGroups();
  renderChannelList();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statusLabel(url) {
  const s = state.status[url];
  if (s === "ok") return " · ✔ aktif";
  if (s === "fail") return " · ✕ mati";
  return "";
}

function renderChannelList() {
  const listEl = $("channelList");
  if (!listEl) return;

  const scrollPos = listEl.scrollTop;
  const query = state.searchQuery.toLowerCase();

  state.filteredChannels = state.channels.filter((ch) => {
    const matchGroup =
      state.selectedGroup === "ALL"
        ? true
        : state.selectedGroup === "ONLINE"
        ? state.status[ch.url] === "ok"
        : state.selectedGroup === "FAVORITES"
        ? state.favorites.includes(ch.url)
        : ch.group === state.selectedGroup;

    const matchSearch =
      !query ||
      ch.name.toLowerCase().includes(query) ||
      ch.group.toLowerCase().includes(query);

    return matchGroup && matchSearch;
  });

  listEl.innerHTML = "";

  if (!state.filteredChannels.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent =
      state.selectedGroup === "ONLINE"
        ? "Belum ada saluran aktif yang terdeteksi. Tunggu pemeriksaan selesai."
        : "Tidak ada saluran yang cocok.";
    listEl.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();

  state.filteredChannels.forEach((ch) => {
    const item = document.createElement("div");
    item.className = "channel-item";
    item.tabIndex = 0;
    if (state.status[ch.url] === "fail") item.style.opacity = "0.45";

    if (state.currentChannel && state.currentChannel.url === ch.url) {
      item.classList.add("active");
    }

    const isFav = state.favorites.includes(ch.url);
    const dashTag = isDashChannel(ch) ? " · MPD" : "";

    item.innerHTML = `
      <div class="channel-info">
        ${
          ch.logo
            ? `<img src="${escapeHtml(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none'">`
            : ""
        }
        <div class="channel-meta">
          <div class="channel-name">${escapeHtml(ch.name)}</div>
          <div class="channel-group">${escapeHtml(ch.group)}${dashTag}${statusLabel(ch.url)}</div>
        </div>
      </div>
      <button type="button" class="fav-btn ${isFav ? "is-fav" : ""}" title="Favorit">
        ${isFav ? "★" : "☆"}
      </button>
    `;

    item.addEventListener("click", () => playChannel(ch));
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter") playChannel(ch);
    });

    const favBtn = item.querySelector(".fav-btn");
    if (favBtn) {
      favBtn.addEventListener("click", (e) => toggleFavorite(ch.url, e));
    }

    fragment.appendChild(item);
  });

  listEl.appendChild(fragment);
  listEl.scrollTop = scrollPos;
}

/* ---------- Konfigurasi DRM Shaka (.mpd) ---------- */

function base64UrlToHex(b64url) {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  let hex = "";
  for (let i = 0; i < raw.length; i++) {
    hex += raw.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex;
}

function buildShakaDrmConfig(channel) {
  const keyVal = (channel.licenseKey || "").trim();
  const typeVal = (channel.licenseType || "").toLowerCase();
  if (!keyVal) return null;

  // 1. Format pasangan hex KID:KEY (contoh: 60dc08aa...:30d5b579...)
  if (!keyVal.startsWith("http") && !keyVal.startsWith("{") && keyVal.includes(":")) {
    const [kid, key] = keyVal.split(":");
    if (kid && key) {
      return {
        clearKeys: {
          [kid.trim().toLowerCase()]: key.trim().toLowerCase(),
        },
      };
    }
  }

  // 2. Format JSON JWK ClearKey {"keys":[{"kty":"oct","k":"...","kid":"..."}]}
  if (keyVal.startsWith("{")) {
    try {
      const parsed = JSON.parse(keyVal);
      if (Array.isArray(parsed.keys)) {
        const clearKeys = {};
        parsed.keys.forEach((k) => {
          if (k.kid && k.k) {
            clearKeys[base64UrlToHex(k.kid)] = base64UrlToHex(k.k);
          }
        });
        if (Object.keys(clearKeys).length) return { clearKeys };
      }
    } catch (_) {}
  }

  // 3. Format URL License Server (Widevine atau ClearKey server)
  if (keyVal.startsWith("http")) {
    const serverSystem = typeVal.includes("clearkey")
      ? "org.w3.clearkey"
      : "com.widevine.alpha";
    return {
      servers: {
        [serverSystem]: keyVal,
      },
    };
  }

  return null;
}

async function stopActivePlayers(video) {
  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }
  if (state.shaka) {
    try {
      await state.shaka.destroy();
    } catch (_) {}
    state.shaka = null;
  }
  if (video) {
    video.removeAttribute("src");
    video.load();
  }
}

/* ---------- Pemutaran ---------- */

async function playChannel(channel, retryAltMode = false) {
  const video = $("videoPlayer");
  if (!video || !channel || !channel.url) return;

  state.currentChannel = channel;
  localStorage.setItem(STORAGE_KEYS.LAST_CHANNEL, JSON.stringify(channel));
  renderChannelList();

  const useProxyNow = retryAltMode ? !state.useProxy : state.useProxy;
  showStatus(`Memutar: ${channel.name}`, false);

  await stopActivePlayers(video);

  /* ----- Jalur 1: MPEG-DASH (.mpd) via Shaka Player ----- */
  if (isDashChannel(channel)) {
    if (!window.shaka) {
      showStatus("Library pemutar .mpd (Shaka Player) belum termuat");
      return;
    }

    if (!state.shakaReady) {
      shaka.polyfill.installAll();
      state.shakaReady = true;
    }

    if (!shaka.Player.isBrowserSupported()) {
      showStatus("Browser ini tidak mendukung pemutaran MPEG-DASH (.mpd)");
      return;
    }

    const player = new shaka.Player();
    state.shaka = player;

    const drmConfig = buildShakaDrmConfig(channel);
    if (drmConfig) {
      player.configure({ drm: drmConfig });
    }

    player.configure({
      streaming: {
        bufferingGoal: 12,
        rebufferingGoal: 2,
        retryParameters: {
          maxAttempts: 2,
          baseDelay: 800,
          backoffFactor: 1.5,
          timeout: 12000,
        },
      },
    });

    // Arahkan manifest (.mpd) & segmen (.m4s) melewati proxy CORS + header Referer/UA
    player.getNetworkingEngine().registerRequestFilter((type, request) => {
      if (
        window.shaka &&
        shaka.net &&
        shaka.net.NetworkingEngine &&
        type === shaka.net.NetworkingEngine.RequestType.LICENSE
      ) {
        return;
      }
      const rawUri = unwrapProxy(request.uris[0]).url;
      request.uris[0] = pakaiProxy(rawUri, useProxyNow, channel.ref, channel.ua);
    });

    try {
      await player.attach(video);
      await player.load(channel.url);
      video.play().catch(() => {});
      state.status[channel.url] = "ok";
      scheduleRefresh();
      showStatus(`Tayang: ${channel.name}`, true);
    } catch (_) {
      if (!retryAltMode) {
        showStatus("Mencoba jalur alternatif...", false);
        await playChannel(channel, true);
      } else {
        state.status[channel.url] = "fail";
        scheduleRefresh();
        showStatus(`Siaran .mpd offline / terkunci DRM: ${channel.name}`, true);
        await stopActivePlayers(video);
      }
    }
    return;
  }

  /* ----- Jalur 2: HLS (.m3u8) & Stream Langsung ----- */
  const streamUrl = pakaiProxy(channel.url, useProxyNow, channel.ref, channel.ua);

  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
      maxBufferSize: 15 * 1000 * 1000,
      startLevel: -1,
      manifestLoadingTimeOut: 10000,
      manifestLoadingMaxRetry: 1,
      levelLoadingTimeOut: 10000,
      fragLoadingTimeOut: 15000,
    });

    state.hls = hls;
    hls.loadSource(streamUrl);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => {});
      state.status[channel.url] = "ok";
      scheduleRefresh();
      showStatus(`Tayang: ${channel.name}`, true);
    });

    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) {
        if (!retryAltMode) {
          showStatus("Mencoba jalur alternatif...", false);
          playChannel(channel, true);
        } else {
          state.status[channel.url] = "fail";
          scheduleRefresh();
          showStatus(`Siaran offline / diblokir: ${channel.name}`, true);
          hls.destroy();
        }
      }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = streamUrl;
    video.play().catch(() => {});
    showStatus(`Tayang: ${channel.name}`, true);
  } else {
    showStatus("Browser tidak mendukung pemutaran HLS (.m3u8)");
  }
}

async function toggleFullscreenLandscape() {
  const container = $("playerContainer");
  if (!container) return;

  try {
    if (!document.fullscreenElement) {
      if (container.requestFullscreen) {
        await container.requestFullscreen();
      } else if (container.webkitRequestFullscreen) {
        await container.webkitRequestFullscreen();
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
      }
    } else {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
      if (screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
      }
    }
  } catch (_) {
    showStatus("Mode layar penuh tidak didukung perangkat ini");
  }
}

function switchChannelByOffset(offset) {
  if (!state.filteredChannels.length) return;
  const currentIdx = state.filteredChannels.findIndex(
    (ch) => state.currentChannel && ch.url === state.currentChannel.url
  );
  const nextIdx =
    currentIdx === -1
      ? 0
      : (currentIdx + offset + state.filteredChannels.length) %
        state.filteredChannels.length;
  playChannel(state.filteredChannels[nextIdx]);
}

function updateProxyButtonUI() {
  const btn = $("proxyToggleBtn");
  if (!btn) return;
  btn.textContent = state.useProxy ? "Proxy CORS: ON" : "Proxy CORS: OFF";
}

/* ---------- Mulai aplikasi ---------- */

function initApp() {
  applyTheme(getSavedTheme());

  const loadBtn = $("loadBtn");
  const playlistInput = $("playlistInput");
  if (loadBtn && playlistInput) {
    loadBtn.addEventListener("click", () => loadPlaylistSource(playlistInput.value));
    playlistInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadPlaylistSource(playlistInput.value);
    });
  }

  const fileBtn = $("fileBtn");
  const playlistFileInput = $("playlistFileInput");
  if (fileBtn && playlistFileInput) {
    fileBtn.addEventListener("click", () => playlistFileInput.click());
    playlistFileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || "");
        const parsed = parseM3U(text);
        if (!parsed.length) {
          showStatus("File tidak berisi daftar saluran #EXTINF yang valid");
          return;
        }
        saveAndRenderChannels(parsed, "");
        showStatus(`Berhasil memuat ${parsed.length} saluran dari ${file.name}`);
      };
      reader.onerror = () => showStatus("Gagal membaca file playlist");
      reader.readAsText(file);
      playlistFileInput.value = "";
    });
  }

  $("groupFilter")?.addEventListener("change", (e) => {
    state.selectedGroup = e.target.value;
    renderChannelList();
  });

  $("searchInput")?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderChannelList();
  });

  $("fullscreenBtn")?.addEventListener("click", toggleFullscreenLandscape);

  updateProxyButtonUI();
  $("proxyToggleBtn")?.addEventListener("click", () => {
    state.useProxy = !state.useProxy;
    localStorage.setItem(STORAGE_KEYS.USE_PROXY, String(state.useProxy));
    updateProxyButtonUI();
    showStatus(state.useProxy ? "Proxy CORS diaktifkan" : "Proxy CORS dimatikan");
    if (state.currentChannel) playChannel(state.currentChannel);
  });

  const modal = $("layoutModal");
  $("layoutModalBtn")?.addEventListener("click", () => modal?.classList.remove("hidden"));
  $("closeLayoutBtn")?.addEventListener("click", () => modal?.classList.add("hidden"));
  $("saveLayoutBtn")?.addEventListener("click", () => modal?.classList.add("hidden"));

  const handleThemeChange = () => {
    applyTheme({
      bgColor: $("bgColorPicker")?.value || DEFAULT_THEME.bgColor,
      cardColor: $("cardColorPicker")?.value || DEFAULT_THEME.cardColor,
      accentColor: $("accentColorPicker")?.value || DEFAULT_THEME.accentColor,
      layoutMode: $("layoutModeSelect")?.value || DEFAULT_THEME.layoutMode,
      marqueeText: $("marqueeInput")?.value || DEFAULT_THEME.marqueeText,
    });
  };

  ["bgColorPicker", "cardColorPicker", "accentColorPicker", "layoutModeSelect", "marqueeInput"].forEach(
    (id) => {
      $(id)?.addEventListener("input", handleThemeChange);
      $(id)?.addEventListener("change", handleThemeChange);
    }
  );

  $("resetThemeBtn")?.addEventListener("click", () => {
    applyTheme(DEFAULT_THEME);
    showStatus("Tema dikembalikan ke pengaturan awal");
  });

  ["touchstart", "click", "keydown"].forEach((evt) => {
    document.addEventListener(
      evt,
      () => {
        const statusEl = $("statusText");
        if (statusEl && statusEl.style.opacity === "1") {
          clearTimeout(state.hideTimer);
          state.hideTimer = setTimeout(() => {
            statusEl.style.opacity = "0";
          }, 3000);
        }
      },
      { passive: true }
    );
  });

  // Navigasi remote Android TV (Channel Up / Down)
  document.addEventListener("keydown", (e) => {
    if (
      document.activeElement &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
    ) {
      return;
    }
    if (e.key === "ChannelUp" || e.key === "PageUp") {
      switchChannelByOffset(-1);
    } else if (e.key === "ChannelDown" || e.key === "PageDown") {
      switchChannelByOffset(1);
    }
  });

  // Pulihkan playlist terakhir
  const savedPlaylistUrl = localStorage.getItem(STORAGE_KEYS.PLAYLIST_URL);
  if (playlistInput && savedPlaylistUrl) {
    playlistInput.value = savedPlaylistUrl;
  }

  const savedChannels = readJSON(STORAGE_KEYS.CHANNELS, []);
  if (savedChannels.length) {
    state.channels = savedChannels;

    // Hasil pemeriksaan yang sudah lama dibuang, lalu diperiksa ulang
    const statusTime = Number(localStorage.getItem(STORAGE_KEYS.STATUS_TIME) || 0);
    if (Date.now() - statusTime > STATUS_MAX_AGE) {
      state.status = {};
      localStorage.setItem(STORAGE_KEYS.STATUS_TIME, String(Date.now()));
    }

    populateGroups();
    renderChannelList();
    runChecks();
  }

  const lastChannel = readJSON(STORAGE_KEYS.LAST_CHANNEL, null);
  if (lastChannel && lastChannel.url) {
    playChannel(lastChannel);
  }
}

document.addEventListener("DOMContentLoaded", initApp);
