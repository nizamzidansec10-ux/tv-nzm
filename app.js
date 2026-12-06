let playlists = [];
try {
  playlists = JSON.parse(localStorage.getItem("my_tv_groups_v1")) || [];
} catch (e) {}

if (!playlists.length) {
  playlists = [
    {
      id: "default-demo",
      name: "Demo",
      url: "",
      channels: [
        { name: "Test Stream HD", group: "Demo", url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", referer: "", userAgent: "" }
      ]
    }
  ];
}

let activeGroupId = playlists[0].id;
let visibleChannels = [];
let currentChannelUrl = "";
let focusedPos = 0, isSidebarOpen = true, qualityMode = "auto";
let hls = null, hideTimer = null, isTouching = false;

const video = document.getElementById("videoPlayer");
const sidebar = document.getElementById("sidebar");
const groupBar = document.getElementById("groupBar");
const channelListEl = document.getElementById("channelList");
const searchBox = document.getElementById("searchBox");
const floatingControls = document.getElementById("floatingControls");
const osdBanner = document.getElementById("osdBanner");

// === 1. LIVE EDITOR LAYOUT ===
const defaultLayout = {
  sidebarPos: "sidebar-left",
  sidebarWidth: "310",
  osdPos: "osd-top-right",
  videoFit: "contain",
  accentColor: "#e11d48"
};

function applyLayout(cfg) {
  document.body.className = `${cfg.sidebarPos} ${cfg.osdPos}`;
  document.documentElement.style.setProperty("--lebar-sidebar", cfg.sidebarWidth + "px");
  document.documentElement.style.setProperty("--rasio-video", cfg.videoFit);
  document.documentElement.style.setProperty("--warna-aksen", cfg.accentColor);
}

function getFormLayout() {
  const w = document.getElementById("cfgSidebarWidth").value;
  document.getElementById("lblWidth").textContent = w;
  return {
    sidebarPos: document.getElementById("cfgSidebarPos").value,
    sidebarWidth: w,
    osdPos: document.getElementById("cfgOsdPos").value,
    videoFit: document.getElementById("cfgVideoFit").value,
    accentColor: document.getElementById("cfgAccentColor").value
  };
}

function previewLayout() { applyLayout(getFormLayout()); }

function loadSavedLayout() {
  const saved = JSON.parse(localStorage.getItem("my_tv_layout")) || defaultLayout;
  applyLayout(saved);
  document.getElementById("cfgSidebarPos").value = saved.sidebarPos;
  document.getElementById("cfgSidebarWidth").value = saved.sidebarWidth;
  document.getElementById("lblWidth").textContent = saved.sidebarWidth;
  document.getElementById("cfgOsdPos").value = saved.osdPos;
  document.getElementById("cfgVideoFit").value = saved.videoFit;
  document.getElementById("cfgAccentColor").value = saved.accentColor;
}

function saveLayout() {
  const cfg = getFormLayout();
  try { localStorage.setItem("my_tv_layout", JSON.stringify(cfg)); } catch (e) {}
  applyLayout(cfg);
  closeLayoutModal();
}

function resetLayout() {
  localStorage.removeItem("my_tv_layout");
  loadSavedLayout();
}

function openLayoutModal() { clearTimeout(hideTimer); document.getElementById("layoutModal").style.display = "flex"; }
function closeLayoutModal() { document.getElementById("layoutModal").style.display = "none"; resetHideTimer(); }

// === 2. MANAJEMEN GRUP & GESER KIRI-KANAN ===
function scrollGroups(offset) {
  groupBar.scrollBy({ left: offset, behavior: "smooth" });
  showControls();
}

function prevChannel() {
  if (!visibleChannels.length) return;
  const total = visibleChannels.length;
  playVisibleIndex((focusedPos - 1 + total) % total);
}

function nextChannel() {
  if (!visibleChannels.length) return;
  const total = visibleChannels.length;
  playVisibleIndex((focusedPos + 1) % total);
}

function savePlaylistsToStorage() {
  try {
    const slim = playlists.map(g => ({ ...g, channels: g.channels.slice(0, 400) }));
    localStorage.setItem("my_tv_groups_v1", JSON.stringify(slim));
  } catch (e) {}
}

function renderGroupBar() {
  groupBar.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "group-pill" + (activeGroupId === "all" ? " active" : "");
  allBtn.textContent = "Semua";
  allBtn.onclick = () => selectGroup("all");
  groupBar.appendChild(allBtn);

  playlists.forEach((grp) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "group-pill" + (activeGroupId === grp.id ? " active" : "");
    btn.textContent = `${grp.name} (${grp.channels.length})`;
    btn.onclick = () => selectGroup(grp.id);
    groupBar.appendChild(btn);
  });

  if (activeGroupId !== "all" && playlists.length > 1) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "group-del";
    delBtn.textContent = "🗑️ Hapus";
    delBtn.onclick = () => deleteActiveGroup();
    groupBar.appendChild(delBtn);
  }
}

