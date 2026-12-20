const PROXY_URL = "https://tv-proxy.nizamzidansec10.workers.dev/?url=";
const KEY = {
  URL: "tvnzma_playlist_url", CH: "tvnzma_channels", FAV: "tvnzma_favorites",
  PROXY: "tvnzma_use_proxy", LAST: "tvnzma_last_channel", THEME: "tvnzma_theme",
  STATUS: "tvnzma_status", LOGO: "tvnzma_logo_image", UA: "tvnzma_user_agent"
};
const DEFAULT_UAS = [
  "OTT Navigator/1.6.7.4",
  "TiviMate/4.7.0",
  "VLC/3.0.20",
  "ExoPlayer/2.19.1"
];
const DEFAULT_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="26" fill="#09090b"/><rect x="6" y="6" width="108" height="108" rx="21" fill="none" stroke="#d4af37" stroke-width="3"/><rect x="18" y="20" width="84" height="80" rx="12" fill="none" stroke="#d4af37" stroke-width="2" opacity="0.7"/><text x="60" y="42" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="18" letter-spacing="2">TV</text><polygon points="50,48 76,62 50,76" fill="#d4af37"/><text x="60" y="94" text-anchor="middle" fill="#d4af37" font-family="Arial,sans-serif" font-weight="800" font-size="16" letter-spacing="2">NZM</text></svg>`
);
const GOLD_THEME = {
  bgColor: "#09090b", cardColor: "#121216", accentColor: "#d4af37", layoutMode: "side",
  marqueeText: "Selamat menonton di TV NZM — Tempel link playlist .m3u, .m3u8, .mpd, atau tekan XC untuk Xtream Codes."
};
const DEFAULT_THEME = { ...GOLD_THEME };
const $ = (id) => document.getElementById(id);
const readJSON = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
const safeSetItem = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const escapeHtml = esc;

const state = {
  channels: [], filteredChannels: [], favorites: readJSON(KEY.FAV, []), status: readJSON(KEY.STATUS, {}),
  currentChannel: null, selectedGroup: "ALL", searchQuery: "",
  useProxy: localStorage.getItem(KEY.PROXY) !== "false",
  customUa: (localStorage.getItem(KEY.UA) || "").trim(),
  hls: null, shaka: null, mpegts: null, shakaReady: false,
  isBuffering: false, lastPlayTimestamp: 0, playToken: 0, hideTimer: null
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

function showStatus(msg, autoHide = true, ms = 3200) {
  const el = $("statusText");
  if (!el) return;
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(state.hideTimer);
  if (autoHide) state.hideTimer = setTimeout(() => { el.style.opacity = "0"; }, ms);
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
  safeSetItem(KEY.THEME, JSON.stringify(t));
}
const getSavedTheme = () => readJSON(KEY.THEME, null) || DEFAULT_THEME;

/* ---------- Proxy & Native HTTP Bridge ---------- */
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

const nativePending = {};
let nativeSeq = 1;
window.__tvNzmNativeHttpDone = (id, res) => {
  const entry = nativePending[id];
  if (!entry) return;
  clearTimeout(entry.timer);
  delete nativePending[id];
  let body = "";
  try { body = window.NativeTV?.takeBody?.(id) || ""; } catch {}
  entry.resolve({ ...res, body });
};

function nativeFetch(url, ua = "", ref = "") {
  if (!window.NativeTV || typeof window.NativeTV.fetchUrl !== "function") return null;
  const id = nativeSeq++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!nativePending[id]) return;
      delete nativePending[id];
      try { window.NativeTV?.takeBody?.(id); } catch {}
      resolve({ ok: false, status: 0, body: "", error: "Timeout mengambil URL" });
    }, 22000);
    nativePending[id] = { resolve, timer };
    try {
      window.NativeTV.fetchUrl(id, url, ua || "", ref || "");
    } catch (e) {
      clearTimeout(timer);
      delete nativePending[id];
      resolve({ ok: false, status: 0, body: "", error: e.message || "Bridge error" });
    }
  });
}

async function fetchOnce(url, ua = "", ref = "") {
  if (window.NativeTV?.fetchUrl) {
    const n = await nativeFetch(url, ua, ref);
    if (n && n.status > 0) return { ...n, via: "native" };
    if (n && n.status === 0) return { ...n, via: "native" };
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return { ok: r.ok, status: r.status, finalUrl: r.url || url, contentType: r.headers.get("content-type") || "", body: await r.text(), via: "web" };
  } catch (e) {
    return { ok: false, status: 0, body: "", error: e.message || "Gagal koneksi", via: "web" };
  } finally {
    clearTimeout(t);
  }
}

async function fetchViaProxyOnce(url, ua = "", ref = "") {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch(pakaiProxy(url, true, ref, ua), { signal: ctrl.signal });
    return { ok: r.ok, status: r.status, finalUrl: url, contentType: r.headers.get("content-type") || "", body: await r.text(), via: "proxy" };
  } catch (e) {
    return { ok: false, status: 0, body: "", error: e.message || "Proxy gagal", via: "proxy" };
  } finally {
    clearTimeout(t);
  }
}

function getUaCandidates() {
  const list = state.customUa ? [state.customUa, ...DEFAULT_UAS] : [...DEFAULT_UAS];
  return [...new Set(list.filter(Boolean))];
}

function normalizeUrlList(raw) {
  const s = (raw || "").trim();
  if (!s) return [];
  const urls = [];
  const pushUnique = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  const hasProto = /^https?:\/\//i.test(s);
  const bases = hasProto ? [s] : [`https://${s}`, `http://${s}`];

  for (const b of bases) {
    try {
      const p = new URL(b);
      if (/\/get\.php$/i.test(p.pathname) && !p.searchParams.has("output")) {
        const m = new URL(b); m.searchParams.set("output", "m3u8"); pushUnique(m.toString());
        const t = new URL(b); t.searchParams.set("output", "ts"); pushUnique(t.toString());
      }
      pushUnique(b);
    } catch {
      pushUnique(b);
    }
  }
  return urls;
}

