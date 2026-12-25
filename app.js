(function () {
  const STORE_KEY = "tvnzm_state_v1";
  const CACHE_PREFIX = "tvnzm_cache_";
  const IDB_NAME = "tvnzm_cache_db";
  const IDB_VERSION = 2;
  const IDB_STORE = "slots";
  const IDB_EPG_STORE = "epg";
  const RENDER_STEP = 80;
  const PARSE_CHUNK_LINES = 2500;
  const MAX_SLOTS = 30;
  const MAX_BOOKMARKS = 30;
  const MAX_RECENT = 30;
  const MAX_WEB_RETRY = 3;
  const RETRY_DELAYS_MS = [2000, 4000, 6000];
  const STALL_TIMEOUT_MS = 12000;
  const ASPECT_OPTIONS = [
    { key: "fit", label: "Fit", cls: "ratio-fit" },
    { key: "cover", label: "Cover", cls: "ratio-cover" },
    { key: "fill", label: "Fill", cls: "ratio-fill" },
    { key: "16-9", label: "16:9", cls: "ratio-16-9" }
  ];

  const $ = (id) => document.getElementById(id);

  let hlsInstance = null;
  let fetchSeq = 1;
  let loadSeq = 0;
  let renderedCount = 0;
  const pendingHttp = new Map();
  let toastTimer = null;
  let activeSlotTab = "m3u";
  let idbPromise = null;
  let epgMap = null;
  let activeSubtitleChoice = -1;

  // State reconnect / retry untuk pemutar Web
  let webPlayerSeq = 0;
  let webRetryCount = 0;
  let webRetryTimer = null;
  let webCountdownTimer = null;
  let webStallTimer = null;
  let webUserCancelledRetry = false;
  let webMediaRecoveryTried = false;

  const state = {
    slots: [],
    slotMeta: {},
    activeSlotId: "",
    channels: [],
    filtered: [],
    favorites: {},
    bookmarks: [],
    statuses: {},
    recent: [],
    currentChannel: null,
    mode: "native",
    autoScan: false,
    autoRetry: true,
    sortBy: "default",
    aspectRatio: "fit",
    globalEpgUrl: "",
    category: "",
    search: "",
    onlyFav: false,
    onlyOnline: false,
    onlyRecent: false,
    renderLimit: RENDER_STEP
  };

  function isNative() {
    try {
      return !!(window.NativeTV && typeof window.NativeTV.hasNativePlayer === "function" && window.NativeTV.hasNativePlayer());
    } catch (_) {
      return false;
    }
  }

  function isTv() {
    try {
      return !!(isNative() && typeof window.NativeTV.isTvBox === "function" && window.NativeTV.isTvBox());
    } catch (_) {
      return false;
    }
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normKey(str) {
    return String(str || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function formatClock(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function setBtnLabel(id, text) {
    const btn = $(id);
    if (!btn) return;
    const span = btn.querySelector("span");
    if (span) span.textContent = text;
    else btn.textContent = text;
  }

  function setBtnIcon(id, iconId) {
    const btn = $(id);
    if (!btn) return;
    const use = btn.querySelector("use");
    if (use) use.setAttribute("href", "#" + iconId);
  }

  function syncClearBtn(inputEl) {
    if (!inputEl || !inputEl.id) return;
    const btn = document.querySelector(`[data-clear="${inputEl.id}"]`);
    if (btn) btn.classList.toggle("hidden", !inputEl.value);
  }

  function syncClearButtons() {
    document.querySelectorAll("[data-clear]").forEach((btn) => {
      const targetId = btn.getAttribute("data-clear");
      const el = $(targetId);
      btn.classList.toggle("hidden", !(el && el.value));
    });
  }

  function toast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function makeId(str) {
    let h = 5381;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    return "ch_" + (h >>> 0).toString(36);
  }

  function initials(name) {
    const words = String(name || "TV").replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "TV";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function safeHttpUrl(url) {
    const u = String(url || "").trim();
    return /^https?:\/\//i.test(u) ? u : "";
  }

  function normalizeHost(raw) {
    let h = String(raw || "").trim().replace(/\/+$/, "");
    if (h && !/^https?:\/\//i.test(h)) h = "http://" + h;
    return h;
  }

  function buildXtreamUrl(xt) {
    if (!xt || !xt.host || !xt.user || !xt.pass) return "";
    const host = normalizeHost(xt.host);
    const fmt = xt.format === "ts" ? "ts" : "m3u8";
    return `${host}/get.php?username=${encodeURIComponent(xt.user)}&password=${encodeURIComponent(xt.pass)}&type=m3u_plus&output=${fmt}`;
  }

  function resolveSlotUrl(slot) {
    if (!slot) return "";
    if (slot.sourceType === "xtream" && slot.xtream) {
      return buildXtreamUrl(slot.xtream) || slot.url || "";
    }
    return slot.url || "";
  }

  // IndexedDB v2: store "slots" (playlist besar) + store "epg" (jadwal XMLTV)
  function openCacheDb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
      try {
        if (!("indexedDB" in window)) return resolve(null);
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
          if (!db.objectStoreNames.contains(IDB_EPG_STORE)) {
            db.createObjectStore(IDB_EPG_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function saveSlotCache(slotId, channels) {
    state.slotMeta[slotId] = { count: channels.length, updatedAt: Date.now() };
    saveState();
    const db = await openCacheDb();
    if (db) {
      const ok = await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put(channels, slotId);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
      if (ok) {
        try { localStorage.removeItem(CACHE_PREFIX + slotId); } catch (_) {}
        return;
      }
    }
    try {
      if (channels.length <= 2500) {
        localStorage.setItem(CACHE_PREFIX + slotId, JSON.stringify(channels));
      }
    } catch (_) {}
  }

  async function loadSlotCache(slotId) {
    const db = await openCacheDb();
    if (db) {
      const data = await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get(slotId);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
      if (Array.isArray(data)) return data;
    }
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + slotId);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  async function removeSlotCache(slotId) {
    try { localStorage.removeItem(CACHE_PREFIX + slotId); } catch (_) {}
    if (state.slotMeta[slotId]) {
      delete state.slotMeta[slotId];
      saveState();
    }
    const db = await openCacheDb();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).delete(slotId);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    }
  }

  async function saveEpgCache(cacheKey, payload) {
    const db = await openCacheDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_EPG_STORE, "readwrite");
        tx.objectStore(IDB_EPG_STORE).put(payload, cacheKey);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function loadEpgCache(cacheKey) {
    const db = await openCacheDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_EPG_STORE, "readonly");
        const req = tx.objectStore(IDB_EPG_STORE).get(cacheKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function removeEpgCache(cacheKey) {
    const db = await openCacheDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_EPG_STORE, "readwrite");
        tx.objectStore(IDB_EPG_STORE).delete(cacheKey);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  function validSort(v) {
    return v === "az" || v === "za" || v === "online" || v === "fav" ? v : "default";
  }

  function validAspect(v) {
    return ASPECT_OPTIONS.some((o) => o.key === v) ? v : "fit";
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.slots)) state.slots = parsed.slots.slice(0, MAX_SLOTS);
        if (parsed.slotMeta && typeof parsed.slotMeta === "object") state.slotMeta = parsed.slotMeta;
        if (typeof parsed.activeSlotId === "string") state.activeSlotId = parsed.activeSlotId;
        if (parsed.favorites && typeof parsed.favorites === "object") state.favorites = parsed.favorites;
        if (Array.isArray(parsed.bookmarks)) state.bookmarks = parsed.bookmarks.slice(0, MAX_BOOKMARKS);
        if (parsed.statuses && typeof parsed.statuses === "object") state.statuses = parsed.statuses;
        if (Array.isArray(parsed.recent)) state.recent = parsed.recent.slice(0, MAX_RECENT);
        if (parsed.mode === "web" || parsed.mode === "native") state.mode = parsed.mode;
        if (typeof parsed.autoScan === "boolean") state.autoScan = parsed.autoScan;
        if (typeof parsed.autoRetry === "boolean") state.autoRetry = parsed.autoRetry;
        if (typeof parsed.sortBy === "string") state.sortBy = validSort(parsed.sortBy);
        if (typeof parsed.aspectRatio === "string") state.aspectRatio = validAspect(parsed.aspectRatio);
        if (typeof parsed.globalEpgUrl === "string") state.globalEpgUrl = parsed.globalEpgUrl;
      }
    } catch (_) {}

    if (!isNative()) state.mode = "web";
    if (!state.activeSlotId && state.slots.length) {
      state.activeSlotId = state.slots[0].id;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        slots: state.slots.slice(0, MAX_SLOTS),
        slotMeta: state.slotMeta,
        activeSlotId: state.activeSlotId,
        favorites: state.favorites,
        bookmarks: state.bookmarks.slice(0, MAX_BOOKMARKS),
        statuses: state.statuses,
        recent: state.recent.slice(0, MAX_RECENT),
        mode: state.mode,
        autoScan: state.autoScan,
        autoRetry: state.autoRetry,
        sortBy: state.sortBy,
        aspectRatio: state.aspectRatio,
        globalEpgUrl: state.globalEpgUrl
      }));
    } catch (_) {
      toast("Penyimpanan penuh — hapus sebagian slot, cache teks lokal, atau riwayat.");
    }
  }

  function recordRecent(ch) {
    if (!ch || !ch.url) return;
    const snap = {
      id: ch.id || makeId(ch.url),
      name: ch.name || "Saluran",
      group: ch.group || "Umum",
      logo: ch.logo || "",
      tvgId: ch.tvgId || "",
      tvgName: ch.tvgName || "",
      url: ch.url,
      ua: ch.ua || "",
      ref: ch.ref || "",
      licenseType: ch.licenseType || "",
      licenseKey: ch.licenseKey || "",
      at: Date.now()
    };
    state.recent = [snap, ...state.recent.filter((x) => x.url !== snap.url)].slice(0, MAX_RECENT);
    saveState();
  }

  function findChannelByUrl(url) {
    if (!url) return null;
    return state.channels.find((c) => c.url === url)
      || state.recent.find((c) => c.url === url)
      || (state.currentChannel && state.currentChannel.url === url ? state.currentChannel : null);
  }

  function findChannelById(id) {
    if (!id) return null;
    if (state.onlyRecent) {
      const r = state.recent.find((c) => c.id === id);
      if (r) return r;
    }
    return state.channels.find((c) => c.id === id) || state.recent.find((c) => c.id === id) || null;
  }

  // EPG Lookup Helper
  function getEpgNowNext(ch) {
    if (!epgMap || !ch) return null;
    const candidates = [];
    if (ch.tvgId) candidates.push(String(ch.tvgId).toLowerCase());
    if (ch.tvgName) candidates.push("n:" + normKey(ch.tvgName));
    if (ch.name) {
      const nk = normKey(ch.name);
      if (nk) {
        candidates.push("n:" + nk);
        candidates.push(nk);
      }
    }
    let list = null;
    for (let i = 0; i < candidates.length; i++) {
      const k = candidates[i];
      if (k && Array.isArray(epgMap[k]) && epgMap[k].length) {
        list = epgMap[k];
        break;
      }
    }
    if (!list) return null;
    const now = Date.now();
    let cur = null;
    let next = null;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.start <= now && p.stop > now) {
        cur = p;
        next = list[i + 1] || null;
        break;
      }
      if (!cur && p.start > now) {
        next = p;
        break;
      }
    }
    if (!cur && !next) return null;
    const pct = cur && cur.stop > cur.start
      ? Math.max(0, Math.min(100, Math.round(((now - cur.start) / (cur.stop - cur.start)) * 100)))
      : 0;
    return { cur, next, pct };
  }

  function updateWebEpgLine() {
    const el = $("playerEpgLine");
    if (!el) return;
    if (!state.currentChannel) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    const info = getEpgNowNext(state.currentChannel);
    if (!info) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    const parts = [];
    if (info.cur) parts.push(`Sekarang (${formatClock(info.cur.start)}–${formatClock(info.cur.stop)}): ${info.cur.title}`);
    if (info.next) parts.push(`Berikut: ${info.next.title} (${formatClock(info.next.start)})`);
    el.textContent = parts.join("  ·  ");
    el.classList.remove("hidden");
  }

  function setEpgData(newMap) {
    epgMap = newMap && typeof newMap === "object" ? newMap : null;
    refreshEpgViews();
  }

  function refreshEpgViews() {
    renderChannels(false);
    updateWebEpgLine();
    document.dispatchEvent(new Event("tvnzm-epg-refreshed"));
  }

  // Native HTTP bridge (bebas CORS di APK) + fallback fetch browser
  window.__tvNzmNativeHttpDone = function (reqId, res) {
    const entry = pendingHttp.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingHttp.delete(reqId);
    let body = "";
    try {
      if (window.NativeTV && typeof window.NativeTV.takeBody === "function") {
        body = window.NativeTV.takeBody(reqId) || "";
      }
    } catch (_) {}
    entry.resolve({
      ok: !!res.ok,
      status: res.status || 0,
      finalUrl: res.finalUrl || "",
      contentType: res.contentType || "",
      body: body,
      error: res.error || ""
    });
  };

  function nativeFetch(url, ua, ref) {
    if (isNative() && typeof window.NativeTV.fetchUrl === "function") {
      return new Promise((resolve) => {
        const id = fetchSeq++;
        const timer = setTimeout(() => {
          pendingHttp.delete(id);
          resolve({ ok: false, status: 0, body: "", error: "Timeout" });
        }, 30000);
        pendingHttp.set(id, { resolve, timer });
        try {
          window.NativeTV.fetchUrl(id, url, ua || "", ref || "");
        } catch (err) {
          clearTimeout(timer);
          pendingHttp.delete(id);
          resolve({ ok: false, status: 0, body: "", error: String(err) });
        }
      });
    }
    return fetch(url)
      .then(async (r) => ({
        ok: r.ok,
        status: r.status,
        finalUrl: r.url || url,
        contentType: r.headers.get("content-type") || "",
        body: await r.text(),
        error: ""
      }))
      .catch((e) => ({ ok: false, status: 0, body: "", error: e.message || "CORS / jaringan" }));
  }

  function parseAttr(line, attrName) {
    const re = new RegExp(attrName + '\\s*=\\s*"([^"]*)"', "i");
    const m = line.match(re);
    return m ? m[1].trim() : "";
  }

  function extractExtinfName(line) {
    let inQuote = false;
    let lastComma = -1;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuote = !inQuote;
      else if (ch === "," && !inQuote) lastComma = i;
    }
    return lastComma >= 0 ? line.slice(lastComma + 1).trim() : "Saluran";
  }

  function safeDecode(val) {
    try {
      return decodeURIComponent(val);
    } catch (_) {
      return val;
    }
  }

  function splitPipeOptions(raw) {
    let url = raw.trim();
    let ua = "";
    let ref = "";
    const pipeIdx = url.indexOf("|");
    if (pipeIdx > 0) {
      const right = url.slice(pipeIdx + 1);
      if (/user-agent=|referer=|referrer=/i.test(right)) {
        url = url.slice(0, pipeIdx).trim();
        right.split("&").forEach((part) => {
          const eq = part.indexOf("=");
          if (eq <= 0) return;
          const k = part.slice(0, eq).trim().toLowerCase();
          const v = safeDecode(part.slice(eq + 1).trim());
          if (k === "user-agent") ua = v;
          else if (k === "referer" || k === "referrer") ref = v;
        });
      }
    }
    return { url, ua, ref };
  }

  function parseM3ULineStep(line, ctx) {
    if (!line) return;
    if (line.startsWith("#EXTINF")) {
      ctx.meta = {
        name: extractExtinfName(line),
        group: parseAttr(line, "group-title") || "Umum",
        logo: safeHttpUrl(parseAttr(line, "tvg-logo")),
        tvgId: parseAttr(line, "tvg-id"),
        tvgName: parseAttr(line, "tvg-name"),
        ua: ctx.defaultUa,
        ref: ctx.defaultRef,
        licenseType: "",
        licenseKey: ""
      };
    } else if (line.startsWith("#EXTVLCOPT:")) {
      if (!ctx.meta) ctx.meta = { name: "Saluran", group: "Umum", logo: "", tvgId: "", tvgName: "", ua: ctx.defaultUa, ref: ctx.defaultRef, licenseType: "", licenseKey: "" };
      const val = line.slice("#EXTVLCOPT:".length).trim();
      const eq = val.indexOf("=");
      if (eq > 0) {
        const k = val.slice(0, eq).trim().toLowerCase();
        const v = val.slice(eq + 1).trim();
        if (k === "http-user-agent") ctx.meta.ua = v;
        else if (k === "http-referrer" || k === "http-referer") ctx.meta.ref = v;
      }
    } else if (line.startsWith("#KODIPROP:")) {
      if (!ctx.meta) ctx.meta = { name: "Saluran", group: "Umum", logo: "", tvgId: "", tvgName: "", ua: ctx.defaultUa, ref: ctx.defaultRef, licenseType: "", licenseKey: "" };
      const val = line.slice("#KODIPROP:".length).trim();
      const eq = val.indexOf("=");
      if (eq > 0) {
        const k = val.slice(0, eq).trim().toLowerCase();
        const v = val.slice(eq + 1).trim();
        if (k.includes("license_type")) ctx.meta.licenseType = v;
        else if (k.includes("license_key")) ctx.meta.licenseKey = v;
      }
    } else if (line.startsWith("#EXTGRP:")) {
      if (ctx.meta) ctx.meta.group = line.slice(8).trim() || ctx.meta.group;
    } else if (!line.startsWith("#")) {
      const parsed = splitPipeOptions(line);
      if (/^https?:\/\//i.test(parsed.url)) {
        const base = ctx.meta || { name: parsed.url.split("/").pop() || "Saluran", group: "Umum", logo: "", tvgId: "", tvgName: "", ua: ctx.defaultUa, ref: ctx.defaultRef, licenseType: "", licenseKey: "" };
        ctx.out.push({
          id: makeId(parsed.url),
          name: base.name || "Saluran",
          group: base.group || "Umum",
          logo: base.logo || "",
          tvgId: base.tvgId || "",
          tvgName: base.tvgName || "",
          url: parsed.url,
          ua: parsed.ua || base.ua || ctx.defaultUa,
          ref: parsed.ref || base.ref || ctx.defaultRef,
          licenseType: base.licenseType || "",
          licenseKey: base.licenseKey || ""
        });
      }
      ctx.meta = null;
    }
  }

  function parseM3U(text, defaultUa, defaultRef) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const ctx = { out: [], meta: null, defaultUa: defaultUa || "", defaultRef: defaultRef || "" };
    for (let i = 0; i < lines.length; i++) {
      parseM3ULineStep(lines[i].trim(), ctx);
    }
    return ctx.out;
  }

  async function parseM3UAsync(text, defaultUa, defaultRef, onProgress) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const total = lines.length;
    const ctx = { out: [], meta: null, defaultUa: defaultUa || "", defaultRef: defaultRef || "" };

    for (let i = 0; i < total; i += PARSE_CHUNK_LINES) {
      const end = Math.min(i + PARSE_CHUNK_LINES, total);
      for (let j = i; j < end; j++) {
        parseM3ULineStep(lines[j].trim(), ctx);
      }
      if (typeof onProgress === "function") onProgress(end, total, ctx.out.length);
      if (end < total) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    return ctx.out;
  }

  function applyAspectRatio(key) {
    state.aspectRatio = validAspect(key);
    const vid = $("webVideo");
    const opt = ASPECT_OPTIONS.find((o) => o.key === state.aspectRatio) || ASPECT_OPTIONS[0];
    if (vid) {
      ASPECT_OPTIONS.forEach((o) => vid.classList.remove(o.cls));
      vid.classList.add(opt.cls);
    }
    setBtnLabel("btnWebAspect", opt.label);
  }

  function syncAspectUI() {
    applyAspectRatio(state.aspectRatio);
  }

  function updateModeUI() {
    setBtnLabel("btnMode", state.mode === "native" && isNative() ? "ExoPlayer" : "WebView");
    const dev = $("deviceBadge");
    if (dev) {
      if (isTv()) dev.textContent = "TV Box APK";
      else if (isNative()) dev.textContent = "Android APK";
      else dev.textContent = "Browser";
    }
    const sw = $("btnSwitchNative");
    if (sw) sw.classList.toggle("hidden", !isNative());
    document.body.classList.toggle("is-tv", isTv());
    const sortEl = $("sortSelect");
    if (sortEl) sortEl.value = state.sortBy;
    syncAutoScanUI();
    syncAutoRetryUI();
    syncAspectUI();
  }

  function syncAutoScanUI() {
    const btn = $("btnAutoScan");
    if (!btn) return;
    btn.classList.toggle("active", !!state.autoScan);
    btn.setAttribute("aria-pressed", String(!!state.autoScan));
    setBtnLabel("btnAutoScan", state.autoScan ? "Auto-Scan: On" : "Auto-Scan: Off");
  }

  function syncAutoRetryUI() {
    const btn = $("btnWebAutoRetry");
    if (!btn) return;
    btn.classList.toggle("active", !!state.autoRetry);
    btn.setAttribute("aria-pressed", String(!!state.autoRetry));
    setBtnLabel("btnWebAutoRetry", state.autoRetry ? "Auto-Retry" : "Retry Off");
  }

  function setStatus(text) {
    const el = $("statusText");
    if (el) el.textContent = text;
  }

  function renderSlotBar() {
    const bar = $("slotBar");
    if (!bar) return;
    if (!state.slots.length) {
      bar.innerHTML = "";
      return;
    }
    bar.innerHTML = state.slots
      .map((s) => `<button type="button" class="slot-pill ${s.id === state.activeSlotId ? "active" : ""}" data-slot="${esc(s.id)}">${esc(s.name)}</button>`)
      .join("");
  }

  function renderCategories() {
    const sel = $("categorySelect");
    if (!sel) return;
    const set = new Set();
    state.channels.forEach((c) => set.add(c.group || "Umum"));
    const cats = Array.from(set).sort((a, b) => a.localeCompare(b));
    if (state.category && !set.has(state.category)) state.category = "";
    sel.innerHTML = `<option value="">Semua Kategori (${state.channels.length})</option>` +
      cats.map((g) => `<option value="${esc(g)}" ${g === state.category ? "selected" : ""}>${esc(g)}</option>`).join("");
  }

  function updateDotInDom(chId, statusObj) {
    const dot = document.querySelector(`[data-ch-id="${chId}"] .dot`);
    if (!dot) return;
    dot.classList.remove("ok", "fail");
    if (statusObj && statusObj.state === "ok") dot.classList.add("ok");
    else if (statusObj && statusObj.state === "fail") dot.classList.add("fail");
    dot.title = statusObj ? (statusObj.reason || statusObj.state) : "Belum dicek";
  }

  function buildCardHtml(c, playingUrl) {
    const fav = !!state.favorites[c.id];
    const st = state.statuses[c.id];
    const dotCls = st ? (st.state === "ok" ? "ok" : st.state === "fail" ? "fail" : "") : "";
    const dotTitle = st ? (st.reason || st.state) : "Belum dicek";
    const playingCls = playingUrl && playingUrl === c.url ? "playing" : "";
    const init = esc(initials(c.name));
    const starIco = fav ? "ico-star-fill" : "ico-star";
    const logoHtml = c.logo
      ? `<img src="${esc(c.logo)}" alt="" loading="lazy" data-fallback="1"><div class="logo-fallback" style="display:none">${init}</div>`
      : `<div class="logo-fallback">${init}</div>`;
    let epgHtml = "";
    if (epgMap) {
      const info = getEpgNowNext(c);
      if (info && info.cur) {
        epgHtml = `
          <div class="card-epg" title="${esc(info.cur.title)}">
            <div class="card-epg-title">${esc(info.cur.title)}</div>
            <div class="card-epg-bar"><span style="width:${info.pct}%"></span></div>
          </div>`;
      }
    }
    return `
      <div class="card ${playingCls}" data-ch-id="${esc(c.id)}">
        <button type="button" class="fav-btn ${fav ? "active" : ""}" data-fav="${esc(c.id)}" aria-label="${fav ? "Hapus favorit" : "Tambah favorit"}">
          <svg class="ico ico-sm"><use href="#${starIco}"></use></svg>
        </button>
        <button type="button" class="card-main" data-play="${esc(c.id)}">
          <div class="logo-box">${logoHtml}</div>
          <div class="card-name-wrap">
            <div class="card-name">${esc(c.name)}</div>
          </div>
          ${epgHtml}
          <div class="card-meta">
            <span class="card-group">${esc(c.group || "Umum")}</span>
            <span class="dot ${dotCls}" title="${esc(dotTitle)}"></span>
          </div>
        </button>
      </div>`;
  }

  function wireLogoFallbacks(root) {
    root.querySelectorAll("img[data-fallback]").forEach((img) => {
      img.removeAttribute("data-fallback");
      img.addEventListener("error", function () {
        this.style.display = "none";
        if (this.nextElementSibling) this.nextElementSibling.style.display = "flex";
      }, { once: true });
    });
  }

  function updateLoadProgress(shown, total) {
    const moreWrap = $("loadMoreWrap");
    const prog = $("loadProgress");
    const btn = $("btnLoadMore");
    if (!moreWrap || !btn) return;
    if (total > shown) {
      moreWrap.classList.remove("hidden");
      if (prog) prog.textContent = `Menampilkan ${shown.toLocaleString("id-ID")} dari ${total.toLocaleString("id-ID")} saluran`;
      btn.textContent = `Muat Lebih Banyak (+${Math.min(RENDER_STEP, total - shown)})`;
    } else {
      moreWrap.classList.add("hidden");
      if (prog) prog.textContent = "";
    }
  }

  function statusRank(c) {
    const st = state.statuses[c.id];
    if (!st) return 1;
    return st.state === "ok" ? 0 : 2;
  }

  function applyFilters() {
    const q = state.search.trim().toLowerCase();
    const source = state.onlyRecent ? state.recent : state.channels;
    const clearRecentBtn = $("btnClearRecent");
    if (clearRecentBtn) clearRecentBtn.classList.toggle("hidden", !(state.onlyRecent && state.recent.length));

    const result = source.filter((c) => {
      if (!state.onlyRecent && state.category && c.group !== state.category) return false;
      if (state.onlyFav && !state.favorites[c.id]) return false;
      if (state.onlyOnline) {
        const st = state.statuses[c.id];
        if (!st || st.state !== "ok") return false;
      }
      if (q) {
        const matchBase = c.name.toLowerCase().includes(q) || (c.group || "").toLowerCase().includes(q);
        let matchEpg = false;
        if (!matchBase && epgMap) {
          const info = getEpgNowNext(c);
          if (info && info.cur && info.cur.title.toLowerCase().includes(q)) matchEpg = true;
        }
        if (!matchBase && !matchEpg) return false;
      }
      return true;
    });

    if (state.sortBy === "az") {
      result.sort((a, b) => a.name.localeCompare(b.name, "id"));
    } else if (state.sortBy === "za") {
      result.sort((a, b) => b.name.localeCompare(a.name, "id"));
    } else if (state.sortBy === "online") {
      result.sort((a, b) => statusRank(a) - statusRank(b) || a.name.localeCompare(b.name, "id"));
    } else if (state.sortBy === "fav") {
      result.sort((a, b) => (state.favorites[b.id] ? 1 : 0) - (state.favorites[a.id] ? 1 : 0) || a.name.localeCompare(b.name, "id"));
    }

    state.filtered = result;
    renderChannels(false);
  }

  function renderChannels(append) {
    const grid = $("channelGrid");
    const empty = $("emptyState");
    const emptyText = $("emptyText");
    if (!grid || !empty) return;

    if (!state.filtered.length) {
      renderedCount = 0;
      grid.innerHTML = "";
      if (emptyText) {
        emptyText.textContent = state.onlyRecent
          ? "Belum ada riwayat saluran yang ditonton."
          : "Belum ada saluran yang tampil.";
      }
      empty.classList.remove("hidden");
      updateLoadProgress(0, 0);
      return;
    }

    empty.classList.add("hidden");
    const playingUrl = state.currentChannel ? state.currentChannel.url : "";
    const targetCount = Math.min(state.renderLimit, state.filtered.length);

    if (append && renderedCount > 0 && renderedCount < targetCount) {
      const tpl = document.createElement("template");
      tpl.innerHTML = state.filtered
        .slice(renderedCount, targetCount)
        .map((c) => buildCardHtml(c, playingUrl))
        .join("");
      wireLogoFallbacks(tpl.content);
      grid.appendChild(tpl.content);
      renderedCount = targetCount;
    } else {
      grid.innerHTML = state.filtered
        .slice(0, targetCount)
        .map((c) => buildCardHtml(c, playingUrl))
        .join("");
      wireLogoFallbacks(grid);
      renderedCount = targetCount;
    }

    updateLoadProgress(renderedCount, state.filtered.length);
  }

  function showMoreChannels() {
    if (renderedCount >= state.filtered.length) return false;
    state.renderLimit = Math.min(state.renderLimit + RENDER_STEP, state.filtered.length);
    renderChannels(true);
    return true;
  }

  function highlightPlayingCard() {
    const curUrl = state.currentChannel ? state.currentChannel.url : "";
    document.querySelectorAll("#channelGrid .card").forEach((card) => {
      const ch = findChannelById(card.getAttribute("data-ch-id"));
      card.classList.toggle("playing", !!(curUrl && ch && ch.url === curUrl));
    });
  }

  function getActiveSlot() {
    return state.slots.find((s) => s.id === state.activeSlotId) || null;
  }

  function clearRecentMode() {
    state.onlyRecent = false;
    const btn = $("btnRecentOnly");
    if (btn) btn.classList.remove("active");
    const clr = $("btnClearRecent");
    if (clr) clr.classList.add("hidden");
  }

  async function loadActiveSlot(forceRefresh, keepCategory) {
    const mySeq = ++loadSeq;
    clearRecentMode();
    if (!keepCategory) state.category = "";
    renderSlotBar();
    const slot = getActiveSlot();
    if (!slot) {
      state.channels = [];
      epgMap = null;
      renderCategories();
      applyFilters();
      setStatus("Siap. Tambahkan playlist M3U atau Xtream Codes untuk mulai.");
      return;
    }

    if (!forceRefresh) {
      const cached = await loadSlotCache(slot.id);
      if (mySeq !== loadSeq) return;
      if (Array.isArray(cached) && cached.length) {
        state.channels = cached;
        state.slotMeta[slot.id] = state.slotMeta[slot.id] || { count: cached.length, updatedAt: Date.now() };
        state.renderLimit = RENDER_STEP;
        renderCategories();
        applyFilters();
        setStatus(`${slot.name}: ${cached.length.toLocaleString("id-ID")} saluran (cache).`);
        document.dispatchEvent(new CustomEvent("tvnzm-playlist-loaded", { detail: { slotId: slot.id, forceRefresh: false } }));
        return;
      }
    }

    const url = resolveSlotUrl(slot);
    if (slot.raw && !url) {
      setStatus(`Memproses "${slot.name}"...`);
      const list = await parseM3UAsync(slot.raw, slot.ua, slot.ref, (done, total, found) => {
        if (mySeq === loadSeq && total > PARSE_CHUNK_LINES) {
          setStatus(`Memproses "${slot.name}"... ${done.toLocaleString("id-ID")}/${total.toLocaleString("id-ID")} baris (${found.toLocaleString("id-ID")} saluran)`);
        }
      });
      if (mySeq !== loadSeq) return;
      state.channels = list;
      state.renderLimit = RENDER_STEP;
      await saveSlotCache(slot.id, list);
      renderCategories();
      applyFilters();
      setStatus(`${slot.name}: ${list.length.toLocaleString("id-ID")} saluran dimuat dari teks.`);
      document.dispatchEvent(new CustomEvent("tvnzm-playlist-loaded", { detail: { slotId: slot.id, forceRefresh: !!forceRefresh } }));
      return;
    }

    if (!url) return;
    setStatus(`Mengambil playlist "${slot.name}"...`);
    const res = await nativeFetch(url, slot.ua, slot.ref);
    if (mySeq !== loadSeq) return;
    if (!res.ok || !res.body) {
      setStatus(`Gagal memuat "${slot.name}" (${res.status || res.error || "error"}).`);
      toast("Gagal memuat playlist");
      if (slot.raw) {
        const list = await parseM3UAsync(slot.raw, slot.ua, slot.ref);
        if (mySeq !== loadSeq) return;
        state.channels = list;
        state.renderLimit = RENDER_STEP;
        renderCategories();
        applyFilters();
      }
      return;
    }

    const list = await parseM3UAsync(res.body, slot.ua, slot.ref, (done, total, found) => {
      if (mySeq === loadSeq && total > PARSE_CHUNK_LINES) {
        setStatus(`Memproses "${slot.name}"... ${done.toLocaleString("id-ID")}/${total.toLocaleString("id-ID")} baris (${found.toLocaleString("id-ID")} saluran)`);
      }
    });
    if (mySeq !== loadSeq) return;
    state.channels = list;
    state.renderLimit = RENDER_STEP;
    await saveSlotCache(slot.id, list);
    renderCategories();
    applyFilters();
    setStatus(`${slot.name}: ${list.length.toLocaleString("id-ID")} saluran siap.`);
    toast(`${list.length.toLocaleString("id-ID")} saluran dimuat`);
    document.dispatchEvent(new CustomEvent("tvnzm-playlist-loaded", { detail: { slotId: slot.id, forceRefresh: !!forceRefresh } }));
  }

  // ---------- Pemutar Web + Subtitle CC + Aspect Ratio + Retry/Reconnect ----------
  function closePlayerPopovers() {
    const cc = $("ccMenu");
    const sl = $("sleepMenu");
    if (cc) cc.classList.add("hidden");
    if (sl) sl.classList.add("hidden");
    const bCc = $("btnWebCc");
    const bSl = $("btnWebSleep");
    if (bCc) bCc.setAttribute("aria-expanded", "false");
    if (bSl) bSl.setAttribute("aria-expanded", "false");
  }

  function renderSubtitleMenu() {
    const listEl = $("ccList");
    if (!listEl) return;
    const vid = $("webVideo");
    const items = [];

    if (hlsInstance && Array.isArray(hlsInstance.subtitleTracks) && hlsInstance.subtitleTracks.length) {
      items.push({ type: "hls", idx: -1, label: "Mati (Nonaktif)", active: activeSubtitleChoice === -1 });
      hlsInstance.subtitleTracks.forEach((tr, idx) => {
        const name = tr.name || tr.lang || `Subtitle ${idx + 1}`;
        items.push({ type: "hls", idx, label: name, active: activeSubtitleChoice === idx });
      });
    } else if (vid && vid.textTracks && vid.textTracks.length) {
      let anyOn = false;
      for (let i = 0; i < vid.textTracks.length; i++) {
        if (vid.textTracks[i].mode === "showing") anyOn = true;
      }
      items.push({ type: "native", idx: -1, label: "Mati (Nonaktif)", active: !anyOn });
      for (let i = 0; i < vid.textTracks.length; i++) {
        const tr = vid.textTracks[i];
        items.push({
          type: "native",
          idx: i,
          label: tr.label || tr.language || `Trek ${i + 1}`,
          active: tr.mode === "showing"
        });
      }
    }

    if (!items.length) {
      listEl.innerHTML = `<p class="helper-text">Tidak ada trek subtitle pada stream ini.</p>`;
      return;
    }

    listEl.innerHTML = items
      .map((it) => `<button type="button" class="btn popover-item ${it.active ? "active" : ""}" data-cc-type="${it.type}" data-cc-idx="${it.idx}"><span>${esc(it.label)}</span>${it.active ? "<span>Aktif</span>" : ""}</button>`)
      .join("");
  }

  function clearWebTimers() {
    clearTimeout(webRetryTimer);
    webRetryTimer = null;
    clearInterval(webCountdownTimer);
    webCountdownTimer = null;
    clearTimeout(webStallTimer);
    webStallTimer = null;
  }

  function destroyWebHls() {
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch (_) {}
      hlsInstance = null;
    }
    activeSubtitleChoice = -1;
  }

  function showWebSpinner(show) {
    const sp = $("webSpinner");
    if (sp) sp.classList.toggle("hidden", !show);
  }

  function hideWebError() {
    const err = $("webError");
    if (err) err.classList.add("hidden");
  }

  function showWebError(text, showCancel) {
    const err = $("webError");
    const txt = $("webErrorText");
    const btnCancel = $("btnWebErrCancel");
    const btnExo = $("btnWebErrExo");
    if (!err || !txt) return;
    txt.textContent = text;
    if (btnCancel) btnCancel.classList.toggle("hidden", !showCancel);
    if (btnExo) btnExo.classList.toggle("hidden", !isNative());
    err.classList.remove("hidden");
  }

  function setWebFullscreen(enable) {
    const box = $("playerContainer");
    if (!box) return;
    box.classList.toggle("is-fs", !!enable);
    setBtnLabel("btnWebFs", enable ? "Keluar" : "Penuh");
    setBtnIcon("btnWebFs", enable ? "ico-min" : "ico-max");
    document.dispatchEvent(new Event("tvnzm-fs-change"));
  }

  function resetVideoElement() {
    const vid = $("webVideo");
    if (!vid) return;
    vid.onplaying = null;
    vid.oncanplay = null;
    vid.onwaiting = null;
    vid.onstalled = null;
    vid.onerror = null;
    vid.pause();
    vid.removeAttribute("src");
    vid.load();
  }

  function closeWebPlayer() {
    webPlayerSeq++;
    closePlayerPopovers();
    clearWebTimers();
    destroyWebHls();
    resetVideoElement();
    showWebSpinner(false);
    hideWebError();
    const box = $("playerContainer");
    if (box) {
      box.classList.add("hidden");
      box.setAttribute("aria-hidden", "true");
    }
    setWebFullscreen(false);
  }

  function armStallWatchdog(ch, mySeq) {
    clearTimeout(webStallTimer);
    webStallTimer = setTimeout(() => {
      if (mySeq !== webPlayerSeq) return;
      const box = $("playerContainer");
      const vid = $("webVideo");
      if (!box || box.classList.contains("hidden") || !vid || vid.paused) return;
      scheduleWebRetry(ch, "Koneksi macet (buffering timeout)", mySeq);
    }, STALL_TIMEOUT_MS);
  }

  function scheduleWebRetry(ch, reason, seq) {
    if (seq !== webPlayerSeq) return;
    const box = $("playerContainer");
    if (!box || box.classList.contains("hidden")) return;
    if (!state.currentChannel || state.currentChannel.url !== ch.url) return;
    if (webRetryTimer) return;

    clearTimeout(webStallTimer);
    webStallTimer = null;
    destroyWebHls();
    resetVideoElement();

    if (webUserCancelledRetry || !state.autoRetry || webRetryCount >= MAX_WEB_RETRY) {
      showWebSpinner(false);
      state.statuses[ch.id] = { state: "fail", reason: reason || "WebView error", checkedAt: Date.now() };
      saveState();
      updateDotInDom(ch.id, state.statuses[ch.id]);
      const suffix = webRetryCount >= MAX_WEB_RETRY && state.autoRetry
        ? ` (gagal setelah ${MAX_WEB_RETRY}× percobaan)`
        : "";
      showWebError(`${reason || "Stream gagal dimuat"}${suffix}.`, false);
      return;
    }

    webRetryCount++;
    const delayMs = RETRY_DELAYS_MS[Math.min(webRetryCount - 1, RETRY_DELAYS_MS.length - 1)];
    let remainingSec = Math.ceil(delayMs / 1000);
    showWebSpinner(true);
    showWebError(`${reason} — mencoba ulang (${webRetryCount}/${MAX_WEB_RETRY}) dalam ${remainingSec} dtk...`, true);

    webCountdownTimer = setInterval(() => {
      remainingSec--;
      if (remainingSec > 0) {
        showWebError(`${reason} — mencoba ulang (${webRetryCount}/${MAX_WEB_RETRY}) dalam ${remainingSec} dtk...`, true);
      }
    }, 1000);

    webRetryTimer = setTimeout(() => {
      clearWebTimers();
      if (seq !== webPlayerSeq || webUserCancelledRetry) return;
      openWebPlayer(ch, true);
    }, delayMs);
  }

  function cancelWebRetry() {
    webUserCancelledRetry = true;
    clearWebTimers();
    showWebSpinner(false);
    showWebError("Sambung ulang otomatis dibatalkan.", false);
  }

  function manualWebRetry() {
    if (!state.currentChannel) return;
    clearWebTimers();
    webRetryCount = 0;
    webUserCancelledRetry = false;
    openWebPlayer(state.currentChannel, false);
  }

  function openWebPlayer(ch, isRetry) {
    const box = $("playerContainer");
    const vid = $("webVideo");
    if (!box || !vid || !ch) return;

    const mySeq = ++webPlayerSeq;
    closePlayerPopovers();
    clearWebTimers();
    destroyWebHls();
    resetVideoElement();
    webMediaRecoveryTried = false;

    if (!isRetry) {
      webRetryCount = 0;
      webUserCancelledRetry = false;
      hideWebError();
    } else {
      showWebError(`Menyambungkan ulang (${webRetryCount}/${MAX_WEB_RETRY})...`, true);
    }

    $("playerTitle").textContent = ch.name || "Live TV";
    updateWebEpgLine();
    box.classList.remove("hidden");
    box.setAttribute("aria-hidden", "false");
    showWebSpinner(true);
    updateModeUI();

    const url = ch.url;
    const isHls = /\.m3u8|output=m3u8/i.test(url);

    vid.onplaying = () => {
      if (mySeq !== webPlayerSeq) return;
      clearWebTimers();
      webRetryCount = 0;
      showWebSpinner(false);
      hideWebError();
      state.statuses[ch.id] = { state: "ok", reason: "WebView OK", checkedAt: Date.now() };
      saveState();
      updateDotInDom(ch.id, state.statuses[ch.id]);
    };

    vid.oncanplay = () => {
      if (mySeq !== webPlayerSeq) return;
      showWebSpinner(false);
    };

    vid.onwaiting = () => {
      if (mySeq !== webPlayerSeq) return;
      showWebSpinner(true);
      armStallWatchdog(ch, mySeq);
    };

    vid.onstalled = () => {
      if (mySeq !== webPlayerSeq) return;
      showWebSpinner(true);
      armStallWatchdog(ch, mySeq);
    };

    vid.onerror = () => {
      if (mySeq !== webPlayerSeq) return;
      scheduleWebRetry(ch, "Stream gagal dimuat di WebView", mySeq);
    };

    armStallWatchdog(ch, mySeq);

    if (isHls && window.Hls && window.Hls.isSupported()) {
      hlsInstance = new window.Hls({
        enableWorker: true,
        lowLatencyMode: true,
        manifestLoadingMaxRetry: 1,
        levelLoadingMaxRetry: 1,
        fragLoadingMaxRetry: 2
      });
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(vid);
      hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (mySeq !== webPlayerSeq) return;
        renderSubtitleMenu();
        vid.play().catch(() => {});
      });
      hlsInstance.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
        if (mySeq !== webPlayerSeq) return;
        renderSubtitleMenu();
      });
      hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
        if (mySeq !== webPlayerSeq || !data || !data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && !webMediaRecoveryTried) {
          webMediaRecoveryTried = true;
          try {
            hlsInstance.recoverMediaError();
            return;
          } catch (_) {}
        }
        const reason = data.details ? `HLS: ${data.details}` : "Koneksi HLS terputus";
        scheduleWebRetry(ch, reason, mySeq);
      });
    } else {
      vid.src = url;
      vid.play().catch(() => {});
      renderSubtitleMenu();
    }
  }

  function playChannel(ch, forceWeb) {
    if (!ch || !ch.url) return;
    document.dispatchEvent(new Event("tvnzm-playback-start"));

    state.currentChannel = ch;
    recordRecent(ch);
    if (state.onlyRecent) applyFilters();
    else highlightPlayingCard();
    document.dispatchEvent(new CustomEvent("tvnzm-channel-change", { detail: ch }));

    if (!forceWeb && state.mode === "native" && isNative()) {
      closeWebPlayer();
      const payload = {
        url: ch.url,
        name: ch.name || "Live TV",
        ua: ch.ua || "",
        ref: ch.ref || "",
        licenseType: ch.licenseType || "",
        licenseKey: ch.licenseKey || ""
      };
      try {
        window.NativeTV.openPlayer(JSON.stringify(payload));
      } catch (_) {
        openWebPlayer(ch, false);
      }
      return;
    }

    openWebPlayer(ch, false);
  }

  function stepChannel(offset) {
    const list = state.filtered.length ? state.filtered : (state.onlyRecent ? state.recent : state.channels);
    if (!list.length) return;
    const curUrl = state.currentChannel ? state.currentChannel.url : "";
    let idx = list.findIndex((c) => c.url === curUrl);
    if (idx < 0) idx = 0;
    else idx = (idx + offset + list.length) % list.length;
    const next = list[idx];
    const useWeb = !$("playerContainer").classList.contains("hidden");
    playChannel(next, useWeb);
  }

  // Callback dari MainActivity.java (ExoPlayer Media3)
  window.__tvNzmNativeStatus = function (url, status, reason) {
    const ch = findChannelByUrl(url);
    if (!ch) return;
    state.statuses[ch.id] = {
      state: status === "ok" ? "ok" : "fail",
      reason: reason || "",
      checkedAt: Date.now()
    };
    saveState();
    updateDotInDom(ch.id, state.statuses[ch.id]);
  };

  window.__tvNzmNativeStep = function (offset) {
    stepChannel(Number(offset) || 1);
  };

  window.__tvNzmNativeClosed = function (lastUrl, switchToWeb) {
    if (switchToWeb && lastUrl) {
      const ch = findChannelByUrl(lastUrl);
      if (ch) playChannel(ch, true);
    }
  };

  // Tab Form Slot Playlist (M3U vs Xtream Codes)
  function switchSlotTab(tab) {
    activeSlotTab = tab === "xtream" ? "xtream" : "m3u";
    const isXt = activeSlotTab === "xtream";
    $("tabM3u").classList.toggle("active", !isXt);
    $("tabM3u").setAttribute("aria-selected", String(!isXt));
    $("tabXtream").classList.toggle("active", isXt);
    $("tabXtream").setAttribute("aria-selected", String(isXt));
    $("paneM3u").classList.toggle("hidden", isXt);
    $("paneXtream").classList.toggle("hidden", !isXt);
  }

  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.classList.remove("hidden");
    if (id === "modalPlaylists") {
      renderSlotListModal();
      syncClearButtons();
    }
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add("hidden");
  }

  function resetSlotForm() {
    $("slotEditId").value = "";
    $("slotName").value = "";
    $("slotUrl").value = "";
    $("slotRaw").value = "";
    $("xtHost").value = "";
    $("xtUser").value = "";
    $("xtPass").value = "";
    $("xtFormat").value = "m3u8";
    $("slotEpgUrl").value = "";
    $("slotUa").value = "";
    $("slotRef").value = "";
    switchSlotTab("m3u");
    syncClearButtons();
  }

  function renderSlotListModal() {
    const list = $("slotList");
    const badge = $("slotCountBadge");
    if (badge) badge.textContent = `${state.slots.length}/${MAX_SLOTS}`;
    if (!list) return;
    if (!state.slots.length) {
      list.innerHTML = `<p class="helper-text">Belum ada slot tersimpan.</p>`;
      return;
    }
    const q = ($("slotSearch") ? $("slotSearch").value : "").trim().toLowerCase();
    const visible = q
      ? state.slots.filter((s) => (s.name || "").toLowerCase().includes(q) || (s.url || "").toLowerCase().includes(q))
      : state.slots;

    if (!visible.length) {
      list.innerHTML = `<p class="helper-text">Tidak ada slot yang cocok dengan pencarian.</p>`;
      return;
    }

    list.innerHTML = visible
      .map((s) => {
        const realIdx = state.slots.findIndex((x) => x.id === s.id);
        const meta = state.slotMeta[s.id];
        const countStr = meta && Number.isFinite(meta.count) ? ` · ${meta.count.toLocaleString("id-ID")} ch` : "";
        const sub = (s.sourceType === "xtream" && s.xtream
          ? `Xtream · ${s.xtream.host}`
          : (s.url || "Playlist teks lokal")) + countStr + (s.epgUrl ? " · EPG" : "");
        return `
          <div class="slot-item">
            <div class="slot-item-info">
              <strong>${esc(s.name)}${s.id === state.activeSlotId ? " (Aktif)" : ""}</strong>
              <span>${esc(sub)}</span>
            </div>
            <div class="slot-item-actions">
              <button type="button" class="btn-mini" data-slot-use="${esc(s.id)}">Pakai</button>
              <button type="button" class="btn-mini" data-slot-up="${esc(s.id)}" ${realIdx <= 0 ? "disabled" : ""} aria-label="Naikkan urutan">
                <svg class="ico ico-xs"><use href="#ico-arrow-up"></use></svg>
              </button>
              <button type="button" class="btn-mini" data-slot-down="${esc(s.id)}" ${realIdx >= state.slots.length - 1 ? "disabled" : ""} aria-label="Turunkan urutan">
                <svg class="ico ico-xs"><use href="#ico-arrow-down"></use></svg>
              </button>
              <button type="button" class="btn-mini" data-slot-cache="${esc(s.id)}" title="Hapus cache slot" aria-label="Hapus cache slot">
                <svg class="ico ico-xs"><use href="#ico-refresh"></use></svg>
              </button>
              <button type="button" class="btn-mini" data-slot-edit="${esc(s.id)}" aria-label="Edit slot">
                <svg class="ico ico-xs"><use href="#ico-edit"></use></svg>
              </button>
              <button type="button" class="btn-mini btn-danger" data-slot-del="${esc(s.id)}" aria-label="Hapus slot">
                <svg class="ico ico-xs"><use href="#ico-trash"></use></svg>
              </button>
            </div>
          </div>`;
      })
      .join("");
  }

  function wireEvents() {
    $("btnMode").addEventListener("click", () => {
      if (!isNative()) {
        toast("ExoPlayer hanya aktif di APK Android / TV Box.");
        return;
      }
      state.mode = state.mode === "native" ? "web" : "native";
      saveState();
      updateModeUI();
      toast(state.mode === "native" ? "Pemutar default: ExoPlayer Media3" : "Pemutar default: WebView");
    });

    $("btnPlaylists").addEventListener("click", () => openModal("modalPlaylists"));
    $("btnEmptyAdd").addEventListener("click", () => openModal("modalPlaylists"));
    $("btnSlotReset").addEventListener("click", resetSlotForm);
    $("tabM3u").addEventListener("click", () => switchSlotTab("m3u"));
    $("tabXtream").addEventListener("click", () => switchSlotTab("xtream"));
    $("slotSearch").addEventListener("input", renderSlotListModal);

    $("btnSlotSave").addEventListener("click", async () => {
      const editId = $("slotEditId").value.trim();
      if (!editId && state.slots.length >= MAX_SLOTS) {
        toast(`Maksimal ${MAX_SLOTS} slot playlist. Hapus slot lama terlebih dahulu.`);
        return;
      }
      const ua = $("slotUa").value.trim();
      const ref = $("slotRef").value.trim();
      const epgUrl = $("slotEpgUrl").value.trim();
      let slotData;

      if (activeSlotTab === "xtream") {
        const host = normalizeHost($("xtHost").value);
        const user = $("xtUser").value.trim();
        const pass = $("xtPass").value.trim();
        const format = $("xtFormat").value === "ts" ? "ts" : "m3u8";
        if (!host || !user || !pass) {
          toast("Lengkapi Server, Username, dan Password Xtream Codes.");
          return;
        }
        const xtream = { host, user, pass, format };
        const name = $("slotName").value.trim() || "Xtream " + (state.slots.length + 1);
        slotData = { name, sourceType: "xtream", xtream, url: buildXtreamUrl(xtream), raw: "", epgUrl, ua, ref };
      } else {
        const url = $("slotUrl").value.trim();
        const raw = $("slotRaw").value.trim();
        if (!url && !raw) {
          toast("Isi URL M3U atau tempel teks #EXTM3U.");
          return;
        }
        const name = $("slotName").value.trim() || "Playlist " + (state.slots.length + 1);
        slotData = { name, sourceType: "m3u", xtream: null, url, raw, epgUrl, ua, ref };
      }

      if (editId) {
        const idx = state.slots.findIndex((s) => s.id === editId);
        if (idx >= 0) {
          state.slots[idx] = { id: editId, ...slotData };
          state.activeSlotId = editId;
          await removeSlotCache(editId);
        }
      } else {
        const id = "slot_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 100);
        state.slots.push({ id, ...slotData });
        state.activeSlotId = id;
      }

      saveState();
      resetSlotForm();
      renderSlotListModal();
      closeModal("modalPlaylists");
      await loadActiveSlot(true);
    });

    $("slotList").addEventListener("click", async (e) => {
      const useBtn = e.target.closest("[data-slot-use]");
      const upBtn = e.target.closest("[data-slot-up]");
      const downBtn = e.target.closest("[data-slot-down]");
      const cacheBtn = e.target.closest("[data-slot-cache]");
      const editBtn = e.target.closest("[data-slot-edit]");
      const delBtn = e.target.closest("[data-slot-del]");

      if (useBtn) {
        state.activeSlotId = useBtn.getAttribute("data-slot-use");
        saveState();
        closeModal("modalPlaylists");
        loadActiveSlot(false);
      } else if (upBtn || downBtn) {
        const id = (upBtn || downBtn).getAttribute(upBtn ? "data-slot-up" : "data-slot-down");
        const idx = state.slots.findIndex((x) => x.id === id);
        const swap = upBtn ? idx - 1 : idx + 1;
        if (idx >= 0 && swap >= 0 && swap < state.slots.length) {
          const tmp = state.slots[idx];
          state.slots[idx] = state.slots[swap];
          state.slots[swap] = tmp;
          saveState();
          renderSlotBar();
          renderSlotListModal();
        }
      } else if (cacheBtn) {
        const id = cacheBtn.getAttribute("data-slot-cache");
        await removeSlotCache(id);
        renderSlotListModal();
        toast("Cache slot dihapus.");
        if (id === state.activeSlotId) loadActiveSlot(true);
      } else if (editBtn) {
        const id = editBtn.getAttribute("data-slot-edit");
        const s = state.slots.find((x) => x.id === id);
        if (!s) return;
        $("slotEditId").value = s.id;
        $("slotName").value = s.name || "";
        $("slotEpgUrl").value = s.epgUrl || "";
        $("slotUa").value = s.ua || "";
        $("slotRef").value = s.ref || "";
        if (s.sourceType === "xtream" && s.xtream) {
          switchSlotTab("xtream");
          $("xtHost").value = s.xtream.host || "";
          $("xtUser").value = s.xtream.user || "";
          $("xtPass").value = s.xtream.pass || "";
          $("xtFormat").value = s.xtream.format === "ts" ? "ts" : "m3u8";
          $("slotUrl").value = "";
          $("slotRaw").value = "";
        } else {
          switchSlotTab("m3u");
          $("slotUrl").value = s.url || "";
          $("slotRaw").value = s.raw || "";
          $("xtHost").value = "";
          $("xtUser").value = "";
          $("xtPass").value = "";
        }
        syncClearButtons();
        $("slotName").focus();
      } else if (delBtn) {
        const id = delBtn.getAttribute("data-slot-del");
        state.slots = state.slots.filter((x) => x.id !== id);
        await removeSlotCache(id);
        if (state.activeSlotId === id) {
          state.activeSlotId = state.slots.length ? state.slots[0].id : "";
        }
        saveState();
        renderSlotListModal();
        loadActiveSlot(false);
      }
    });

    $("slotBar").addEventListener("click", (e) => {
      const pill = e.target.closest("[data-slot]");
      if (!pill) return;
      const id = pill.getAttribute("data-slot");
      if (!id || (id === state.activeSlotId && !state.onlyRecent)) return;
      state.activeSlotId = id;
      saveState();
      loadActiveSlot(false);
    });

    $("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      state.renderLimit = RENDER_STEP;
      applyFilters();
    });

    $("categorySelect").addEventListener("change", (e) => {
      if (state.onlyRecent) clearRecentMode();
      state.category = e.target.value;
      state.renderLimit = RENDER_STEP;
      applyFilters();
    });

    $("sortSelect").addEventListener("change", (e) => {
      state.sortBy = validSort(e.target.value);
      saveState();
      state.renderLimit = RENDER_STEP;
      applyFilters();
    });

    $("btnFavOnly").addEventListener("click", () => {
      state.onlyFav = !state.onlyFav;
      $("btnFavOnly").classList.toggle("active", state.onlyFav);
      state.renderLimit = RENDER_STEP;
      applyFilters();
    });

    $("btnLoadMore").addEventListener("click", () => showMoreChannels());

    $("channelGrid").addEventListener("click", (e) => {
      const favBtn = e.target.closest("[data-fav]");
      if (favBtn) {
        const id = favBtn.getAttribute("data-fav");
        const nowFav = !state.favorites[id];
        if (nowFav) state.favorites[id] = true;
        else delete state.favorites[id];
        saveState();
        if (state.onlyFav || state.sortBy === "fav") {
          applyFilters();
        } else {
          favBtn.classList.toggle("active", nowFav);
          favBtn.setAttribute("aria-label", nowFav ? "Hapus favorit" : "Tambah favorit");
          const use = favBtn.querySelector("use");
          if (use) use.setAttribute("href", nowFav ? "#ico-star-fill" : "#ico-star");
        }
        return;
      }
      const playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        const ch = findChannelById(playBtn.getAttribute("data-play"));
        if (ch) playChannel(ch, false);
      }
    });

    // Kontrol WebView Player + Subtitle CC + Aspect Ratio + Retry/Reconnect
    $("btnWebPrev").addEventListener("click", () => stepChannel(-1));
    $("btnWebNext").addEventListener("click", () => stepChannel(1));
    $("btnWebRetry").addEventListener("click", manualWebRetry);
    $("btnWebErrRetry").addEventListener("click", manualWebRetry);
    $("btnWebErrCancel").addEventListener("click", cancelWebRetry);
    $("btnWebErrNext").addEventListener("click", () => stepChannel(1));
    $("btnWebErrExo").addEventListener("click", () => {
      if (state.currentChannel) playChannel(state.currentChannel, false);
    });
    $("btnWebAutoRetry").addEventListener("click", () => {
      state.autoRetry = !state.autoRetry;
      saveState();
      syncAutoRetryUI();
      toast(state.autoRetry ? "Auto-Retry Web aktif (maks. 3×)" : "Auto-Retry Web dimatikan");
      if (!state.autoRetry && webRetryTimer) cancelWebRetry();
    });
    $("btnWebAspect").addEventListener("click", () => {
      const idx = ASPECT_OPTIONS.findIndex((o) => o.key === state.aspectRatio);
      const next = ASPECT_OPTIONS[(idx + 1) % ASPECT_OPTIONS.length];
      applyAspectRatio(next.key);
      saveState();
      toast(`Rasio layar: ${next.label}`);
    });
    $("btnWebCc").addEventListener("click", () => {
      const menu = $("ccMenu");
      const open = menu.classList.contains("hidden");
      closePlayerPopovers();
      if (open) {
        renderSubtitleMenu();
        menu.classList.remove("hidden");
        $("btnWebCc").setAttribute("aria-expanded", "true");
      }
    });
    $("ccList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cc-idx]");
      if (!btn) return;
      const type = btn.getAttribute("data-cc-type");
      const idx = parseInt(btn.getAttribute("data-cc-idx"), 10);
      if (type === "hls" && hlsInstance) {
        activeSubtitleChoice = idx;
        hlsInstance.subtitleTrack = idx;
        hlsInstance.subtitleDisplay = idx >= 0;
        toast(idx >= 0 ? "Subtitle diaktifkan" : "Subtitle dimatikan");
      } else {
        const vid = $("webVideo");
        if (vid && vid.textTracks) {
          for (let i = 0; i < vid.textTracks.length; i++) {
            vid.textTracks[i].mode = i === idx ? "showing" : "disabled";
          }
          toast(idx >= 0 ? "Subtitle diaktifkan" : "Subtitle dimatikan");
        }
      }
      renderSubtitleMenu();
      closePlayerPopovers();
    });
    $("btnWebClose").addEventListener("click", closeWebPlayer);
    $("btnWebFs").addEventListener("click", () => {
      setWebFullscreen(!$("playerContainer").classList.contains("is-fs"));
    });
    $("btnSwitchNative").addEventListener("click", () => {
      if (state.currentChannel) playChannel(state.currentChannel, false);
    });

    // Tombol hapus cepat pada semua kolom bertanda data-clear
    document.addEventListener("input", (e) => {
      if (e.target && e.target.matches && e.target.matches("input")) {
        syncClearBtn(e.target);
      }
    });

    document.addEventListener("click", (e) => {
      const clearBtn = e.target.closest && e.target.closest("[data-clear]");
      if (clearBtn) {
        const targetEl = $(clearBtn.getAttribute("data-clear"));
        if (targetEl) {
          targetEl.value = "";
          targetEl.dispatchEvent(new Event("input", { bubbles: true }));
          targetEl.focus();
        }
        return;
      }
      const closeBtn = e.target.closest && e.target.closest("[data-close]");
      if (closeBtn) {
        closeModal(closeBtn.getAttribute("data-close"));
        return;
      }
      if (e.target.classList && e.target.classList.contains("modal")) {
        e.target.classList.add("hidden");
        return;
      }
      if (
        !e.target.closest("#ccMenu") &&
        !e.target.closest("#btnWebCc") &&
        !e.target.closest("#sleepMenu") &&
        !e.target.closest("#btnWebSleep")
      ) {
        closePlayerPopovers();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        const anyPopover = !$("ccMenu").classList.contains("hidden") || !$("sleepMenu").classList.contains("hidden");
        if (anyPopover) {
          closePlayerPopovers();
          return;
        }
        const openModals = document.querySelectorAll(".modal:not(.hidden)");
        if (openModals.length) {
          openModals.forEach((m) => m.classList.add("hidden"));
          return;
        }
        if (!$("playerContainer").classList.contains("hidden")) closeWebPlayer();
      }
    });
  }

  window.TVNZM = {
    state,
    RENDER_STEP,
    MAX_SLOTS,
    MAX_BOOKMARKS,
    MAX_RECENT,
    $,
    esc,
    normKey,
    formatClock,
    setBtnLabel,
    setBtnIcon,
    syncClearButtons,
    syncAutoScanUI,
    syncAutoRetryUI,
    syncAspectUI,
    applyAspectRatio,
    validSort,
    validAspect,
    toast,
    saveState,
    loadState,
    isNative,
    isTv,
    nativeFetch,
    parseM3U,
    parseM3UAsync,
    getActiveSlot,
    loadActiveSlot,
    renderSlotBar,
    renderSlotListModal,
    renderCategories,
    applyFilters,
    renderChannels,
    showMoreChannels,
    updateDotInDom,
    setEpgData,
    getEpgNowNext,
    refreshEpgViews,
    updateWebEpgLine,
    playChannel,
    closeWebPlayer,
    closePlayerPopovers,
    stepChannel,
    setStatus,
    openModal,
    closeModal,
    updateModeUI,
    removeSlotCache,
    saveEpgCache,
    loadEpgCache,
    removeEpgCache
  };

  loadState();
  updateModeUI();
  wireEvents();
  syncClearButtons();
  loadActiveSlot(false);
})();
