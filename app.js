(function () {
  const STORE_KEY = "tvnzm_simple_v1";
  const IDB_NAME = "tvnzm_simple_db";
  const IDB_VER = 1;
  const IDB_STORE = "playlist";
  const RENDER_STEP = 100;
  const PARSE_CHUNK = 3000;
  const ASPECTS = [
    { key: "fit", cls: "ratio-fit", label: "Fit" },
    { key: "cover", cls: "ratio-cover", label: "Cover" },
    { key: "fill", cls: "ratio-fill", label: "Fill" }
  ];

  const $ = (id) => document.getElementById(id);

  let hls = null;
  let shakaPlayer = null;
  let playSeq = 0;
  let fetchSeq = 1;
  let loadSeq = 0;
  let renderedCount = 0;
  let toastTimer = null;
  let idbPromise = null;
  const pendingHttp = new Map();

  const state = {
    lastUrl: "",
    lastLabel: "",
    channels: [],
    filtered: [],
    favorites: {},
    statuses: {},
    currentChannel: null,
    filter: "all",
    search: "",
    viewMode: "list",
    theme: "gold",
    mode: "web",
    aspect: "fit",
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

  function toast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2500);
  }

  function setTicker(text) {
    const el = $("tickerText");
    if (el) el.textContent = text;
  }

  function makeId(str) {
    let h = 5381;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    return "c_" + (h >>> 0).toString(36);
  }

  function initials(name) {
    const w = String(name || "TV").replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!w.length) return "TV";
    if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
    return (w[0][0] + w[1][0]).toUpperCase();
  }

  function safeHttp(url) {
    const u = String(url || "").trim();
    return /^https?:\/\//i.test(u) ? u : "";
  }

  function detectFormatTag(url, licenseType) {
    const u = String(url || "").toLowerCase();
    if (/\.mpd(\?|$|&)|\/manifest\.mpd|\/dash\//.test(u) || String(licenseType || "").trim()) return "MPD";
    if (/\.ts(\?|$|&)|output=ts/.test(u)) return "TS";
    return "";
  }

  // IndexedDB untuk penyimpanan playlist tanpa batas (unlimited channels)
  function openDb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
      try {
        if (!("indexedDB" in window)) return resolve(null);
        const req = indexedDB.open(IDB_NAME, IDB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function saveChannelsCache(channels) {
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(channels, "last");
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function loadChannelsCache() {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get("last");
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.lastUrl === "string") state.lastUrl = p.lastUrl;
        if (typeof p.lastLabel === "string") state.lastLabel = p.lastLabel;
        if (p.favorites && typeof p.favorites === "object") state.favorites = p.favorites;
        if (p.statuses && typeof p.statuses === "object") state.statuses = p.statuses;
        if (typeof p.filter === "string") state.filter = p.filter;
        if (p.viewMode === "list" || p.viewMode === "grid") state.viewMode = p.viewMode;
        if (typeof p.theme === "string") state.theme = p.theme;
        if (p.mode === "web" || p.mode === "native") state.mode = p.mode;
        if (ASPECTS.some((a) => a.key === p.aspect)) state.aspect = p.aspect;
      }
    } catch (_) {}
    if (!isNative()) state.mode = "web";
  }

  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        lastUrl: state.lastUrl,
        lastLabel: state.lastLabel,
        favorites: state.favorites,
        statuses: state.statuses,
        filter: state.filter,
        viewMode: state.viewMode,
        theme: state.theme,
        mode: state.mode,
        aspect: state.aspect
      }));
    } catch (_) {}
  }

  // Native HTTP Fetch Bridge (bebas CORS di APK) + fallback Browser fetch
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
      body,
      error: res.error || ""
    });
  };

  function fetchText(url) {
    if (isNative() && typeof window.NativeTV.fetchUrl === "function") {
      return new Promise((resolve) => {
        const id = fetchSeq++;
        const timer = setTimeout(() => {
          pendingHttp.delete(id);
          resolve({ ok: false, status: 0, body: "", error: "Timeout" });
        }, 35000);
        pendingHttp.set(id, { resolve, timer });
        try {
          window.NativeTV.fetchUrl(id, url, "", "");
        } catch (e) {
          clearTimeout(timer);
          pendingHttp.delete(id);
          resolve({ ok: false, status: 0, body: "", error: String(e) });
        }
      });
    }
    return fetch(url)
      .then(async (r) => ({ ok: r.ok, status: r.status, body: await r.text(), error: "" }))
      .catch((e) => ({ ok: false, status: 0, body: "", error: e.message || "CORS / jaringan" }));
  }

  // Parser M3U Unlimited (Chunked Async agar tidak hang walau puluhan ribu channel)
  function parseAttr(line, attr) {
    const re = new RegExp(attr + '\\s*=\\s*"([^"]*)"', "i");
    const m = line.match(re);
    return m ? m[1].trim() : "";
  }

  function extractName(line) {
    let q = false;
    let idx = -1;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') q = !q;
      else if (c === "," && !q) idx = i;
    }
    return idx >= 0 ? line.slice(idx + 1).trim() : "Saluran";
  }

  function safeDecode(v) {
    try { return decodeURIComponent(v); } catch (_) { return v; }
  }

  function splitPipe(raw) {
    let url = raw.trim();
    let ua = "";
    let ref = "";
    const p = url.indexOf("|");
    if (p > 0) {
      const right = url.slice(p + 1);
      if (/user-agent=|referer=|referrer=/i.test(right)) {
        url = url.slice(0, p).trim();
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

  function stepM3ULine(line, ctx) {
    if (!line) return;
    if (line.startsWith("#EXTINF")) {
      ctx.meta = {
        name: extractName(line),
        group: parseAttr(line, "group-title") || "Umum",
        logo: safeHttp(parseAttr(line, "tvg-logo")),
        ua: "",
        ref: "",
        licenseType: "",
        licenseKey: ""
      };
    } else if (line.startsWith("#EXTVLCOPT:")) {
      if (!ctx.meta) ctx.meta = { name: "Saluran", group: "Umum", logo: "", ua: "", ref: "", licenseType: "", licenseKey: "" };
      const kv = line.slice(11).trim();
      const eq = kv.indexOf("=");
      if (eq > 0) {
        const k = kv.slice(0, eq).trim().toLowerCase();
        const v = kv.slice(eq + 1).trim();
        if (k === "http-user-agent") ctx.meta.ua = v;
        else if (k === "http-referrer" || k === "http-referer") ctx.meta.ref = v;
      }
    } else if (line.startsWith("#KODIPROP:")) {
      if (!ctx.meta) ctx.meta = { name: "Saluran", group: "Umum", logo: "", ua: "", ref: "", licenseType: "", licenseKey: "" };
      const kv = line.slice(10).trim();
      const eq = kv.indexOf("=");
      if (eq > 0) {
        const k = kv.slice(0, eq).trim().toLowerCase();
        const v = kv.slice(eq + 1).trim();
        if (k.includes("license_type")) ctx.meta.licenseType = v;
        else if (k.includes("license_key")) ctx.meta.licenseKey = v;
      }
    } else if (line.startsWith("#EXTGRP:")) {
      if (ctx.meta) ctx.meta.group = line.slice(8).trim() || ctx.meta.group;
    } else if (!line.startsWith("#")) {
      const sp = splitPipe(line);
      if (/^https?:\/\//i.test(sp.url)) {
        const b = ctx.meta || { name: sp.url.split("/").pop() || "Saluran", group: "Umum", logo: "", ua: "", ref: "", licenseType: "", licenseKey: "" };
        ctx.out.push({
          id: makeId(sp.url),
          name: b.name || "Saluran",
          group: b.group || "Umum",
          logo: b.logo || "",
          url: sp.url,
          ua: sp.ua || b.ua || "",
          ref: sp.ref || b.ref || "",
          licenseType: b.licenseType || "",
          licenseKey: b.licenseKey || "",
          fmt: detectFormatTag(sp.url, b.licenseType)
        });
      }
      ctx.meta = null;
    }
  }

  async function parseM3UAsync(text, onProgress) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const total = lines.length;
    const ctx = { out: [], meta: null };
    for (let i = 0; i < total; i += PARSE_CHUNK) {
      const end = Math.min(i + PARSE_CHUNK, total);
      for (let j = i; j < end; j++) {
        stepM3ULine(lines[j].trim(), ctx);
      }
      if (onProgress) onProgress(ctx.out.length);
      if (end < total) await new Promise((r) => setTimeout(r, 0));
    }
    return ctx.out;
  }

  // UI Helpers
  function syncClearButtons() {
    $("btnClearUrl").classList.toggle("hidden", !$("urlInput").value);
    $("btnClearSearch").classList.toggle("hidden", !$("searchInput").value);
  }

  function applyTheme(theme) {
    state.theme = theme || "gold";
    if (state.theme === "gold") document.body.removeAttribute("data-theme");
    else document.body.setAttribute("data-theme", state.theme);
  }

  function applyViewMode(mode) {
    state.viewMode = mode === "grid" ? "grid" : "list";
    const box = $("channelContainer");
    box.classList.toggle("list-view", state.viewMode === "list");
    box.classList.toggle("grid-view", state.viewMode === "grid");
    const use = $("btnViewMode").querySelector("use");
    if (use) use.setAttribute("href", state.viewMode === "list" ? "#ico-list" : "#ico-grid");
  }

  function applyAspect(key) {
    const found = ASPECTS.find((a) => a.key === key) || ASPECTS[0];
    state.aspect = found.key;
    const vid = $("videoEl");
    ASPECTS.forEach((a) => vid.classList.remove(a.cls));
    vid.classList.add(found.cls);
  }

  function updateModeUI() {
    const btn = $("btnMode");
    const useNative = state.mode === "native" && isNative();
    btn.textContent = useNative ? "EXO" : "WEB";
    btn.classList.toggle("active", useNative);
    document.body.classList.toggle("is-tv", isTv());
  }

  function renderFilterOptions() {
    const sel = $("filterSelect");
    let onlineCount = 0;
    let favCount = 0;
    const groups = new Set();
    for (let i = 0; i < state.channels.length; i++) {
      const c = state.channels[i];
      if (state.statuses[c.id] === "ok") onlineCount++;
      if (state.favorites[c.id]) favCount++;
      groups.add(c.group || "Umum");
    }
    const sortedGroups = Array.from(groups).sort((a, b) => a.localeCompare(b, "id"));
    const curVal = state.filter;
    let html =
      `<option value="all">Semua (${state.channels.length.toLocaleString("id-ID")})</option>` +
      `<option value="online">✓ Bisa diputar (${onlineCount.toLocaleString("id-ID")})</option>` +
      `<option value="fav">★ Favorit (${favCount.toLocaleString("id-ID")})</option>`;
    sortedGroups.forEach((g) => {
      html += `<option value="cat:${esc(g)}">${esc(g)}</option>`;
    });
    sel.innerHTML = html;
    const valid = curVal === "all" || curVal === "online" || curVal === "fav" || (curVal.startsWith("cat:") && groups.has(curVal.slice(4)));
    state.filter = valid ? curVal : "all";
    sel.value = state.filter;
  }

  function buildCardHtml(ch, playingUrl) {
    const fav = !!state.favorites[ch.id];
    const st = state.statuses[ch.id];
    const stHtml = st === "ok" ? `<span class="st-ok">· ✓</span>` : st === "fail" ? `<span class="st-fail">· ×</span>` : "";
    const fmtHtml = ch.fmt ? `· ${esc(ch.fmt)} ` : "";
    const playing = playingUrl && playingUrl === ch.url ? "playing" : "";
    const init = esc(initials(ch.name));
    const logo = ch.logo
      ? `<img src="${esc(ch.logo)}" alt="" loading="lazy" data-fb="1"><div class="ch-logo-fallback" style="display:none">${init}</div>`
      : `<div class="ch-logo-fallback">${init}</div>`;
    return `
      <div class="ch-card ${playing}" data-id="${esc(ch.id)}">
        <button type="button" class="ch-main" data-play="${esc(ch.id)}">
          <div class="ch-logo">${logo}</div>
          <div class="ch-info">
            <div class="ch-name">${esc(ch.name)}</div>
            <div class="ch-meta">${esc(ch.group || "Umum")} ${fmtHtml}${stHtml}</div>
          </div>
        </button>
        <button type="button" class="ch-fav ${fav ? "active" : ""}" data-fav="${esc(ch.id)}" aria-label="${fav ? "Hapus favorit" : "Favorit"}">
          <svg class="ico ico-sm"><use href="#${fav ? "ico-star-fill" : "ico-star"}"></use></svg>
        </button>
      </div>`;
  }

  function wireFallbacks(root) {
    root.querySelectorAll("img[data-fb]").forEach((img) => {
      img.removeAttribute("data-fb");
      img.addEventListener("error", function () {
        this.style.display = "none";
        if (this.nextElementSibling) this.nextElementSibling.style.display = "flex";
      }, { once: true });
    });
  }

  function updateLoadFooter(shown, total) {
    const wrap = $("loadMoreWrap");
    if (total > shown) {
      wrap.classList.remove("hidden");
      $("loadProgress").textContent = `Menampilkan ${shown.toLocaleString("id-ID")} dari ${total.toLocaleString("id-ID")} saluran`;
      $("btnLoadMore").textContent = `Muat +${Math.min(RENDER_STEP, total - shown)}`;
    } else {
      wrap.classList.add("hidden");
    }
  }

  function applyFilters() {
    const q = state.search.trim().toLowerCase();
    const f = state.filter;
    state.filtered = state.channels.filter((c) => {
      if (f === "online" && state.statuses[c.id] !== "ok") return false;
      if (f === "fav" && !state.favorites[c.id]) return false;
      if (f.startsWith("cat:") && (c.group || "Umum") !== f.slice(4)) return false;
      if (q && !c.name.toLowerCase().includes(q) && !(c.group || "").toLowerCase().includes(q)) return false;
      return true;
    });
    renderList(false);
  }

  function renderList(append) {
    const box = $("channelContainer");
    const empty = $("emptyState");
    if (!state.filtered.length) {
      renderedCount = 0;
      box.innerHTML = "";
      $("emptyText").textContent = state.channels.length
        ? "Tidak ada saluran yang cocok dengan filter / pencarian."
        : "Belum ada saluran. Tempel link playlist lalu tekan Muat.";
      empty.classList.remove("hidden");
      updateLoadFooter(0, 0);
      return;
    }
    empty.classList.add("hidden");
    const playingUrl = state.currentChannel ? state.currentChannel.url : "";
    const target = Math.min(state.renderLimit, state.filtered.length);
    if (append && renderedCount > 0 && renderedCount < target) {
      const tpl = document.createElement("template");
      tpl.innerHTML = state.filtered.slice(renderedCount, target).map((c) => buildCardHtml(c, playingUrl)).join("");
      wireFallbacks(tpl.content);
      box.appendChild(tpl.content);
      renderedCount = target;
    } else {
      box.innerHTML = state.filtered.slice(0, target).map((c) => buildCardHtml(c, playingUrl)).join("");
      wireFallbacks(box);
      renderedCount = target;
    }
    updateLoadFooter(renderedCount, state.filtered.length);
  }

  function showMore() {
    if (renderedCount >= state.filtered.length) return false;
    state.renderLimit = Math.min(state.renderLimit + RENDER_STEP, state.filtered.length);
    renderList(true);
    return true;
  }

  function updateCardStatus(chId, st) {
    const card = document.querySelector(`.ch-card[data-id="${chId}"]`);
    if (!card) return;
    const ch = state.channels.find((c) => c.id === chId);
    const meta = card.querySelector(".ch-meta");
    if (!ch || !meta) return;
    const fmtHtml = ch.fmt ? `· ${esc(ch.fmt)} ` : "";
    const stHtml = st === "ok" ? `<span class="st-ok">· ✓</span>` : st === "fail" ? `<span class="st-fail">· ×</span>` : "";
    meta.innerHTML = `${esc(ch.group || "Umum")} ${fmtHtml}${stHtml}`;
  }

  function highlightPlaying() {
    const curUrl = state.currentChannel ? state.currentChannel.url : "";
    document.querySelectorAll(".ch-card").forEach((el) => {
      const ch = state.channels.find((c) => c.id === el.getAttribute("data-id"));
      el.classList.toggle("playing", !!(curUrl && ch && ch.url === curUrl));
    });
  }

  // Muat Playlist dari URL atau Teks Lokal
  async function loadFromText(text, label, urlSource) {
    const seq = ++loadSeq;
    setTicker(`Memproses ${label || "playlist"}...`);
    const list = await parseM3UAsync(text, (count) => {
      if (seq === loadSeq && count > 0 && count % 3000 < 500) {
        setTicker(`Memuat ${count.toLocaleString("id-ID")} saluran...`);
      }
    });
    if (seq !== loadSeq) return;
    state.channels = list;
    state.lastLabel = label || "Playlist";
    if (typeof urlSource === "string") state.lastUrl = urlSource;
    state.renderLimit = RENDER_STEP;
    saveState();
    await saveChannelsCache(list);
    renderFilterOptions();
    applyFilters();
    setTicker(`${list.length.toLocaleString("id-ID")} saluran siap · ${state.lastLabel}`);
    toast(`${list.length.toLocaleString("id-ID")} saluran dimuat`);
  }

  async function loadFromUrl(url) {
    const clean = String(url || "").trim();
    if (!/^https?:\/\//i.test(clean)) {
      toast("Masukkan URL playlist http:// atau https:// yang valid.");
      return;
    }
    $("urlInput").value = clean;
    syncClearButtons();
    setTicker("Mengambil playlist...");
    const res = await fetchText(clean);
    if (!res.ok || !res.body) {
      setTicker(`Gagal memuat playlist (${res.status || res.error || "error"}).`);
      toast("Gagal memuat playlist");
      return;
    }
    await loadFromText(res.body, clean.replace(/^https?:\/\//i, "").slice(0, 38), clean);
  }

  // Pemutar Inline: HLS.js + Shaka Player (MPD / ClearKey) + Native HTML5
  function b64UrlToHex(b64u) {
    try {
      let b64 = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const bin = atob(b64);
      let hex = "";
      for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
      return hex;
    } catch (_) {
      return "";
    }
  }

  function extractDrmConfig(licenseType, licenseKey) {
    const lt = String(licenseType || "").toLowerCase();
    const lk = String(licenseKey || "").trim();
    if (!lk) return null;
    if (lt.includes("clearkey") || /^[0-9a-f]{32}:[0-9a-f]{32}$/i.test(lk)) {
      const clearKeys = {};
      if (lk.startsWith("{")) {
        try {
          const j = JSON.parse(lk);
          if (Array.isArray(j.keys)) {
            j.keys.forEach((k) => {
              const kid = b64UrlToHex(k.kid);
              const val = b64UrlToHex(k.k);
              if (kid && val) clearKeys[kid] = val;
            });
          }
        } catch (_) {}
      } else {
        lk.split(",").forEach((pair) => {
          const parts = pair.split(":");
          if (parts.length === 2) {
            const kid = parts[0].trim().toLowerCase();
            const val = parts[1].trim().toLowerCase();
            if (kid && val) clearKeys[kid] = val;
          }
        });
      }
      if (Object.keys(clearKeys).length) return { clearKeys };
    }
    if (/^https?:\/\//i.test(lk)) {
      if (lt.includes("widevine")) return { servers: { "com.widevine.alpha": lk } };
      if (lt.includes("playready")) return { servers: { "com.microsoft.playready": lk } };
    }
    return null;
  }

  async function destroyEngines() {
    if (hls) {
      try { hls.destroy(); } catch (_) {}
      hls = null;
    }
    if (shakaPlayer) {
      try { await shakaPlayer.destroy(); } catch (_) {}
      shakaPlayer = null;
    }
  }

  function setPlayIcon(isPlaying) {
    const use = $("btnPlayPause").querySelector("use");
    if (use) use.setAttribute("href", isPlaying ? "#ico-pause" : "#ico-play");
  }

  function showErr(text) {
    $("playerErrorText").textContent = text;
    $("playerError").classList.remove("hidden");
    $("playerSpinner").classList.add("hidden");
  }

  function hideErr() {
    $("playerError").classList.add("hidden");
  }

  function renderSettingsMenu() {
    const body = $("settingsBody");
    const blocks = [];

    if (hls && hls.levels && hls.levels.length > 1) {
      const items = [{ label: "Auto", val: -1, active: hls.currentLevel === -1 }];
      hls.levels.forEach((lv, i) => {
        const lbl = lv.height ? `${lv.height}p` : `L${i + 1}`;
        items.push({ label: lbl, val: i, active: hls.currentLevel === i });
      });
      blocks.push(`<div><div class="settings-group-label">Kualitas Video</div><div class="settings-opts">${items.map((o) => `<button type="button" class="opt-btn ${o.active ? "active" : ""}" data-hls-lvl="${o.val}">${esc(o.label)}</button>`).join("")}</div></div>`);
    }

    if (hls && hls.audioTracks && hls.audioTracks.length > 1) {
      blocks.push(`<div><div class="settings-group-label">Trek Audio</div><div class="settings-opts">${hls.audioTracks.map((t, i) => `<button type="button" class="opt-btn ${hls.audioTrack === i ? "active" : ""}" data-hls-aud="${i}">${esc(t.name || t.lang || "Audio " + (i + 1))}</button>`).join("")}</div></div>`);
    }

    if (shakaPlayer) {
      const tracks = shakaPlayer.getVariantTracks().filter((t) => t.height);
      const seen = new Set();
      const uniq = tracks.filter((t) => {
        if (seen.has(t.height)) return false;
        seen.add(t.height);
        return true;
      }).sort((a, b) => b.height - a.height);
      if (uniq.length > 1) {
        const abrOn = shakaPlayer.getConfiguration().abr.enabled;
        blocks.push(`<div><div class="settings-group-label">Kualitas Video (MPD)</div><div class="settings-opts"><button type="button" class="opt-btn ${abrOn ? "active" : ""}" data-shaka-abr="1">Auto</button>${uniq.map((t) => `<button type="button" class="opt-btn ${!abrOn && t.active ? "active" : ""}" data-shaka-h="${t.height}">${t.height}p</button>`).join("")}</div></div>`);
      }
    }

    if (isNative()) {
      blocks.push(`<div><button type="button" class="opt-btn active" data-open-exo="1">Buka Saluran di ExoPlayer</button></div>`);
    }

    body.innerHTML = blocks.length
      ? blocks.join("")
      : `<span style="color:var(--muted)">Opsi kualitas/audio muncul saat stream multi-trek aktif.</span>`;
  }

  async function playInline(ch) {
    const seq = ++playSeq;
    const vid = $("videoEl");
    hideErr();
    $("playerSpinner").classList.remove("hidden");
    $("nowPlayingPill").textContent = `Tayang: ${ch.name}`;
    $("nowPlayingPill").classList.remove("hidden");
    setTicker(`Memutar: ${ch.name}`);

    await destroyEngines();
    if (seq !== playSeq) return;

    vid.pause();
    vid.removeAttribute("src");
    vid.load();

    vid.onplaying = () => {
      if (seq !== playSeq) return;
      $("playerSpinner").classList.add("hidden");
      hideErr();
      setPlayIcon(true);
      state.statuses[ch.id] = "ok";
      saveState();
      updateCardStatus(ch.id, "ok");
      renderFilterOptions();
    };
    vid.onpause = () => { if (seq === playSeq) setPlayIcon(false); };
    vid.onwaiting = () => { if (seq === playSeq) $("playerSpinner").classList.remove("hidden"); };
    vid.onerror = () => {
      if (seq !== playSeq) return;
      state.statuses[ch.id] = "fail";
      saveState();
      updateCardStatus(ch.id, "fail");
      renderFilterOptions();
      showErr("Stream gagal diputar di WebView.");
    };

    const url = ch.url;
    const isMpd = /\.mpd(\?|$|&)|\/manifest\.mpd/i.test(url) || !!ch.licenseKey;
    const isHls = /\.m3u8(\?|$|&)|output=m3u8/i.test(url);

    if (isMpd && window.shaka && window.shaka.Player && window.shaka.Player.isBrowserSupported()) {
      try {
        window.shaka.polyfill.installAll();
        const player = new window.shaka.Player();
        await player.attach(vid);
        if (seq !== playSeq) { await player.destroy(); return; }
        shakaPlayer = player;
        const drm = extractDrmConfig(ch.licenseType, ch.licenseKey);
        const cfg = { streaming: { bufferingGoal: 12, rebufferingGoal: 2 } };
        if (drm) cfg.drm = drm;
        player.configure(cfg);
        player.addEventListener("error", () => {
          if (seq === playSeq) showErr("Stream MPD gagal dimuat.");
        });
        await player.load(url);
        if (seq === playSeq) {
          vid.play().catch(() => {});
          renderSettingsMenu();
        }
        return;
      } catch (_) {
        if (seq !== playSeq) return;
        showErr("Gagal memutar MPD — coba mode EXO jika di APK.");
        return;
      }
    }

    if (isHls && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ enableWorker: true, lowLatencyMode: true });
      hls.loadSource(url);
      hls.attachMedia(vid);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (seq !== playSeq) return;
        renderSettingsMenu();
        vid.play().catch(() => {});
      });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (seq !== playSeq || !data || !data.fatal) return;
        state.statuses[ch.id] = "fail";
        saveState();
        updateCardStatus(ch.id, "fail");
        renderFilterOptions();
        showErr(`Koneksi HLS terputus (${data.details || "error"}).`);
      });
      return;
    }

    vid.src = url;
    vid.play().catch(() => {});
    renderSettingsMenu();
  }

  function playChannel(ch, forceWeb) {
    if (!ch || !ch.url) return;
    state.currentChannel = ch;
    highlightPlaying();

    if (!forceWeb && state.mode === "native" && isNative()) {
      destroyEngines();
      const vid = $("videoEl");
      vid.pause();
      setPlayIcon(false);
      $("nowPlayingPill").textContent = `EXO: ${ch.name}`;
      $("nowPlayingPill").classList.remove("hidden");
      try {
        window.NativeTV.openPlayer(JSON.stringify({
          url: ch.url,
          name: ch.name,
          ua: ch.ua || "",
          ref: ch.ref || "",
          licenseType: ch.licenseType || "",
          licenseKey: ch.licenseKey || ""
        }));
      } catch (_) {
        playInline(ch);
      }
      return;
    }

    playInline(ch);
  }

  function stepChannel(offset) {
    const list = state.filtered.length ? state.filtered : state.channels;
    if (!list.length) return;
    const curUrl = state.currentChannel ? state.currentChannel.url : "";
    let idx = list.findIndex((c) => c.url === curUrl);
    idx = idx < 0 ? 0 : (idx + offset + list.length) % list.length;
    playChannel(list[idx], false);
  }

  // Callbacks dari ExoPlayer Native (APK)
  window.__tvNzmNativeStatus = function (url, status) {
    const ch = state.channels.find((c) => c.url === url);
    if (!ch) return;
    state.statuses[ch.id] = status === "ok" ? "ok" : "fail";
    saveState();
    updateCardStatus(ch.id, state.statuses[ch.id]);
    renderFilterOptions();
  };
  window.__tvNzmNativeStep = function (offset) { stepChannel(Number(offset) || 1); };
  window.__tvNzmNativeClosed = function (lastUrl, switchToWeb) {
    if (switchToWeb && lastUrl) {
      const ch = state.channels.find((c) => c.url === lastUrl);
      if (ch) playChannel(ch, true);
    }
  };

  // Wiring Core Events
  function wireCoreEvents() {
    $("btnLoad").addEventListener("click", () => loadFromUrl($("urlInput").value));
    $("btnRefresh").addEventListener("click", () => {
      const u = $("urlInput").value.trim() || state.lastUrl;
      if (u) loadFromUrl(u);
      else toast("Belum ada URL playlist untuk dimuat ulang.");
    });
    $("urlInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadFromUrl($("urlInput").value);
    });
    $("urlInput").addEventListener("input", syncClearButtons);
    $("btnClearUrl").addEventListener("click", () => {
      $("urlInput").value = "";
      syncClearButtons();
      $("urlInput").focus();
    });

    $("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      state.renderLimit = RENDER_STEP;
      syncClearButtons();
      applyFilters();
    });
    $("btnClearSearch").addEventListener("click", () => {
      $("searchInput").value = "";
      state.search = "";
      state.renderLimit = RENDER_STEP;
      syncClearButtons();
      applyFilters();
      $("searchInput").focus();
    });

    $("filterSelect").addEventListener("change", (e) => {
      state.filter = e.target.value;
      state.renderLimit = RENDER_STEP;
      saveState();
      applyFilters();
    });

    $("btnViewMode").addEventListener("click", () => {
      applyViewMode(state.viewMode === "list" ? "grid" : "list");
      saveState();
    });

    $("btnMode").addEventListener("click", () => {
      if (!isNative()) {
        toast("Mode ExoPlayer hanya aktif di APK Android / TV Box.");
        return;
      }
      state.mode = state.mode === "native" ? "web" : "native";
      saveState();
      updateModeUI();
      toast(state.mode === "native" ? "Pemutar default: ExoPlayer" : "Pemutar default: WebView");
    });

    $("btnLoadMore").addEventListener("click", showMore);

    $("channelContainer").addEventListener("click", (e) => {
      const favBtn = e.target.closest("[data-fav]");
      if (favBtn) {
        const id = favBtn.getAttribute("data-fav");
        const on = !state.favorites[id];
        if (on) state.favorites[id] = true;
        else delete state.favorites[id];
        saveState();
        renderFilterOptions();
        if (state.filter === "fav") {
          applyFilters();
        } else {
          favBtn.classList.toggle("active", on);
          const use = favBtn.querySelector("use");
          if (use) use.setAttribute("href", on ? "#ico-star-fill" : "#ico-star");
        }
        return;
      }
      const playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        const ch = state.channels.find((c) => c.id === playBtn.getAttribute("data-play"));
        if (ch) playChannel(ch, false);
      }
    });

    // Player Controls
    $("btnPlayPause").addEventListener("click", () => {
      const vid = $("videoEl");
      if (!state.currentChannel) {
        if (state.filtered.length) playChannel(state.filtered[0], false);
        return;
      }
      if (vid.paused) vid.play().catch(() => {});
      else vid.pause();
    });
    $("btnPrev").addEventListener("click", () => stepChannel(-1));
    $("btnNext").addEventListener("click", () => stepChannel(1));
    $("btnErrRetry").addEventListener("click", () => {
      if (state.currentChannel) playInline(state.currentChannel);
    });
    $("btnErrNext").addEventListener("click", () => stepChannel(1));
    $("btnMute").addEventListener("click", () => {
      const vid = $("videoEl");
      vid.muted = !vid.muted;
      const use = $("btnMute").querySelector("use");
      if (use) use.setAttribute("href", vid.muted ? "#ico-mute" : "#ico-vol");
    });
    $("btnAspect").addEventListener("click", () => {
      const idx = ASPECTS.findIndex((a) => a.key === state.aspect);
      const next = ASPECTS[(idx + 1) % ASPECTS.length];
      applyAspect(next.key);
      saveState();
      toast(`Rasio: ${next.label}`);
    });
    $("btnPlayerSettings").addEventListener("click", () => {
      const menu = $("settingsMenu");
      const open = menu.classList.contains("hidden");
      if (open) {
        renderSettingsMenu();
        menu.classList.remove("hidden");
        $("btnPlayerSettings").setAttribute("aria-expanded", "true");
      } else {
        menu.classList.add("hidden");
        $("btnPlayerSettings").setAttribute("aria-expanded", "false");
      }
    });
    $("settingsBody").addEventListener("click", (e) => {
      const lvl = e.target.closest("[data-hls-lvl]");
      const aud = e.target.closest("[data-hls-aud]");
      const abr = e.target.closest("[data-shaka-abr]");
      const sh = e.target.closest("[data-shaka-h]");
      const exo = e.target.closest("[data-open-exo]");
      if (lvl && hls) {
        hls.currentLevel = parseInt(lvl.getAttribute("data-hls-lvl"), 10);
        renderSettingsMenu();
      } else if (aud && hls) {
        hls.audioTrack = parseInt(aud.getAttribute("data-hls-aud"), 10);
        renderSettingsMenu();
      } else if (abr && shakaPlayer) {
        shakaPlayer.configure({ abr: { enabled: true } });
        renderSettingsMenu();
      } else if (sh && shakaPlayer) {
        const h = parseInt(sh.getAttribute("data-shaka-h"), 10);
        const target = shakaPlayer.getVariantTracks().find((t) => t.height === h);
        if (target) {
          shakaPlayer.configure({ abr: { enabled: false } });
          shakaPlayer.selectVariantTrack(target, true);
          renderSettingsMenu();
        }
      } else if (exo && state.currentChannel) {
        $("settingsMenu").classList.add("hidden");
        state.mode = "native";
        saveState();
        updateModeUI();
        playChannel(state.currentChannel, false);
      }
    });
  }

  window.TVNZM = {
    state,
    $,
    toast,
    setTicker,
    saveState,
    isNative,
    applyTheme,
    applyViewMode,
    renderFilterOptions,
    applyFilters,
    updateCardStatus,
    showMore,
    loadFromUrl,
    loadFromText
  };

  async function init() {
    loadState();
    applyTheme(state.theme);
    applyViewMode(state.viewMode);
    applyAspect(state.aspect);
    updateModeUI();
    if (state.lastUrl) $("urlInput").value = state.lastUrl;
    syncClearButtons();
    wireCoreEvents();

    const cached = await loadChannelsCache();
    if (Array.isArray(cached) && cached.length) {
      state.channels = cached;
      renderFilterOptions();
      applyFilters();
      setTicker(`${cached.length.toLocaleString("id-ID")} saluran siap · ${state.lastLabel || "Cache"}`);
    } else {
      renderFilterOptions();
      applyFilters();
    }
  }

  init();
})();
