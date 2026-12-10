/* Tambahan tampilan ala BONE TV + background gambar + pemuat file .m3u lokal + auto-landscape fullscreen. */
(function () {
  const BG_KEY = "tvnzma_bg_image";
  const v = $("videoPlayer"), ov = $("overlay"), box = $("playerContainer");
  let hideT = null, lastActive = "", isFsActive = false;

  /* Sinkronkan variabel CSS tema antara app.js dan style.css */
  const origApplyTheme = applyTheme;
  applyTheme = function (themeObj) {
    origApplyTheme.apply(this, arguments);
    const root = document.documentElement;
    const bg = root.style.getPropertyValue("--bg-color");
    const card = root.style.getPropertyValue("--card-color");
    const acc = root.style.getPropertyValue("--accent-color");
    if (bg) root.style.setProperty("--bg-main", bg);
    if (card) root.style.setProperty("--bg-card", card);
    if (acc) root.style.setProperty("--accent", acc);
    const fsMarquee = $("fsMarqueeText");
    const mainMarquee = $("marqueeText");
    if (fsMarquee && mainMarquee) fsMarquee.textContent = mainMarquee.textContent;
  };
  applyTheme(getSavedTheme());

  /* Susun ulang overlay layar penuh agar persis seperti gambar referensi ke-3 */
  const ovTop = ov.querySelector(".ov-top");
  if (ovTop && !$("fsCloseBtn")) {
    const leftWrap = document.createElement("div");
    leftWrap.className = "ov-top-left";
    while (ovTop.firstChild) leftWrap.appendChild(ovTop.firstChild);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "fsCloseBtn";
    closeBtn.className = "fs-close-btn";
    closeBtn.title = "Keluar layar penuh";
    closeBtn.textContent = "✕";
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      exitCustomFullscreen();
    };

    ovTop.append(leftWrap, closeBtn);
  }

  const ovBottom = ov.querySelector(".ov-bottom");
  const stripEl = $("stripList");
  if (ovBottom && stripEl && !$("fsExtraPanel")) {
    const extraPanel = document.createElement("div");
    extraPanel.id = "fsExtraPanel";
    extraPanel.className = "fs-extra-panel";

    // 1. Dropdown Grup (SEMUA ▼) di dalam layar penuh
    const groupRow = document.createElement("div");
    groupRow.className = "fs-group-row";
    const fsGroupSelect = document.createElement("select");
    fsGroupSelect.id = "fsGroupSelect";
    fsGroupSelect.className = "fs-group-select";
    fsGroupSelect.setAttribute("aria-label", "Pilih kategori saluran");
    fsGroupSelect.addEventListener("change", (e) => {
      state.selectedGroup = e.target.value;
      const mainSel = $("groupFilter");
      if (mainSel) mainSel.value = state.selectedGroup;
      renderChannelList();
      showOv();
    });
    groupRow.appendChild(fsGroupSelect);

    // 2. Teks Berjalan di dalam layar penuh
    const tickerWrap = document.createElement("div");
    tickerWrap.className = "fs-ticker-bar";
    const fsMarquee = document.createElement("marquee");
    fsMarquee.id = "fsMarqueeText";
    fsMarquee.setAttribute("scrollamount", "5");
    fsMarquee.textContent = $("marqueeText") ? $("marqueeText").textContent : "Selamat menonton di TV NZMA";
    tickerWrap.appendChild(fsMarquee);

    // 3. Pindahkan deretan kartu logo channel ke bawah teks berjalan
    extraPanel.append(groupRow, tickerWrap, stripEl);
    ovBottom.prepend(extraPanel);
  }

  function syncFsGroupOptions() {
    const mainSel = $("groupFilter");
    const fsSel = $("fsGroupSelect");
    if (!mainSel || !fsSel) return;
    fsSel.innerHTML = mainSel.innerHTML;
    fsSel.value = state.selectedGroup;
  }

  /* Kontrol tampil saat disentuh, hilang otomatis setelah 4 detik */
  function showOv() {
    ov.classList.add("show");
    clearTimeout(hideT);
    hideT = setTimeout(() => {
      if (!v.paused) ov.classList.remove("show");
    }, 4500);
  }

  box.addEventListener("click", (e) => {
    if (e.target.closest(".cbtn,.fs-ch-card,.fs-group-select,.fs-close-btn")) {
      return showOv();
    }
    ov.classList.contains("show") ? ov.classList.remove("show") : showOv();
  });
  document.addEventListener("keydown", showOv);

  $("playBtn").onclick = () => (v.paused ? v.play() : v.pause());
  v.addEventListener("play", () => { $("playBtn").textContent = "⏸"; showOv(); });
  v.addEventListener("pause", () => { $("playBtn").textContent = "▶"; ov.classList.add("show"); });
  $("prevBtn").onclick = () => switchChannelByOffset(-1);
  $("nextBtn").onclick = () => switchChannelByOffset(1);
  $("muteBtn").onclick = () => { v.muted = !v.muted; $("muteBtn").textContent = v.muted ? "🔇" : "🔊"; };
  $("lockBtn").onclick = () => { $("lockBtn").textContent = ov.classList.toggle("locked") ? "🔒" : "🔓"; };
  $("settingsBtn").onclick = () => {
    if (isFsActive) exitCustomFullscreen();
    $("layoutModal").classList.remove("hidden");
  };

  /* Tombol header: cari dan PiP */
  $("searchToggle").onclick = () => {
    const s = $("searchInput");
    s.classList.toggle("open");
    if (s.classList.contains("open")) s.focus();
  };
  $("pipBtn").onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch (_) {
      showStatus("PiP tidak didukung di perangkat ini");
    }
  };

  /* Layar Penuh + Otomatis Landscape (Native + Fallback Rotasi CSS) */
  function checkLandscapeRotation() {
    if (!isFsActive) {
      document.body.classList.remove("force-landscape-rotate");
      return;
    }
    if (window.innerHeight > window.innerWidth) {
      document.body.classList.add("force-landscape-rotate");
    } else {
      document.body.classList.remove("force-landscape-rotate");
    }
  }

  async function enterCustomFullscreen() {
    isFsActive = true;
    document.body.classList.add("is-fullscreen");
    box.classList.add("is-fs");
    syncFsGroupOptions();
    renderStrip();
    showOv();

    try {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        if (box.requestFullscreen) await box.requestFullscreen().catch(() => {});
        else if (box.webkitRequestFullscreen) await box.webkitRequestFullscreen();
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
      }
    } catch (_) {}

    checkLandscapeRotation();
    setTimeout(checkLandscapeRotation, 250);
  }

  async function exitCustomFullscreen() {
    isFsActive = false;
    document.body.classList.remove("is-fullscreen", "force-landscape-rotate");
    box.classList.remove("is-fs");

    try {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
      if (screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
      }
    } catch (_) {}
  }

  toggleFullscreenLandscape = function () {
    if (isFsActive) exitCustomFullscreen();
    else enterCustomFullscreen();
  };

  const fsBtn = $("fullscreenBtn");
  if (fsBtn) {
    fsBtn.onclick = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleFullscreenLandscape();
    };
  }

  window.addEventListener("resize", checkLandscapeRotation);
  ["fullscreenchange", "webkitfullscreenchange"].forEach((n) =>
    document.addEventListener(n, () => {
      const nativeFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
      if (nativeFs && !isFsActive) {
        isFsActive = true;
        document.body.classList.add("is-fullscreen");
        box.classList.add("is-fs");
      }
      checkLandscapeRotation();
      syncFsGroupOptions();
      renderStrip();
      showOv();
    })
  );

  /* Mendukung geser kartu channel saat mode rotasi CSS aktif */
  if (stripEl) {
    let dragStart = 0, scrollStart = 0, dragging = false;
    stripEl.addEventListener("touchstart", (e) => {
      if (!document.body.classList.contains("force-landscape-rotate")) return;
      dragging = true;
      dragStart = e.touches[0].clientY;
      scrollStart = stripEl.scrollLeft;
    }, { passive: true });
    stripEl.addEventListener("touchmove", (e) => {
      if (!dragging) return;
      const delta = e.touches[0].clientY - dragStart;
      stripEl.scrollLeft = scrollStart - delta;
      showOv();
    }, { passive: true });
    stripEl.addEventListener("touchend", () => { dragging = false; });
  }

  /* Judul channel + deretan kartu logo visual saat layar penuh */
  const origPlay = playChannel;
  playChannel = function (ch) {
    if (ch) $("nowTitle").textContent = ch.name;
    return origPlay.apply(this, arguments);
  };

  const origPopulate = populateGroups;
  populateGroups = function () {
    origPopulate.apply(this, arguments);
    syncFsGroupOptions();
  };

  const origRender = renderChannelList;
  renderChannelList = function () {
    origRender.apply(this, arguments);
    syncFsGroupOptions();
    renderStrip();
  };

  function renderStrip() {
    const el = $("stripList");
    if (!el) return;
    const left = el.scrollLeft;
    const cur = state.currentChannel ? state.currentChannel.url : "";
    el.innerHTML = "";

    state.filteredChannels.forEach((ch) => {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "fs-ch-card" + (ch.url === cur ? " active" : "");

      const logoWrap = document.createElement("div");
      logoWrap.className = "fs-card-logo";

      if (ch.logo) {
        const img = document.createElement("img");
        img.src = ch.logo;
        img.alt = "";
        img.loading = "lazy";
        img.onerror = () => {
          logoWrap.innerHTML = `<span class="fs-card-fallback">${escapeHtml(ch.name)}</span>`;
        };
        logoWrap.appendChild(img);
      } else {
        logoWrap.innerHTML = `<span class="fs-card-fallback">${escapeHtml(ch.name)}</span>`;
      }

      const title = document.createElement("div");
      title.className = "fs-card-name";
      title.textContent = ch.name;

      c.append(logoWrap, title);
      c.onclick = () => {
        playChannel(ch);
        showOv();
      };
      el.appendChild(c);
    });

    el.scrollLeft = left;
    if (cur !== lastActive) {
      lastActive = cur;
      const a = el.querySelector(".active");
      if (a) a.scrollIntoView({ inline: "center", block: "nearest" });
    }
  }

  /* Background gambar (disimpan, tetap ada setelah aplikasi ditutup) */
  function applyBg(src) {
    document.body.style.backgroundImage = src ? `url("${src.replace(/"/g, "%22")}")` : "";
  }
  function saveBg(src) {
    try { localStorage.setItem(BG_KEY, src); }
    catch (_) { showStatus("Gambar terlalu besar untuk disimpan, coba gambar lain"); return; }
    applyBg(src);
  }
  applyBg(localStorage.getItem(BG_KEY) || "");

  $("bgImageFile").addEventListener("change", (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const url = URL.createObjectURL(f), img = new Image();
    img.onload = () => {
      const r = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * r);
      c.height = Math.round(img.height * r);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      saveBg(c.toDataURL("image/jpeg", 0.7));
      URL.revokeObjectURL(url);
    };
    img.onerror = () => showStatus("Gambar tidak bisa dibaca");
    img.src = url;
  });
  $("bgImageApply").onclick = () => {
    const u = $("bgImageUrl").value.trim();
    if (u) saveBg(u);
  };
  $("bgImageClear").onclick = () => {
    localStorage.removeItem(BG_KEY);
    applyBg("");
    $("bgImageUrl").value = "";
  };

  /* Perbaikan parser M3U: tangani teks tempelan satu baris & format "#EXTINF:-1,NAMA http://..." */
  const origParseM3U = parseM3U;
  parseM3U = function (content) {
    let fixed = String(content || "")
      .replace(/\s+(?=#EXTINF:|#EXTVLCOPT:|#EXTM3U)/gi, "\n")
      .replace(/(#EXTINF:[^\r\n]+?)\s+(https?:\/\/[^\s]+)/gi, "$1\n$2");

    const rawList = origParseM3U(fixed);
    const cleaned = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      const cleanName = item.name.replace(/\s+https?:\/\/\S+$/i, "").trim() || `Channel ${cleaned.length + 1}`;
      if (cleaned.length && cleaned[cleaned.length - 1].url === item.url) {
        if (cleaned[cleaned.length - 1].name.startsWith("Channel ")) {
          cleaned[cleaned.length - 1].name = cleanName;
        }
        continue;
      }
      cleaned.push({ ...item, name: cleanName });
    }
    return cleaned;
  };

  /* Tambah tombol pilih file .m3u / .m3u8 / .txt dari penyimpanan HP */
  const loadBtn = $("loadBtn");
  if (loadBtn && loadBtn.parentElement && !$("m3uFileInput")) {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.id = "m3uFileInput";
    fileInput.accept = ".m3u,.m3u8,.txt,text/plain,audio/x-mpegurl,application/vnd.apple.mpegurl,*/*";
    fileInput.style.display = "none";

    const fileBtn = document.createElement("button");
    fileBtn.type = "button";
    fileBtn.className = "btn btn-secondary";
    fileBtn.textContent = "📂 File";
    fileBtn.title = "Pilih file .m3u / .m3u8 dari HP";
    fileBtn.onclick = () => fileInput.click();

    fileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      showStatus(`Membaca file: ${file.name}...`, false);
      const reader = new FileReader();
      reader.onload = (ev) => {
        const text = String(ev.target.result || "");
        const parsed = parseM3U(text);
        if (!parsed.length) {
          showStatus("File tidak berisi daftar saluran .m3u yang valid");
          return;
        }
        saveAndRenderChannels(parsed, "");
        showStatus(`Berhasil memuat ${parsed.length} saluran dari ${file.name}`);
        fileInput.value = "";
      };
      reader.onerror = () => showStatus("Gagal membaca file dari HP");
      reader.readAsText(file);
    });

    loadBtn.after(fileBtn, fileInput);
  }

  /* Playlist baru DIGABUNG dengan channel lama (duplikat link dilewati) */
  const origSave = saveAndRenderChannels;
  saveAndRenderChannels = function (channels, sourceUrl) {
    const seen = new Set(state.channels.map((c) => c.url));
    const added = channels.filter((c) => !seen.has(c.url));
    const merged = state.channels.concat(added).map((c, i) => ({ ...c, id: `${i}-${c.url}` }));
    if (state.channels.length) showStatus(`${added.length} channel baru ditambahkan, total ${merged.length}`);
    return origSave.call(this, merged, sourceUrl);
  };

  /* Tombol hapus semua channel */
  const clr = document.createElement("button");
  let armed = null;
  clr.type = "button";
  clr.className = "btn btn-secondary";
  clr.textContent = "Hapus semua channel";
  clr.onclick = () => {
    if (!armed) {
      clr.textContent = "Tekan lagi untuk menghapus";
      armed = setTimeout(() => { armed = null; clr.textContent = "Hapus semua channel"; }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    clr.textContent = "Hapus semua channel";
    state.channels = [];
    state.filteredChannels = [];
    state.status = {};
    localStorage.setItem("tvnzma_channels", "[]");
    localStorage.setItem("tvnzma_status", "{}");
    populateGroups();
    renderChannelList();
    showStatus("Semua channel dihapus");
  };
  $("proxyToggleBtn").before(clr);

  syncFsGroupOptions();
  renderStrip();
  showOv();
})();
