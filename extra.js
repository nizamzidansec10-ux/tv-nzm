(function () {
  const api = window.TVNZM;
  if (!api) return;
  const {
    $, state, toast, setTicker, saveState, isNative,
    applyTheme, renderFilterOptions, applyFilters, updateCardStatus, showMore,
    loadFromUrl, loadFromText
  } = api;

  const THEMES = ["gold", "blue", "emerald", "rose"];
  const THEME_LABEL = { gold: "Emas", blue: "Biru", emerald: "Hijau", rose: "Merah" };

  // ---------- 1. Kunci Kontrol, Fullscreen & Auto-Hide ----------
  let locked = false;
  let ctrlTimer = null;

  function showControls(temp) {
    if (locked) {
      $("unlockBtn").classList.remove("hidden");
      clearTimeout(ctrlTimer);
      ctrlTimer = setTimeout(() => $("unlockBtn").classList.add("hidden"), 2500);
      return;
    }
    $("playerControls").classList.remove("is-hidden");
    clearTimeout(ctrlTimer);
    if (temp) {
      ctrlTimer = setTimeout(() => {
        if ($("settingsMenu").classList.contains("hidden") && !$("videoEl").paused) {
          $("playerControls").classList.add("is-hidden");
        }
      }, 3800);
    }
  }

  $("playerStage").addEventListener("click", (e) => {
    if (e.target.closest("#playerControls, #settingsMenu, #unlockBtn, #playerError")) return;
    showControls(true);
  });

  $("btnLock").addEventListener("click", () => {
    locked = true;
    $("playerControls").classList.add("is-hidden");
    $("settingsMenu").classList.add("hidden");
    $("unlockBtn").classList.remove("hidden");
    clearTimeout(ctrlTimer);
    ctrlTimer = setTimeout(() => $("unlockBtn").classList.add("hidden"), 2500);
    toast("Kontrol dikunci");
  });

  $("unlockBtn").addEventListener("click", () => {
    locked = false;
    $("unlockBtn").classList.add("hidden");
    showControls(false);
    toast("Kontrol dibuka");
  });

  function toggleFullscreen() {
    const wrap = $("playerWrap");
    const enter = !wrap.classList.contains("is-fs");
    wrap.classList.toggle("is-fs", enter);
    if (enter && wrap.requestFullscreen) {
      wrap.requestFullscreen().catch(() => {});
    } else if (!enter && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    showControls(true);
  }

  $("btnFullscreen").addEventListener("click", toggleFullscreen);

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) $("playerWrap").classList.remove("is-fs");
  });

  // ---------- 2. PiP (Picture-in-Picture) ----------
  $("btnPip").addEventListener("click", async () => {
    const vid = $("videoEl");
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && vid.readyState >= 1) {
        await vid.requestPictureInPicture();
      } else {
        toast("PiP aktif saat video berjalan / perangkat mendukung PiP.");
      }
    } catch (_) {
      toast("PiP belum didukung pada perangkat / WebView ini.");
    }
  });

  // ---------- 3. Tema Warna ----------
  $("btnTheme").addEventListener("click", () => {
    const idx = THEMES.indexOf(state.theme);
    const next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next);
    saveState();
    toast(`Tema: ${THEME_LABEL[next]}`);
  });

  // ---------- 4. Buka File Playlist Lokal (.m3u / .m3u8) ----------
  $("btnOpenFile").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => loadFromText(String(reader.result || ""), f.name, "");
    reader.readAsText(f);
    e.target.value = "";
  });

  // ---------- 5. Modal Xtream Codes (XC) ----------
  function closeXt() { $("modalXtream").classList.add("hidden"); }
  $("btnXtream").addEventListener("click", () => $("modalXtream").classList.remove("hidden"));
  $("btnXtClose").addEventListener("click", closeXt);
  $("btnXtCancel").addEventListener("click", closeXt);
  $("modalXtream").addEventListener("click", (e) => {
    if (e.target === $("modalXtream")) closeXt();
  });
  $("btnXtLoad").addEventListener("click", () => {
    let host = $("xtHost").value.trim().replace(/\/+$/, "");
    const user = $("xtUser").value.trim();
    const pass = $("xtPass").value.trim();
    const fmt = $("xtFormat").value === "ts" ? "ts" : "m3u8";
    if (!host || !user || !pass) {
      toast("Lengkapi Server, Username, dan Password.");
      return;
    }
    if (!/^https?:\/\//i.test(host)) host = "http://" + host;
    const url = `${host}/get.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}&type=m3u_plus&output=${fmt}`;
    closeXt();
    loadFromUrl(url);
  });

  // ---------- 6. Scan Saluran Aktif (Tanpa Batas, Berhenti dengan Tap Ulang) ----------
  let checkSeq = 50000;
  let scanning = false;
  let stopScan = false;
  const pendingChecks = new Map();

  window.__tvNzmCheckDone = function (reqId, res) {
    const entry = pendingChecks.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingChecks.delete(reqId);
    entry.resolve(res || { ok: false });
  };

  function checkOne(ch) {
    return new Promise((resolve) => {
      const id = checkSeq++;
      const timer = setTimeout(() => {
        pendingChecks.delete(id);
        resolve({ ok: false });
      }, 4500);
      pendingChecks.set(id, { resolve, timer });
      try {
        window.NativeTV.checkUrl(id, ch.url, ch.ua || "", ch.ref || "");
      } catch (_) {
        clearTimeout(timer);
        pendingChecks.delete(id);
        resolve({ ok: false });
      }
    });
  }

  $("btnScan").addEventListener("click", async () => {
    if (scanning) {
      stopScan = true;
      return;
    }
    if (!isNative() || typeof window.NativeTV.checkUrl !== "function") {
      toast("Scan saluran aktif hanya bekerja di APK Android / TV Box.");
      return;
    }
    const target = state.filtered.slice();
    if (!target.length) {
      toast("Tidak ada saluran untuk dipindai.");
      return;
    }
    scanning = true;
    stopScan = false;
    $("btnScan").classList.add("active");
    let cursor = 0;
    let done = 0;
    let okCount = 0;
    const workers = Math.min(8, target.length);

    async function worker() {
      while (!stopScan) {
        const i = cursor++;
        if (i >= target.length) break;
        const ch = target[i];
        const res = await checkOne(ch);
        const st = res && res.ok ? "ok" : "fail";
        state.statuses[ch.id] = st;
        updateCardStatus(ch.id, st);
        if (st === "ok") okCount++;
        done++;
        setTicker(`Scan ${done.toLocaleString("id-ID")}/${target.length.toLocaleString("id-ID")} · Bisa diputar: ${okCount.toLocaleString("id-ID")}`);
      }
    }

    await Promise.all(Array.from({ length: workers }, worker));
    scanning = false;
    $("btnScan").classList.remove("active");
    saveState();
    renderFilterOptions();
    if (state.filter === "online") applyFilters();
    setTicker(stopScan
      ? `Scan dihentikan (${done}/${target.length} · Bisa diputar: ${okCount})`
      : `Scan selesai · Bisa diputar: ${okCount.toLocaleString("id-ID")}/${target.length.toLocaleString("id-ID")}`);
    toast(`Scan selesai: ${okCount} aktif`);
  });

  // ---------- 7. Infinite Scroll (Channel Unlimited) ----------
  const sentinel = $("loadSentinel");
  if (sentinel && "IntersectionObserver" in window) {
    let lock = false;
    const obs = new IntersectionObserver((entries) => {
      if (lock || $("loadMoreWrap").classList.contains("hidden")) return;
      if (entries.some((e) => e.isIntersecting)) {
        lock = true;
        showMore();
        setTimeout(() => { lock = false; }, 220);
      }
    }, { rootMargin: "420px 0px" });
    obs.observe(sentinel);
  }

  // ---------- 8. Tutup Popover & Navigasi D-Pad TV Box ----------
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#settingsMenu") && !e.target.closest("#btnPlayerSettings")) {
      $("settingsMenu").classList.add("hidden");
      $("btnPlayerSettings").setAttribute("aria-expanded", "false");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeXt();
      $("settingsMenu").classList.add("hidden");
      if ($("playerWrap").classList.contains("is-fs")) toggleFullscreen();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (!$("modalXtream").classList.contains("hidden")) return;
    const active = document.activeElement;
    if (!active || !active.closest || !active.closest("#channelContainer")) return;
    const items = Array.from(document.querySelectorAll("#channelContainer .ch-main"));
    const cur = active.closest(".ch-card") ? active.closest(".ch-card").querySelector(".ch-main") : active;
    const idx = items.indexOf(cur);
    if (idx < 0) return;
    if (e.key === "ArrowDown") {
      if (idx + 1 < items.length) {
        e.preventDefault();
        items[idx + 1].focus();
      } else if (showMore()) {
        e.preventDefault();
        setTimeout(() => {
          const next = document.querySelectorAll("#channelContainer .ch-main")[idx + 1];
          if (next) next.focus();
        }, 40);
      }
    } else if (e.key === "ArrowUp" && idx - 1 >= 0) {
      e.preventDefault();
      items[idx - 1].focus();
    }
  });
})();
