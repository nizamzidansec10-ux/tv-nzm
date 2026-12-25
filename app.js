(function () {
  const STORE_KEY = "tvnzm_state_v1";
  const CACHE_PREFIX = "tvnzm_cache_";
  const RENDER_STEP = 120;

  const $ = (id) => document.getElementById(id);

  let hlsInstance = null;
  let fetchSeq = 1;
  const pendingHttp = new Map();
  let toastTimer = null;

  const state = {
    slots: [],
    activeSlotId: "",
    channels: [],
    filtered: [],
    favorites: {},
    statuses: {},
    currentChannel: null,
    mode: "native",
    category: "",
    search: "",
    onlyFav: false,
    onlyOnline: false,
    renderLimit: RENDER_STEP,
    tvMode: false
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

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.slots)) state.slots = parsed.slots;
        if (typeof parsed.activeSlotId === "string") state.activeSlotId = parsed.activeSlotId;
        if (parsed.favorites && typeof parsed.favorites === "object") state.favorites = parsed.favorites;
        if (parsed.statuses && typeof parsed.statuses === "object") state.statuses = parsed.statuses;
        if (parsed.mode === "web" || parsed.mode === "native") state.mode = parsed.mode;
      }
    } catch (_) {}

    if (!isNative()) {
      state.mode = "web";
    }
    if (!state.activeSlotId && state.slots.length) {
      state.activeSlotId = state.slots[0].id;
    }
  }

  function saveState() {
    try {
      const data = {
        slots: state.slots,
        activeSlotId: state.activeSlotId,
        favorites: state.favorites,
        statuses: state.statuses,
        mode: state.mode
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (_) {
      toast("Penyimpanan penuh — hapus sebagian slot besar.");
    }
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

  // Native HTTP bridge (bebas CORS di APK) + fallback fetch di browser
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
    const btn = $("btnMode");
    const dev = $("deviceBadge");
    const sw = $("btnSwitchNative");
    if (btn) {
      btn.textContent = state.mode === "native" && isNative() ? "Mode: ExoPlayer" : "Mode: WebView";
    }
    if (dev) {
      if (isTv()) dev.textContent = "TV Box APK";
      else if (isNative()) dev.textContent = "Android APK";
      else dev.textContent = "Browser";
    }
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
    state.filtered = state.channels.filter((c) => {
      if (state.category && c.group !== state.category) return false;
      if (state.onlyFav && !state.favorites[c.id]) return false;
      if (state.onlyOnline) {
        const st = state.statuses[c.id];
        if (!st || st.state !== "ok") return false;
      }
      if (q && !c.name.toLowerCase().includes(q) && !c.group.toLowerCase().includes(q)) return false;
      return true;
    });
    renderChannels();
  }

  function renderChannels() {
    const grid = $("channelGrid");
    const empty = $("emptyState");
    const moreWrap = $("loadMoreWrap");
    if (!grid || !empty || !moreWrap) return;

    if (!state.filtered.length) {
      grid.innerHTML = "";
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
        const logoHtml = c.logo
          ? `<img src="${esc(c.logo)}" alt="" loading="lazy" data-fallback="1"><div class="logo-fallback" style="display:none">${init}</div>`
          : `<div class="logo-fallback">${init}</div>`;
        return `
          <div class="card ${playingCls}" data-ch-id="${esc(c.id)}">
            <button type="button" class="fav-btn ${fav ? "active" : ""}" data-fav="${esc(c.id)}" aria-label="Favorit">${fav ? "★" : "☆"}</button>
            <button type="button" class="card-main" data-play="${esc(c.id)}">
              <div class="logo-box">${logoHtml}</div>
              <div class="card-name">${esc(c.name)}</div>
              <div class="card-meta">
                <span class="card-group">${esc(c.group)}</span>
                <span class="dot ${dotCls}" title="${esc(dotTitle)}"></span>
              </div>
            </button>
          </div>`;
      })
      .join("");

    // Pasang handler fallback logo yang aman tanpa inline JS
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

  async function loadActiveSlot(forceRefresh) {
    renderSlotBar();
    const slot = getActiveSlot();
    if (!slot) {
      state.channels = [];
      renderCategories();
      applyFilters();
      setStatus("Siap. Tambahkan playlist M3U untuk mulai.");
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

    if (slot.raw && !slot.url) {
      const list = parseM3U(slot.raw, slot.ua, slot.ref);
      state.channels = list;
      state.renderLimit = RENDER_STEP;
      saveSlotCache(slot.id, list);
      renderCategories();
      applyFilters();
      setStatus(`${slot.name}: ${list.length} saluran dimuat dari teks.`);
      return;
    }

    if (!slot.url) return;
    setStatus(`Mengambil playlist "${slot.name}"...`);
    const res = await nativeFetch(slot.url, slot.ua, slot.ref);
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
    $("btnWebFs").textContent = enable ? "Keluar Penuh" : "Layar Penuh";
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
    renderChannels();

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
    const list = state.filtered.length ? state.filtered : state.channels;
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
    const ch = state.channels.find((c) => c.url === url);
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
      const ch = state.channels.find((c) => c.url === lastUrl) || state.currentChannel;
      if (ch) playChannel(ch, true);
    }
  };

  // Modal helpers
  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.classList.remove("hidden");
    if (id === "modalPlaylists") renderSlotListModal();
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add("hidden");
  }

  function resetSlotForm() {
    $("slotEditId").value = "";
    $("slotName").value = "";
    $("slotUrl").value = "";
    $("slotUa").value = "";
    $("slotRef").value = "";
    $("slotRaw").value = "";
  }

  function renderSlotListModal() {
    const list = $("slotList");
    if (!list) return;
    if (!state.slots.length) {
      list.innerHTML = `<p style="font-size:12px;color:var(--muted)">Belum ada slot tersimpan.</p>`;
      return;
    }
    list.innerHTML = state.slots
      .map((s) => `
        <div class="slot-item">
          <div class="slot-item-info">
            <strong>${esc(s.name)}${s.id === state.activeSlotId ? " (Aktif)" : ""}</strong>
            <span>${esc(s.url || "Playlist teks lokal")}</span>
          </div>
          <div class="slot-item-actions">
            <button type="button" class="btn-mini" data-slot-use="${esc(s.id)}">Pakai</button>
            <button type="button" class="btn-mini" data-slot-edit="${esc(s.id)}">Edit</button>
            <button type="button" class="btn-mini btn-danger" data-slot-del="${esc(s.id)}">Hapus</button>
          </div>
        </div>`)
      .join("");
  }

  function wireEvents() {
    $("btnMode").addEventListener("click", () => {
      if (!isNative()) {
        toast("ExoPlayer hanya aktif di APK Android/TV Box.");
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

    $("btnSlotSave").addEventListener("click", async () => {
      const editId = $("slotEditId").value.trim();
      const name = $("slotName").value.trim() || "Playlist " + (state.slots.length + 1);
      const url = $("slotUrl").value.trim();
      const ua = $("slotUa").value.trim();
      const ref = $("slotRef").value.trim();
      const raw = $("slotRaw").value.trim();
      if (!url && !raw) {
        toast("Isi URL M3U atau tempel teks #EXTM3U.");
        return;
      }
      if (editId) {
        const idx = state.slots.findIndex((s) => s.id === editId);
        if (idx >= 0) {
          state.slots[idx] = { id: editId, name, url, ua, ref, raw };
          state.activeSlotId = editId;
          removeSlotCache(editId);
        }
      } else {
        const id = "slot_" + Date.now().toString(36);
        state.slots.push({ id, name, url, ua, ref, raw });
        state.activeSlotId = id;
      }
      saveState();
      resetSlotForm();
      renderSlotListModal();
      closeModal("modalPlaylists");
      await loadActiveSlot(true);
    });

    $("slotList").addEventListener("click", (e) => {
      const useId = e.target.getAttribute("data-slot-use");
      const editId = e.target.getAttribute("data-slot-edit");
      const delId = e.target.getAttribute("data-slot-del");
      if (useId) {
        state.activeSlotId = useId;
        saveState();
        closeModal("modalPlaylists");
        loadActiveSlot(false);
      } else if (editId) {
        const s = state.slots.find((x) => x.id === editId);
        if (!s) return;
        $("slotEditId").value = s.id;
        $("slotName").value = s.name || "";
        $("slotUrl").value = s.url || "";
        $("slotUa").value = s.ua || "";
        $("slotRef").value = s.ref || "";
        $("slotRaw").value = s.raw || "";
      } else if (delId) {
        state.slots = state.slots.filter((x) => x.id !== delId);
        removeSlotCache(delId);
        if (state.activeSlotId === delId) {
          state.activeSlotId = state.slots.length ? state.slots[0].id : "";
        }
        saveState();
        renderSlotListModal();
        loadActiveSlot(false);
      }
    });

    $("slotBar").addEventListener("click", (e) => {
      const id = e.target.getAttribute("data-slot");
      if (!id || id === state.activeSlotId) return;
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
        const id = playBtn.getAttribute("data-play");
        const ch = state.channels.find((c) => c.id === id);
        if (ch) playChannel(ch, false);
      }
    });

    $("btnWebPrev").addEventListener("click", () => stepChannel(-1));
    $("btnWebNext").addEventListener("click", () => stepChannel(1));
    $("btnWebClose").addEventListener("click", closeWebPlayer);
    $("btnWebFs").addEventListener("click", () => {
      const fsNow = $("playerContainer").classList.contains("is-fs");
      setWebFullscreen(!fsNow);
    });
    $("btnSwitchNative").addEventListener("click", () => {
      if (state.currentChannel) playChannel(state.currentChannel, false);
    });

    document.addEventListener("click", (e) => {
      const closeId = e.target.getAttribute && e.target.getAttribute("data-close");
      if (closeId) closeModal(closeId);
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
  loadActiveSlot(false);
})();
