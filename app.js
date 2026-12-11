const PROXY_URL = "https://tv-proxy.nizamzidansec10.workers.dev/?url=";

const STORAGE_KEYS = {
  PLAYLIST_URL: "tvnzma_playlist_url",
  CHANNELS: "tvnzma_channels",
  FAVORITES: "tvnzma_favorites",
  USE_PROXY: "tvnzma_use_proxy",
  LAST_CHANNEL: "tvnzma_last_channel",
  THEME: "tvnzma_theme",
  STATUS: "tvnzma_status",
  LOGO: "tvnzma_logo_image",
};

const DEFAULT_LOGO_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <rect width="120" height="120" rx="26" fill="#09090b"/>
      <rect x="6" y="6" width="108" height="108" rx="21" fill="none" stroke="#d4af37" stroke-width="3"/>
      <rect x="18" y="20" width="84" height="80" rx="12" fill="none" stroke="#d4af37" stroke-width="2" opacity="0.7"/>
      <text x="60" y="42" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="18" letter-spacing="2">TV</text>
      <polygon points="50,48 76,62 50,76" fill="#d4af37"/>
      <text x="60" y="94" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="16" letter-spacing="2">NZM</text>
    </svg>`
  );

const GOLD_THEME = {
  bgColor: "#09090b",
  cardColor: "#121216",
  accentColor: "#d4af37",
  layoutMode: "side",
  marqueeText:
    "Selamat menonton di TV NZM — Tempel link playlist .m3u, .m3u8, atau .mpd di bawah untuk mulai menonton.",
};

const DEFAULT_THEME = { ...GOLD_THEME };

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
  isBuffering: false,
  lastPlayTimestamp: 0,
  playToken: 0,
  hideTimer: null,
};

const $ = (id) => document.getElementById(id);

/* ---------- Logo Aplikasi (TV NZM) ---------- */

function applyAppLogo(src) {
  const finalSrc = (src || "").trim() || DEFAULT_LOGO_SVG;
  const brandImg = $("brandLogoImg");
  const modalPreview = $("modalLogoPreview");
  const favicon = $("appFavicon");

  if (brandImg) {
    brandImg.src = finalSrc;
    brandImg.style.display = "block";
    brandImg.onerror = () => {
      brandImg.src = DEFAULT_LOGO_SVG;
    };
  }
  if (modalPreview) {
    modalPreview.src = finalSrc;
    modalPreview.onerror = () => {
      modalPreview.src = DEFAULT_LOGO_SVG;
    };
  }
  if (favicon) {
    favicon.href = finalSrc;
  }
}

function saveAppLogo(src) {
  try {
    if (!src) {
      localStorage.removeItem(STORAGE_KEYS.LOGO);
      applyAppLogo("");
      showStatus("Logo dikembalikan ke logo bawaan TV NZM");
      return;
    }
    localStorage.setItem(STORAGE_KEYS.LOGO, src);
    applyAppLogo(src);
    showStatus("Logo TV NZM berhasil dipasang");
  } catch (_) {
    showStatus("Ukuran logo terlalu besar, pilih gambar yang lebih kecil");
  }
}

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
      const opt = line.slice(line.indexOf(":") + 1);
      const eq = opt.indexOf("=");
      if (eq !== -1) {
        const key = opt.slice(0, eq).trim().toLowerCase();
        const val = opt.slice(eq + 1).trim().replace(/^"|"$/g, "");
        if (key === "http-referrer" || key === "http-referer") pendingRef = val;
        if (key === "http-user-agent") pendingUa = val;
      }
    } else if (line.toUpperCase().startsWith("#KODIPROP:")) {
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
    if (input.includes("#EXTINF")) {
      const parsed = parseM3U(input);
      if (!parsed.length) throw new Error("Format playlist tidak valid");
      saveAndRenderChannels(parsed, "");
      showStatus(`Berhasil memuat ${parsed.length} saluran`);
      return;
    }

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

  const validUrls = new Set(channels.map((c) => c.url));
  const keptStatus = {};
  Object.keys(state.status).forEach((url) => {
    if (validUrls.has(url)) keptStatus[url] = state.status[url];
  });
  state.status = keptStatus;

  localStorage.setItem(STORAGE_KEYS.CHANNELS, JSON.stringify(channels));
  localStorage.setItem(STORAGE_KEYS.STATUS, JSON.stringify(state.status));
  if (sourceUrl) {
    localStorage.setItem(STORAGE_KEYS.PLAYLIST_URL, sourceUrl);
  }
  populateGroups();
  renderChannelList();
  runChecks();
}

/* ---------- Filter "Bisa diputar" Tanpa Menunggu Loading ---------- */

let checkRunId = 0;
let refreshTimer = null;

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    localStorage.setItem(STORAGE_KEYS.STATUS, JSON.stringify(state.status));
    populateGroups();
    if (state.selectedGroup === "ONLINE") {
      renderChannelList();
    }
  }, 1000);
}

function isDashChannel(ch) {
  return Boolean(ch && ch.url && /\.mpd(\?|#|$)/i.test(ch.url));
}

async function checkChannel(ch) {
  const lower = ch.url.toLowerCase();
  const isDash = isDashChannel(ch);

  if (
    isDash &&
    ch.licenseType &&
    ch.licenseType.includes("widevine") &&
    !ch.licenseKey
  ) {
    return "fail";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const needProxy = Boolean(ch.ref || ch.ua);
    let res;
    if (!needProxy) {
      try {
        res = await fetch(ch.url, { signal: controller.signal });
      } catch (_) {
        res = await fetch(pakaiProxy(ch.url, true, ch.ref, ch.ua), {
          signal: controller.signal,
        });
      }
    } else {
      res = await fetch(pakaiProxy(ch.url, true, ch.ref, ch.ua), {
        signal: controller.signal,
      });
    }

    if (!res || !res.ok) return "fail";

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

  for (let i = 0; i < queue.length; i++) {
    if (runId !== checkRunId) return;

    while (
      runId === checkRunId &&
      (state.isBuffering || Date.now() - state.lastPlayTimestamp < 2500)
    ) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (runId !== checkRunId) return;

    const ch = queue[i];
    if (!force && state.status[ch.url]) continue;

    const result = await checkChannel(ch);
    if (runId !== checkRunId) return;

    if (!state.status[ch.url] || force) {
      state.status[ch.url] = result;
      scheduleRefresh();
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  if (runId === checkRunId) {
    scheduleRefresh();
  }
}

/* ---------- Daftar channel & Kategori ---------- */

function getCategoryStats() {
  const counts = {};
  state.channels.forEach((ch) => {
    const g = ch.group || "Umum";
    counts[g] = (counts[g] || 0) + 1;
  });
  return counts;
}

function populateGroups() {
  const groupSelect = $("groupFilter");
  if (!groupSelect) return;

  const counts = getCategoryStats();
  const groups = new Set(["ALL", "ONLINE", "FAVORITES", ...Object.keys(counts)]);
  const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;

  groupSelect.innerHTML = "";
  groups.forEach((group) => {
    const opt = document.createElement("option");
    opt.value = group;
    if (group === "ALL") opt.textContent = `Semua Grup (${state.channels.length})`;
    else if (group === "ONLINE") opt.textContent = `✔ Bisa diputar (${okCount})`;
    else if (group === "FAVORITES") opt.textContent = `★ Favorit (${state.favorites.length})`;
    else opt.textContent = `${group} (${counts[group] || 0})`;
    groupSelect.appendChild(opt);
  });

  if (!groups.has(state.selectedGroup)) {
    state.selectedGroup = "ALL";
  }
  groupSelect.value = state.selectedGroup;
  renderCategoryModal();
}

function renderCategoryModal() {
  const listEl = $("categoryModalList");
  const badgeEl = $("categoryCountBadge");
  if (!listEl) return;

  const counts = getCategoryStats();
  const customGroups = Object.keys(counts);
  const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;

  if (badgeEl) {
    badgeEl.textContent = `${customGroups.length} Kategori`;
  }

  const entries = [
    { key: "ALL", label: "Semua Grup", count: state.channels.length },
    { key: "ONLINE", label: "✔ Bisa diputar", count: okCount },
    { key: "FAVORITES", label: "★ Favorit", count: state.favorites.length },
    ...customGroups.map((g) => ({ key: g, label: g, count: counts[g] })),
  ];

  listEl.innerHTML = "";
  entries.forEach((entry) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-item" + (state.selectedGroup === entry.key ? " active" : "");
    btn.innerHTML = `
      <span>${escapeHtml(entry.label)}</span>
      <span class="cat-count-pill">[ ${entry.count} ]</span>
    `;
    btn.onclick = () => {
      state.selectedGroup = entry.key;
      if ($("groupFilter")) $("groupFilter").value = entry.key;
      renderChannelList();
      renderCategoryModal();
      $("categoryModal")?.classList.add("hidden");
    };
    listEl.appendChild(btn);
  });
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
        ? "Belum ada saluran di daftar Bisa diputar. Putar saluran dari Semua Grup atau tunggu beberapa saat."
        : "Tidak ada saluran yang cocok.";
    listEl.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();

  state.filteredChannels.forEach((ch) => {
    const item = document.createElement("div");
    item.className = "channel-item";
    item.tabIndex = 0;

    if (state.currentChannel && state.currentChannel.url === ch.url) {
      item.classList.add("active");
    }

    const isFav = state.favorites.includes(ch.url);
    const dashTag = isDashChannel(ch) ? " · MPD" : "";
    const okTag = state.status[ch.url] === "ok" ? " · ✔" : "";

    item.innerHTML = `
      <div class="channel-info">
        ${
          ch.logo
            ? `<img src="${escapeHtml(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none'">`
            : ""
        }
        <div class="channel-meta">
          <div class="channel-name">${escapeHtml(ch.name)}</div>
          <div class="channel-group">${escapeHtml(ch.group)}${dashTag}${okTag}</div>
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

