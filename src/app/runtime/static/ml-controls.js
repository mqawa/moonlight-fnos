/* 本项目自有的串流内设置与延迟显示；上游 moonlight-web-stream 代码未改动 */
(function () {
  "use strict";
  if (window.__mlControlsLoaded) return;
  window.__mlControlsLoaded = true;

  const q = new URLSearchParams(location.search);
  const showLatency = q.get("latency") !== "0";

  const css = document.createElement("style");
  css.textContent = `
:root { --mlc-bg: #ffffff; --mlc-fg: #1f2430; --mlc-muted: #667085; --mlc-line: #e4e7ec; --mlc-accent: #2563eb; }
@media (prefers-color-scheme: dark) {
  :root { --mlc-bg: #1c212b; --mlc-fg: #eef1f6; --mlc-muted: #98a2b3; --mlc-line: #333b4a; --mlc-accent: #60a5fa; }
}
.mlc-toggle {
  position: fixed; top: 14px; right: 14px; z-index: 99999;
  width: 36px; height: 36px; padding: 0; border: 0; border-radius: 10px;
  display: flex; align-items: center; justify-content: center;
  background: rgba(18, 22, 30, .62); color: #fff; font-family: inherit; line-height: 1;
  cursor: pointer; opacity: .42; transition: opacity .15s ease, background .15s ease;
  backdrop-filter: blur(6px); touch-action: manipulation;
}
.mlc-toggle svg { display: block; width: 18px; height: 18px; }
.mlc-toggle:hover, .mlc-toggle:focus-visible, .mlc-toggle.mlc-active { opacity: 1; background: rgba(18, 22, 30, .86); }
.mlc-badge {
  position: fixed; top: 18px; right: 58px; z-index: 99999;
  height: 28px; padding: 0 10px; border-radius: 8px; box-sizing: border-box;
  display: flex; align-items: center;
  background: rgba(18, 22, 30, .62); color: #d8f5ff;
  font: 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
  pointer-events: none; backdrop-filter: blur(6px); white-space: nowrap;
}
.video-stats { display: none !important; }
body.mlc-raw-stats .video-stats {
  display: block !important; position: fixed; top: 58px; left: 14px; z-index: 99998;
  max-width: calc(100vw - 28px); max-height: 60vh; overflow: auto;
  margin: 0; padding: 10px 12px; border-radius: 10px;
  background: rgba(18, 22, 30, .78); color: #d8f5ff; white-space: pre;
  font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  pointer-events: auto;
}
.mlc-panel {
  position: fixed; top: 58px; right: 14px; z-index: 100000;
  width: 304px; max-width: calc(100vw - 28px); max-height: calc(100vh - 80px); overflow-y: auto;
  box-sizing: border-box; padding: 14px;
  background: var(--mlc-bg); color: var(--mlc-fg);
  border: 1px solid var(--mlc-line); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .28);
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.mlc-panel[hidden] { display: none; }
.mlc-panel h3 { margin: 0 0 10px; font-size: 14px; font-weight: 600; }
.mlc-stats { margin: 0 0 12px; padding: 8px 10px; border-radius: 8px; background: rgba(127, 127, 127, .10); }
.mlc-stat-line { display: flex; justify-content: space-between; gap: 10px; padding: 1px 0; }
.mlc-stat-line span:last-child { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.mlc-label { display: block; margin: 8px 0 4px; color: var(--mlc-muted); font-size: 12px; }
.mlc-field { width: 100%; box-sizing: border-box; height: 32px; padding: 0 8px; border: 1px solid var(--mlc-line); border-radius: 8px; background: transparent; color: var(--mlc-fg); font-size: 13px; }
.mlc-row { display: flex; gap: 8px; }
.mlc-row > * { flex: 1; min-width: 0; }
.mlc-actions { display: flex; gap: 8px; margin-top: 12px; }
.mlc-btn {
  flex: 1; height: 32px; border: 1px solid var(--mlc-line); border-radius: 8px;
  background: transparent; color: var(--mlc-fg); cursor: pointer; font-size: 13px;
}
.mlc-btn.primary { background: var(--mlc-accent); border-color: var(--mlc-accent); color: #fff; }
.mlc-btn:disabled { opacity: .6; cursor: wait; }
.mlc-note { margin: 10px 0 0; color: var(--mlc-muted); font-size: 11px; }
`;
  document.head.appendChild(css);

  const badge = document.createElement("div");
  badge.className = "mlc-badge";
  badge.hidden = true;
  badge.textContent = "";

  const toggle = document.createElement("button");
  toggle.className = "mlc-toggle";
  toggle.type = "button";
  toggle.title = "串流设置";
  toggle.setAttribute("aria-label", "串流设置");
  toggle.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';

  const panel = document.createElement("div");
  panel.className = "mlc-panel";
  panel.hidden = true;

  const statsBox = document.createElement("div");
  statsBox.className = "mlc-stats";
  statsBox.textContent = "等待统计数据…";

  const LABELS = {
    relayToClientRttMs: "网络延迟",
    hostToRelayRttMs: "主机往返",
    hostToRelayRttVarianceMs: "延迟抖动",
    currentFps: "当前帧率",
    framesDecoded: "已解码帧",
    framesDropped: "丢帧",
    packetsLost: "丢包",
    packetsReceived: "收到包",
    nackCount: "重传请求",
    pliCount: "关键帧请求",
    codec: "编码",
    resolution: "分辨率",
    audioContextBaseLatencyMs: "音频基础延迟",
    audioContextOutputLatencyMs: "音频输出延迟",
  };
  const ORDER = ["relayToClientRttMs", "currentFps", "resolution", "framesDropped", "packetsLost", "audioContextOutputLatencyMs"];

  function getUpstreamStats() {
    const app = window.app;
    const stream = app && typeof app.getStream === "function" ? app.getStream() : null;
    const stats = stream && typeof stream.getStats === "function" ? stream.getStats() : null;
    // 上游统计器默认 enabled=false，只有启用后才会每 100ms 采样 getStats() 填充 statsData
    if (stats && typeof stats.setEnabled === "function" &&
        (!stats.isEnabled || !stats.isEnabled())) {
      stats.setEnabled(true);
    }
    return stats;
  }

  function readStats() {
    const stats = getUpstreamStats();
    return stats && typeof stats.getCurrentStats === "function" ? stats.getCurrentStats() : null;
  }

  function flatten(raw) {
    const out = {};
    if (!raw) return out;
    for (const group of ["transport", "video", "audio"]) {
      const obj = raw[group];
      if (obj && typeof obj === "object") {
        for (const k of Object.keys(obj)) {
          if (!(k in out) || (out[k] === undefined || out[k] === null)) out[k] = obj[k];
        }
      }
    }
    return out;
  }

  function fmt(key, val) {
    if (val === null || val === undefined || val === "") return "";
    if (typeof val === "number" && key.endsWith("Ms")) return Math.round(val) + " ms";
    return String(val);
  }

  function refreshStats() {
    const flat = flatten(readStats());
    const rtt = flat.relayToClientRttMs;
    if (showLatency && typeof rtt === "number") {
      badge.textContent = "延迟 " + Math.round(rtt) + " ms";
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    const keys = ORDER.filter((k) => fmt(k, flat[k]));
    for (const k of Object.keys(flat)) {
      if (keys.length >= 8) break;
      if (!keys.includes(k) && fmt(k, flat[k]) && (k in LABELS || k.endsWith("Ms"))) keys.push(k);
    }
    if (!keys.length) { statsBox.textContent = "等待统计数据…"; return; }
    statsBox.textContent = "";
    for (const k of keys) {
      const line = document.createElement("div");
      line.className = "mlc-stat-line";
      const name = document.createElement("span");
      name.textContent = LABELS[k] || k;
      const value = document.createElement("span");
      value.textContent = fmt(k, flat[k]);
      line.append(name, value);
      statsBox.appendChild(line);
    }
  }

  const title = document.createElement("h3");
  title.textContent = "串流设置";

  function field(label, control) {
    const wrap = document.createElement("div");
    const lab = document.createElement("label");
    lab.className = "mlc-label";
    lab.textContent = label;
    wrap.append(lab, control);
    return wrap;
  }

  const bitrate = document.createElement("input");
  bitrate.className = "mlc-field";
  bitrate.type = "number";
  bitrate.min = "1000";
  bitrate.max = "150000";
  bitrate.step = "1000";
  bitrate.value = q.get("bitrate") || "10000";

  const fps = document.createElement("select");
  fps.className = "mlc-field";
  for (const v of [30, 60, 90, 120]) {
    const o = document.createElement("option");
    o.value = String(v);
    o.textContent = v + " FPS";
    fps.appendChild(o);
  }
  fps.value = q.get("fps") || "60";

  const size = document.createElement("select");
  size.className = "mlc-field";
  for (const [v, label] of [["native", "原生"], ["720p", "720p"], ["1080p", "1080p"], ["1440p", "1440p"], ["4k", "4K"], ["custom", "自定义"]]) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    size.appendChild(o);
  }
  size.value = q.get("videoSize") || "1080p";

  const customRow = document.createElement("div");
  customRow.className = "mlc-row";
  const width = document.createElement("input");
  width.className = "mlc-field";
  width.type = "number";
  width.min = "320";
  width.max = "7680";
  width.value = q.get("videoSizeCustom.width") || "1920";
  const height = document.createElement("input");
  height.className = "mlc-field";
  height.type = "number";
  height.min = "240";
  height.max = "4320";
  height.value = q.get("videoSizeCustom.height") || "1080";
  customRow.append(width, height);
  const customWrap = field("自定义宽 × 高", customRow);

  const hdr = document.createElement("select");
  hdr.className = "mlc-field";
  for (const [v, label] of [["false", "关闭"], ["true", "开启"]]) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    hdr.appendChild(o);
  }
  hdr.value = q.get("hdr") === "true" ? "true" : "false";

  function syncCustom() { customWrap.hidden = size.value !== "custom"; }
  size.addEventListener("change", syncCustom);
  syncCustom();

  const actions = document.createElement("div");
  actions.className = "mlc-actions";
  const applyBtn = document.createElement("button");
  applyBtn.className = "mlc-btn primary";
  applyBtn.type = "button";
  applyBtn.textContent = "应用并重连";
  const rawBtn = document.createElement("button");
  rawBtn.className = "mlc-btn";
  rawBtn.type = "button";
  rawBtn.textContent = "详细统计";
  actions.append(applyBtn, rawBtn);

  const foot = document.createElement("div");
  foot.className = "mlc-actions";
  const backBtn = document.createElement("button");
  backBtn.className = "mlc-btn";
  backBtn.type = "button";
  backBtn.textContent = "返回控制面板";
  foot.appendChild(backBtn);

  const note = document.createElement("p");
  note.className = "mlc-note";
  note.textContent = "调整参数后将重新建立串流连接，当前画面会短暂中断。";

  panel.append(title, statsBox,
    field("码率 (kbps)", bitrate),
    field("帧率", fps),
    field("分辨率", size), customWrap, field("HDR", hdr),
    actions, foot, note);
  document.body.append(badge, toggle, panel);

  function setOpen(open) {
    panel.hidden = !open;
    toggle.classList.toggle("mlc-active", open);
  }
  toggle.addEventListener("click", (e) => { e.stopPropagation(); setOpen(panel.hidden); });
  panel.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => { if (!panel.hidden) setOpen(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) { e.stopPropagation(); setOpen(false); } }, true);

  rawBtn.addEventListener("click", () => {
    // 只切换上游原始统计浮层的可见性，不能调用上游 toggle 关闭采样（否则延迟角标会停更）
    const on = !document.body.classList.contains("mlc-raw-stats");
    document.body.classList.toggle("mlc-raw-stats", on);
    rawBtn.textContent = on ? "隐藏详细统计" : "详细统计";
  });

  backBtn.addEventListener("click", () => {
    if (window.top !== window.self) {
      try { window.parent.postMessage({ type: "moonlight-stream-close" }, window.location.origin); } catch (_) {}
      return;
    }
    const prefix = location.pathname.replace(/\/stream\.html.*$/, "") || "/app/moonlight";
    window.location.replace(prefix + "/panel");
  });

  applyBtn.addEventListener("click", () => {
    const b = Math.min(150000, Math.max(1000, Number(bitrate.value) || 10000));
    const f = Number(fps.value) || 60;
    const s = size.value;
    const w = Math.min(7680, Math.max(320, Number(width.value) || 1920));
    const h = Math.min(4320, Math.max(240, Number(height.value) || 1080));
    const useHdr = hdr.value === "true";

    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("mlSettings") || "{}") || {}; } catch (_) {}
    saved.bitrate = b;
    saved.fps = f;
    saved.videoSize = s;
    saved.hdr = useHdr;
    if (s === "custom") saved.videoSizeCustom = { width: w, height: h };
    try { localStorage.setItem("mlSettings", JSON.stringify(saved)); } catch (_) {}

    const p = new URLSearchParams(location.search);
    p.set("bitrate", String(b));
    p.set("fps", String(f));
    p.set("videoSize", s);
    p.set("hdr", String(useHdr));
    if (s === "custom") {
      p.set("videoSizeCustom.width", String(w));
      p.set("videoSizeCustom.height", String(h));
    } else {
      p.delete("videoSizeCustom.width");
      p.delete("videoSizeCustom.height");
    }
    applyBtn.disabled = true;
    applyBtn.textContent = "正在重连…";
    window.location.replace(location.pathname + "?" + p.toString());
  });

  refreshStats();
  setInterval(refreshStats, 400);
})();
