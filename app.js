const PROXY_URL = "https://tv-proxy.nizamzidansec10.workers.dev/?url=";
const KEY = {
  URL: "tvnzma_playlist_url", CH: "tvnzma_channels", FAV: "tvnzma_favorites",
  PROXY: "tvnzma_use_proxy", LAST: "tvnzma_last_channel", THEME: "tvnzma_theme",
  STATUS: "tvnzma_status", LOGO: "tvnzma_logo_image"
};
const DEFAULT_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="26" fill="#09090b"/><rect x="6" y="6" width="108" height="108" rx="21" fill="none" stroke="#d4af37" stroke-width="3"/><rect x="18" y="20" width="84" height="80" rx="12" fill="none" stroke="#d4af37" stroke-width="2" opacity="0.7"/><text x="60" y="42" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="18" letter-spacing="2">TV</text><polygon points="50,48 76,62 50,76" fill="#d4af37"/><text x="60" y="94" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="16" letter-spacing="2">NZM</text></svg>`
);
const GOLD_THEME = {
  bgColor: "#09090b", cardColor: "#121216", accentColor: "#d4af37", layoutMode: "side",
  marqueeText: "Selamat menonton di TV NZM — Tempel link playlist .m3u, .m3u8, atau .mpd di bawah untuk mulai menonton."
};
const DEFAULT_THEME = { ...GOLD_THEME };
const $ = (id) => document.getElementById(id);
const readJSON = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const escapeHtml = esc;

const state = {
  channels: [], filteredChannels: [], favorites: readJSON(KEY.FAV, []), status: readJSON(KEY.STATUS, {}),
  currentChannel: null, selectedGroup: "ALL", searchQuery: "",
  useProxy: localStorage.getItem(KEY.PROXY) !== "false",
  hls: null, shaka: null, shakaReady: false, isBuffering: false, lastPlayTimestamp: 0, playToken: 0, hideTimer: null
};

/* ---------- Logo & Tema ---------- */
function applyAppLogo(src) {
  const finalSrc = (src || "").trim() || DEFAULT_LOGO;
  [$("brandLogoImg"), $("modalLogoPreview")].forEach((el) => {
    if (!el) return;
    el.src = finalSrc;
    el.style.display = "block";
    el.onerror = () => { el.src = DEFAULT_LOGO; };
  });
  if ($("appFavicon")) $("appFavicon").href = finalSrc;
}

function saveAppLogo(src) {
  try {
    src ? localStorage.setItem(KEY.LOGO, src) : localStorage.removeItem(KEY.LOGO);
    applyAppLogo(src);
    showStatus(src ? "Logo TV NZM berhasil dipasang" : "Logo dikembalikan ke bawaan");
  } catch { showStatus("Ukuran logo terlalu besar"); }
}

function showStatus(msg, autoHide = true) {
  const el = $("statusText");
  if (!el) return;
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(state.hideTimer);
  if (autoHide) state.hideTimer = setTimeout(() => { el.style.opacity = "0"; }, 3000);
}

function applyTheme(obj) {
  const t = { ...DEFAULT_THEME, ...obj }, r = document.documentElement.style;
  r.setProperty("--bg-color", t.bgColor);
  r.setProperty("--card-color", t.cardColor);
  r.setProperty("--accent-color", t.accentColor);
  const ws = $("appWorkspace");
  if (ws) { ws.classList.remove("layout-side", "layout-bottom"); ws.classList.add(t.layoutMode === "bottom" ? "layout-bottom" : "layout-side"); }
  if ($("marqueeText") && t.marqueeText) $("marqueeText").textContent = t.marqueeText;
  if ($("bgColorPicker")) $("bgColorPicker").value = t.bgColor;
  if ($("cardColorPicker")) $("cardColorPicker").value = t.cardColor;
  if ($("accentColorPicker")) $("accentColorPicker").value = t.accentColor;
  if ($("layoutModeSelect")) $("layoutModeSelect").value = t.layoutMode;
  if ($("marqueeInput")) $("marqueeInput").value = t.marqueeText;
  localStorage.setItem(KEY.THEME, JSON.stringify(t));
}
const getSavedTheme = () => readJSON(KEY.THEME, null) || DEFAULT_THEME;

/* ---------- Proxy & Playlist ---------- */
function pakaiProxy(url, force = state.useProxy, ref = "", ua = "") {
  const u = (url || "").trim();
  if (!u || !force || u.startsWith(PROXY_URL)) return u;
  return PROXY_URL + encodeURIComponent(u) + (ref ? "&ref=" + encodeURIComponent(ref) : "") + (ua ? "&ua=" + encodeURIComponent(ua) : "");
}
function unwrapProxy(url) {
  if (!url || !url.startsWith(PROXY_URL)) return { url: url || "", ref: "", ua: "" };
  try { const u = new URL(url); return { url: u.searchParams.get("url") || url, ref: u.searchParams.get("ref") || "", ua: u.searchParams.get("ua") || "" }; }
  catch { return { url, ref: "", ua: "" }; }
}

function parseM3U(content) {
  const res = [];
  let meta = null, ref = "", ua = "", licType = "", licKey = "";
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const g = line.match(/group-title="([^"]*)"/i), l = line.match(/tvg-logo="([^"]*)"/i), c = line.lastIndexOf(",");
      meta = { name: (c !== -1 ? line.slice(c + 1).trim() : "") || "Channel TV", group: g?.[1]?.trim() || "Umum", logo: l?.[1]?.trim() || "" };
      ref = ua = licType = licKey = "";
    } else if (/^#EXTVLCOPT:/i.test(line)) {
      const [k, ...v] = line.slice(11).split("="), val = v.join("=").trim().replace(/^"|"$/g, "");
      if (/^http-referr?er$/i.test(k.trim())) ref = val;
      if (/^http-user-agent$/i.test(k.trim())) ua = val;
    } else if (/^#KODIPROP:/i.test(line)) {
      const [k, ...v] = line.slice(10).split("="), val = v.join("=").trim().replace(/^"|"$/g, "");
      if (/license_type$/i.test(k.trim())) licType = val.toLowerCase();
      if (/license_key$/i.test(k.trim())) licKey = val;
    } else if (!line.startsWith("#")) {
      const un = unwrapProxy(line);
      res.push({
        id: `${res.length}-${un.url}`, name: meta?.name || `Channel ${res.length + 1}`,
        group: meta?.group || "Umum", logo: meta?.logo || "", url: un.url,
        ref: ref || un.ref, ua: ua || un.ua, licenseType: licType, licenseKey: licKey
      });
      meta = null; ref = ua = licType = licKey = "";
    }
  }
  return res;
}

async function loadPlaylistSource(raw) {
  const input = (raw || "").trim();
  if (!input) return showStatus("Masukkan link .m3u / .m3u8 / .mpd terlebih dahulu");
  showStatus("Memuat daftar saluran...", false);
  try {
    if (input.includes("#EXTINF")) {
      const parsed = parseM3U(input);
      if (!parsed.length) throw new Error("Format playlist tidak valid");
      saveAndRenderChannels(parsed, "");
      return showStatus(`Berhasil memuat ${parsed.length} saluran`);
    }
    if (/\.(m3u8|mpd)(\?|#|$)/i.test(input)) {
      const ch = [{ id: `0-${input}`, name: "Live Stream", group: "Langsung", logo: "", url: input, ref: "", ua: "", licenseType: "", licenseKey: "" }];
      saveAndRenderChannels(ch, input);
      return playChannel(ch[0]);
    }
    let res;
    try { res = await fetch(input); if (!res.ok) throw 0; } catch { res = await fetch(pakaiProxy(input, true)); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseM3U(await res.text());
    if (!parsed.length && input.startsWith("http")) {
      const ch = [{ id: `0-${input}`, name: "Live Stream", group: "Langsung", logo: "", url: input, ref: "", ua: "", licenseType: "", licenseKey: "" }];
      saveAndRenderChannels(ch, input);
      return playChannel(ch[0]);
    }
    saveAndRenderChannels(parsed, input);
    showStatus(`Berhasil memuat ${parsed.length} saluran`);
  } catch (e) { showStatus(`Gagal memuat: ${e.message}`); }
}

function saveAndRenderChannels(channels, sourceUrl) {
  state.channels = channels;
  state.selectedGroup = "ALL";
  const valid = new Set(channels.map((c) => c.url)), kept = {};
  for (const u of Object.keys(state.status)) if (valid.has(u)) kept[u] = state.status[u];
  state.status = kept;
  localStorage.setItem(KEY.CH, JSON.stringify(channels));
  localStorage.setItem(KEY.STATUS, JSON.stringify(kept));
  if (sourceUrl) localStorage.setItem(KEY.URL, sourceUrl);
  populateGroups();
  renderChannelList();
  runChecks();
}

/* ---------- Cek Saluran Senyap di Latar Belakang ---------- */
let checkRunId = 0, refreshTimer = null;
const isDashChannel = (ch) => Boolean(ch?.url && /\.mpd(\?|#|$)/i.test(ch.url));

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    localStorage.setItem(KEY.STATUS, JSON.stringify(state.status));
    populateGroups();
    if (state.selectedGroup === "ONLINE") renderChannelList();
  }, 1000);
}

async function checkChannel(ch) {
  const dash = isDashChannel(ch);
  if (dash && ch.licenseType?.includes("widevine") && !ch.licenseKey) return "fail";
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 3500);
  try {
    let res;
    if (!ch.ref && !ch.ua) {
      try { res = await fetch(ch.url, { signal: ctrl.signal }); }
      catch { res = await fetch(pakaiProxy(ch.url, true), { signal: ctrl.signal }); }
    } else res = await fetch(pakaiProxy(ch.url, true, ch.ref, ch.ua), { signal: ctrl.signal });
    if (!res?.ok) return "fail";
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (dash || type.includes("dash+xml")) return (await res.text()).includes("<MPD") ? "ok" : "fail";
    if (!ch.url.toLowerCase().includes(".m3u") && !type.includes("mpegurl")) { ctrl.abort(); return "ok"; }
    return (await res.text()).includes("#EXTM3U") ? "ok" : "fail";
  } catch { return "fail"; } finally { clearTimeout(t); }
}

async function runChecks(force = false) {
  const id = ++checkRunId, q = state.channels.filter((c) => force || !state.status[c.url]);
  for (const ch of q) {
    if (id !== checkRunId) return;
    while (id === checkRunId && (state.isBuffering || Date.now() - state.lastPlayTimestamp < 2500)) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (id !== checkRunId) return;
    if (!force && state.status[ch.url]) continue;
    state.status[ch.url] = await checkChannel(ch);
    scheduleRefresh();
    await new Promise((r) => setTimeout(r, 250));
  }
  if (id === checkRunId) scheduleRefresh();
}

/* ---------- Kategori & Daftar Channel ---------- */
function getCategoryStats() {
  const counts = {};
  state.channels.forEach((c) => { const g = c.group || "Umum"; counts[g] = (counts[g] || 0) + 1; });
  return counts;
}

function populateGroups() {
  const sel = $("groupFilter");
  if (!sel) return;
  const counts = getCategoryStats(), groups = new Set(["ALL", "ONLINE", "FAVORITES", ...Object.keys(counts)]);
  const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;
  sel.innerHTML = "";
  groups.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g;
    opt.textContent = g === "ALL" ? `Semua Grup (${state.channels.length})`
      : g === "ONLINE" ? `✔ Bisa diputar (${okCount})`
      : g === "FAVORITES" ? `★ Favorit (${state.favorites.length})`
      : `${g} (${counts[g] || 0})`;
    sel.appendChild(opt);
  });
  if (!groups.has(state.selectedGroup)) state.selectedGroup = "ALL";
  sel.value = state.selectedGroup;
  renderCategoryModal();
}

function renderCategoryModal() {
  const list = $("categoryModalList");
  if (!list) return;
  const counts = getCategoryStats(), custom = Object.keys(counts);
  const okCount = state.channels.filter((c) => state.status[c.url] === "ok").length;
  if ($("categoryCountBadge")) $("categoryCountBadge").textContent = `${custom.length} Kategori`;
  const entries = [
    { key: "ALL", label: "Semua Grup", count: state.channels.length },
    { key: "ONLINE", label: "✔ Bisa diputar", count: okCount },
    { key: "FAVORITES", label: "★ Favorit", count: state.favorites.length },
    ...custom.map((g) => ({ key: g, label: g, count: counts[g] }))
  ];
  list.innerHTML = "";
  entries.forEach((e) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cat-item" + (state.selectedGroup === e.key ? " active" : "");
    b.innerHTML = `<span>${esc(e.label)}</span><span class="cat-count-pill">[ ${e.count} ]</span>`;
    b.onclick = () => {
      state.selectedGroup = e.key;
      if ($("groupFilter")) $("groupFilter").value = e.key;
      renderChannelList(); renderCategoryModal();
      $("categoryModal")?.classList.add("hidden");
    };
    list.appendChild(b);
  });
}

function toggleFavorite(url, ev) {
  ev?.stopPropagation();
  const idx = state.favorites.indexOf(url);
  idx === -1 ? state.favorites.push(url) : state.favorites.splice(idx, 1);
  showStatus(idx === -1 ? "Ditambahkan ke favorit" : "Dihapus dari favorit");
  localStorage.setItem(KEY.FAV, JSON.stringify(state.favorites));
  populateGroups(); renderChannelList();
}

function renderChannelList() {
  const listEl = $("channelList");
  if (!listEl) return;
  const scroll = listEl.scrollTop, q = state.searchQuery.toLowerCase();
  state.filteredChannels = state.channels.filter((c) => {
    const gOk = state.selectedGroup === "ALL" ? true
      : state.selectedGroup === "ONLINE" ? state.status[c.url] === "ok"
      : state.selectedGroup === "FAVORITES" ? state.favorites.includes(c.url)
      : c.group === state.selectedGroup;
    return gOk && (!q || c.name.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
  });
  listEl.innerHTML = "";
  if (!state.filteredChannels.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = state.selectedGroup === "ONLINE"
      ? "Belum ada saluran di daftar Bisa diputar. Putar saluran dari Semua Grup atau tunggu sebentar."
      : "Tidak ada saluran yang cocok.";
    return listEl.appendChild(empty);
  }
  const frag = document.createDocumentFragment();
  state.filteredChannels.forEach((ch) => {
    const item = document.createElement("div");
    item.className = "channel-item" + (state.currentChannel?.url === ch.url ? " active" : "");
    item.tabIndex = 0;
    const fav = state.favorites.includes(ch.url);
    const meta = esc(ch.group) + (isDashChannel(ch) ? " · MPD" : "") + (state.status[ch.url] === "ok" ? " · ✔" : "");
    item.innerHTML = `<div class="channel-info">${ch.logo ? `<img src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ""}<div class="channel-meta"><div class="channel-name">${esc(ch.name)}</div><div class="channel-group">${meta}</div></div></div><button type="button" class="fav-btn ${fav ? "is-fav" : ""}" title="Favorit">${fav ? "★" : "☆"}</button>`;
    item.onclick = () => playChannel(ch);
    item.onkeydown = (e) => { if (e.key === "Enter") playChannel(ch); };
    item.querySelector(".fav-btn").onclick = (e) => toggleFavorite(ch.url, e);
    frag.appendChild(item);
  });
  listEl.appendChild(frag);
  listEl.scrollTop = scroll;
}

