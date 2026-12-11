/* Tambahan kontrol pemutar ala BONE TV, background gambar, & penggabungan playlist */
(function () {
  const BG_KEY = "tvnzma_bg_image";
  const v = $("videoPlayer"), ov = $("overlay"), box = $("playerContainer");
  if (!v || !ov || !box) return;
  let hideT = null, lastActive = "";

  /* Kontrol tampil saat disentuh, hilang otomatis setelah 4 detik */
  function showOv() {
    ov.classList.add("show");
    clearTimeout(hideT);
    hideT = setTimeout(() => {
      if (!v.paused) ov.classList.remove("show");
    }, 4000);
  }

  box.addEventListener("click", (e) => {
    if (e.target.closest(".cbtn,.card")) return showOv();
    ov.classList.contains("show") ? ov.classList.remove("show") : showOv();
  });
  document.addEventListener("keydown", showOv);

  if ($("playBtn")) $("playBtn").onclick = () => (v.paused ? v.play() : v.pause());
  v.addEventListener("play", () => {
    if ($("playBtn")) $("playBtn").textContent = "⏸";
    showOv();
  });
  v.addEventListener("pause", () => {
    if ($("playBtn")) $("playBtn").textContent = "▶";
    ov.classList.add("show");
  });

  if ($("prevBtn")) $("prevBtn").onclick = () => switchChannelByOffset(-1);
  if ($("nextBtn")) $("nextBtn").onclick = () => switchChannelByOffset(1);
  if ($("muteBtn")) {
    $("muteBtn").onclick = () => {
      v.muted = !v.muted;
      $("muteBtn").textContent = v.muted ? "🔇" : "🔊";
    };
  }
  if ($("lockBtn")) {
    $("lockBtn").onclick = () => {
      $("lockBtn").textContent = ov.classList.toggle("locked") ? "🔒" : "🔓";
    };
  }
  if ($("settingsBtn")) {
    $("settingsBtn").onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      $("layoutModal")?.classList.remove("hidden");
    };
  }

  /* Tombol header: cari & Picture-in-Picture */
  if ($("searchToggle")) {
    $("searchToggle").onclick = () => {
      const s = $("searchInput");
      if (!s) return;
      s.classList.toggle("open");
      s.focus();
    };
  }

  if ($("pipBtn")) {
    $("pipBtn").onclick = async () => {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await v.requestPictureInPicture();
      } catch (_) {
        showStatus("PiP tidak didukung di perangkat ini");
      }
    };
  }

  /* Judul saluran aktif + deretan kartu saluran saat layar penuh */
  const origPlay = playChannel;
  playChannel = function (ch) {
    if (ch && $("nowTitle")) $("nowTitle").textContent = ch.name;
    return origPlay.apply(this, arguments);
  };

  const origRender = renderChannelList;
  renderChannelList = function () {
    origRender.apply(this, arguments);
    renderStrip();
  };

  function renderStrip() {
    const el = $("stripList");
    if (!el || !box.classList.contains("is-fs")) return;
    const left = el.scrollLeft;
    const cur = state.currentChannel ? state.currentChannel.url : "";
    el.innerHTML = "";
    state.filteredChannels.forEach((ch) => {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "card" + (ch.url === cur ? " active" : "");
      c.innerHTML =
        (ch.logo ? `<img src="${escapeHtml(ch.logo)}" alt="" onerror="this.style.display='none'">` : "") +
        `<span>${escapeHtml(ch.name)}</span>`;
      c.onclick = () => playChannel(ch);
      el.appendChild(c);
    });
    el.scrollLeft = left;
    if (cur !== lastActive) {
      lastActive = cur;
      const a = el.querySelector(".active");
      if (a) a.scrollIntoView({ inline: "center", block: "nearest" });
    }
  }

  ["fullscreenchange", "webkitfullscreenchange"].forEach((n) =>
    document.addEventListener(n, () => {
      box.classList.toggle("is-fs", !!(document.fullscreenElement || document.webkitFullscreenElement));
      renderStrip();
      showOv();
    })
  );

  /* Background gambar kustom */
  function applyBg(src) {
    document.body.style.backgroundImage = src ? `url("${src.replace(/"/g, "%22")}")` : "";
  }
  function saveBg(src) {
    try {
      localStorage.setItem(BG_KEY, src);
    } catch (_) {
      showStatus("Gambar terlalu besar untuk disimpan, coba gambar lain");
      return;
    }
    applyBg(src);
  }
  applyBg(localStorage.getItem(BG_KEY) || "");

  $("bgImageFile")?.addEventListener("change", (e) => {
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

  if ($("bgImageApply")) {
    $("bgImageApply").onclick = () => {
      const u = ($("bgImageUrl")?.value || "").trim();
      if (u) saveBg(u);
    };
  }
  if ($("bgImageClear")) {
    $("bgImageClear").onclick = () => {
      localStorage.removeItem(BG_KEY);
      applyBg("");
      if ($("bgImageUrl")) $("bgImageUrl").value = "";
    };
  }

  /* Playlist baru digabung dengan channel lama (duplikat link otomatis dilewati) */
  const origSave = saveAndRenderChannels;
  saveAndRenderChannels = function (channels, sourceUrl) {
    const seen = new Set(state.channels.map((c) => c.url));
    const added = channels.filter((c) => !seen.has(c.url));
    const merged = state.channels.concat(added).map((c, i) => ({ ...c, id: `${i}-${c.url}` }));
    if (state.channels.length) {
      showStatus(`${added.length} channel baru ditambahkan, total ${merged.length}`);
    }
    return origSave.call(this, merged, sourceUrl);
  };

  /* Tombol hapus semua channel (tekan 2x sebagai pengaman) */
  const clr = document.createElement("button");
  let armed = null;
  clr.type = "button";
  clr.className = "btn btn-secondary";
  clr.textContent = "Hapus semua channel";
  clr.onclick = () => {
    if (!armed) {
      clr.textContent = "Tekan lagi untuk menghapus";
      armed = setTimeout(() => {
        armed = null;
        clr.textContent = "Hapus semua channel";
      }, 3000);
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
  $("proxyToggleBtn")?.before(clr);

  showOv();
})();