function selectGroup(groupId) {
  activeGroupId = groupId;
  searchBox.value = "";
  focusedPos = 0;
  renderGroupBar();
  renderChannelList();
  showControls();
}

function deleteActiveGroup() {
  playlists = playlists.filter(g => g.id !== activeGroupId);
  activeGroupId = playlists.length ? playlists[0].id : "all";
  savePlaylistsToStorage();
  renderGroupBar();
  renderChannelList();
}

function renderChannelList() {
  const q = searchBox.value.toLowerCase().trim();
  visibleChannels = [];

  const targetGroups = activeGroupId === "all"
    ? playlists
    : playlists.filter(g => g.id === activeGroupId);

  targetGroups.forEach(grp => {
    grp.channels.forEach(ch => {
      if (!q || ch.name.toLowerCase().includes(q) || (ch.group && ch.group.toLowerCase().includes(q))) {
        visibleChannels.push({ ...ch, parentGroup: grp.name });
      }
    });
  });

  document.getElementById("totalCount").textContent = visibleChannels.length;
  const frag = document.createDocumentFragment();
  const limit = Math.min(visibleChannels.length, 250);

  for (let pos = 0; pos < limit; pos++) {
    const ch = visibleChannels[pos];
    const li = document.createElement("li");
    li.className = "channel-item";
    li.dataset.pos = pos;
    li.dataset.url = ch.url;
    const subLabel = activeGroupId === "all" ? ch.parentGroup : (ch.group || "");
    li.innerHTML = `<span class="num">${String(pos + 1).padStart(2, "0")}</span><div class="info"><div class="name">${ch.name}</div>${subLabel ? `<div class="group">${subLabel}</div>` : ""}</div>`;
    li.onclick = () => {
      tryEnterFullscreen();
      focusedPos = pos;
      playVisibleIndex(pos);
      closeSidebar(true);
    };
    frag.appendChild(li);
  }

  channelListEl.innerHTML = "";
  channelListEl.appendChild(frag);
  updateHighlight();
}

function updateHighlight() {
  const items = channelListEl.children;
  for (let i = 0; i < items.length; i++) {
    const el = items[i];
    const isFocused = Number(el.dataset.pos) === focusedPos;
    el.classList.toggle("active", el.dataset.url === currentChannelUrl);
    el.classList.toggle("focused", isFocused);
    if (isFocused) el.scrollIntoView({ block: "nearest" });
  }
}

