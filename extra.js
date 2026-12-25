(function () {
  const api = window.TVNZM;
  if (!api) return;
  const {
    $, state, RENDER_STEP, setBtnLabel, syncAutoScanUI, toast, saveState,
    applyFilters, showMoreChannels, updateDotInDom, setStatus, openModal,
    isNative, loadActiveSlot
  } = api;

  // Pengaturan Scan & Auto-scan Hemat Kuota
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
      // Hanya cek saluran di batch tampil yang belum/kedaluwarsa agar hemat kuota
      const visible = state.filtered.slice(0, state.renderLimit);
      target = visible.filter(isStatusStale).slice(0, AUTO_SCAN_LIMIT);
      if (!target.length) return;
    } else {
      // Manual scan: dahulukan saluran belum dicek / kedaluwarsa agar playlist besar tercakup bertahap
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
    if (state.onlyOnline) applyFilters();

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

  // Peluncur YouTube bebas iklan (SmartTube TV Box / NewPipe HP)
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

  // Backup & Restore JSON versi 3 (kompatibel v1 & v2)
  function buildBackupPayload() {
    return JSON.stringify({
      app: "TV NZM",
      version: 3,
      exportedAt: new Date().toISOString(),
      slots: state.slots,
      activeSlotId: state.activeSlotId,
      favorites: state.favorites,
      recent: state.recent,
      mode: state.mode,
      autoScan: !!state.autoScan,
      autoRetry: !!state.autoRetry
    }, null, 2);
  }

  function applyBackupText(raw) {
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
    state.slots = data.slots;
    state.activeSlotId = data.activeSlotId || (data.slots[0] ? data.slots[0].id : "");
    state.favorites = data.favorites && typeof data.favorites === "object" ? data.favorites : {};
    state.recent = Array.isArray(data.recent) ? data.recent.slice(0, 30) : [];
    if (data.mode === "native" || data.mode === "web") state.mode = data.mode;
    if (typeof data.autoScan === "boolean") state.autoScan = data.autoScan;
    if (typeof data.autoRetry === "boolean") state.autoRetry = data.autoRetry;
    saveState();
    api.updateModeUI();
    api.closeModal("modalBackup");
    loadActiveSlot(true);
    toast("Backup JSON berhasil dipulihkan.");
  }

  // Muat bertahap otomatis saat menggulir ke bawah (IntersectionObserver)
  function setupInfiniteLoad() {
    const sentinel = $("loadSentinel");
    if (!sentinel || !("IntersectionObserver" in window)) return;
    let cooldown = false;
    const obs = new IntersectionObserver((entries) => {
      if (cooldown) return;
      const hit = entries.some((en) => en.isIntersecting);
      if (!hit) return;
      if ($("loadMoreWrap").classList.contains("hidden")) return;
      cooldown = true;
      showMoreChannels();
      setTimeout(() => { cooldown = false; }, 260);
    }, { rootMargin: "320px 0px" });
    obs.observe(sentinel);
  }

  // Tombol kembali ke atas untuk playlist panjang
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

  // Navigasi spasial Remote D-Pad di grid saluran TV Box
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

  $("btnRefresh").addEventListener("click", () => {
    clearTimeout(autoScanDebounce);
    if (scanning && currentScanIsAuto) stopRequested = true;
    loadActiveSlot(true);
  });

  $("btnScan").addEventListener("click", () => startScan(false));
  $("btnStopScan").addEventListener("click", () => {
    stopRequested = true;
  });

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

  $("btnYt").addEventListener("click", () => {
    if (isNative() && typeof window.NativeTV.openYouTubeApp === "function") {
      window.NativeTV.openYouTubeApp();
    } else {
      toast("Peluncur SmartTube / NewPipe aktif di APK Android.");
    }
  });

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
      a.download = "tv-nzm-backup.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("File backup JSON dibuat.");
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
      applyBackupText($("backupTextarea").value);
    };
    reader.readAsText(file);
  });

  $("btnImportJson").addEventListener("click", () => {
    const text = $("backupTextarea").value.trim();
    if (!text) {
      toast("Tempel isi backup JSON terlebih dahulu.");
      return;
    }
    applyBackupText(text);
  });

  document.addEventListener("tvnzm-playlist-loaded", scheduleAutoScan);
  document.addEventListener("tvnzm-playback-start", () => {
    clearTimeout(autoScanDebounce);
    if (scanning && currentScanIsAuto) stopRequested = true;
  });
  document.addEventListener("keydown", handleGridArrows);

  setupInfiniteLoad();
  setupScrollTop();
})();
