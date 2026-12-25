(function () {
  const STORE_KEY = "tvnzm_state_v1";
  const CACHE_PREFIX = "tvnzm_cache_";
  const RENDER_STEP = 120;
  const MAX_RECENT = 30;

  const $ = (id) => document.getElementById(id);

  let hlsInstance = null;
  let fetchSeq = 1;
  const pendingHttp = new Map();
  let toastTimer = null;
  let activeSlotTab = "m3u";

  const state = {
    slots: [],
    activeSlotId: "",
    channels: [],
    filtered: [],
    favorites: {},
    statuses: {},
    recent: [],
    currentChannel: null,
    mode: "native",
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

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.slots)) state.slots = parsed.slots;
        if (typeof parsed.activeSlotId === "string") state.activeSlotId = parsed.activeSlotId;
        if (parsed.favorites && typeof parsed.favorites === "object") state.favorites = parsed.favorites;
        if (parsed.statuses && typeof parsed.statuses === "object") state.statuses = parsed.statuses;
        if (Array.isArray(parsed.recent)) state.recent = parsed.recent.slice(0, MAX_RECENT);
        if (parsed.mode === "web" || parsed.mode === "native") state.mode = parsed.mode;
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
        slots: state.slots,
        activeSlotId: state.activeSlotId,
        favorites: state.favorites,
        statuses: state.statuses,
        recent: state.recent.slice(0, MAX_RECENT),
        mode: state.mode
      }));
    } catch (_) {
      toast("Penyimpanan penuh — hapus sebagian slot besar.");
    }
  }

  function recordRecent(ch) {
    if (!ch || !ch.url) return;
    const snap = {
      id: ch.id || makeId(ch.url),
      name: ch.name || "Saluran",
      group: ch.group || "Umum",
      logo: ch.logo || "",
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

  function saveSlotCache(slotId, channels) {
    try {
      localStorage.setItem(CACHE_PREFIX + slotId, JSON.stringify(channels));
    } catch (_) {}
  }

  function loadSlotCache(slotId) {
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + slotId);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function removeSlotCache(slotId) {
    try {
      localStorage.removeItem(CACHE_PREFIX + slotId);
    } catch (_) {}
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
        }, 20000);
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

  function parseM3U(text, defaultUa, defaultRef) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const out = [];
    let meta = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      if (line.startsWith("#EXTINF")) {
        meta = {
          name: extractExtinfName(line),
          group: parseAttr(line, "group-title") || "Umum",
          logo: safeHttpUrl(parseAttr(line, "tvg-logo")),
          ua: defaultUa || "",
          ref: defaultRef || "",
          licenseType: "",
          licenseKey: ""
        };
      } else if (line.startsWith("#EXTVLCOPT:")) {
        if (!meta) meta = { name: "Saluran", group: "Umum", logo: "", ua: defaultUa || "", ref: defaultRef || "", licenseType: "", licenseKey: "" };
        const val = line.slice("#EXTVLCOPT:".length).trim();
        const eq = val.indexOf("=");
        if (eq > 0) {
          const k = val.slice(0, eq).trim().toLowerCase();
          const v = val.slice(eq + 1).trim();
          if (k === "http-user-agent") meta.ua = v;
          else if (k === "http-referrer" || k === "http-referer") meta.ref = v;
        }
      } else if (line.startsWith("#KODIPROP:")) {
        if (!meta) meta = { name: "Saluran", group: "Umum", logo: "", ua: defaultUa || "", ref: defaultRef || "", licenseType: "", licenseKey: "" };
        const val = line.slice("#KODIPROP:".length).trim();
        const eq = val.indexOf("=");
        if (eq > 0) {
          const k = val.slice(0, eq).trim().toLowerCase();
          const v = val.slice(eq + 1).trim();
          if (k.includes("license_type")) meta.licenseType = v;
          else if (k.includes("license_key")) meta.licenseKey = v;
        }
      } else if (line.startsWith("#EXTGRP:")) {
        if (meta) meta.group = line.slice(8).trim() || meta.group;
      } else if (!line.startsWith("#")) {
        const parsed = splitPipeOptions(line);
        if (/^https?:\/\//i.test(parsed.url)) {
          const base = meta || { name: parsed.url.split("/").pop() || "Saluran", group: "Umum", logo: "", ua: defaultUa || "", ref: defaultRef || "", licenseType: "", licenseKey: "" };
          out.push({
            id: makeId(parsed.url),
            name: base.name || "Saluran",
            group: base.group || "Umum",
            logo: base.logo || "",
            url: parsed.url,
            ua: parsed.ua || base.ua || defaultUa || "",
            ref: parsed.ref || base.ref || defaultRef || "",
            licenseType: base.licenseType || "",
            licenseKey: base.licenseKey || ""
          });
        }
        meta = null;
      }
    }
    return out;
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

  function applyFilters() {
    const q = state.search.trim().toLowerCase();
    const source = state.onlyRecent ? state.recent : state.channels;
    state.filtered = source.filter((c) => {
      if (!state.onlyRecent && state.category && c.group !== state.category) return false;
      if (state.onlyFav && !state.favorites[c.id]) return false;
      if (state.onlyOnline) {
        const st = state.statuses[c.id];
        if (!st || st.state !== "ok") return false;
      }
      if (q && !c.name.toLowerCase().includes(q) && !(c.group || "").toLowerCase().includes(q)) return false;
      return true;
    });
    renderChannels();
  }

  function renderChannels() {
    const grid = $("channelGrid");
    const empty = $("emptyState");
    const emptyText = $("emptyText");
    const moreWrap = $("loadMoreWrap");
    if (!grid || !empty || !moreWrap) return;

    if (!state.filtered.length) {
      grid.innerHTML = "";
      if (emptyText) {
        emptyText.textContent = state.onlyRecent
          ? "Belum ada riwayat saluran yang ditonton."
          : "Belum ada saluran yang tampil.";
      }
      empty.classList.remove("hidden");
      moreWrap.classList.add("hidden");
      return;
    }

    empty.classList.add("hidden");
    const slice = state.filtered.slice(0, state.renderLimit);
    const playingUrl = state.currentChannel ? state.currentChannel.url : "";

    grid.innerHTML = slice
      .map((c) => {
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
              <div class="card-meta">
                <span class="card-group">${esc(c.group || "Umum")}</span>
                <span class="dot ${dotCls}" title="${esc(dotTitle)}"></span>
              </div>
            </button>
          </div>`;
      })
      .join("");

    grid.querySelectorAll("img[data-fallback]").forEach((img) => {
      img.addEventListener("error", function () {
        this.style.display = "none";
        if (this.nextElementSibling) this.nextElementSibling.style.display = "flex";
      }, { once: true });
    });

    if (state.filtered.length > slice.length) {
      moreWrap.classList.remove("hidden");
      $("btnLoadMore").textContent = `Muat Lebih Banyak (${state.filtered.length - slice.length} tersisa)`;
    } else {
      moreWrap.classList.add("hidden");
    }
  }

  function getActiveSlot() {
    return state.slots.find((s) => s.id === state.activeSlotId) || null;
  }

  function clearRecentMode() {
    state.onlyRecent = false;
    const btn = $("btnRecentOnly");
    if (btn) btn.classList.remove("active");
  }

  async function loadActiveSlot(forceRefresh) {
    clearRecentMode();
    renderSlotBar();
    const slot = getActiveSlot();
    if (!slot) {
      state.channels = [];
      renderCategories();
      applyFilters();
      setStatus("Siap. Tambahkan playlist M3U atau Xtream Codes untuk mulai.");
      return;
    }

    if (!forceRefresh) {
      const cached = loadSlotCache(slot.id);
      if (Array.isArray(cached) && cached.length) {
        state.channels = cached;
        state.renderLimit = RENDER_STEP;
        renderCategories();
        applyFilters();
        setStatus(`${slot.name}: ${cached.length} saluran (cache).`);
        return;
      }
    }

    const url = resolveSlotUrl(slot);
    if (slot.raw && !url) {
      const list = parseM3U(slot.raw, slot.ua, slot.ref);
      state.channels = list;
      state.renderLimit = RENDER_STEP;
      saveSlotCache(slot.id, list);
      renderCategories();
      applyFilters();
      setStatus(`${slot.name}: ${list.length} saluran dimuat dari teks.`);
      return;
    }

    if (!url) return;
    setStatus(`Mengambil playlist "${slot.name}"...`);
    const res = await nativeFetch(url, slot.ua, slot.ref);
    if (!res.ok || !res.body) {
      setStatus(`Gagal memuat "${slot.name}" (${res.status || res.error || "error"}).`);
      toast("Gagal memuat playlist");
      if (slot.raw) {
        const list = parseM3U(slot.raw, slot.ua, slot.ref);
        state.channels = list;
        renderCategories();
        applyFilters();
      }
      return;
    }

    const list = parseM3U(res.body, slot.ua, slot.ref);
    state.channels = list;
    state.renderLimit = RENDER_STEP;
    saveSlotCache(slot.id, list);
    renderCategories();
    applyFilters();
    setStatus(`${slot.name}: ${list.length} saluran siap.`);
    toast(`${list.length} saluran dimuat`);
  }

  // Player (Native ExoPlayer Media3 & WebView HLS fallback)
  function destroyWebHls() {
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch (_) {}
      hlsInstance = null;
    }
  }

  function setWebFullscreen(enable) {
    const box = $("playerContainer");
    if (!box) return;
    box.classList.toggle("is-fs", !!enable);
    setBtnLabel("btnWebFs", enable ? "Keluar" : "Penuh");
    setBtnIcon("btnWebFs", enable ? "ico-min" : "ico-max");
    document.dispatchEvent(new Event("tvnzm-fs-change"));
  }

  function closeWebPlayer() {
    const box = $("playerContainer");
    const vid = $("webVideo");
    destroyWebHls();
    if (vid) {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    }
    if (box) {
      box.classList.add("hidden");
      box.setAttribute("aria-hidden", "true");
    }
    $("webError").classList.add("hidden");
    setWebFullscreen(false);
  }

  function openWebPlayer(ch) {
    const box = $("playerContainer");
    const vid = $("webVideo");
    const err = $("webError");
    if (!box || !vid) return;

    destroyWebHls();
    err.classList.add("hidden");
    $("playerTitle").textContent = ch.name || "Live TV";
    box.classList.remove("hidden");
    box.setAttribute("aria-hidden", "false");
    updateModeUI();

    const url = ch.url;
    const isHls = /\.m3u8|output=m3u8/i.test(url);

    if (isHls && window.Hls && window.Hls.isSupported()) {
      hlsInstance = new window.Hls({ enableWorker: true, lowLatencyMode: true });
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(vid);
      hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
        vid.play().catch(() => {});
      });
      hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
        if (data && data.fatal) {
          err.textContent = "Stream WebView gagal dimuat — coba tombol ExoPlayer.";
          err.classList.remove("hidden");
          state.statuses[ch.id] = { state: "fail", reason: data.details || "HLS error" };
          saveState();
          renderChannels();
        }
      });
    } else {
      vid.src = url;
      vid.play().catch(() => {});
    }

    vid.onplaying = () => {
      err.classList.add("hidden");
      state.statuses[ch.id] = { state: "ok", reason: "WebView OK" };
      saveState();
      renderChannels();
    };
    vid.onerror = () => {
      err.textContent = "Tidak bisa diputar di WebView — coba ExoPlayer.";
      err.classList.remove("hidden");
      state.statuses[ch.id] = { state: "fail", reason: "WebView error" };
      saveState();
      renderChannels();
    };
  }

  function playChannel(ch, forceWeb) {
    if (!ch || !ch.url) return;
    state.currentChannel = ch;
    recordRecent(ch);
    if (state.onlyRecent) applyFilters();
    else renderChannels();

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
        openWebPlayer(ch);
      }
      return;
    }

    openWebPlayer(ch);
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
    state.statuses[ch.id] = { state: status === "ok" ? "ok" : "fail", reason: reason || "" };
    saveState();
    renderChannels();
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
    $("slotUa").value = "";
    $("slotRef").value = "";
    switchSlotTab("m3u");
    syncClearButtons();
  }

  function renderSlotListModal() {
    const list = $("slotList");
    if (!list) return;
    if (!state.slots.length) {
      list.innerHTML = `<p style="font-size:12px;color:var(--muted)">Belum ada slot tersimpan.</p>`;
      return;
    }
    list.innerHTML = state.slots
      .map((s) => {
        const sub = s.sourceType === "xtream" && s.xtream
          ? `Xtream · ${s.xtream.host}`
          : (s.url || "Playlist teks lokal");
        return `
          <div class="slot-item">
            <div class="slot-item-info">
              <strong>${esc(s.name)}${s.id === state.activeSlotId ? " (Aktif)" : ""}</strong>
              <span>${esc(sub)}</span>
            </div>
            <div class="slot-item-actions">
              <button type="button" class="btn-mini" data-slot-use="${esc(s.id)}">Pakai</button>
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

    $("btnSlotSave").addEventListener("click", async () => {
      const editId = $("slotEditId").value.trim();
      const ua = $("slotUa").value.trim();
      const ref = $("slotRef").value.trim();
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
        slotData = { name, sourceType: "xtream", xtream, url: buildXtreamUrl(xtream), raw: "", ua, ref };
      } else {
        const url = $("slotUrl").value.trim();
        const raw = $("slotRaw").value.trim();
        if (!url && !raw) {
          toast("Isi URL M3U atau tempel teks #EXTM3U.");
          return;
        }
        const name = $("slotName").value.trim() || "Playlist " + (state.slots.length + 1);
        slotData = { name, sourceType: "m3u", xtream: null, url, raw, ua, ref };
      }

      if (editId) {
        const idx = state.slots.findIndex((s) => s.id === editId);
        if (idx >= 0) {
          state.slots[idx] = { id: editId, ...slotData };
          state.activeSlotId = editId;
          removeSlotCache(editId);
        }
      } else {
        const id = "slot_" + Date.now().toString(36);
        state.slots.push({ id, ...slotData });
        state.activeSlotId = id;
      }

      saveState();
      resetSlotForm();
      renderSlotListModal();
      closeModal("modalPlaylists");
      await loadActiveSlot(true);
    });

    $("slotList").addEventListener("click", (e) => {
      const useBtn = e.target.closest("[data-slot-use]");
      const editBtn = e.target.closest("[data-slot-edit]");
      const delBtn = e.target.closest("[data-slot-del]");
      if (useBtn) {
        state.activeSlotId = useBtn.getAttribute("data-slot-use");
        saveState();
        closeModal("modalPlaylists");
        loadActiveSlot(false);
      } else if (editBtn) {
        const id = editBtn.getAttribute("data-slot-edit");
        const s = state.slots.find((x) => x.id === id);
        if (!s) return;
        $("slotEditId").value = s.id;
        $("slotName").value = s.name || "";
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
      } else if (delBtn) {
        const id = delBtn.getAttribute("data-slot-del");
        state.slots = state.slots.filter((x) => x.id !== id);
        removeSlotCache(id);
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

    $("btnFavOnly").addEventListener("click", () => {
      state.onlyFav = !state.onlyFav;
      $("btnFavOnly").classList.toggle("active", state.onlyFav);
      state.renderLimit = RENDER_STEP;
      applyFilters();
    });

    $("btnLoadMore").addEventListener("click", () => {
      state.renderLimit += RENDER_STEP;
      renderChannels();
    });

    $("channelGrid").addEventListener("click", (e) => {
      const favBtn = e.target.closest("[data-fav]");
      if (favBtn) {
        const id = favBtn.getAttribute("data-fav");
        if (state.favorites[id]) delete state.favorites[id];
        else state.favorites[id] = true;
        saveState();
        applyFilters();
        return;
      }
      const playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        const ch = findChannelById(playBtn.getAttribute("data-play"));
        if (ch) playChannel(ch, false);
      }
    });

    $("btnWebPrev").addEventListener("click", () => stepChannel(-1));
    $("btnWebNext").addEventListener("click", () => stepChannel(1));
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
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".modal:not(.hidden)").forEach((m) => m.classList.add("hidden"));
        if (!$("playerContainer").classList.contains("hidden")) closeWebPlayer();
      }
    });
  }

  window.TVNZM = {
    state,
    $,
    esc,
    setBtnLabel,
    setBtnIcon,
    syncClearButtons,
    toast,
    saveState,
    loadState,
    isNative,
    isTv,
    nativeFetch,
    parseM3U,
    loadActiveSlot,
    renderCategories,
    applyFilters,
    renderChannels,
    playChannel,
    stepChannel,
    setStatus,
    openModal,
    closeModal,
    updateModeUI,
    removeSlotCache
  };

  loadState();
  updateModeUI();
  wireEvents();
  syncClearButtons();
  loadActiveSlot(false);
})();