// === 3. PARSER & TAMBAH GRUP BARU ===
function normalizeUrl(raw) {
  let u = raw.trim().replace(/^https?:\/\//i, (m) => m.toLowerCase());
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  return u;
}

function parseM3U(rawText) {
  const lines = rawText.split(/\r?\n/);
  const parsed = [];
  let name = null, group = "", referer = "", userAgent = "";
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const gm = line.match(/group-title="([^"]*)"/i);
      group = gm ? gm[1].trim() : "";
      const ci = line.lastIndexOf(",");
      name = ci !== -1 ? line.slice(ci + 1).trim() : "";
    } else if (line.startsWith("#EXTVLCOPT:http-referrer=")) {
      referer = line.split("=").slice(1).join("=").trim();
    } else if (line.startsWith("#EXTVLCOPT:http-user-agent=")) {
      userAgent = line.split("=").slice(1).join("=").trim();
    } else if (line.startsWith("#")) {
      continue;
    } else if (/^https?:\/\//i.test(line)) {
      parsed.push({ name: name || `Channel ${parsed.length + 1}`, group, url: normalizeUrl(line), referer, userAgent });
      name = null; group = ""; referer = ""; userAgent = "";
    }
  }
  return parsed;
}

function showM3uFeedback(msg) {
  const fb = document.getElementById("m3uFeedback");
  fb.textContent = msg;
  fb.style.display = "block";
}

function openM3uModal() {
  clearTimeout(hideTimer);
  document.getElementById("m3uGroupName").value = "";
  document.getElementById("m3uUrlInput").value = "";
  document.getElementById("m3uTextInput").value = "";
  document.getElementById("m3uFeedback").style.display = "none";
  document.getElementById("m3uModal").style.display = "flex";
}
function closeM3uModal() { document.getElementById("m3uModal").style.display = "none"; resetHideTimer(); }

function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!document.getElementById("m3uGroupName").value.trim()) {
    document.getElementById("m3uGroupName").value = file.name.replace(/\.[^/.]+$/, "");
  }
  const reader = new FileReader();
  reader.onload = (ev) => {
    document.getElementById("m3uTextInput").value = ev.target.result;
    showM3uFeedback(`File "${file.name}" terbaca. Klik Buat Grup.`);
  };
  reader.readAsText(file);
}

async function addNewGroup() {
  let customName = document.getElementById("m3uGroupName").value.trim();
  let urlInput = document.getElementById("m3uUrlInput").value.trim();
  const textInput = document.getElementById("m3uTextInput").value.trim();

  if (!urlInput && /^https?:\/\/\S+$/i.test(textInput)) urlInput = textInput;

  let parsed = [];
  let isSingleStream = false;

  if (urlInput) {
    urlInput = normalizeUrl(urlInput);
    const looksLikeM3u8 = /\.m3u8(\?|$)/i.test(urlInput);
    const fallbackName = customName || urlInput.split("/").pop().split("?")[0].replace(/\.m3u8?$/i, "") || `Grup ${playlists.length + 1}`;

    showM3uFeedback("Memeriksa link siaran...");
    try {
      const res = await fetch(urlInput);
      if (!res.ok) {
        return showM3uFeedback(`Link mati atau ditolak server (Error ${res.status}).`);
      }
      const rawM3u = await res.text();
      const isHlsManifest = /#EXT-X-(STREAM-INF|TARGETDURATION|VERSION)/i.test(rawM3u);

      if (isHlsManifest) {
        isSingleStream = true;
        parsed = [{ name: fallbackName, group: fallbackName, url: urlInput, referer: "", userAgent: "" }];
      } else {
        parsed = parseM3U(rawM3u);
        if (!parsed.length && looksLikeM3u8) {
          isSingleStream = true;
          parsed = [{ name: fallbackName, group: fallbackName, url: urlInput, referer: "", userAgent: "" }];
        }
      }
    } catch (err) {
      if (looksLikeM3u8) {
        isSingleStream = true;
        parsed = [{ name: fallbackName, group: fallbackName, url: urlInput, referer: "", userAgent: "" }];
      } else {
        return showM3uFeedback("Gagal mengunduh link (pastikan URL utuh & aktif).");
      }
    }

    if (!customName) customName = fallbackName;
  } else {
    if (!textInput) return showM3uFeedback("Masukkan link .m3u/.m3u8 atau tempel teks #EXTM3U.");
    parsed = parseM3U(textInput);
    if (!customName) customName = `Grup ${playlists.length + 1}`;
  }

  if (!parsed.length) return showM3uFeedback("Tidak ditemukan daftar channel di dalamnya.");

  if (playlists.length === 1 && playlists[0].id === "default-demo") playlists = [];

  const newGroup = {
    id: "grp-" + Date.now(),
    name: customName,
    url: urlInput || "",
    isSingleStream,
    channels: parsed
  };

  playlists.push(newGroup);
  savePlaylistsToStorage();
  closeM3uModal();
  selectGroup(newGroup.id);
  if (visibleChannels.length > 0) playVisibleIndex(0);
}