async function stopActivePlayers() {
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
}

function markChannelStatus(url, result) {
  if (!url) return;
  state.status[url] = result;
  localStorage.setItem(STORAGE_KEYS.STATUS, JSON.stringify(state.status));
  populateGroups();
  renderChannelList();
}

/* ---------- Pemutaran Cepat (Fast-Zapping) ---------- */

async function playChannel(channel, retryAltMode = false) {
  const video = $("videoPlayer");
  if (!video || !channel || !channel.url) return;

  const myToken = ++state.playToken;
  state.currentChannel = channel;
  state.isBuffering = true;
  state.lastPlayTimestamp = Date.now();
  localStorage.setItem(STORAGE_KEYS.LAST_CHANNEL, JSON.stringify(channel));
  renderChannelList();

  const hasCustomHeaders = Boolean(channel.ref || channel.ua);
  let useProxyNow;
  if (!hasCustomHeaders) {
    useProxyNow = retryAltMode ? true : false;
  } else {
    useProxyNow = retryAltMode ? !state.useProxy : state.useProxy;
  }

  showStatus(`Memutar: ${channel.name}`, false);

  await stopActivePlayers();
  if (myToken !== state.playToken) return;

  if (isDashChannel(channel)) {
    if (!window.shaka) {
      state.isBuffering = false;
      showStatus("Library pemutar .mpd (Shaka Player) belum termuat");
      return;
    }

    if (!state.shakaReady) {
      shaka.polyfill.installAll();
      state.shakaReady = true;
    }

    if (!shaka.Player.isBrowserSupported()) {
      state.isBuffering = false;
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
      abr: {
        defaultBandwidthEstimate: 450000,
      },
      streaming: {
        bufferingGoal: 6,
        rebufferingGoal: 0.5,
        retryParameters: {
          maxAttempts: 1,
          baseDelay: 400,
          backoffFactor: 1.5,
          timeout: 6000,
        },
      },
    });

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
      if (myToken !== state.playToken) return;
      video.play().catch(() => {});
      state.isBuffering = false;
      markChannelStatus(channel.url, "ok");
      showStatus(`Tayang: ${channel.name}`, true);
    } catch (_) {
      if (myToken !== state.playToken) return;
      if (!retryAltMode) {
        showStatus("Mencoba jalur alternatif...", false);
        await playChannel(channel, true);
      } else {
        state.isBuffering = false;
        markChannelStatus(channel.url, "fail");
        showStatus(`Siaran .mpd offline / terkunci DRM: ${channel.name}`, true);
        await stopActivePlayers();
      }
    }
    return;
  }

  const streamUrl = pakaiProxy(channel.url, useProxyNow, channel.ref, channel.ua);

  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: true,
      startLevel: 0,
      maxBufferLength: 6,
      maxMaxBufferLength: 14,
      maxBufferSize: 10 * 1000 * 1000,
      manifestLoadingTimeOut: 5000,
      manifestLoadingMaxRetry: 0,
      levelLoadingTimeOut: 5000,
      levelLoadingMaxRetry: 1,
      fragLoadingTimeOut: 8000,
      fragLoadingMaxRetry: 1,
    });

    state.hls = hls;
    hls.loadSource(streamUrl);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (myToken !== state.playToken) return;
      video.play().catch(() => {});
      state.isBuffering = false;
      markChannelStatus(channel.url, "ok");
      showStatus(`Tayang: ${channel.name}`, true);
    });

    hls.on(Hls.Events.ERROR, (_, data) => {
      if (myToken !== state.playToken) return;
      if (data.fatal) {
        if (!retryAltMode) {
          showStatus("Mencoba jalur alternatif...", false);
          playChannel(channel, true);
        } else {
          state.isBuffering = false;
          markChannelStatus(channel.url, "fail");
          showStatus(`Siaran offline / diblokir: ${channel.name}`, true);
          hls.destroy();
        }
      }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = streamUrl;
    video.play().catch(() => {});
    state.isBuffering = false;
    markChannelStatus(channel.url, "ok");
    showStatus(`Tayang: ${channel.name}`, true);
  } else {
    state.isBuffering = false;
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
  applyAppLogo(localStorage.getItem(STORAGE_KEYS.LOGO) || "");

  const loadBtn = $("loadBtn");
  const playlistInput = $("playlistInput");
  if (loadBtn && playlistInput) {
    loadBtn.addEventListener("click", () => loadPlaylistSource(playlistInput.value));
    playlistInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadPlaylistSource(playlistInput.value);
    });
  }

  // Muat file .m3u / .m3u8 lokal dari HP
  $("fileLoadBtn")?.addEventListener("click", () => $("playlistFileInput")?.click());
  $("playlistFileInput")?.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      loadPlaylistSource(text);
    };
    reader.readAsText(file);
    e.target.value = "";
  });

  // Upload & URL Logo TV NZM
  $("appLogoFile")?.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxDim = 256;
      const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * ratio));
      canvas.height = Math.max(1, Math.round(img.height * ratio));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      saveAppLogo(canvas.toDataURL("image/png"));
      URL.revokeObjectURL(url);
    };
    img.onerror = () => showStatus("Gambar logo tidak dapat dibaca");
    img.src = url;
    e.target.value = "";
  });

  $("appLogoApply")?.addEventListener("click", () => {
    const u = ($("appLogoUrl")?.value || "").trim();
    if (u) saveAppLogo(u);
  });

  $("appLogoClear")?.addEventListener("click", () => {
    if ($("appLogoUrl")) $("appLogoUrl").value = "";
    saveAppLogo("");
  });

  // Modal Pilih Kategori
  const catModal = $("categoryModal");
  $("categorySheetBtn")?.addEventListener("click", () => {
    renderCategoryModal();
    catModal?.classList.remove("hidden");
  });
  $("closeCategoryBtn")?.addEventListener("click", () => catModal?.classList.add("hidden"));
  catModal?.addEventListener("click", (e) => {
    if (e.target === catModal) catModal.classList.add("hidden");
  });

  $("groupFilter")?.addEventListener("change", (e) => {
    state.selectedGroup = e.target.value;
    renderChannelList();
    renderCategoryModal();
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
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });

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

  $("goldThemePresetBtn")?.addEventListener("click", () => {
    applyTheme({
      ...GOLD_THEME,
      layoutMode: $("layoutModeSelect")?.value || "side",
      marqueeText: $("marqueeInput")?.value || GOLD_THEME.marqueeText,
    });
    showStatus("Tema Hitam & Emas diterapkan");
  });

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

  const savedPlaylistUrl = localStorage.getItem(STORAGE_KEYS.PLAYLIST_URL);
  if (playlistInput && savedPlaylistUrl) {
    playlistInput.value = savedPlaylistUrl;
  }

  const savedChannels = readJSON(STORAGE_KEYS.CHANNELS, []);
  if (savedChannels.length) {
    state.channels = savedChannels;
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
