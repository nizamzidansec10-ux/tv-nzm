(function () {
  const BG_KEY = "tvnzma_bg_image";
  const v = $("videoPlayer"), ov = $("overlay"), box = $("playerContainer");
  if (!v || !ov || !box) return;
  let hideT = null, lastActive = "", fitIdx = 0;

  function showOv() {
    ov.classList.add("show");
    clearTimeout(hideT);
    hideT = setTimeout(() => { if (!v.paused) ov.classList.remove("show"); }, 3000);
  }
  box.addEventListener("click", (e) => e.target.closest(".cbtn,.card") ? showOv() : (ov.classList.contains("show") ? ov.classList.remove("show") : showOv()));
  document.addEventListener("keydown", showOv);

  if ($("playBtn")) $("playBtn").onclick = () => (v.paused ? v.play() : v.pause());
  v.addEventListener("play", () => { if ($("playBtn")) $("playBtn").textContent = "\u23F8"; showOv(); });
  v.addEventListener("pause", () => { if ($("playBtn")) $("playBtn").textContent = "\u25B6"; ov.classList.add("show"); });
  if ($("prevBtn")) $("prevBtn").onclick = () => switchChannelByOffset(-1);
  if ($("nextBtn")) $("nextBtn").onclick = () => switchChannelByOffset(1);
  if ($("muteBtn")) $("muteBtn").onclick = () => { v.muted = !v.muted; $("muteBtn").textContent = v.muted ? "\uD83D\uDD07" : "\uD83D\uDD0A"; };
  if ($("lockBtn")) $("lockBtn").onclick = () => { $("lockBtn").textContent = ov.classList.toggle("locked") ? "\uD83D\uDD12" : "\uD83D\uDD13"; };

  const fits = [{ cls: "", label: "Rasio: Pas" }, { cls: "fit-cover", label: "Rasio: Penuh" }, { cls: "fit-fill", label: "Rasio: Regang" }];
  if ($("aspectBtn")) $("aspectBtn").onclick = () => {
    fitIdx = (fitIdx + 1) % fits.length;
    v.classList.remove("fit-cover", "fit-fill");
    if (fits[fitIdx].cls) v.classList.add(fits[fitIdx].cls);
    showStatus(fits[fitIdx].label); showOv();
  };

  if ($("settingsBtn")) $("settingsBtn").onclick = () => {
    if (box.classList.contains("is-fs") && typeof setFullscreenState === "function") setFullscreenState(false);
    $("layoutModal")?.classList.remove("hidden");
  };
  if ($("searchToggle")) $("searchToggle").onclick = () => { const s = $("searchInput"); if (s) { s.classList.toggle("open"); s.focus(); } };
  if ($("pipBtn")) $("pipBtn").onclick = async () => {
    try { document.pictureInPictureElement ? await document.exitPictureInPicture() : await v.requestPictureInPicture(); }
    catch { showStatus("PiP tidak didukung"); }
  };

  const origPlay = playChannel;
  playChannel = function (ch) { if (ch && $("nowTitle")) $("nowTitle").textContent = ch.name; return origPlay.apply(this, arguments); };

  const origRender = renderChannelList;
  renderChannelList = function () { origRender.apply(this, arguments); renderStrip(); };

  function renderStrip() {
    const el = $("stripList");
    if (!el || !box.classList.contains("is-fs")) return;
    const left = el.scrollLeft, cur = state.currentChannel?.url || "";
    el.innerHTML = "";
    state.filteredChannels.forEach((ch) => {
      const c = document.createElement("button");
      c.type = "button"; c.className = "card" + (ch.url === cur ? " active" : "");
      c.innerHTML = (ch.logo ? `<img src="${escapeHtml(ch.logo)}" alt="" onerror="this.style.display='none'">` : "") + `<span>${escapeHtml(ch.name)}</span>`;
      c.onclick = () => playChannel(ch);
      el.appendChild(c);
    });
    el.scrollLeft = left;
    if (cur !== lastActive) { lastActive = cur; el.querySelector(".active")?.scrollIntoView({ inline: "center", block: "nearest" }); }
  }

  document.addEventListener("tvnzm-fs-change", () => { renderStrip(); showOv(); });
  window.addEventListener("popstate", () => { if (box.classList.contains("is-fs") && typeof setFullscreenState === "function") setFullscreenState(false); });

  const applyBg = (src) => { document.body.style.backgroundImage = src ? `url("${src.replace(/"/g, "%22")}")` : ""; };
  const saveBg = (src) => { try { localStorage.setItem(BG_KEY, src); applyBg(src); } catch { showStatus("Gambar terlalu besar"); } };
  applyBg(localStorage.getItem(BG_KEY) || "");

  $("bgImageFile")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const u = URL.createObjectURL(f), img = new Image();
    img.onload = () => {
      const r = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      saveBg(c.toDataURL("image/jpeg", 0.7)); URL.revokeObjectURL(u);
    };
    img.onerror = () => showStatus("Gambar tidak valid"); img.src = u;
  });
  if ($("bgImageApply")) $("bgImageApply").onclick = () => { const u = $("bgImageUrl")?.value.trim(); if (u) saveBg(u); };
  if ($("bgImageClear")) $("bgImageClear").onclick = () => { localStorage.removeItem(BG_KEY); applyBg(""); if ($("bgImageUrl")) $("bgImageUrl").value = ""; };

  const origSave = saveAndRenderChannels;
  saveAndRenderChannels = function (channels, sourceUrl) {
    const seen = new Set(state.channels.map((c) => c.url));
    const added = channels.filter((c) => !seen.has(c.url));
    const merged = state.channels.concat(added).map((c, i) => ({ ...c, id: `${i}-${c.url}` }));
    if (state.channels.length) showStatus(`${added.length} channel baru ditambahkan, total ${merged.length}`);
    return origSave.call(this, merged, sourceUrl);
  };

  const clr = document.createElement("button"); let armed = null;
  clr.type = "button"; clr.className = "btn btn-secondary"; clr.textContent = "Hapus semua channel";
  clr.onclick = () => {
    if (!armed) {
      clr.textContent = "Tekan lagi untuk menghapus";
      armed = setTimeout(() => { armed = null; clr.textContent = "Hapus semua channel"; }, 3000);
      return;
    }
    clearTimeout(armed); armed = null; clr.textContent = "Hapus semua channel";
    state.channels = []; state.filteredChannels = []; state.status = {};
    localStorage.setItem("tvnzma_channels", "[]"); localStorage.setItem("tvnzma_status", "{}");
    populateGroups(); renderChannelList(); showStatus("Semua channel dihapus");
  };
  $("proxyToggleBtn")?.before(clr);
  showOv();
})();
