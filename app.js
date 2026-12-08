const PROXY_URL = "https://tv-proxy.nizamzidansec10.workers.dev/?url=";

const STORAGE_KEYS = {
  PLAYLIST_URL: "tvnzma_playlist_url",
  CHANNELS: "tvnzma_channels",
  FAVORITES: "tvnzma_favorites",
  BG_COLOR: "tvnzma_bg_color",
  USE_PROXY: "tvnzma_use_proxy",
  LAST_CHANNEL: "tvnzma_last_channel",
};

const state = {
  channels: [],
  filteredChannels: [],
  favorites: JSON.parse(localStorage.getItem(STORAGE_KEYS.FAVORITES) || "[]"),
  currentChannel: null,
  selectedGroup: "ALL",
  searchQuery: "",
  useProxy: localStorage.getItem(STORAGE_KEYS.USE_PROXY) !== "false",
  hls: null,
  hideTimer: null,
};

const $ = (id) => document.getElementById(id);

function pakaiProxy(url, forceProxy = state.useProxy) {
  if (!url) return "";
  const cleanUrl = url.trim();
  if (!forceProxy) return cleanUrl;
  if (cleanUrl.startsWith(PROXY_URL)) return cleanUrl;
  return PROXY_URL + encodeURIComponent(cleanUrl);
}

function showStatus(message, autoHide = true) {
  const statusEl = $("statusText") || $("notification") || $("toast");
  if (!statusEl) return;

  statusEl.textContent = message;
  statusEl.style.opacity = "1";
  statusEl.style.display = "block";

  if (autoHide) {
    resetHideTimer();
  }
}

function resetHideTimer() {
  clearTimeout(state.hideTimer);
  state.hideTimer = setTimeout(() => {
    const statusEl = $("statusText") || $("notification") || $("toast");
    if (statusEl) {
      statusEl.style.opacity = "0";
    }
    const overlayEl = $("controlsOverlay") || $("uiOverlay");
    const video = $("videoPlayer");
    if (overlayEl && video && !video.paused) {
      overlayEl.classList.add("hidden");
    }
  }, 3000);
}

function revealUI() {
  const overlayEl = $("controlsOverlay") || $("uiOverlay");
  if (overlayEl) {
    overlayEl.classList.remove("hidden");
  }
  resetHideTimer();
}

function applyBackgroundColor(color) {
  if (!color) return;
  document.documentElement.style.setProperty("--bg-color", color);
  document.body.style.backgroundColor = color;
  localStorage.setItem(STORAGE_KEYS.BG_COLOR, color);
  const picker = $("bgColorPicker");
  if (picker && picker.value !== color) {
    picker.value = color;
  }
}

function parseM3U(content) {
  const lines = content.split(/\r?\n/);
  const result = [];
  let pendingMeta = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const commaIndex = line.lastIndexOf(",");
      const name =
        commaIndex !== -1 ? line.slice(commaIndex + 1).trim() : "Channel TV";

      pendingMeta = {
        name: name || "Channel TV",
        group: groupMatch && groupMatch[1] ? groupMatch[1].trim() : "Umum",
        logo: logoMatch && logoMatch[1] ? logoMatch[1].trim() : "",
      };
    } else if (!line.startsWith("#")) {
      result.push({
        id: `${result.length}-${line}`,
        name: pendingMeta ? pendingMeta.name : `Channel ${result.length + 1}`,
        group: pendingMeta ? pendingMeta.group : "Umum",
        logo: pendingMeta ? pendingMeta.logo : "",
        url: line,
      });
      pendingMeta = null;
    }
  }

  return result;
}