async function syncGroups() {
  const targets = activeGroupId === "all"
    ? playlists.filter(g => g.url && !g.isSingleStream)
    : playlists.filter(g => g.id === activeGroupId && g.url && !g.isSingleStream);

  if (!targets.length) return showOSD(0, "Info Sync", "Grup satuan / manual tidak perlu disinkronkan");

  showOSD(0, "Memperbarui...", `Mengunduh ulang ${targets.length} grup...`);
  for (const grp of targets) {
    try {
      const res = await fetch(grp.url + "?t=" + Date.now());
      const parsed = parseM3U(await res.text());
      if (parsed.length > 0) grp.channels = parsed;
    } catch (e) {}
  }
  savePlaylistsToStorage();
  renderGroupBar();
  renderChannelList();
  showOSD(0, "Selesai", "Daftar channel berhasil diperbarui");
}

// === 4. PEMUTAR VIDEO, FULLSCREEN & AUTO-HIDE 3 DETIK SETELAH BERHENTI DIGESER ===
function tryEnterFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) {
    el.requestFullscreen().catch(() => {});
  }
}

function cycleQuality() {
  const btn = document.getElementById("qualityBtn");
  if (qualityMode === "auto") { qualityMode = "low"; btn.textContent = "🐢 Hemat"; if (hls) hls.currentLevel = 0; }
  else if (qualityMode === "low") { qualityMode = "high"; btn.textContent = "🔥 HD"; if (hls && hls.levels.length) hls.currentLevel = hls.levels.length - 1; }
  else { qualityMode = "auto"; btn.textContent = "⚡ Auto"; if (hls) hls.currentLevel = -1; }
  showControls();
}

function playVisibleIndex(pos) {
  const ch = visibleChannels[pos];
  if (!ch) return;
  focusedPos = pos;
  currentChannelUrl = ch.url;

  if (window.AndroidBridge && window.AndroidBridge.setHeaders) {
    window.AndroidBridge.setHeaders(ch.referer || "", ch.userAgent || "");
  }

  updateHighlight();
  showOSD(pos, ch.name, "Menghubungkan siaran...");
  if (hls) { hls.destroy(); hls = null; }
  video.pause(); video.removeAttribute("src"); video.load();

  if (Hls.isSupported()) {
    hls = new Hls({ enableWorker: true, lowLatencyMode: false, startLevel: 0, maxBufferLength: 25 });
    hls.loadSource(ch.url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.muted = false;
      video.play().catch(() => { video.muted = true; video.play(); });
      document.getElementById("osdStatus").textContent = "● LIVE";
      resetHideTimer();
    });
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) document.getElementById("osdStatus").textContent = "⚠️ Link mati / terblokir";
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = ch.url;
    video.onloadedmetadata = () => {
      video.play();
      document.getElementById("osdStatus").textContent = "● LIVE";
      resetHideTimer();
    };
  }
}

video.addEventListener("click", () => {
  tryEnterFullscreen();
  if (video.muted) { video.muted = false; video.volume = 1.0; }
  const isHidden = floatingControls.classList.contains("hidden");
  if (isHidden && !isSidebarOpen) {
    showControls();
  } else {
    toggleSidebar();
    showControls();
  }
});