function htmlPreview(text) {
  return String(text || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

/* ---------- Parser M3U Ketat ---------- */
function parseM3U(content) {
  const text = String(content || "").trim();
  if (!text) throw new Error("Respons server kosong.");

  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const j = JSON.parse(text);
      if (j && (j.ok === false || j.err || j.error)) {
        const info = [j.err || j.error, Array.isArray(j.routes) ? `Routes: ${j.routes.join(", ")}` : ""].filter(Boolean).join(" | ");
        throw new Error(`Respons JSON API (bukan M3U): ${info || text.slice(0, 100)}`);
      }
    } catch (e) {
      if (e.message.startsWith("Respons JSON API")) throw e;
    }
    throw new Error(`Respons berupa JSON, bukan playlist M3U: ${text.slice(0, 100)}`);
  }

  if (/^<!doctype\s+html|^<html/i.test(text) || /akses ditolak|redirect atau akses via web|403 forbidden/i.test(text.slice(0, 800))) {
    throw new Error(`Ditolak / halaman web: ${htmlPreview(text) || "Akses ditolak"}`);
  }

  if (!text.includes("#EXTM3U") && !text.includes("#EXTINF:")) {
    throw new Error(`Bukan format M3U valid. Awal isi: ${htmlPreview(text).slice(0, 110)}`);
  }

  const res = [];
  let meta = null, ref = "", ua = "", licType = "", licKey = "";
  for (const raw of text.split(/\r?\n/)) {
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
      if (!/^https?:\/\//i.test(un.url)) continue;
      res.push({
        id: `${res.length}-${un.url}`, name: meta?.name || `Channel ${res.length + 1}`,
        group: meta?.group || "Umum", logo: meta?.logo || "", url: un.url,
        ref: ref || un.ref, ua: ua || un.ua, licenseType: licType, licenseKey: licKey
      });
      meta = null; ref = ua = licType = licKey = "";
    }
  }
  if (!res.length) throw new Error("Tidak ada URL siaran http/https valid di dalam playlist.");
  return res;
}