async function loadPlaylistSource(rawInput) {
  const input = (rawInput || "").trim();
  if (!input) {
    showStatus("Masukkan link .m3u / .m3u8 terlebih dahulu");
    return;
  }

  showStatus("Memuat daftar channel...", false);

  try {
    // Jika pengguna menempel teks #EXTM3U langsung
    if (input.includes("#EXTINF")) {
      const parsed = parseM3U(input);
      if (!parsed.length) throw new Error("Format playlist tidak valid");
      saveAndRenderChannels(parsed, "");
      return;
    }

    // Jika input adalah link stream tunggal (.m3u8)
    const lower = input.toLowerCase();
    if (lower.includes(".m3u8") && !lower.includes(".m3u8?")) {
      const singleChannel = [
        {
          id: `0-${input}`,
          name: "Live Stream",
          group: "Langsung",
          logo: "",
          url: input,
        },
      ];
      saveAndRenderChannels(singleChannel, input);
      playChannel(singleChannel[0]);
      return;
    }

    // Ambil file playlist .m3u melalui proxy CORS
    let response;
    try {
      response = await fetch(pakaiProxy(input, true));
    } catch (_) {
      response = await fetch(input);
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const text = await response.text();
    const parsed = parseM3U(text);

    // Fallback jika link ternyata langsung berisi stream tanpa #EXTINF
    if (!parsed.length && input.startsWith("http")) {
      const fallbackChannel = [
        {
          id: `0-${input}`,
          name: "Live Stream",
          group: "Langsung",
          logo: "",
          url: input,
        },
      ];
      saveAndRenderChannels(fallbackChannel, input);
      playChannel(fallbackChannel[0]);
      return;
    }

    saveAndRenderChannels(parsed, input);
    showStatus(`Berhasil memuat ${parsed.length} channel`);
  } catch (err) {
    showStatus(`Gagal memuat playlist: ${err.message}`);
  }
}

function saveAndRenderChannels(channels, sourceUrl) {
  state.channels = channels;
  state.selectedGroup = "ALL";
  localStorage.setItem(STORAGE_KEYS.CHANNELS, JSON.stringify(channels));
  if (sourceUrl) {
    localStorage.setItem(STORAGE_KEYS.PLAYLIST_URL, sourceUrl);
  }
  populateGroups();
  renderChannelList();
}

function populateGroups() {
  const groupSelect = $("groupFilter");
  if (!groupSelect) return;

  const groups = new Set(["ALL", "FAVORITES"]);
  state.channels.forEach((ch) => {
    if (ch.group) groups.add(ch.group);
  });

  groupSelect.innerHTML = "";
  groups.forEach((group) => {
    const opt = document.createElement("option");
    opt.value = group;
    if (group === "ALL") opt.textContent = `Semua Grup (${state.channels.length})`;
    else if (group === "FAVORITES") opt.textContent = `★ Favorit (${state.favorites.length})`;
    else opt.textContent = group;
    groupSelect.appendChild(opt);
  });

  groupSelect.value = state.selectedGroup;
}

function toggleFavorite(url, event) {
  if (event) event.stopPropagation();
  const idx = state.favorites.indexOf(url);
  if (idx === -1) {
    state.favorites.push(url);
    showStatus("Ditambahkan ke favorit");
  } else {
    state.favorites.splice(idx, 1);
    showStatus("Dihapus dari favorit");
  }
  localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify(state.favorites));
  populateGroups();
  renderChannelList();
}

function renderChannelList() {
  const listEl = $("channelList");
  if (!listEl) return;

  const query = state.searchQuery.toLowerCase();

  state.filteredChannels = state.channels.filter((ch) => {
    const matchGroup =
      state.selectedGroup === "ALL"
        ? true
        : state.selectedGroup === "FAVORITES"
        ? state.favorites.includes(ch.url)
        : ch.group === state.selectedGroup;

    const matchSearch =
      !query ||
      ch.name.toLowerCase().includes(query) ||
      ch.group.toLowerCase().includes(query);

    return matchGroup && matchSearch;
  });

  listEl.innerHTML = "";

  if (!state.filteredChannels.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Tidak ada channel yang cocok.";
    listEl.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();

  state.filteredChannels.forEach((ch) => {
    const item = document.createElement("div");
    item.className = "channel-item";
    item.tabIndex = 0;

    if (state.currentChannel && state.currentChannel.url === ch.url) {
      item.classList.add("active");
    }

    const isFav = state.favorites.includes(ch.url);

    item.innerHTML = `
      <div class="channel-info">
        ${
          ch.logo
            ? `<img src="${ch.logo}" alt="" loading="lazy" onerror="this.style.display='none'">`
            : ""
        }
        <div class="channel-meta">
          <div class="channel-name">${escapeHtml(ch.name)}</div>
          <div class="channel-group">${escapeHtml(ch.group)}</div>
        </div>
      </div>
      <button type="button" class="fav-btn ${isFav ? "is-fav" : ""}" title="Favorit">
        ${isFav ? "★" : "☆"}
      </button>
    `;

    item.addEventListener("click", () => playChannel(ch));
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter") playChannel(ch);
    });

    const favBtn = item.querySelector(".fav-btn");
    if (favBtn) {
      favBtn.addEventListener("click", (e) => toggleFavorite(ch.url, e));
    }

    fragment.appendChild(item);
  });

  listEl.appendChild(fragment);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function playChannel(channel, retryWithAltProxy = false) {
  const video = $("videoPlayer");
  if (!video || !channel || !channel.url) return;

  state.currentChannel = channel;
  localStorage.setItem(STORAGE_KEYS.LAST_CHANNEL, JSON.stringify(channel));
  renderChannelList();

  const useProxyNow = retryWithAltProxy ? !state.useProxy : state.useProxy;
  const finalStreamUrl = pakaiProxy(channel.url, useProxyNow);

  showStatus(`Memutar: ${channel.name}`, false);

  if (state.hls) {
    state.hls.destroy();
    state.hls = null;
  }

  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
      maxBufferSize: 15 * 1000 * 1000,
      startLevel: -1,
      manifestLoadingTimeOut: 10000,
      manifestLoadingMaxRetry: 1,
      levelLoadingTimeOut: 10000,
      fragLoadingTimeOut: 15000,
    });

    state.hls = hls;
    hls.loadSource(finalStreamUrl);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => {});
      showStatus(`Tayang: ${channel.name}`, true);
    });

    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) {
        if (!retryWithAltProxy) {
          showStatus("Mencoba jalur alternatif...", false);
          playChannel(channel, true);
        } else {
          showStatus(`Stream offline / diblokir: ${channel.name}`, true);
          hls.destroy();
        }
      }
    });
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = finalStreamUrl;
    video.play().catch(() => {});
    showStatus(`Tayang: ${channel.name}`, true);
  } else {
    showStatus("Browser tidak mendukung pemutaran HLS (.m3u8)");
  }
}