// Pantau semua sentuhan, geseran (scroll/swipe), dan perubahan bilah atas
window.addEventListener("touchstart", () => {
  isTouching = true;
  showControls();
}, { passive: true });

window.addEventListener("touchmove", () => {
  isTouching = true;
  showControls();
}, { passive: true });

window.addEventListener("touchend", () => {
  isTouching = false;
  tryEnterFullscreen();
  resetHideTimer();
}, { passive: true });

window.addEventListener("touchcancel", () => {
  isTouching = false;
  resetHideTimer();
}, { passive: true });

window.addEventListener("scroll", () => {
  showControls();
}, true);

window.addEventListener("resize", () => {
  showControls();
});

document.addEventListener("fullscreenchange", () => {
  showControls();
});

channelListEl.addEventListener("touchmove", (e) => {
  e.stopPropagation();
  isTouching = true;
  showControls();
}, { passive: true });

groupBar.addEventListener("touchmove", (e) => {
  e.stopPropagation();
  isTouching = true;
  showControls();
}, { passive: true });

function showControls() {
  floatingControls.classList.remove("hidden");
  osdBanner.classList.remove("hidden");
  resetHideTimer();
}

function hideControls() {
  if (isTouching || isAnyModalOpen() || document.activeElement === searchBox) return;
  if (isSidebarOpen) closeSidebar(true);
  osdBanner.classList.add("hidden");
  floatingControls.classList.add("hidden");
  tryEnterFullscreen();
}

function showOSD(idx, name, status) {
  document.getElementById("osdNum").textContent = `CH ${String(idx + 1).padStart(2, "0")}`;
  document.getElementById("osdName").textContent = name;
  document.getElementById("osdStatus").textContent = status;
  showControls();
}

function openSidebar() { isSidebarOpen = true; sidebar.classList.remove("closed"); updateHighlight(); showControls(); }
function closeSidebar(skipTimer = false) { isSidebarOpen = false; sidebar.classList.add("closed"); searchBox.blur(); if (!skipTimer) resetHideTimer(); }
function toggleSidebar() { isSidebarOpen ? closeSidebar() : openSidebar(); }

function isAnyModalOpen() {
  return document.getElementById("m3uModal").style.display === "flex" ||
         document.getElementById("layoutModal").style.display === "flex";
}

function resetHideTimer() {
  clearTimeout(hideTimer);
  if (isTouching) return;
  hideTimer = setTimeout(hideControls, 3000);
}

document.addEventListener("keydown", (e) => {
  if (isAnyModalOpen()) {
    if (e.key === "Escape") { closeM3uModal(); closeLayoutModal(); }
    return;
  }
  if (document.activeElement === searchBox && e.key !== "Escape") return;
  showControls();

  const maxIdx = Math.min(visibleChannels.length, 250) - 1;
  if (isSidebarOpen) {
    if (e.key === "ArrowDown" && focusedPos < maxIdx) { e.preventDefault(); focusedPos++; updateHighlight(); }
    else if (e.key === "ArrowUp" && focusedPos > 0) { e.preventDefault(); focusedPos--; updateHighlight(); }
    else if (e.key === "Enter") { e.preventDefault(); playVisibleIndex(focusedPos); closeSidebar(true); }
    else if (e.key === "ArrowRight" || e.key === "Escape") { e.preventDefault(); closeSidebar(); }
  } else {
    if (e.key === "ArrowLeft") { e.preventDefault(); prevChannel(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); nextChannel(); }
    else if (e.key === "Enter") { e.preventDefault(); openSidebar(); }
    else if (e.key === "ArrowUp" && maxIdx >= 0) { e.preventDefault(); prevChannel(); }
    else if (e.key === "ArrowDown" && maxIdx >= 0) { e.preventDefault(); nextChannel(); }
  }
});

loadSavedLayout();
renderGroupBar();
renderChannelList();
if (visibleChannels.length > 0) playVisibleIndex(0);
