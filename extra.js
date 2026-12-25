(function () {
  const api = window.TVNZM;
  if (!api) return;
  const { $, state, setBtnLabel, toast, saveState, applyFilters, renderChannels, setStatus, openModal, isNative, loadActiveSlot } = api;

  // Scanner status saluran otomatis (via NativeTV.checkUrl)
  let checkSeq = 100000;
  let scanning = false;
  let stopRequested = false;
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

  async function startScan() {
    if (scanning) {
      stopRequested = true;
      return;
    }
    if (!isNative() || typeof window.NativeTV.checkUrl !== "function") {
      toast("Scan otomatis aktif di APK Android / TV Box.");
      return;
    }
    const target = state.filtered.slice(0, 150);
    if (!target.length) {
      toast("Tidak ada saluran untuk dipindai.");
      return;
    }

    scanning = true;
    stopRequested = false;
    setBtnLabel("btnScan", "Memindai...");
    $("btnStopScan").classList.remove("hidden");

    let done = 0;
    let okCount = 0;
    let cursor = 0;
    const workers = Math.min(8, target.length);

    async function worker() {
      while (!stopRequested) {
        const idx = cursor++;
        if (idx >= target.length) break;
        const ch = target[idx];
        const res = await checkOneUrl(ch);
        const ok = !!res.ok;
        state.statuses[ch.id] = {
          state: ok ? "ok" : "fail",
          reason: res.status ? "HTTP " + res.status : (res.error || "Gagal")
        };
        if (ok) okCount++;
        done++;
        setStatus(`Scan ${done}/${target.length} · Aktif: ${okCount}`);
        if (done % 4 === 0) renderChannels();
      }
    }

    await Promise.all(Array.from({ length: workers }, worker));
    saveState();
    applyFilters();

    scanning = false;
    setBtnLabel("btnScan", "Scan");
    $("btnStopScan").classList.add("hidden");
    setStatus(stopRequested
      ? `Scan dihentikan (${done}/${target.length} · Aktif: ${okCount}).`
      : `Scan selesai (${done} saluran · Aktif: ${okCount}).`);
    toast(`Scan selesai: ${okCount}/${done} aktif`);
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

  // Backup & Restore JSON (termasuk riwayat terakhir ditonton)
  function buildBackupPayload() {
    return JSON.stringify({
      app: "TV NZM",
      version: 2,
      exportedAt: new Date().toISOString(),
      slots: state.slots,
      activeSlotId: state.activeSlotId,
      favorites: state.favorites,
      recent: state.recent,
      mode: state.mode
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
    saveState();
    api.updateModeUI();
    api.closeModal("modalBackup");
    loadActiveSlot(true);
    toast("Backup JSON berhasil dipulihkan.");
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
        $("btnLoadMore").focus();
      }
    } else if (k === "ArrowUp") {
      if (rIdx - 1 >= 0) {
        e.preventDefault();
        const prevRow = rows[rIdx - 1].items;
        prevRow[Math.min(colIdx, prevRow.length - 1)].focus();
      }
    }
  }

  $("btnRefresh").addEventListener("click", () => loadActiveSlot(true));
  $("btnScan").addEventListener("click", startScan);
  $("btnStopScan").addEventListener("click", () => {
    stopRequested = true;
  });

  $("btnOnlineOnly").addEventListener("click", () => {
    state.onlyOnline = !state.onlyOnline;
    $("btnOnlineOnly").classList.toggle("active", state.onlyOnline);
    state.renderLimit = 120;
    applyFilters();
  });

  $("btnRecentOnly").addEventListener("click", () => {
    state.onlyRecent = !state.onlyRecent;
    $("btnRecentOnly").classList.toggle("active", state.onlyRecent);
    state.renderLimit = 120;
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

  document.addEventListener("keydown", handleGridArrows);
})();