async function toggleFullscreenLandscape() {
  const container = $("playerContainer") || $("videoWrapper") || $("videoPlayer");
  if (!container) return;

  try {
    if (!document.fullscreenElement) {
      if (container.requestFullscreen) {
        await container.requestFullscreen();
      } else if (container.webkitRequestFullscreen) {
        await container.webkitRequestFullscreen();
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
      }
    } else {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
      if (screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
      }
    }
  } catch (err) {
    showStatus("Mode layar penuh tidak didukung perangkat ini");
  }
}

function switchChannelByOffset(offset) {
  if (!state.filteredChannels.length) return;
  const currentIdx = state.filteredChannels.findIndex(
    (ch) => state.currentChannel && ch.url === state.currentChannel.url
  );
  const nextIdx =
    currentIdx === -1
      ? 0
      : (currentIdx + offset + state.filteredChannels.length) %
        state.filteredChannels.length;
  playChannel(state.filteredChannels[nextIdx]);
}

function updateProxyButtonUI() {
  const btn = $("proxyToggleBtn");
  if (!btn) return;
  btn.textContent = state.useProxy ? "Proxy CORS: ON" : "Proxy CORS: OFF";
}

function initApp() {
  // Muat warna background tersimpan
  const savedBg = localStorage.getItem(STORAGE_KEYS.BG_COLOR);
  if (savedBg) applyBackgroundColor(savedBg);

  // Event tombol muat playlist
  const loadBtn = $("loadBtn");
  const playlistInput = $("playlistInput");
  if (loadBtn && playlistInput) {
    loadBtn.addEventListener("click", () => loadPlaylistSource(playlistInput.value));
    playlistInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadPlaylistSource(playlistInput.value);
    });
  }

  // Event filter grup & pencarian
  const groupFilter = $("groupFilter");
  if (groupFilter) {
    groupFilter.addEventListener("change", (e) => {
      state.selectedGroup = e.target.value;
      renderChannelList();
    });
  }

  const searchInput = $("searchInput");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderChannelList();
    });
  }

  // Event pemilih warna background
  const bgColorPicker = $("bgColorPicker");
  if (bgColorPicker) {
    bgColorPicker.addEventListener("input", (e) => {
      applyBackgroundColor(e.target.value);
    });
  }

  // Event tombol layar penuh & landscape otomatis
  const fullscreenBtn = $("fullscreenBtn");
  if (fullscreenBtn) {
    fullscreenBtn.addEventListener("click", toggleFullscreenLandscape);
  }

  // Event saklar Proxy ON/OFF
  const proxyToggleBtn = $("proxyToggleBtn");
  if (proxyToggleBtn) {
    updateProxyButtonUI();
    proxyToggleBtn.addEventListener("click", () => {
      state.useProxy = !state.useProxy;
      localStorage.setItem(STORAGE_KEYS.USE_PROXY, String(state.useProxy));
      updateProxyButtonUI();
      showStatus(state.useProxy ? "Proxy CORS diaktifkan" : "Proxy CORS dimatikan");
      if (state.currentChannel) {
        playChannel(state.currentChannel);
      }
    });
  }

  // Auto-hide UI setelah 3 detik tidak ada aktivitas
  ["mousemove", "touchstart", "keydown", "click"].forEach((evt) => {
    document.addEventListener(evt, revealUI, { passive: true });
  });

  // Navigasi remote Android TV (Channel Up / Down)
  document.addEventListener("keydown", (e) => {
    if (document.activeElement && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      return;
    }
    if (e.key === "ChannelUp" || e.key === "PageUp") {
      switchChannelByOffset(-1);
    } else if (e.key === "ChannelDown" || e.key === "PageDown") {
      switchChannelByOffset(1);
    }
  });

  // Pulihkan playlist terakhir dari localStorage
  const savedPlaylistUrl = localStorage.getItem(STORAGE_KEYS.PLAYLIST_URL);
  if (playlistInput && savedPlaylistUrl) {
    playlistInput.value = savedPlaylistUrl;
  }

  const savedChannels = JSON.parse(
    localStorage.getItem(STORAGE_KEYS.CHANNELS) || "[]"
  );
  if (savedChannels.length) {
    state.channels = savedChannels;
    populateGroups();
    renderChannelList();
  }

  const lastChannel = JSON.parse(
    localStorage.getItem(STORAGE_KEYS.LAST_CHANNEL) || "null"
  );
  if (lastChannel && lastChannel.url) {
    playChannel(lastChannel);
  }
}

document.addEventListener("DOMContentLoaded", initApp);