/* ---------- DRM & Pemutar Cepat ---------- */
function b64UrlToHex(b64) {
  const raw = atob((b64 + "=".repeat((4 - b64.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Array.from(raw, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}
function buildShakaDrm(ch) {
  const k = (ch.licenseKey || "").trim(), t = (ch.licenseType || "").toLowerCase();
  if (!k) return null;
  if (!k.startsWith("http") && !k.startsWith("{") && k.includes(":")) {
    const [kid, key] = k.split(":");
    return kid && key ? { clearKeys: { [kid.trim().toLowerCase()]: key.trim().toLowerCase() } } : null;
  }
  if (k.startsWith("{")) {
    try {
      const ck = {};
      (JSON.parse(k).keys || []).forEach((x) => { if (x.kid && x.k) ck[b64UrlToHex(x.kid)] = b64UrlToHex(x.k); });
      return Object.keys(ck).length ? { clearKeys: ck } : null;
    } catch { return null; }
  }
  return k.startsWith("http") ? { servers: { [t.includes("clearkey") ? "org.w3.clearkey" : "com.widevine.alpha"]: k } } : null;
}

async function stopActivePlayers() {
  if (state.hls) { state.hls.destroy(); state.hls = null; }
  if (state.shaka) { try { await state.shaka.destroy(); } catch {} state.shaka = null; }
}
function markChannelStatus(url, res) {
  if (!url) return;
  state.status[url] = res;
  localStorage.setItem(KEY.STATUS, JSON.stringify(state.status));
  populateGroups(); renderChannelList();
}

async function playChannel(ch, retryAlt = false) {
  const video = $("videoPlayer");
  if (!video || !ch?.url) return;
  const token = ++state.playToken;
  state.currentChannel = ch; state.isBuffering = true; state.lastPlayTimestamp = Date.now();
  localStorage.setItem(KEY.LAST, JSON.stringify(ch));
  renderChannelList();

  const useProxyNow = (ch.ref || ch.ua) ? (retryAlt ? !state.useProxy : state.useProxy) : retryAlt;
  showStatus(`Memutar: ${ch.name}`, false);
  await stopActivePlayers();
  if (token !== state.playToken) return;

  if (isDashChannel(ch)) {
    if (!window.shaka) { state.isBuffering = false; return showStatus("Library .mpd belum termuat"); }
    if (!state.shakaReady) { shaka.polyfill.installAll(); state.shakaReady = true; }
    if (!shaka.Player.isBrowserSupported()) { state.isBuffering = false; return showStatus("Browser tidak mendukung .mpd"); }
    const p = new shaka.Player(); state.shaka = p;
    const drm = buildShakaDrm(ch);
    p.configure({ ...(drm ? { drm } : {}), abr: { defaultBandwidthEstimate: 450000 }, streaming: { bufferingGoal: 6, rebufferingGoal: 0.5, retryParameters: { maxAttempts: 1, baseDelay: 400, backoffFactor: 1.5, timeout: 6000 } } });
    p.getNetworkingEngine().registerRequestFilter((type, req) => {
      if (type !== shaka.net.NetworkingEngine.RequestType.LICENSE) {
        req.uris[0] = pakaiProxy(unwrapProxy(req.uris[0]).url, useProxyNow, ch.ref, ch.ua);
      }
    });
    try {
      await p.attach(video); await p.load(ch.url);
      if (token !== state.playToken) return;
      video.play().catch(() => {}); state.isBuffering = false;
      markChannelStatus(ch.url, "ok"); showStatus(`Tayang: ${ch.name}`);
    } catch {
      if (token !== state.playToken) return;
      if (!retryAlt) { showStatus("Mencoba jalur alternatif...", false); await playChannel(ch, true); }
      else { state.isBuffering = false; markChannelStatus(ch.url, "fail"); showStatus(`Siaran .mpd offline / DRM: ${ch.name}`); await stopActivePlayers(); }
    }
    return;
  }

  const streamUrl = pakaiProxy(ch.url, useProxyNow, ch.ref, ch.ua);
  if (window.Hls?.isSupported()) {
    const hls = new Hls({ enableWorker: true, lowLatencyMode: true, startLevel: 0, maxBufferLength: 6, maxMaxBufferLength: 14, maxBufferSize: 10e6, manifestLoadingTimeOut: 5000, manifestLoadingMaxRetry: 0, levelLoadingTimeOut: 5000, levelLoadingMaxRetry: 1, fragLoadingTimeOut: 8000, fragLoadingMaxRetry: 1 });
    state.hls = hls; hls.loadSource(streamUrl); hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (token !== state.playToken) return;
      video.play().catch(() => {}); state.isBuffering = false;
      markChannelStatus(ch.url, "ok"); showStatus(`Tayang: ${ch.name}`);
    });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (token !== state.playToken || !d.fatal) return;
      if (!retryAlt) { showStatus("Mencoba jalur alternatif...", false); playChannel(ch, true); }
      else { state.isBuffering = false; markChannelStatus(ch.url, "fail"); showStatus(`Siaran offline / diblokir: ${ch.name}`); hls.destroy(); }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = streamUrl; video.play().catch(() => {}); state.isBuffering = false;
    markChannelStatus(ch.url, "ok"); showStatus(`Tayang: ${ch.name}`);
  } else { state.isBuffering = false; showStatus("Browser tidak mendukung .m3u8"); }
}

/* ---------- Fullscreen Edge-to-Edge & Navigasi ---------- */
function setFullscreenState(enable) {
  const box = $("playerContainer");
  if (!box) return;
  const fs = Boolean(enable);
  box.classList.toggle("is-fs", fs);
  document.documentElement.classList.toggle("fs-active", fs);
  document.body.classList.toggle("fs-active", fs);
  if (fs) {
    screen.orientation?.lock?.("landscape").catch(() => {});
    try { if (!history.state?.tvnzmFs) history.pushState({ tvnzmFs: true }, ""); } catch {}
  } else {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    try { screen.orientation?.unlock?.(); } catch {}
  }
  document.dispatchEvent(new Event("tvnzm-fs-change"));
}
const toggleFullscreenLandscape = () => setFullscreenState(!$("playerContainer")?.classList.contains("is-fs"));

function switchChannelByOffset(offset) {
  const len = state.filteredChannels.length;
  if (!len) return;
  const idx = state.filteredChannels.findIndex((c) => state.currentChannel?.url === c.url);
  playChannel(state.filteredChannels[idx === -1 ? 0 : (idx + offset + len) % len]);
}

function initApp() {
  applyTheme(getSavedTheme());
  applyAppLogo(localStorage.getItem(KEY.LOGO) || "");

  const inp = $("playlistInput");
  $("loadBtn")?.addEventListener("click", () => loadPlaylistSource(inp?.value));
  inp?.addEventListener("keydown", (e) => { if (e.key === "Enter") loadPlaylistSource(inp.value); });

  $("fileLoadBtn")?.addEventListener("click", () => $("playlistFileInput")?.click());
  $("playlistFileInput")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => loadPlaylistSource(String(r.result || ""));
    r.readAsText(f); e.target.value = "";
  });

  $("appLogoFile")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const u = URL.createObjectURL(f), img = new Image();
    img.onload = () => {
      const ratio = Math.min(1, 256 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * ratio)); c.height = Math.max(1, Math.round(img.height * ratio));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      saveAppLogo(c.toDataURL("image/png")); URL.revokeObjectURL(u);
    };
    img.onerror = () => showStatus("Gambar logo tidak valid");
    img.src = u; e.target.value = "";
  });
  $("appLogoApply")?.addEventListener("click", () => { const u = $("appLogoUrl")?.value.trim(); if (u) saveAppLogo(u); });
  $("appLogoClear")?.addEventListener("click", () => { if ($("appLogoUrl")) $("appLogoUrl").value = ""; saveAppLogo(""); });

  const bindModal = (openId, modalId, closeIds, onOpen) => {
    const m = $(modalId);
    $(openId)?.addEventListener("click", () => { onOpen?.(); m?.classList.remove("hidden"); });
    closeIds.forEach((cid) => $(cid)?.addEventListener("click", () => m?.classList.add("hidden")));
    m?.addEventListener("click", (e) => { if (e.target === m) m.classList.add("hidden"); });
  };
  bindModal("categorySheetBtn", "categoryModal", ["closeCategoryBtn"], renderCategoryModal);
  bindModal("layoutModalBtn", "layoutModal", ["closeLayoutBtn", "saveLayoutBtn"]);

  $("groupFilter")?.addEventListener("change", (e) => { state.selectedGroup = e.target.value; renderChannelList(); renderCategoryModal(); });
  $("searchInput")?.addEventListener("input", (e) => { state.searchQuery = e.target.value; renderChannelList(); });
  $("fullscreenBtn")?.addEventListener("click", toggleFullscreenLandscape);

  const syncProxyBtn = () => { if ($("proxyToggleBtn")) $("proxyToggleBtn").textContent = `Proxy CORS: ${state.useProxy ? "ON" : "OFF"}`; };
  syncProxyBtn();
  $("proxyToggleBtn")?.addEventListener("click", () => {
    state.useProxy = !state.useProxy; localStorage.setItem(KEY.PROXY, String(state.useProxy)); syncProxyBtn();
    showStatus(state.useProxy ? "Proxy CORS aktif" : "Proxy CORS nonaktif");
    if (state.currentChannel) playChannel(state.currentChannel);
  });

  const onTheme = () => applyTheme({
    bgColor: $("bgColorPicker")?.value || DEFAULT_THEME.bgColor,
    cardColor: $("cardColorPicker")?.value || DEFAULT_THEME.cardColor,
    accentColor: $("accentColorPicker")?.value || DEFAULT_THEME.accentColor,
    layoutMode: $("layoutModeSelect")?.value || DEFAULT_THEME.layoutMode,
    marqueeText: $("marqueeInput")?.value || DEFAULT_THEME.marqueeText
  });
  ["bgColorPicker", "cardColorPicker", "accentColorPicker", "layoutModeSelect", "marqueeInput"].forEach((id) => {
    $(id)?.addEventListener("input", onTheme); $(id)?.addEventListener("change", onTheme);
  });
  $("goldThemePresetBtn")?.addEventListener("click", () => {
    applyTheme({ ...GOLD_THEME, layoutMode: $("layoutModeSelect")?.value || "side", marqueeText: $("marqueeInput")?.value || GOLD_THEME.marqueeText });
    showStatus("Tema Hitam & Emas diterapkan");
  });
  $("resetThemeBtn")?.addEventListener("click", () => { applyTheme(DEFAULT_THEME); showStatus("Tema direset"); });

  ["touchstart", "click", "keydown"].forEach((ev) => document.addEventListener(ev, () => {
    const s = $("statusText");
    if (s?.style.opacity === "1") { clearTimeout(state.hideTimer); state.hideTimer = setTimeout(() => { s.style.opacity = "0"; }, 3000); }
  }, { passive: true }));

  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (e.key === "ChannelUp" || e.key === "PageUp") switchChannelByOffset(-1);
    if (e.key === "ChannelDown" || e.key === "PageDown") switchChannelByOffset(1);
  });

  const savedUrl = localStorage.getItem(KEY.URL);
  if (inp && savedUrl) inp.value = savedUrl;
  const savedCh = readJSON(KEY.CH, []);
  if (savedCh.length) { state.channels = savedCh; populateGroups(); renderChannelList(); runChecks(); }
  const last = readJSON(KEY.LAST, null);
  if (last?.url) playChannel(last);
}
document.addEventListener("DOMContentLoaded", initApp);
