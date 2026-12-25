(function () {
  const api = window.TVNZM;
  if (!api) return;
  const {
    $, state, RENDER_STEP, MAX_SLOTS, MAX_BOOKMARKS, MAX_RECENT,
    esc, normKey, formatClock, setBtnLabel, syncAutoScanUI, validSort, validAspect,
    toast, saveState, applyFilters, showMoreChannels, updateDotInDom,
    getActiveSlot, loadActiveSlot, renderSlotBar, renderSlotListModal,
    setEpgData, getEpgNowNext, updateWebEpgLine,
    playChannel, closeWebPlayer, closePlayerPopovers, setStatus, openModal,
    isNative, nativeFetch, saveEpgCache, loadEpgCache, removeEpgCache
  } = api;

  // ---------- 1. Scan & Auto-scan Hemat Kuota ----------
  const SCAN_TTL_MS = 30 * 60 * 1000;
  const MANUAL_SCAN_LIMIT = 150;
  const AUTO_SCAN_LIMIT = 60;
  const MANUAL_WORKERS = 8;
  const AUTO_WORKERS = 4;

  let checkSeq = 100000;
  let scanning = false;
  let currentScanIsAuto = false;
  let stopRequested = false;
  let autoScanDebounce = null;
  const pendingChecks = new Map();

  window.__tvNzmCheckDone = function (reqId, res) {
    const entry = pendingChecks.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingChecks.delete(reqId);
    entry.resolve(res || { ok: false, status: 0 });
  };

  function checkOneUrl(ch) {
    return new Promise((resolve) => {
      const id = checkSeq++;
      const timer = setTimeout(() => {
        pendingChecks.delete(id);
        resolve({ ok: false, status: 0, error: "Timeout" });
      }, 4500);
      pendingChecks.set(id, { resolve, timer });
      try {
        window.NativeTV.checkUrl(id, ch.url, ch.ua || "", ch.ref || "");
      } catch (_) {
        clearTimeout(timer);
        pendingChecks.delete(id);
        resolve({ ok: false, status: 0, error: "Bridge error" });
      }
    });
  }

  function isStatusStale(ch) {
    const st = state.statuses[ch.id];
    if (!st || !st.checkedAt) return true;
    return Date.now() - st.checkedAt > SCAN_TTL_MS;
  }

  async function startScan(isAuto) {
    if (!isAuto && scanning) {
      stopRequested = true;
      return;
    }
    if (isAuto) {
      if (!state.autoScan || scanning || !isNative() || typeof window.NativeTV.checkUrl !== "function") return;
      if (!$("playerContainer").classList.contains("hidden")) return;
    } else if (!isNative() || typeof window.NativeTV.checkUrl !== "function") {
      toast("Scan otomatis aktif di APK Android / TV Box.");
      return;
    }

    let target;
    if (isAuto) {
      const visible = state.filtered.slice(0, state.renderLimit);
      target = visible.filter(isStatusStale).slice(0, AUTO_SCAN_LIMIT);
      if (!target.length) return;
    } else {
      const stale = state.filtered.filter(isStatusStale);
      const fresh = state.filtered.filter((c) => !isStatusStale(c));
      target = stale.concat(fresh).slice(0, MANUAL_SCAN_LIMIT);
      if (!target.length) {
        toast("Tidak ada saluran untuk dipindai.");
        return;
      }
    }

    scanning = true;
    currentScanIsAuto = !!isAuto;
    stopRequested = false;
    setBtnLabel("btnScan", isAuto ? "Auto..." : "Memindai...");
    $("btnStopScan").classList.remove("hidden");

    let done = 0;
    let okCount = 0;
    let cursor = 0;
    const workers = Math.min(isAuto ? AUTO_WORKERS : MANUAL_WORKERS, target.length);

    async function worker() {
      while (!stopRequested) {
        const idx = cursor++;
        if (idx >= target.length) break;
        const ch = target[idx];
        const res = await checkOneUrl(ch);
        if (stopRequested && isAuto) break;
        const ok = !!res.ok;
        const statusObj = {
          state: ok ? "ok" : "fail",
          reason: res.status ? "HTTP " + res.status : (res.error || "Gagal"),
          checkedAt: Date.now()
        };
        state.statuses[ch.id] = statusObj;
        updateDotInDom(ch.id, statusObj);
        if (ok) okCount++;
        done++;
        setStatus(`${isAuto ? "Auto-scan" : "Scan"} ${done}/${target.length} · Aktif: ${okCount}`);
      }
    }

    await Promise.all(Array.from({ length: workers }, worker));
    saveState();
    if (state.onlyOnline || state.sortBy === "online") applyFilters();

    const wasStopped = stopRequested;
    scanning = false;
    currentScanIsAuto = false;
    setBtnLabel("btnScan", "Scan");
    $("btnStopScan").classList.add("hidden");
    const label = isAuto ? "Auto-scan" : "Scan";
    setStatus(wasStopped
      ? `${label} dihentikan (${done}/${target.length} · Aktif: ${okCount}).`
      : `${label} selesai (${done} saluran · Aktif: ${okCount}).`);
    if (!isAuto) toast(`Scan selesai: ${okCount}/${done} aktif`);
  }

  function scheduleAutoScan() {
    clearTimeout(autoScanDebounce);
    if (!state.autoScan || !isNative()) return;
    autoScanDebounce = setTimeout(() => startScan(true), 800);
  }

  // ---------- 2. EPG XMLTV Ringan (Streaming indexOf + IndexedDB v2) ----------
  const EPG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  let epgBusy = false;

  function decodeXml(str) {
    return String(str || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => {
        const code = parseInt(n, 10);
        return Number.isFinite(code) ? String.fromCharCode(code) : "";
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
        const code = parseInt(h, 16);
        return Number.isFinite(code) ? String.fromCharCode(code) : "";
      })
      .replace(/&amp;/g, "&")
      .trim();
  }

  function parseXmltvTime(raw) {
    const m = String(raw || "").trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}:?\d{2}|Z)?/);
    if (!m) return 0;
    const utc = Date.UTC(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      parseInt(m[4], 10),
      parseInt(m[5], 10),
      parseInt(m[6] || "0", 10)
    );
    const tz = m[7] || "";
    if (!tz || tz === "Z") return utc;
    const sign = tz[0] === "-" ? -1 : 1;
    const clean = tz.slice(1).replace(":", "");
    const oh = parseInt(clean.slice(0, 2), 10) || 0;
    const om = parseInt(clean.slice(2, 4), 10) || 0;
    return utc - sign * (oh * 60 + om) * 60000;
  }

  function getXmlAttr(tag, name) {
    const re = new RegExp(name + '\\s*=\\s*"([^"]*)"', "i");
    const m = tag.match(re);
    return m ? decodeXml(m[1]) : "";
  }

  function getEffectiveEpgUrl() {
    const slot = getActiveSlot();
    return (slot && slot.epgUrl) ? slot.epgUrl.trim() : (state.globalEpgUrl || "").trim();
  }

  function getEpgCacheKey() {
    const slot = getActiveSlot();
    const url = getEffectiveEpgUrl();
    if (!slot || !url) return "";
    return `${slot.id}|${url}`;
  }

  async function parseXmltvForChannels(xmlText, channels) {
    const text = String(xmlText || "");
    if (text.indexOf("<programme") === -1) {
      return { error: "Isi bukan XMLTV valid (pastikan file .xml terbuka, bukan .gz)." };
    }

    const activeIds = new Set();
    const activeNames = new Set();
    channels.forEach((c) => {
      if (c.tvgId) activeIds.add(String(c.tvgId).toLowerCase());
      if (c.tvgName) activeNames.add(normKey(c.tvgName));
      if (c.name) activeNames.add(normKey(c.name));
    });

    // Pemetaan id channel XMLTV -> alias nama
    const idToAliases = new Map();
    let cPos = 0;
    let cSeen = 0;
    while (true) {
      const s = text.indexOf("<channel ", cPos);
      if (s === -1) break;
      const gt = text.indexOf(">", s);
      const e = text.indexOf("</channel>", gt > -1 ? gt : s);
      if (gt === -1 || e === -1) break;
      const id = getXmlAttr(text.slice(s, gt + 1), "id").toLowerCase();
      if (id) {
        const inner = text.slice(gt + 1, e);
        const aliases = [];
        const dRe = /<display-name(?:\s[^>]*)?>([\s\S]*?)<\/display-name>/gi;
        let dm;
        while ((dm = dRe.exec(inner)) !== null) {
          const nk = normKey(decodeXml(dm[1]));
          if (nk && activeNames.has(nk)) aliases.push(nk);
        }
        if (aliases.length) idToAliases.set(id, aliases);
      }
      cPos = e + 10;
      cSeen++;
      if (cSeen % 400 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    const now = Date.now();
    const winStart = now - 5 * 60 * 1000;
    const winEnd = now + 8 * 3600 * 1000;
    const outMap = {};
    let matchedCount = 0;
    let pPos = 0;
    let pSeen = 0;

    while (true) {
      const s = text.indexOf("<programme ", pPos);
      if (s === -1) break;
      const gt = text.indexOf(">", s);
      const e = text.indexOf("</programme>", gt > -1 ? gt : s);
      if (gt === -1 || e === -1) break;
      pPos = e + 12;
      pSeen++;
      if (pSeen % 400 === 0) await new Promise((r) => setTimeout(r, 0));

      const openTag = text.slice(s, gt + 1);
      const chRaw = getXmlAttr(openTag, "channel");
      if (!chRaw) continue;
      const chLow = chRaw.toLowerCase();
      const chNorm = normKey(chRaw);
      const aliases = idToAliases.get(chLow) || null;
      const hitId = activeIds.has(chLow);
      const hitName = !!(chNorm && activeNames.has(chNorm));
      if (!hitId && !hitName && !aliases) continue;

      const start = parseXmltvTime(getXmlAttr(openTag, "start"));
      const stop = parseXmltvTime(getXmlAttr(openTag, "stop"));
      if (!start || !stop || stop <= winStart || start >= winEnd) continue;

      const inner = text.slice(gt + 1, e);
      const tm = inner.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
      const title = tm ? decodeXml(tm[1]) : "";
      if (!title) continue;
      const item = { start, stop, title };

      if (hitId) {
        (outMap[chLow] = outMap[chLow] || []).push(item);
      }
      if (hitName) {
        (outMap["n:" + chNorm] = outMap["n:" + chNorm] || []).push(item);
      }
      if (aliases) {
        for (let i = 0; i < aliases.length; i++) {
          const ak = "n:" + aliases[i];
          (outMap[ak] = outMap[ak] || []).push(item);
        }
      }
      matchedCount++;
    }

    Object.keys(outMap).forEach((k) => {
      outMap[k].sort((a, b) => a.start - b.start);
    });

    return { map: outMap, keys: Object.keys(outMap).length, programmes: matchedCount };
  }

  function renderEpgGuideList() {
    const box = $("epgGuideList");
    if (!box) return;
    const rows = [];
    for (let i = 0; i < state.filtered.length && rows.length < 40; i++) {
      const ch = state.filtered[i];
      const info = getEpgNowNext(ch);
      if (!info) continue;
      rows.push({ ch, info });
    }
    if (!rows.length) {
      box.innerHTML = `<p class="helper-text">Tidak ada jadwal cocok untuk saluran yang tampil saat ini.</p>`;
      return;
    }
    box.innerHTML = rows
      .map(({ ch, info }) => {
        const nowTxt = info.cur
          ? `${formatClock(info.cur.start)}–${formatClock(info.cur.stop)} · ${info.cur.title}`
          : "Tidak ada tayangan aktif";
        const nextTxt = info.next
          ? `Berikut: ${formatClock(info.next.start)} · ${info.next.title}`
          : "";
        return `
          <button type="button" class="epg-guide-item" data-epg-play="${esc(ch.id)}">
            <div class="epg-guide-top">
              <span class="epg-guide-ch">${esc(ch.name)}</span>
              <span class="badge">${esc(ch.group || "Umum")}</span>
            </div>
            <div class="epg-guide-now">${esc(nowTxt)}</div>
            ${nextTxt ? `<div class="epg-guide-next">${esc(nextTxt)}</div>` : ""}
          </button>`;
      })
      .join("");
  }

  async function loadEpgForActiveSlot(forceFetch) {
    const url = getEffectiveEpgUrl();
    const cacheKey = getEpgCacheKey();
    const statusEl = $("epgStatusText");
    if (!url || !cacheKey || !state.channels.length) {
      setEpgData(null);
      if (statusEl) {
        statusEl.textContent = url
          ? "Tambahkan/muat playlist terlebih dahulu sebelum mencocokkan EPG."
          : "Belum ada URL EPG yang diatur pada slot aktif maupun global.";
      }
      renderEpgGuideList();
      return;
    }

    if (!forceFetch) {
      const cached = await loadEpgCache(cacheKey);
      if (cached && cached.map && cached.updatedAt && Date.now() - cached.updatedAt < EPG_CACHE_TTL_MS) {
        setEpgData(cached.map);
        if (statusEl) {
          statusEl.textContent = `EPG cache (${cached.programmes || 0} jadwal cocok · diperbarui ${formatClock(cached.updatedAt)}).`;
        }
        renderEpgGuideList();
        return;
      }
      // Saat ganti playlist tanpa klik Refresh EPG, jangan sedot kuota otomatis jika cache kosong
      setEpgData(null);
      if (statusEl) {
        statusEl.textContent = "EPG belum diunduh. Tekan 'Simpan & Muat EPG' untuk mengambil jadwal.";
      }
      renderEpgGuideList();
      return;
    }

    if (epgBusy) return;
    epgBusy = true;
    if (statusEl) statusEl.textContent = "Mengunduh XMLTV EPG...";
    const slot = getActiveSlot();
    const res = await nativeFetch(url, slot ? slot.ua : "", slot ? slot.ref : "");
    if (!res.ok || !res.body) {
      epgBusy = false;
      if (statusEl) statusEl.textContent = `Gagal mengunduh EPG (${res.status || res.error || "error"}).`;
      toast("Gagal memuat EPG");
      return;
    }

    if (statusEl) statusEl.textContent = "Mencocokkan jadwal EPG ke saluran...";
    const parsed = await parseXmltvForChannels(res.body, state.channels);
    epgBusy = false;
    if (parsed.error) {
      if (statusEl) statusEl.textContent = parsed.error;
      toast(parsed.error);
      return;
    }
    const payload = { map: parsed.map, updatedAt: Date.now(), programmes: parsed.programmes, keys: parsed.keys };
    await saveEpgCache(cacheKey, payload);
    setEpgData(parsed.map);
    if (statusEl) statusEl.textContent = `EPG aktif: ${parsed.programmes} jadwal cocok pada ${parsed.keys} kunci saluran.`;
    toast(`EPG dimuat (${parsed.programmes} jadwal)`);
    renderEpgGuideList();
  }

  // ---------- 3. Sleep Timer (Pengatur Tidur) ----------
  const SLEEP_MINUTES = [0, 15, 30, 45, 60, 90];
  let sleepEndAt = 0;
  let sleepTick = null;

  function formatRemain(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function renderSleepOptions() {
    const makeBtns = (activeMin) =>
      SLEEP_MINUTES.map((m) => {
        const label = m === 0 ? "Mati" : `${m} menit`;
        const isAct = (m === 0 && !sleepEndAt) || (m > 0 && activeMin === m);
        return `<button type="button" class="btn popover-item ${isAct ? "active" : ""}" data-sleep-min="${m}"><span>${label}</span></button>`;
      }).join("");
    const html = makeBtns(-1);
    const pop = $("sleepList");
    const mod = $("sleepModalList");
    if (pop) pop.innerHTML = html;
    if (mod) mod.innerHTML = html;
  }

  function updateSleepUI() {
    const badge = $("sleepBadge");
    const topBtn = $("btnSleepTop");
    const webBtn = $("btnWebSleep");
    const modalSt = $("sleepModalStatus");
    if (!sleepEndAt) {
      if (badge) badge.classList.add("hidden");
      if (topBtn) {
        topBtn.classList.remove("active");
        setBtnLabel("btnSleepTop", "Tidur");
      }
      if (webBtn) {
        webBtn.classList.remove("active");
        setBtnLabel("btnWebSleep", "Tidur");
      }
      if (modalSt) modalSt.textContent = "Timer nonaktif. Menghentikan pemutar WebView secara otomatis saat waktu habis.";
      return;
    }
    const str = formatRemain(sleepEndAt - Date.now());
    if (badge) {
      badge.textContent = str;
      badge.classList.remove("hidden");
    }
    if (topBtn) {
      topBtn.classList.add("active");
      setBtnLabel("btnSleepTop", str);
    }
    if (webBtn) {
      webBtn.classList.add("active");
      setBtnLabel("btnWebSleep", str);
    }
    if (modalSt) modalSt.textContent = `Aktif — pemutar WebView berhenti otomatis dalam ${str}.`;
  }

  function setSleepTimer(minutes) {
    clearInterval(sleepTick);
    sleepTick = null;
    if (!minutes || minutes <= 0) {
      sleepEndAt = 0;
      updateSleepUI();
      renderSleepOptions();
      toast("Sleep timer dimatikan.");
      return;
    }
    sleepEndAt = Date.now() + minutes * 60000;
    updateSleepUI();
    renderSleepOptions();
    toast(`Sleep timer aktif: ${minutes} menit.`);
    sleepTick = setInterval(() => {
      const remain = sleepEndAt - Date.now();
      if (remain <= 0) {
        clearInterval(sleepTick);
        sleepTick = null;
        sleepEndAt = 0;
        updateSleepUI();
        renderSleepOptions();
        closeWebPlayer();
        setStatus("Sleep timer selesai — pemutaran dihentikan.");
        toast("Sleep timer selesai — pemutaran dihentikan.");
        return;
      }
      updateSleepUI();
    }, 1000);
  }

  // ---------- 4. Bookmark Akses Cepat (hingga 30 item) ----------
  function isCurrentChannelBookmarked() {
    const cur = state.currentChannel;
    if (!cur || !cur.url) return false;
    return state.bookmarks.some((b) => b.type === "channel" && b.channel && b.channel.url === cur.url);
  }

  function syncPlayerBookmarkBtn() {
    const btn = $("btnWebBookmark");
    if (!btn) return;
    const pinned = isCurrentChannelBookmarked();
    btn.classList.toggle("active", pinned);
    const use = btn.querySelector("use");
    if (use) use.setAttribute("href", pinned ? "#ico-bookmark-fill" : "#ico-bookmark");
  }

  function renderBookmarkBar() {
    const bar = $("bookmarkBar");
    if (!bar) return;
    if (!state.bookmarks.length) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    bar.classList.remove("hidden");
    bar.innerHTML = state.bookmarks
      .map((b) => `<button type="button" class="bm-pill" data-bm-run="${esc(b.id)}"><svg class="ico ico-xs"><use href="#ico-bookmark-fill"></use></svg><span>${esc(b.label)}</span></button>`)
      .join("");
  }

  function renderBookmarkModal() {
    const list = $("bookmarkList");
    const badge = $("bookmarkCountBadge");
    if (badge) badge.textContent = `${state.bookmarks.length}/${MAX_BOOKMARKS}`;
    if (!list) return;
    if (!state.bookmarks.length) {
      list.innerHTML = `<p class="helper-text">Belum ada bookmark. Pin saluran aktif atau kombinasi Slot &amp; Kategori untuk akses satu klik.</p>`;
      return;
    }
    list.innerHTML = state.bookmarks
      .map((b) => {
        const sub = b.type === "channel"
          ? `Saluran · ${b.channel ? (b.channel.group || "Umum") : ""}`
          : `Filter · ${b.category || "Semua Kategori"}`;
        return `
          <div class="slot-item">
            <div class="slot-item-info">
              <strong>${esc(b.label)}</strong>
              <span>${esc(sub)}</span>
            </div>
            <div class="slot-item-actions">
              <button type="button" class="btn-mini btn-gold" data-bm-run="${esc(b.id)}">Buka</button>
              <button type="button" class="btn-mini btn-danger" data-bm-del="${esc(b.id)}" aria-label="Hapus bookmark">
                <svg class="ico ico-xs"><use href="#ico-trash"></use></svg>
              </button>
            </div>
          </div>`;
      })
      .join("");
  }

  function toggleBookmarkChannel(ch) {
    if (!ch || !ch.url) {
      toast("Putar satu saluran terlebih dahulu untuk di-pin.");
      return;
    }
    const existingIdx = state.bookmarks.findIndex((b) => b.type === "channel" && b.channel && b.channel.url === ch.url);
    if (existingIdx >= 0) {
      state.bookmarks.splice(existingIdx, 1);
      saveState();
      syncPlayerBookmarkBtn();
      renderBookmarkBar();
      renderBookmarkModal();
      toast("Bookmark saluran dihapus.");
      return;
    }
    if (state.bookmarks.length >= MAX_BOOKMARKS) {
      toast(`Maksimal ${MAX_BOOKMARKS} bookmark.`);
      return;
    }
    state.bookmarks.unshift({
      id: "bm_" + Date.now().toString(36),
      type: "channel",
      label: ch.name || "Saluran",
      slotId: state.activeSlotId || "",
      category: ch.group || "",
      channel: {
        id: ch.id,
        name: ch.name,
        group: ch.group || "Umum",
        logo: ch.logo || "",
        tvgId: ch.tvgId || "",
        tvgName: ch.tvgName || "",
        url: ch.url,
        ua: ch.ua || "",
        ref: ch.ref || "",
        licenseType: ch.licenseType || "",
        licenseKey: ch.licenseKey || ""
      }
    });
    saveState();
    syncPlayerBookmarkBtn();
    renderBookmarkBar();
    renderBookmarkModal();
    toast(`Saluran "${ch.name}" ditambahkan ke Pin.`);
  }

  function pinCurrentFilter() {
    const slot = getActiveSlot();
    if (!slot) {
      toast("Pilih slot playlist terlebih dahulu.");
      return;
    }
    if (state.bookmarks.length >= MAX_BOOKMARKS) {
      toast(`Maksimal ${MAX_BOOKMARKS} bookmark.`);
      return;
    }
    const label = state.category ? `${slot.name} · ${state.category}` : slot.name;
    if (state.bookmarks.some((b) => b.type === "filter" && b.slotId === slot.id && b.category === state.category)) {
      toast("Kombinasi Slot & Kategori sudah di-pin.");
      return;
    }
    state.bookmarks.unshift({
      id: "bm_" + Date.now().toString(36),
      type: "filter",
      label,
      slotId: slot.id,
      category: state.category || "",
      channel: null
    });
    saveState();
    renderBookmarkBar();
    renderBookmarkModal();
    toast(`Filter "${label}" ditambahkan ke Pin.`);
  }

  async function runBookmark(bmId) {
    const b = state.bookmarks.find((x) => x.id === bmId);
    if (!b) return;
    api.closeModal("modalBookmarks");
    if (b.type === "channel" && b.channel && b.channel.url) {
      playChannel(b.channel, false);
      return;
    }
    if (b.type === "filter" && b.slotId) {
      const exists = state.slots.some((s) => s.id === b.slotId);
      if (!exists) {
        toast("Slot playlist untuk bookmark ini sudah dihapus.");
        return;
      }
      state.activeSlotId = b.slotId;
      state.category = b.category || "";
      saveState();
      await loadActiveSlot(false, true);
      toast(`Membuka: ${b.label}`);
    }
  }

  // ---------- 5. Peluncur YouTube Bebas Iklan ----------
  window.__tvNzmYtResult = function (res) {
    if (res === "missing_tv" || res === "missing_phone") {
      $("ytMessage").textContent = res === "missing_tv"
        ? "Aplikasi SmartTube belum terpasang di TV Box ini. Pasang SmartTube terlebih dahulu agar tombol YT dapat membukanya langsung."
        : "Aplikasi NewPipe belum terpasang di HP ini. Pasang NewPipe terlebih dahulu agar tombol YT dapat membukanya langsung.";
      openModal("modalYt");
    } else if (res === "smarttube") {
      toast("Membuka SmartTube...");
    } else if (res === "newpipe") {
      toast("Membuka NewPipe...");
    }
  };

  // ---------- 6. Backup & Restore JSON v4 (Replace / Merge) ----------
  function buildBackupPayload() {
    return JSON.stringify({
      app: "TV NZM",
      version: 4,
      exportedAt: new Date().toISOString(),
      slots: state.slots.slice(0, MAX_SLOTS),
      activeSlotId: state.activeSlotId,
      favorites: state.favorites,
      bookmarks: state.bookmarks.slice(0, MAX_BOOKMARKS),
      recent: state.recent.slice(0, MAX_RECENT),
      globalEpgUrl: state.globalEpgUrl || "",
      sortBy: state.sortBy,
      aspectRatio: state.aspectRatio,
      mode: state.mode,
      autoScan: !!state.autoScan,
      autoRetry: !!state.autoRetry
    }, null, 2);
  }

  function applyBackupText(raw, mergeMode) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch (_) {
      toast("Format JSON tidak valid.");
      return;
    }
    if (!data || !Array.isArray(data.slots)) {
      toast("JSON tidak memuat daftar slot playlist.");
      return;
    }

    if (mergeMode) {
      data.slots.forEach((s) => {
        if (!s || !s.id) return;
        const dup = state.slots.some((ex) => ex.id === s.id || (ex.url && ex.url === s.url && ex.name === s.name));
        if (!dup && state.slots.length < MAX_SLOTS) state.slots.push(s);
      });
      if (data.favorites && typeof data.favorites === "object") {
        Object.assign(state.favorites, data.favorites);
      }
      if (Array.isArray(data.bookmarks)) {
        data.bookmarks.forEach((b) => {
          if (!b || state.bookmarks.length >= MAX_BOOKMARKS) return;
          const dup = state.bookmarks.some((ex) => ex.id === b.id || ex.label === b.label);
          if (!dup) state.bookmarks.push(b);
        });
      }
      if (Array.isArray(data.recent)) {
        const map = new Map();
        state.recent.concat(data.recent).forEach((r) => {
          if (r && r.url && (!map.has(r.url) || (r.at || 0) > (map.get(r.url).at || 0))) {
            map.set(r.url, r);
          }
        });
        state.recent = Array.from(map.values()).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, MAX_RECENT);
      }
      if (!state.globalEpgUrl && typeof data.globalEpgUrl === "string") {
        state.globalEpgUrl = data.globalEpgUrl;
      }
      if (!state.activeSlotId && state.slots.length) state.activeSlotId = state.slots[0].id;
    } else {
      state.slots = data.slots.slice(0, MAX_SLOTS);
      state.activeSlotId = data.activeSlotId || (state.slots[0] ? state.slots[0].id : "");
      if (!state.slots.some((s) => s.id === state.activeSlotId)) {
        state.activeSlotId = state.slots[0] ? state.slots[0].id : "";
      }
      state.favorites = data.favorites && typeof data.favorites === "object" ? data.favorites : {};
      state.bookmarks = Array.isArray(data.bookmarks) ? data.bookmarks.slice(0, MAX_BOOKMARKS) : [];
      state.recent = Array.isArray(data.recent) ? data.recent.slice(0, MAX_RECENT) : [];
      state.globalEpgUrl = typeof data.globalEpgUrl === "string" ? data.globalEpgUrl : "";
      if (typeof data.sortBy === "string") state.sortBy = validSort(data.sortBy);
      if (typeof data.aspectRatio === "string") state.aspectRatio = validAspect(data.aspectRatio);
      if (data.mode === "native" || data.mode === "web") state.mode = data.mode;
      if (typeof data.autoScan === "boolean") state.autoScan = data.autoScan;
      if (typeof data.autoRetry === "boolean") state.autoRetry = data.autoRetry;
    }

    saveState();
    api.updateModeUI();
    renderSlotBar();
    renderSlotListModal();
    renderBookmarkBar();
    syncPlayerBookmarkBtn();
    api.closeModal("modalBackup");
    loadActiveSlot(true);
    toast(mergeMode ? "Backup JSON berhasil digabungkan." : "Backup JSON berhasil dipulihkan.");
  }

  // ---------- 7. Muat Bertahap & Scroll-to-Top ----------
  function setupInfiniteLoad() {
    const sentinel = $("loadSentinel");
    if (!sentinel || !("IntersectionObserver" in window)) return;
    let cooldown = false;
    const obs = new IntersectionObserver((entries) => {
      if (cooldown) return;
      const hit = entries.some((en) => en.isIntersecting);
      if (!hit || $("loadMoreWrap").classList.contains("hidden")) return;
      cooldown = true;
      showMoreChannels();
      setTimeout(() => { cooldown = false; }, 260);
    }, { rootMargin: "320px 0px" });
    obs.observe(sentinel);
  }

  function setupScrollTop() {
    const btn = $("btnScrollTop");
    if (!btn) return;
    window.addEventListener("scroll", () => {
      btn.classList.toggle("hidden", window.scrollY < 560);
    }, { passive: true });
    btn.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  // ---------- 8. Navigasi Spasial D-Pad TV Box ----------
  function handleGridArrows(e) {
    const k = e.key;
    if (k !== "ArrowRight" && k !== "ArrowLeft" && k !== "ArrowDown" && k !== "ArrowUp") return;
    if (document.querySelector(".modal:not(.hidden)")) return;
    if (!$("playerContainer").classList.contains("hidden")) return;

    const active = document.activeElement;
    if (!active || !active.closest || !active.closest("#channelGrid")) return;

    const btns = Array.from(document.querySelectorAll("#channelGrid .card-main"));
    if (!btns.length) return;
    const card = active.closest(".card");
    const curBtn = card ? card.querySelector(".card-main") : active;
    const idx = btns.indexOf(curBtn);
    if (idx < 0) return;

    if (k === "ArrowRight") {
      if (idx + 1 < btns.length) {
        e.preventDefault();
        btns[idx + 1].focus();
      }
      return;
    }
    if (k === "ArrowLeft") {
      if (idx - 1 >= 0) {
        e.preventDefault();
        btns[idx - 1].focus();
      }
      return;
    }

    const rows = [];
    btns.forEach((b) => {
      const top = Math.round(b.getBoundingClientRect().top);
      let row = rows.find((r) => Math.abs(r.top - top) < 16);
      if (!row) {
        row = { top, items: [] };
        rows.push(row);
      }
      row.items.push(b);
    });
    const rIdx = rows.findIndex((r) => r.items.includes(curBtn));
    if (rIdx < 0) return;
    const colIdx = rows[rIdx].items.indexOf(curBtn);

    if (k === "ArrowDown") {
      if (rIdx + 1 < rows.length) {
        e.preventDefault();
        const nextRow = rows[rIdx + 1].items;
        nextRow[Math.min(colIdx, nextRow.length - 1)].focus();
      } else if (!$("loadMoreWrap").classList.contains("hidden")) {
        e.preventDefault();
        if (showMoreChannels()) {
          setTimeout(() => {
            const updated = Array.from(document.querySelectorAll("#channelGrid .card-main"));
            if (updated[idx + 1]) updated[idx + 1].focus();
          }, 50);
        } else {
          $("btnLoadMore").focus();
        }
      }
    } else if (k === "ArrowUp") {
      if (rIdx - 1 >= 0) {
        e.preventDefault();
        const prevRow = rows[rIdx - 1].items;
        prevRow[Math.min(colIdx, prevRow.length - 1)].focus();
      }
    }
  }

  // ---------- Event Wiring ----------
  $("btnRefresh").addEventListener("click", () => {
    clearTimeout(autoScanDebounce);
    if (scanning && currentScanIsAuto) stopRequested = true;
    loadActiveSlot(true, true);
  });

  $("btnScan").addEventListener("click", () => startScan(false));
  $("btnStopScan").addEventListener("click", () => { stopRequested = true; });

  $("btnAutoScan").addEventListener("click", () => {
    state.autoScan = !state.autoScan;
    saveState();
    syncAutoScanUI();
    if (state.autoScan) {
      if (!isNative()) {
        toast("Auto-Scan aktif — bekerja di APK Android / TV Box.");
      } else {
        toast("Auto-Scan aktif (hemat kuota, maks. 60 saluran belum dicek)");
        scheduleAutoScan();
      }
    } else {
      clearTimeout(autoScanDebounce);
      if (scanning && currentScanIsAuto) stopRequested = true;
      toast("Auto-Scan dimatikan — kuota lebih hemat");
    }
  });

  $("btnOnlineOnly").addEventListener("click", () => {
    state.onlyOnline = !state.onlyOnline;
    $("btnOnlineOnly").classList.toggle("active", state.onlyOnline);
    state.renderLimit = RENDER_STEP;
    applyFilters();
  });

  $("btnRecentOnly").addEventListener("click", () => {
    state.onlyRecent = !state.onlyRecent;
    $("btnRecentOnly").classList.toggle("active", state.onlyRecent);
    state.renderLimit = RENDER_STEP;
    applyFilters();
    setStatus(state.onlyRecent
      ? `Riwayat terakhir ditonton: ${state.recent.length} saluran.`
      : `Menampilkan ${state.filtered.length} saluran.`);
  });

  $("btnClearRecent").addEventListener("click", () => {
    state.recent = [];
    saveState();
    applyFilters();
    setStatus("Riwayat tontonan dibersihkan.");
    toast("Riwayat tontonan dihapus.");
  });

  $("btnYt").addEventListener("click", () => {
    if (isNative() && typeof window.NativeTV.openYouTubeApp === "function") {
      window.NativeTV.openYouTubeApp();
    } else {
      toast("Peluncur SmartTube / NewPipe aktif di APK Android.");
    }
  });

  // EPG Modal
  $("btnEpg").addEventListener("click", () => {
    $("globalEpgUrl").value = state.globalEpgUrl || "";
    api.syncClearButtons();
    renderEpgGuideList();
    openModal("modalEpg");
  });
  $("btnEpgSaveLoad").addEventListener("click", () => {
    state.globalEpgUrl = $("globalEpgUrl").value.trim();
    saveState();
    loadEpgForActiveSlot(true);
  });
  $("btnEpgRefresh").addEventListener("click", () => loadEpgForActiveSlot(true));
  $("btnEpgClear").addEventListener("click", async () => {
    const key = getEpgCacheKey();
    if (key) await removeEpgCache(key);
    setEpgData(null);
    $("epgStatusText").textContent = "Cache EPG slot ini telah dihapus.";
    renderEpgGuideList();
    toast("Cache EPG dihapus.");
  });
  $("epgGuideList").addEventListener("click", (e) => {
    const item = e.target.closest("[data-epg-play]");
    if (!item) return;
    const ch = state.channels.find((c) => c.id === item.getAttribute("data-epg-play"));
    if (ch) {
      api.closeModal("modalEpg");
      playChannel(ch, false);
    }
  });

  // Sleep Timer Modal & Popover
  $("btnSleepTop").addEventListener("click", () => {
    renderSleepOptions();
    updateSleepUI();
    openModal("modalSleep");
  });
  $("btnWebSleep").addEventListener("click", () => {
    const menu = $("sleepMenu");
    const open = menu.classList.contains("hidden");
    closePlayerPopovers();
    if (open) {
      renderSleepOptions();
      menu.classList.remove("hidden");
      $("btnWebSleep").setAttribute("aria-expanded", "true");
    }
  });
  document.addEventListener("click", (e) => {
    const sBtn = e.target.closest && e.target.closest("[data-sleep-min]");
    if (sBtn) {
      setSleepTimer(parseInt(sBtn.getAttribute("data-sleep-min"), 10));
      closePlayerPopovers();
      api.closeModal("modalSleep");
    }
  });

  // Bookmarks Modal & Bar
  $("btnBookmarks").addEventListener("click", () => {
    renderBookmarkModal();
    openModal("modalBookmarks");
  });
  $("btnWebBookmark").addEventListener("click", () => toggleBookmarkChannel(state.currentChannel));
  $("btnPinCurrentChannel").addEventListener("click", () => {
    const ch = state.currentChannel || state.recent[0] || null;
    toggleBookmarkChannel(ch);
  });
  $("btnPinCurrentFilter").addEventListener("click", pinCurrentFilter);
  $("btnClearBookmarks").addEventListener("click", () => {
    state.bookmarks = [];
    saveState();
    syncPlayerBookmarkBtn();
    renderBookmarkBar();
    renderBookmarkModal();
    toast("Semua bookmark dihapus.");
  });
  $("bookmarkBar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-bm-run]");
    if (btn) runBookmark(btn.getAttribute("data-bm-run"));
  });
  $("bookmarkList").addEventListener("click", (e) => {
    const runBtn = e.target.closest("[data-bm-run]");
    const delBtn = e.target.closest("[data-bm-del]");
    if (runBtn) runBookmark(runBtn.getAttribute("data-bm-run"));
    else if (delBtn) {
      const id = delBtn.getAttribute("data-bm-del");
      state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
      saveState();
      syncPlayerBookmarkBtn();
      renderBookmarkBar();
      renderBookmarkModal();
    }
  });

  // Backup / Restore JSON v4
  $("btnBackup").addEventListener("click", () => {
    $("backupTextarea").value = buildBackupPayload();
    openModal("modalBackup");
  });
  $("btnExportJson").addEventListener("click", () => {
    const json = buildBackupPayload();
    $("backupTextarea").value = json;
    try {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tv-nzm-backup-v4.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("File backup JSON v4 dibuat.");
    } catch (_) {
      toast("JSON siap disalin dari kotak teks.");
    }
  });
  $("btnCopyJson").addEventListener("click", () => {
    const ta = $("backupTextarea");
    if (!ta.value) ta.value = buildBackupPayload();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(ta.value)
        .then(() => toast("JSON berhasil disalin."))
        .catch(() => {
          ta.select();
          document.execCommand("copy");
          toast("JSON berhasil disalin.");
        });
    } else {
      ta.select();
      document.execCommand("copy");
      toast("JSON berhasil disalin.");
    }
  });
  $("importFile").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $("backupTextarea").value = String(reader.result || "");
      applyBackupText($("backupTextarea").value, $("restoreMergeCheck").checked);
    };
    reader.readAsText(file);
  });
  $("btnImportJson").addEventListener("click", () => {
    const text = $("backupTextarea").value.trim();
    if (!text) {
      toast("Tempel isi backup JSON terlebih dahulu.");
      return;
    }
    applyBackupText(text, $("restoreMergeCheck").checked);
  });

  // Event Lifecycle Hooks
  document.addEventListener("tvnzm-playlist-loaded", () => {
    scheduleAutoScan();
    loadEpgForActiveSlot(false);
  });
  document.addEventListener("tvnzm-playback-start", () => {
    clearTimeout(autoScanDebounce);
    if (scanning && currentScanIsAuto) stopRequested = true;
  });
  document.addEventListener("tvnzm-channel-change", () => {
    syncPlayerBookmarkBtn();
    updateWebEpgLine();
  });
  document.addEventListener("keydown", handleGridArrows);

  // Perbarui progres EPG setiap 60 detik
  setInterval(() => {
    updateWebEpgLine();
  }, 60000);

  renderBookmarkBar();
  renderSleepOptions();
  updateSleepUI();
  setupInfiniteLoad();
  setupScrollTop();
})();