/* ---------- Xtream Codes (get.php + player_api.php) ---------- */
function extractXtreamCreds(rawUrl) {
  try {
    const p = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`);
    const u = p.searchParams.get("username");
    const pw = p.searchParams.get("password");
    if (u && pw && /\/(get|player_api)\.php$/i.test(p.pathname)) {
      return { server: p.origin, username: u, password: pw };
    }
  } catch {}
  return null;
}

async function fetchJsonSmart(url, ua) {
  let r = await fetchOnce(url, ua);
  if (!r.ok && r.status === 0) r = await fetchViaProxyOnce(url, ua);
  if (!r.ok && !r.body) throw new Error(r.error || `HTTP ${r.status}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return JSON.parse(r.body);
}

async function loadXtreamSource(rawServer, rawUser, rawPass, statusCb) {
  const srv = (rawServer || "").trim().replace(/\/+$/, "");
  const user = (rawUser || "").trim();
  const pass = (rawPass || "").trim();
  if (!srv || !user || !pass) throw new Error("Isi Server URL, Username, dan Password.");

  const baseCandidates = /^https?:\/\//i.test(srv) ? [srv] : [`http://${srv}`, `https://${srv}`];
  const uEnc = encodeURIComponent(user);
  const pEnc = encodeURIComponent(pass);
  const ua = state.customUa || DEFAULT_UAS[0];
  let lastErr = "Tidak dapat terhubung ke server Xtream.";

  for (const base of baseCandidates) {
    statusCb?.(`Mengecek akun di ${base}...`);
    let allowedExt = "m3u8";
    try {
      const info = await fetchJsonSmart(`${base}/player_api.php?username=${uEnc}&password=${pEnc}`, ua);
      const ui = info?.user_info;
      if (ui && (ui.auth === 0 || String(ui.auth) === "0")) {
        throw new Error("Login ditolak (username/password salah).");
      }
      if (ui?.status && !/active/i.test(ui.status)) {
        throw new Error(`Status akun: ${ui.status} (kedaluwarsa / nonaktif).`);
      }
      if (Array.isArray(ui?.allowed_output_formats) && !ui.allowed_output_formats.includes("m3u8") && ui.allowed_output_formats.includes("ts")) {
        allowedExt = "ts";
      }
    } catch (e) {
      if (/Login ditolak|Status akun:/i.test(e.message)) throw e;
      lastErr = e.message;
    }

    const m3uUrls = allowedExt === "ts"
      ? [`${base}/get.php?username=${uEnc}&password=${pEnc}&type=m3u_plus&output=ts`, `${base}/get.php?username=${uEnc}&password=${pEnc}&type=m3u_plus&output=m3u8`]
      : [`${base}/get.php?username=${uEnc}&password=${pEnc}&type=m3u_plus&output=m3u8`, `${base}/get.php?username=${uEnc}&password=${pEnc}&type=m3u_plus&output=ts`];

    for (const mUrl of m3uUrls) {
      statusCb?.("Mengambil daftar saluran (get.php)...");
      let r = await fetchOnce(mUrl, ua);
      if (!r.ok && r.status === 0) r = await fetchViaProxyOnce(mUrl, ua);
      if (r.body) {
        try {
          const parsed = parseM3U(r.body);
          saveAndRenderChannels(parsed, mUrl);
          return parsed.length;
        } catch (e) { lastErr = e.message; }
      } else {
        lastErr = r.error || `HTTP ${r.status}`;
      }
    }

    try {
      statusCb?.("get.php gagal, mencoba player_api.php...");
      const cats = await fetchJsonSmart(`${base}/player_api.php?username=${uEnc}&password=${pEnc}&action=get_live_categories`, ua);
      const streams = await fetchJsonSmart(`${base}/player_api.php?username=${uEnc}&password=${pEnc}&action=get_live_streams`, ua);
      if (Array.isArray(streams) && streams.length) {
        const catMap = {};
        if (Array.isArray(cats)) cats.forEach((c) => { catMap[String(c.category_id)] = c.category_name; });
        const channels = streams.map((s, i) => {
          const url = `${base}/live/${uEnc}/${pEnc}/${s.stream_id}.${allowedExt}`;
          return {
            id: `${i}-${url}`,
            name: s.name || `Channel ${i + 1}`,
            group: catMap[String(s.category_id)] || "Live TV",
            logo: s.stream_icon || "",
            url, ref: "", ua: state.customUa || "", licenseType: "", licenseKey: ""
          };
        });
        saveAndRenderChannels(channels, `${base}/player_api.php?username=${uEnc}&password=${pEnc}`);
        return channels.length;
      }
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(lastErr);
}

/* ---------- Muat Playlist Multi-Format ---------- */
async function loadPlaylistSource(raw) {
  const input = (raw || "").trim();
  if (!input) return showStatus("Masukkan link .m3u / .m3u8 / .mpd atau tekan XC");
  showStatus("Memuat daftar saluran...", false);

  try {
    if (/^https?:\/\/(www\.)?(t\.me|telegram\.me)\//i.test(input)) {
      throw new Error("Link Telegram bukan playlist IPTV (.m3u / .m3u8 / Xtream).");
    }

    if (input.includes("#EXTINF") || input.startsWith("#EXTM3U")) {
      const parsed = parseM3U(input);
      saveAndRenderChannels(parsed, "");
      return showStatus(`Berhasil memuat ${parsed.length} saluran`);
    }

    const creds = extractXtreamCreds(input);
    if (creds && /\/player_api\.php/i.test(input)) {
      const count = await loadXtreamSource(creds.server, creds.username, creds.password, (m) => showStatus(m, false));
      return showStatus(`Berhasil memuat ${count} saluran dari Xtream`);
    }

    if (!/\/get\.php(\?|$)/i.test(input) && /\.(m3u8|mpd|ts)(\?|#|$)/i.test(input)) {
      const directUrl = /^https?:\/\//i.test(input) ? input : `https://${input}`;
      const ch = [{ id: `0-${directUrl}`, name: "Live Stream", group: "Langsung", logo: "", url: directUrl, ref: "", ua: "", licenseType: "", licenseKey: "" }];
      saveAndRenderChannels(ch, directUrl);
      return playChannel(ch[0]);
    }

    const urlCandidates = normalizeUrlList(input);
    const uaCandidates = getUaCandidates();
    let lastErr = "Gagal menghubungi server playlist.";
    let gotNetworkFailure = false;

    for (const url of urlCandidates) {
      for (let i = 0; i < uaCandidates.length; i++) {
        const ua = uaCandidates[i];
        const r = await fetchOnce(url, ua);

        if (r.status === 0) {
          gotNetworkFailure = true;
          lastErr = r.error || "Koneksi gagal / SSL error";
          break;
        }

        if (r.body) {
          try {
            const parsed = parseM3U(r.body);
            saveAndRenderChannels(parsed, r.finalUrl || url);
            return showStatus(`Berhasil memuat ${parsed.length} saluran`);
          } catch (e) {
            lastErr = e.message;
            if (e.message.startsWith("Respons JSON API")) return showStatus(`Gagal: ${lastErr}`, true, 6500);
            if (!/Ditolak|halaman web|403/i.test(lastErr) && r.status >= 400) break;
          }
        } else {
          lastErr = `HTTP ${r.status}`;
          if (r.status !== 403 && r.status !== 401) break;
        }
      }

      if (gotNetworkFailure) {
        const pr = await fetchViaProxyOnce(url, uaCandidates[0]);
        if (pr.body) {
          try {
            const parsed = parseM3U(pr.body);
            saveAndRenderChannels(parsed, url);
            return showStatus(`Berhasil memuat ${parsed.length} saluran (via Proxy)`);
          } catch (e) { lastErr = e.message; }
        } else if (pr.status > 0) {
          lastErr = `HTTP ${pr.status} (via Proxy)`;
        }
      }
    }

    if (creds) {
      showStatus("get.php gagal, mencoba player_api.php...", false);
      const count = await loadXtreamSource(creds.server, creds.username, creds.password, (m) => showStatus(m, false));
      return showStatus(`Berhasil memuat ${count} saluran dari Xtream`);
    }

    showStatus(`Gagal memuat: ${lastErr}`, true, 6500);
  } catch (e) {
    showStatus(`Gagal memuat: ${e.message}`, true, 6500);
  }
}

function saveAndRenderChannels(channels, sourceUrl) {
  state.channels = channels;
  state.selectedGroup = "ALL";
  const valid = new Set(channels.map((c) => c.url)), kept = {};
  for (const u of Object.keys(state.status)) if (valid.has(u)) kept[u] = state.status[u];
  state.status = kept;
  const savedOk = safeSetItem(KEY.CH, JSON.stringify(channels));
  safeSetItem(KEY.STATUS, JSON.stringify(kept));
  if (sourceUrl) safeSetItem(KEY.URL, sourceUrl);
  if (!savedOk) showStatus(`Dimuat ${channels.length} saluran (terlalu besar untuk disimpan lokal)`, true, 5000);
  populateGroups();
  renderChannelList();
  runChecks();
}

/* ---------- Cek Saluran Senyap di Latar Belakang ---------- */
let checkRunId = 0, refreshTimer = null;
const isDashChannel = (ch) => Boolean(ch?.url && /\.mpd(\?|#|$)/i.test(ch.url));
const isTsChannel = (ch) => Boolean(ch?.url && (
  /\.ts(\?|#|$)/i.test(ch.url) ||
  /[?&]output=ts\b/i.test(ch.url) ||
  (/^https?:\/\/[^/]+:\d+\/(live\/)?[^/]+\/[^/]+\/\d+$/i.test(ch.url) && !/\.(m3u8|mpd)(\?|#|$)/i.test(ch.url))
));
const isXtreamAuthStream = (url) => /\/live\/[^/]+\/[^/]+\/\d+/i.test(url || "") || /:\d+\/[^/]+\/[^/]+\/\d+$/i.test(url || "");

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    safeSetItem(KEY.STATUS, JSON.stringify(state.status));
    populateGroups();
    if (state.selectedGroup === "ONLINE") renderChannelList();
  }, 1000);
}

async function checkChannel(ch) {
  if (!ch?.url || !/^https?:\/\//i.test(ch.url)) return "fail";
  if (isXtreamAuthStream(ch.url)) return "skip";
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
    if (type.includes("text/html") || type.includes("application/json")) return "fail";
    if (dash || type.includes("dash+xml")) return (await res.text()).includes("<MPD") ? "ok" : "fail";
    if (isTsChannel(ch) || type.includes("mp2t") || type.includes("octet-stream")) { ctrl.abort(); return "ok"; }
    if (ch.url.toLowerCase().includes(".m3u") || type.includes("mpegurl")) {
      return (await res.text()).includes("#EXTM3U") ? "ok" : "fail";
    }
    ctrl.abort();
    return "ok";
  } catch { return "fail"; } finally { clearTimeout(t); }
}

async function runChecks(force = false) {
  const id = ++checkRunId, q = state.channels.filter((c) => (force || !state.status[c.url]) && !isXtreamAuthStream(c.url));
  if (q.length > 1000) return;
  for (const ch of q) {
    if (id !== checkRunId) return;
    while (id === checkRunId && (state.isBuffering || Date.now() - state.lastPlayTimestamp < 2500)) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (id !== checkRunId) return;
    if (!force && state.status[ch.url]) continue;
    const res = await checkChannel(ch);
    if (res !== "skip") {
      state.status[ch.url] = res;
      scheduleRefresh();
    }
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
  safeSetItem(KEY.FAV, JSON.stringify(state.favorites));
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
  state.filteredChannels.slice(0, 1500).forEach((ch) => {
    const item = document.createElement("div");
    item.className = "channel-item" + (state.currentChannel?.url === ch.url ? " active" : "");
    item.tabIndex = 0;
    const fav = state.favorites.includes(ch.url);
    const meta = esc(ch.group) + (isDashChannel(ch) ? " · MPD" : isTsChannel(ch) ? " · TS" : "") + (state.status[ch.url] === "ok" ? " · ✔" : "");
    item.innerHTML = `<div class="channel-info">${ch.logo ? `<img src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ""}<div class="channel-meta"><div class="channel-name">${esc(ch.name)}</div><div class="channel-group">${meta}</div></div></div><button type="button" class="fav-btn ${fav ? "is-fav" : ""}" title="Favorit">${fav ? "★" : "☆"}</button>`;
    item.onclick = () => playChannel(ch);
    item.onkeydown = (e) => { if (e.key === "Enter") playChannel(ch); };
    item.querySelector(".fav-btn").onclick = (e) => toggleFavorite(ch.url, e);
    frag.appendChild(item);
  });
  listEl.appendChild(frag);
  listEl.scrollTop = scroll;
}

/* ---------- DRM & Pemutar (DASH / MPEG-TS / HLS) ---------- */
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
  if (state.hls) { try { state.hls.destroy(); } catch {} state.hls = null; }
  if (state.mpegts) {
    try { state.mpegts.pause(); state.mpegts.unload(); state.mpegts.detachMediaElement(); state.mpegts.destroy(); } catch {}
    state.mpegts = null;
  }
  if (state.shaka) { try { await state.shaka.destroy(); } catch {} state.shaka = null; }
}
function markChannelStatus(url, res) {
  if (!url) return;
  state.status[url] = res;
  safeSetItem(KEY.STATUS, JSON.stringify(state.status));
  populateGroups(); renderChannelList();
}

async function playChannel(ch, retryAlt = false) {
  const video = $("videoPlayer");
  if (!video || !ch?.url) return;
  const token = ++state.playToken;
  state.currentChannel = ch; state.isBuffering = true; state.lastPlayTimestamp = Date.now();
  safeSetItem(KEY.LAST, JSON.stringify(ch));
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
        req.uris[0] = pakaiProxy(unwrapProxy(req.uris[0]).url, useProxyNow, ch.ref, ch.ua || state.customUa);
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

  const streamUrl = pakaiProxy(ch.url, useProxyNow, ch.ref, ch.ua || state.customUa);

  if (isTsChannel(ch) && window.mpegts?.isSupported()) {
    try {
      const player = mpegts.createPlayer(
        { type: "mpegts", isLive: true, url: streamUrl, cors: true },
        { enableWorker: false, enableStashBuffer: false, lazyLoad: false }
      );
      state.mpegts = player;
      player.attachMediaElement(video);
      player.load();
      video.play().catch(() => {});
      const onPlayOk = () => {
        if (token !== state.playToken) return;
        state.isBuffering = false;
        markChannelStatus(ch.url, "ok");
        showStatus(`Tayang: ${ch.name}`);
      };
      video.addEventListener("playing", onPlayOk, { once: true });
      player.on(mpegts.Events.ERROR, () => {
        if (token !== state.playToken) return;
        video.removeEventListener("playing", onPlayOk);
        if (!retryAlt) { showStatus("Mencoba jalur alternatif...", false); playChannel(ch, true); }
        else { state.isBuffering = false; markChannelStatus(ch.url, "fail"); showStatus(`Siaran .ts offline / diblokir: ${ch.name}`); stopActivePlayers(); }
      });
      return;
    } catch {}
  }

  if (window.Hls?.isSupported()) {
    const hls = new Hls({ enableWorker: true, lowLatencyMode: true, startLevel: 0, maxBufferLength: 6, maxMaxBufferLength: 14, maxBufferSize: 10e6, manifestLoadingTimeOut: 6000, manifestLoadingMaxRetry: 0, levelLoadingTimeOut: 6000, levelLoadingMaxRetry: 1, fragLoadingTimeOut: 8000, fragLoadingMaxRetry: 1 });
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
  } else { state.isBuffering = false; showStatus("Browser tidak mendukung format siaran ini"); }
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
  bindModal("xtreamOpenBtn", "xtreamModal", ["closeXtreamBtn"]);

  $("xtreamLoadBtn")?.addEventListener("click", async () => {
    const btn = $("xtreamLoadBtn"), st = $("xtreamStatus");
    if (btn) btn.disabled = true;
    try {
      const count = await loadXtreamSource(
        $("xtreamServer")?.value,
        $("xtreamUser")?.value,
        $("xtreamPass")?.value,
        (m) => { if (st) st.textContent = m; }
      );
      if (st) st.textContent = `Berhasil memuat ${count} saluran.`;
      showStatus(`Berhasil memuat ${count} saluran dari Xtream`);
      $("xtreamModal")?.classList.add("hidden");
    } catch (e) {
      if (st) st.textContent = `Gagal: ${e.message}`;
      showStatus(`Gagal Xtream: ${e.message}`, true, 6500);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  if ($("uaInput")) {
    $("uaInput").value = state.customUa;
    $("uaInput").addEventListener("change", (e) => {
      state.customUa = e.target.value.trim();
      state.customUa ? safeSetItem(KEY.UA, state.customUa) : localStorage.removeItem(KEY.UA);
      showStatus(state.customUa ? `User-Agent diset: ${state.customUa}` : "User-Agent kembali otomatis");
    });
  }

  $("groupFilter")?.addEventListener("change", (e) => { state.selectedGroup = e.target.value; renderChannelList(); renderCategoryModal(); });
  $("searchInput")?.addEventListener("input", (e) => { state.searchQuery = e.target.value; renderChannelList(); });
  $("fullscreenBtn")?.addEventListener("click", toggleFullscreenLandscape);

  const syncProxyBtn = () => { if ($("proxyToggleBtn")) $("proxyToggleBtn").textContent = `Proxy CORS: ${state.useProxy ? "ON" : "OFF"}`; };
  syncProxyBtn();
  $("proxyToggleBtn")?.addEventListener("click", () => {
    state.useProxy = !state.useProxy; safeSetItem(KEY.PROXY, String(state.useProxy)); syncProxyBtn();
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
    if (s?.style.opacity === "1") { clearTimeout(state.hideTimer); state.hideTimer = setTimeout(() => { s.style.opacity = "0"; }, 3500); }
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
