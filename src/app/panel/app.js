(() => {
  const PREFIX = "/app/moonlight";
  const STREAM_URL = PREFIX + "/stream.html";
  const API = PREFIX + "/api";
  const STATE_URL = PREFIX + "/panel/api/state";
  const STREAMS_URL = PREFIX + "/panel/api/streams";
  const SERVICE_URL = PREFIX + "/panel/api/service";

  const FPS_OPTIONS = [24, 30, 40, 45, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240];
  // 仅列出上游 streamerSize 真实支持的档位：720p/1080p/1440p/4k/custom，其余按主机原生分辨率处理
  const SIZE_OPTIONS = [
    ["720p", "720p · 1280×720"],
    ["1080p", "1080p · 1920×1080"],
    ["1440p", "1440p · 2560×1440"],
    ["4k", "4K · 3840×2160"],
    ["native", "原生 · 跟随主机屏幕"],
    ["custom", "自定义 · 指定宽高"],
  ];

  const DEFAULT_SETTINGS = {
    defaultOpenMode: "tab",
    dataTransport: "websocket",
    bitrate: 10000,
    fps: 60,
    videoSize: "1080p",
    width: 1920,
    height: 1080,
    hdr: false,
    showLatency: true,
    sidebarMode: "hover",
  };

  let state = { settings: { ...DEFAULT_SETTINGS }, hostSettings: {}, favorites: [] };
  let hosts = [];
  let hostDetails = {};
  let appsCache = {};
  let currentView = "panel";
  let pairAbort = null;
  let activeStreams = [];
  let currentInlineSid = null;
  let sessionsBody = null;
  let serviceBusy = false;
  let servicePortTouched = false;

  const $ = (id) => document.getElementById(id);
  const grid = $("grid");
  const empty = $("empty");
  const hostGrid = $("host-grid");
  const hostEmpty = $("host-empty");
  const viewPanel = $("view-panel");
  const viewHosts = $("view-hosts");
  const viewService = $("view-service");
  const modal = $("modal");
  const dialogTitle = $("dialog-title");
  const dialogBody = $("dialog-body");
  const dialogFoot = $("dialog-foot");
  const streamLayer = $("stream-layer");
  const streamFrame = $("stream-frame");
  const streamTitle = $("stream-title");
  const toastEl = $("toast");

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
  }

  async function loadState() {
    try {
      const res = await fetch(STATE_URL, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        state = {
          settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
          hostSettings: (data.hostSettings && typeof data.hostSettings === "object") ? data.hostSettings : {},
          favorites: Array.isArray(data.favorites) ? data.favorites : [],
        };
      }
    } catch (err) {
      console.error("load state failed", err);
    }
  }

  async function saveState() {
    const res = await fetch(STATE_URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state),
    });
    if (!res.ok) toast("保存失败");
  }

  function parseNdjson(text) {
    const byId = new Map();
    for (const line of text.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (Array.isArray(obj.hosts)) {
          for (const h of obj.hosts) byId.set(h.host_id, h);
        } else if (obj.host_id !== undefined) {
          byId.set(obj.host_id, { ...(byId.get(obj.host_id) || {}), ...obj });
        }
      } catch (_) {}
    }
    return [...byId.values()];
  }

  async function loadHosts() {
    try {
      const res = await fetch(API + "/hosts", { cache: "no-store" });
      if (!res.ok) return [];
      hosts = parseNdjson(await res.text());
      return hosts;
    } catch (err) {
      console.error("load hosts failed", err);
      return [];
    }
  }

  function ndjsonReader(res, signal) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let queue = [];
    let finished = false;

    async function fill() {
      while (!queue.length && !finished) {
        if (signal) signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          const tail = (buffer + decoder.decode()).trim();
          buffer = "";
          if (tail) queue.push(JSON.parse(tail));
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) queue.push(JSON.parse(line));
        }
      }
    }

    return {
      async next() {
        await fill();
        return queue.length ? queue.shift() : null;
      },
    };
  }

  async function loadApps(hostId) {
    if (appsCache[hostId]) return appsCache[hostId];
    try {
      const res = await fetch(API + "/apps?host_id=" + encodeURIComponent(hostId), { cache: "no-store" });
      if (!res.ok) return [];
      const data = await res.json();
      appsCache[hostId] = Array.isArray(data.apps) ? data.apps : [];
      return appsCache[hostId];
    } catch (err) {
      console.error("load apps failed", err);
      return [];
    }
  }

  function hostName(id) {
    const h = hosts.find((x) => x.host_id === id);
    return h ? h.name : "主机 " + id;
  }

  function hostLabel(fav) {
    const h = hosts.find((x) => x.host_id === fav.hostId);
    return (h && h.name) || fav.subtitle || "";
  }

  function effectiveHostSettings(hostId) {
    return { ...state.settings, ...(state.hostSettings[String(hostId)] || {}) };
  }

  function hostSpecText(hostId) {
    const s = effectiveHostSettings(hostId);
    const opt = SIZE_OPTIONS.find(([val]) => val === s.videoSize);
    const size = opt ? opt[1].split(" · ")[0] : (s.videoSize || "1080p");
    const mbps = (Number(s.bitrate || 10000) / 1000);
    return [String(mbps) + " Mbps", (s.fps || 60) + " FPS", size, s.hdr ? "HDR" : ""].filter(Boolean).join(" · ");
  }

  function isPaired(h) {
    return h.paired === "Paired";
  }

  function isOnline(h) {
    return h.server_state != null;
  }

  function resolveMode(fav) {
    return fav.openMode && fav.openMode !== "inherit" ? fav.openMode : state.settings.defaultOpenMode;
  }

  function makeSid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function buildStreamUrl(fav, sid) {
    const hostKey = String(fav.hostId);
    const s = { ...state.settings, ...(state.hostSettings[hostKey] || {}) };
    const p = new URLSearchParams({
      mlsid: sid || makeSid(),
      hostId: hostKey,
      appId: String(fav.appId),
      dataTransport: state.settings.dataTransport || "websocket",
      language: "zh",
      bitrate: String(s.bitrate || 10000),
      fps: String(s.fps || 60),
      videoSize: s.videoSize || "1080p",
      hdr: s.hdr ? "true" : "false",
      latency: s.showLatency === false ? "0" : "1",
      sidebar: s.sidebarMode === "always" ? "always" : "hover",
    });
    if (s.videoSize === "custom") {
      p.set("videoSizeCustom.width", String(s.width || 1920));
      p.set("videoSizeCustom.height", String(s.height || 1080));
    }
    const label = [hostLabel(fav), fav.name].filter(Boolean).join(" | ");
    if (label) p.set("title", label);
    return STREAM_URL + "?" + p.toString();
  }

  function openInline(title, url) {
    streamTitle.textContent = title;
    if (title) streamFrame.title = title;
    streamFrame.src = url;
    streamLayer.hidden = false;
  }

  function closeInline() {
    currentInlineSid = null;
    streamLayer.hidden = true;
    streamFrame.src = "about:blank";
  }

  function launchStream(fav, forceMode) {
    const sid = makeSid();
    const url = buildStreamUrl(fav, sid);
    const mode = forceMode || resolveMode(fav);
    if (mode === "tab") {
      const win = window.open(url, "_blank");
      if (win) return;
    }
    currentInlineSid = sid;
    openInline(fav.name, url);
  }

  function render() {
    grid.replaceChildren();
    empty.hidden = state.favorites.length > 0;
    const modeLabel = { tab: "新标签", inline: "应用内" };

    for (const fav of state.favorites) {
      const card = document.createElement("div");
      card.className = "card";
      card.tabIndex = 0;
      card.title = fav.name;

      const icon = document.createElement("div");
      icon.className = "card-icon";
      const img = document.createElement("img");
      img.src = API + "/app/image?host_id=" + encodeURIComponent(fav.hostId) + "&app_id=" + encodeURIComponent(fav.appId);
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => {
        icon.textContent = (fav.name || "?").slice(0, 1).toUpperCase();
      };
      icon.appendChild(img);

      const name = document.createElement("div");
      name.className = "card-name";
      name.textContent = fav.name;

      const sub = document.createElement("div");
      sub.className = "card-sub";
      sub.textContent = fav.subtitle || hostName(fav.hostId);

      const menu = document.createElement("button");
      menu.className = "card-menu";
      menu.type = "button";
      menu.textContent = "⋮";
      menu.title = "操作";
      menu.addEventListener("click", (e) => {
        e.stopPropagation();
        cardMenu(fav);
      });

      card.append(icon, name, sub, menu);
      if (fav.openMode && fav.openMode !== "inherit") {
        const badge = document.createElement("span");
        badge.className = "card-mode";
        badge.textContent = modeLabel[fav.openMode] || "";
        card.appendChild(badge);
      }

      card.addEventListener("click", () => launchStream(fav));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          launchStream(fav);
        }
      });
      grid.appendChild(card);
    }
  }

  function renderHosts() {
    hostGrid.replaceChildren();
    hostEmpty.hidden = hosts.length > 0;
    for (const h of hosts) {
      const card = document.createElement("div");
      card.className = "host-card";

      const top = document.createElement("div");
      top.className = "host-card-top";
      const info = document.createElement("div");
      const name = document.createElement("div");
      name.className = "host-card-name";
      name.textContent = h.name || ("主机 " + h.host_id);
      const addr = document.createElement("div");
      addr.className = "host-card-addr";
      const showAddr = () => {
        const d = hostDetails[h.host_id];
        const ip = (d && d.address) || h.address || "";
        const port = (d && d.http_port) || h.http_port || 47989;
        addr.textContent = ip ? (ip + ":" + port) : ("端口 " + port);
      };
      showAddr();
      if (!h.address && !hostDetails[h.host_id]) {
        fetch(API + "/host?host_id=" + encodeURIComponent(h.host_id), { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data && data.host) {
              hostDetails[h.host_id] = data.host;
              showAddr();
            }
          })
          .catch(() => {});
      }
      info.append(name, addr);

      const status = document.createElement("span");
      status.className = "host-status";
      if (!isOnline(h)) {
        status.classList.add("offline");
        status.textContent = "离线";
      } else if (isPaired(h)) {
        status.classList.add("paired");
        status.textContent = "已配对";
      } else {
        status.textContent = "待配对";
      }
      top.append(info, status);

      const spec = document.createElement("div");
      spec.className = "host-card-spec";
      spec.textContent = hostSpecText(h.host_id) + (state.hostSettings[String(h.host_id)] ? " · 专属" : "");

      const actions = document.createElement("div");
      actions.className = "host-card-actions";

      const del = document.createElement("button");
      del.className = "btn danger";
      del.type = "button";
      del.textContent = "删除";
      del.addEventListener("click", () => deleteHost(h));

      const settings = document.createElement("button");
      settings.className = "btn";
      settings.type = "button";
      settings.textContent = "设置";
      settings.addEventListener("click", () => hostSettingsDialog(h));

      if (!isPaired(h)) {
        const pair = document.createElement("button");
        pair.className = "btn primary";
        pair.type = "button";
        pair.textContent = "配对";
        pair.addEventListener("click", () => pairDialog(h));
        actions.append(del, settings, pair);
      } else {
        const addFav = document.createElement("button");
        addFav.className = "btn primary";
        addFav.type = "button";
        addFav.textContent = "添加收藏";
        addFav.addEventListener("click", () => {
          switchView("panel");
          favoriteDialog(null, h.host_id);
        });
        actions.append(del, settings, addFav);
      }

      card.append(top, spec, actions);
      hostGrid.appendChild(card);
    }
  }

  async function refreshAll() {
    await loadHosts();
    renderHosts();
    render();
  }

  function switchView(view) {
    closeInline();
    currentView = view;
    viewPanel.hidden = view !== "panel";
    viewHosts.hidden = view !== "hosts";
    viewService.hidden = view !== "service";
    $("btn-hosts").classList.toggle("primary", view === "hosts");
    $("btn-service").classList.toggle("primary", view === "service");
    $("btn-home").classList.toggle("primary", view === "panel");
    if (view === "hosts") refreshAll();
    if (view === "service") pollService();
  }

  function closeModal() {
    if (pairAbort) {
      pairAbort.abort();
      pairAbort = null;
    }
    modal.hidden = true;
    sessionsBody = null;
    dialogBody.replaceChildren();
    dialogFoot.replaceChildren();
  }

  function showModal(title, body, buttons) {
    dialogTitle.textContent = title;
    dialogBody.replaceChildren(body);
    dialogFoot.replaceChildren();
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.className = "btn " + (b.cls || "");
      btn.type = "button";
      btn.textContent = b.label;
      btn.addEventListener("click", b.onClick);
      dialogFoot.appendChild(btn);
    }
    modal.hidden = false;
  }

  function makeField(labelText, control) {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const label = document.createElement("label");
    label.textContent = labelText;
    wrap.append(label, control);
    return wrap;
  }

  function makeStreamFields(v) {
    const wrap = document.createElement("div");
    const row = document.createElement("div");
    row.className = "field-row";
    const sizeRow = document.createElement("div");
    const row3 = document.createElement("div");
    row3.className = "field-row";
    const fpsExtra = document.createElement("div");
    fpsExtra.className = "field-row";
    const sizeExtra = document.createElement("div");
    sizeExtra.className = "field-row";

    const bitrate = document.createElement("input");
    bitrate.type = "number";
    bitrate.min = "1000";
    bitrate.max = "150000";
    bitrate.step = "500";
    bitrate.value = String(v.bitrate || 10000);
    const bitrateField = makeField("码率 (Kbps)", bitrate);
    const bitrateTip = document.createElement("div");
    bitrateTip.className = "field-tip";
    bitrateTip.textContent = "5000 = 5 Mbps · 10000 = 10 Mbps · 20000 = 20 Mbps · 50000 = 50 Mbps";
    bitrateField.appendChild(bitrateTip);

    const fps = document.createElement("select");
    for (const f of FPS_OPTIONS) {
      const o = document.createElement("option");
      o.value = String(f);
      o.textContent = f + " FPS";
      fps.appendChild(o);
    }
    const fpsCustomOpt = document.createElement("option");
    fpsCustomOpt.value = "custom";
    fpsCustomOpt.textContent = "自定义 FPS";
    fps.appendChild(fpsCustomOpt);
    const fpsCustom = document.createElement("input");
    fpsCustom.type = "number";
    fpsCustom.min = "1";
    fpsCustom.max = "240";
    fpsCustom.step = "1";
    fpsCustom.value = String(v.fps || 60);
    fps.value = FPS_OPTIONS.includes(Number(v.fps)) ? String(v.fps) : "custom";
    const fpsCustomField = makeField("自定义帧率 (1–240)", fpsCustom);
    fpsCustomField.hidden = fps.value !== "custom";
    fps.addEventListener("change", () => { fpsCustomField.hidden = fps.value !== "custom"; });
    fpsExtra.appendChild(fpsCustomField);

    const size = document.createElement("select");
    for (const [val, label] of SIZE_OPTIONS) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      size.appendChild(o);
    }
    size.value = SIZE_OPTIONS.some(([val]) => val === v.videoSize) ? v.videoSize : "1080p";

    const width = document.createElement("input");
    width.type = "number";
    width.min = "320";
    width.max = "7680";
    width.step = "2";
    width.value = String(v.width || 1920);
    const height = document.createElement("input");
    height.type = "number";
    height.min = "240";
    height.max = "4320";
    height.step = "2";
    height.value = String(v.height || 1080);
    const sizeExtraRow = document.createElement("div");
    sizeExtraRow.className = "field-row";
    sizeExtraRow.append(makeField("宽度 (px)", width), makeField("高度 (px)", height));
    sizeExtra.appendChild(sizeExtraRow);
    sizeExtra.hidden = size.value !== "custom";
    size.addEventListener("change", () => { sizeExtra.hidden = size.value !== "custom"; });

    const hdr = document.createElement("select");
    for (const [val, label] of [["false", "关闭"], ["true", "开启"]]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      hdr.appendChild(o);
    }
    hdr.value = v.hdr ? "true" : "false";

    const latency = document.createElement("select");
    for (const [val, label] of [["true", "显示"], ["false", "隐藏"]]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      latency.appendChild(o);
    }
    latency.value = v.showLatency === false ? "false" : "true";

    row.append(makeField("码率 (Kbps)", bitrate), makeField("帧率", fps));
    sizeRow.appendChild(makeField("分辨率", size));
    row3.append(makeField("HDR", hdr), makeField("串流延迟角标", latency));
    wrap.append(row, fpsExtra, sizeRow, sizeExtra, row3);
    return {
      wrap,
      read: () => ({
        bitrate: Number(bitrate.value) || 10000,
        fps: fps.value === "custom" ? (Number(fpsCustom.value) || 60) : Number(fps.value),
        videoSize: size.value,
        width: Number(width.value) || 1920,
        height: Number(height.value) || 1080,
        hdr: hdr.value === "true",
        showLatency: latency.value === "true",
      }),
    };
  }

  function cardMenu(fav) {
    const box = document.createElement("div");
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = fav.name + " · " + hostName(fav.hostId);
    box.appendChild(hint);

    showModal("收藏操作", box, [
      {
        label: "删除", cls: "danger", onClick: async () => {
          state.favorites = state.favorites.filter((f) => f.id !== fav.id);
          await saveState();
          render();
          closeModal();
          toast("已删除");
        },
      },
      {
        label: "应用内打开", onClick: () => { closeModal(); launchStream(fav, "inline"); },
      },
      {
        label: "新标签打开", onClick: () => { closeModal(); launchStream(fav, "tab"); },
      },
      {
        label: "编辑", cls: "primary", onClick: () => { favoriteDialog(fav); },
      },
    ]);
  }

  async function addHostDialog() {
    const body = document.createElement("div");
    const form = document.createElement("div");

    const addrInput = document.createElement("input");
    addrInput.type = "text";
    addrInput.placeholder = "例如 192.168.1.100";
    const portInput = document.createElement("input");
    portInput.type = "number";
    portInput.min = "1";
    portInput.max = "65535";
    portInput.value = "47989";

    const row = document.createElement("div");
    row.className = "field-row";
    row.append(makeField("主机地址", addrInput), makeField("HTTP 端口", portInput));
    form.appendChild(row);
    body.appendChild(form);

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "填写 Foundation Sunshine 所在 Windows 主机的局域网 IP，添加后可直接配对。";
    body.appendChild(hint);

    showModal("添加主机", body, [
      { label: "取消", onClick: closeModal },
      {
        label: "添加", cls: "primary", onClick: async () => {
          const address = addrInput.value.trim();
          const httpPort = Number(portInput.value) || 47989;
          if (!address) { toast("请填写主机地址"); return; }
          try {
            const res = await fetch(API + "/host", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ address, http_port: httpPort }),
            });
            if (!res.ok) {
              toast(res.status === 404 ? "无法连接主机，请检查地址与端口" : "添加主机失败");
              return;
            }
            const data = await res.json();
            const host = data.host || data;
            if (host && host.host_id) hostDetails[host.host_id] = host;
            closeModal();
            await refreshAll();
            toast("主机已添加");
            pairDialog(host);
          } catch (err) {
            console.error("add host failed", err);
            toast("无法连接服务");
          }
        },
      },
    ]);
    addrInput.focus();
  }

  async function pairDialog(host) {
    const abort = new AbortController();
    pairAbort = abort;
    const body = document.createElement("div");
    const box = document.createElement("div");
    box.className = "pin-box";
    const pinValue = document.createElement("div");
    pinValue.className = "pin-value";
    pinValue.textContent = "··· ··";
    const pinWait = document.createElement("div");
    pinWait.className = "pin-wait";
    pinWait.textContent = "正在生成配对 PIN…";
    box.append(pinValue, pinWait);
    body.appendChild(box);

    showModal("配对主机", body, [{ label: "关闭", onClick: closeModal }]);
    pinWait.textContent = "在 " + (host.name || "Foundation Sunshine") + " 页面输入下方 PIN";

    try {
      const res = await fetch(API + "/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host_id: host.host_id }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        pinValue.textContent = "—";
        pinWait.textContent = "无法发起配对（" + res.status + "）";
        return;
      }
      const stream = ndjsonReader(res, abort.signal);
      const first = await stream.next();
      if (!first || !first.Pin) {
        pinValue.textContent = "—";
        pinWait.textContent = "配对失败，请重试";
        return;
      }
      pinValue.textContent = String(first.Pin).replace(/(\d{2})(\d{2})/, "$1 $2");
      pinWait.textContent = "请在 Windows 的 Foundation Sunshine「PIN 码」页面输入此码并点发送";
      const second = await stream.next();
      if (second && second.Paired) {
        closeModal();
        await refreshAll();
        toast("配对成功");
      } else {
        pinWait.textContent = "配对失败，请确认 PIN 已输入并重试";
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      console.error("pair failed", err);
      pinValue.textContent = "—";
      pinWait.textContent = "配对中断，请检查主机是否在线";
    }
  }

  async function deleteHost(host) {
    showModal("删除主机", (() => {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "删除「" + (host.name || ("主机 " + host.host_id)) + "」？关联的收藏也会一并移除。";
      return p;
    })(), [
      { label: "取消", onClick: closeModal },
      {
        label: "删除", cls: "danger", onClick: async () => {
          try {
            const res = await fetch(API + "/host?host_id=" + encodeURIComponent(host.host_id), { method: "DELETE" });
            if (!res.ok) { toast("删除失败"); return; }
            state.favorites = state.favorites.filter((f) => Number(f.hostId) !== Number(host.host_id));
            delete state.hostSettings[String(host.host_id)];
            delete hostDetails[host.host_id];
            await saveState();
            closeModal();
            await refreshAll();
            toast("已删除");
          } catch (err) {
            console.error("delete host failed", err);
            toast("删除失败");
          }
        },
      },
    ]);
  }

  async function favoriteDialog(fav, presetHostId) {
    const isEdit = Boolean(fav);
    const body = document.createElement("div");
    const form = document.createElement("div");

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.placeholder = "显示名称";
    nameInput.value = fav ? fav.name : "";
    form.appendChild(makeField("名称", nameInput));

    const hostSelect = document.createElement("select");
    const appSelect = document.createElement("select");
    const modeSelect = document.createElement("select");

    for (const [val, label] of [["inherit", "跟随全局默认"], ["tab", "新标签（浏览器）"], ["inline", "应用内窗口"]]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      modeSelect.appendChild(o);
    }
    modeSelect.value = fav ? (fav.openMode || "inherit") : "inherit";

    form.appendChild(makeField("主机", hostSelect));
    form.appendChild(makeField("应用 / 桌面", appSelect));
    form.appendChild(makeField("打开方式", modeSelect));

    body.appendChild(form);

    const hint = document.createElement("p");
    hint.className = "hint";
    body.appendChild(hint);

    showModal(isEdit ? "编辑收藏" : "添加收藏", body, [
      { label: "取消", onClick: closeModal },
      {
        label: "保存", cls: "primary", onClick: async () => {
          const name = nameInput.value.trim();
          const hostId = Number(hostSelect.value);
          const appId = Number(appSelect.value);
          if (!name || !hostId || !appId) { toast("请填写名称并选择主机与应用"); return; }
          const entry = {
            id: fav ? fav.id : "f" + Date.now().toString(36),
            name,
            hostId,
            appId,
            subtitle: hostName(hostId),
            openMode: modeSelect.value,
          };
          if (isEdit) {
            state.favorites = state.favorites.map((f) => (f.id === fav.id ? entry : f));
          } else {
            state.favorites.push(entry);
          }
          await saveState();
          render();
          closeModal();
          toast("已保存");
        },
      },
    ]);

    hint.textContent = "正在读取主机列表…";
    const list = await loadHosts();
    hostSelect.replaceChildren();
    const usable = list.filter(isPaired);
    if (!usable.length) {
      hint.textContent = "暂无已配对主机，请先到「主机管理」添加并配对。";
      const go = document.createElement("button");
      go.className = "btn";
      go.type = "button";
      go.textContent = "前往主机管理";
      go.addEventListener("click", () => { closeModal(); switchView("hosts"); });
      body.appendChild(go);
      dialogFoot.replaceChildren();
      const cancel = document.createElement("button");
      cancel.className = "btn";
      cancel.type = "button";
      cancel.textContent = "取消";
      cancel.addEventListener("click", closeModal);
      dialogFoot.appendChild(cancel);
      return;
    }
    for (const h of usable) {
      const o = document.createElement("option");
      o.value = String(h.host_id);
      o.textContent = h.name || ("主机 " + h.host_id);
      hostSelect.appendChild(o);
    }
    if (presetHostId) hostSelect.value = String(presetHostId);
    else if (fav) hostSelect.value = String(fav.hostId);

    async function refreshApps() {
      const hid = Number(hostSelect.value);
      hint.textContent = "正在读取应用列表…";
      const apps = await loadApps(hid);
      appSelect.replaceChildren();
      for (const a of apps) {
        const o = document.createElement("option");
        o.value = String(a.app_id);
        o.textContent = a.title || ("应用 " + a.app_id);
        appSelect.appendChild(o);
      }
      hint.textContent = apps.length ? "" : "该主机暂无应用，请先在 Foundation Sunshine 中配置。";
      if (fav && Number(fav.hostId) === hid) appSelect.value = String(fav.appId);
    }

    hostSelect.addEventListener("change", () => { refreshApps(); });
    await refreshApps();
    if (!isEdit && !nameInput.value && appSelect.selectedOptions[0]) {
      nameInput.value = appSelect.selectedOptions[0].textContent;
    }
  }

  function settingsDialog() {
    const s = state.settings;
    const body = document.createElement("div");
    const form = document.createElement("div");

    const mode = document.createElement("select");
    for (const [val, label] of [["tab", "浏览器新标签"], ["inline", "应用内窗口"]]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      mode.appendChild(o);
    }
    mode.value = s.defaultOpenMode;
    form.appendChild(makeField("默认打开方式", mode));

    const sidebar = document.createElement("select");
    for (const [val, label] of [["hover", "悬停显示（推荐）"], ["always", "常显"]]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      sidebar.appendChild(o);
    }
    sidebar.value = s.sidebarMode === "always" ? "always" : "hover";
    form.appendChild(makeField("Moonlight 原生控制栏", sidebar));

    const fields = makeStreamFields(s);
    form.appendChild(fields.wrap);
    body.appendChild(form);

    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "「悬停显示」使用 Moonlight 自带的隐藏侧边栏按钮设置，鼠标移到屏幕边缘即可唤出。此处为全局默认参数；如需为某台主机单独保存码率、帧率、分辨率等，请到「主机管理」点击该主机的「设置」。固定使用 WebSocket，无需额外端口或证书。";
    body.appendChild(hint);

    showModal("设置", body, [
      { label: "取消", onClick: closeModal },
      {
        label: "保存", cls: "primary", onClick: async () => {
          state.settings = {
            ...DEFAULT_SETTINGS,
            defaultOpenMode: mode.value,
            sidebarMode: sidebar.value,
            ...fields.read(),
          };
          await saveState();
          renderHosts();
          render();
          closeModal();
          toast("设置已保存");
        },
      },
    ]);
  }

  function hostSettingsDialog(host) {
    const hostId = String(host.host_id);
    const hasCustom = Boolean(state.hostSettings[hostId]);
    const body = document.createElement("div");

    const head = document.createElement("p");
    head.className = "hint";
    head.textContent = "为「" + (host.name || ("主机 " + host.host_id)) + "」单独保存串流参数；该主机下的所有收藏均使用此配置，未单独设置时继承全局默认。";
    body.appendChild(head);
    const fields = makeStreamFields(effectiveHostSettings(host.host_id));
    body.appendChild(fields.wrap);

    showModal("主机串流设置", body, [
      { label: "取消", onClick: closeModal },
      {
        label: "恢复全局默认", onClick: async () => {
          if (!hasCustom) { closeModal(); toast("该主机已使用全局默认"); return; }
          delete state.hostSettings[hostId];
          await saveState();
          renderHosts();
          render();
          closeModal();
          toast("已恢复全局默认");
        },
      },
      {
        label: "保存", cls: "primary", onClick: async () => {
          state.hostSettings[hostId] = fields.read();
          await saveState();
          renderHosts();
          render();
          closeModal();
          toast("已保存该主机的串流设置");
        },
      },
    ]);
  }

  function formatElapsed(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    return m > 0 ? (m + " 分 " + (s % 60) + " 秒") : (s + " 秒");
  }

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? (h + " 小时 " + m + " 分") : (m > 0 ? (m + " 分 " + (s % 60) + " 秒") : (s + " 秒"));
  }

  function renderService(d) {
    if (!d || typeof d !== "object") return;
    const ok = d.running && d.reachable;
    $("service-dot").className = "service-dot " + (ok ? "ok" : "bad");
    $("service-state-text").textContent = ok ? "运行正常"
      : (d.running ? "后端进程存活，但端口不可达" : "后端未运行");
    const meta = [
      "监听端口：127.0.0.1:" + d.port,
      "后端 PID：" + (d.backendPid || "—") + "　适配层 PID：" + (d.adapterPid || "—"),
      "适配层：" + (d.adapterAlive ? "运行中" : "已停止") + "　端口探测：" + (d.reachable ? "可连接" : "不可连接"),
    ];
    if (d.startedAt) meta.push("已运行：" + formatUptime(Date.now() / 1000 - d.startedAt));
    $("service-meta").textContent = meta.join("\n");
    $("service-log").textContent = (d.log || []).join("\n") || "暂无日志";
    if (!servicePortTouched) $("service-port").value = String(d.port);
  }

  async function pollService() {
    try {
      const res = await fetch(SERVICE_URL, { cache: "no-store" });
      if (!res.ok) return;
      renderService(await res.json());
    } catch (_) { /* 状态接口暂时不可用时保留上次内容 */ }
  }

  async function serviceAction(req, okMsg) {
    if (serviceBusy) return;
    serviceBusy = true;
    try {
      const res = await fetch(SERVICE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "操作失败");
      toast(okMsg);
    } catch (err) {
      toast("操作失败：" + (err && err.message ? err.message : "未知错误"));
    } finally {
      serviceBusy = false;
      servicePortTouched = false;
      await pollService();
    }
  }

  async function pollStreams() {
    try {
      const res = await fetch(STREAMS_URL, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      activeStreams = Array.isArray(data.streams) ? data.streams : [];
    } catch (_) { return; }
    $("btn-sessions").hidden = activeStreams.length === 0;
    $("session-count").textContent = String(activeStreams.length);
    if (currentInlineSid && !activeStreams.some((s) => s.id === currentInlineSid)) closeInline();
    if (!$("modal").hidden && sessionsBody) renderSessionsDialog();
  }

  function renderSessionsDialog() {
    if (!sessionsBody) return;
    sessionsBody.replaceChildren();
    if (!activeStreams.length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "当前没有连接中的串流。";
      sessionsBody.appendChild(p);
      return;
    }
    for (const s of activeStreams) {
      const row = document.createElement("div");
      row.className = "session-row";
      const info = document.createElement("div");
      info.className = "session-info";
      const name = document.createElement("div");
      name.className = "session-name";
      name.textContent = s.title || ("主机 " + (s.hostId || "?") + " · 应用 " + (s.appId || "?"));
      const meta = document.createElement("div");
      meta.className = "session-meta";
      meta.textContent = "已" + (s.state === "connecting" ? "连接" : "串流") + " " + formatElapsed(s.seconds);
      info.append(name, meta);
      const tag = document.createElement("span");
      tag.className = "session-state" + (s.state === "streaming" ? " live" : "");
      tag.textContent = s.state === "connecting" ? "连接中" : "串流中";
      const btn = document.createElement("button");
      btn.className = "btn danger";
      btn.type = "button";
      btn.textContent = "断开";
      btn.addEventListener("click", () => closeStream(s.id));
      row.append(info, tag, btn);
      sessionsBody.appendChild(row);
    }
  }

  async function closeStream(sid) {
    const res = await fetch(STREAMS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sid ? { id: sid } : { all: true }),
    });
    if (!res.ok) { toast("断开失败"); return; }
    await pollStreams();
    toast(sid ? "已断开该串流" : "已断开全部串流");
  }

  function sessionsDialog() {
    const body = document.createElement("div");
    sessionsBody = body;
    renderSessionsDialog();
    showModal("活动串流", body, [
      { label: "全部断开", cls: "danger", onClick: async () => { await closeStream(null); closeModal(); } },
      { label: "关闭", cls: "primary", onClick: () => { sessionsBody = null; closeModal(); } },
    ]);
  }

  $("btn-sessions").addEventListener("click", () => { pollStreams(); sessionsDialog(); });
  $("btn-home").addEventListener("click", () => switchView("panel"));
  $("btn-hosts").addEventListener("click", () => switchView(currentView === "hosts" ? "panel" : "hosts"));
  $("btn-settings").addEventListener("click", settingsDialog);
  $("btn-service").addEventListener("click", () => switchView(currentView === "service" ? "panel" : "service"));
  $("btn-service-refresh").addEventListener("click", () => { pollService(); toast("已刷新"); });
  $("btn-service-restart").addEventListener("click", () => serviceAction({ action: "restart" }, "后端已重启"));
  $("service-port").addEventListener("input", () => { servicePortTouched = true; });
  $("btn-service-port").addEventListener("click", () => {
    const port = Number($("service-port").value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) { toast("端口需在 1–65535 之间"); return; }
    serviceAction({ port }, "端口已保存，后端正在重启");
  });
  $("btn-add").addEventListener("click", () => favoriteDialog(null));
  $("btn-empty-add").addEventListener("click", () => favoriteDialog(null));
  $("btn-host-refresh").addEventListener("click", () => { refreshAll(); toast("已刷新"); });
  $("btn-host-add").addEventListener("click", addHostDialog);
  $("btn-host-empty-add").addEventListener("click", addHostDialog);
  $("btn-back").addEventListener("click", closeInline);
  window.addEventListener("message", (e) => {
    if (e.origin !== window.location.origin) return;
    if (e.data && e.data.type === "moonlight-stream-close") closeInline();
  });
  $("btn-close-modal").addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

  (async () => {
    await Promise.all([loadState(), loadHosts(), pollStreams()]);
    renderHosts();
    render();
    if (typeof setInterval === "function") {
      setInterval(pollStreams, 2000);
      setInterval(() => { if (currentView === "service") pollService(); }, 5000);
    }
  })();
})();
