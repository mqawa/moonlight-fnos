/* 本项目自有串流 HUD：只读延迟/统计与返回控制面板；所有可编辑参数均在管理面板中按机器保存。上游代码未改动 */
(function () {
  "use strict";
  if (window.__mlControlsLoaded) return;
  window.__mlControlsLoaded = true;

  const q = new URLSearchParams(location.search);
  const showLatency = q.get("latency") !== "0";
  const showNativeUi = q.get("nativeUi") === "1";

  const css = document.createElement("style");
  css.textContent = `
:root {
  --mlc-bg: #ffffff; --mlc-fg: #1d2129; --mlc-muted: #6b7280;
  --mlc-line: #e4e7ec; --mlc-surface: #f5f6f8; --mlc-accent: #2563eb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --mlc-bg: #171c24; --mlc-fg: #edf2f8; --mlc-muted: #93a1b5;
    --mlc-line: #2b3442; --mlc-surface: #1f2631; --mlc-accent: #3b82f6;
  }
}
/* 默认隐藏上游蓝黑色边缘按钮与侧边栏，可在面板设置中开启 */
body.ml-hide-native-ui #sidebar-root { display: none !important; }
/* 上游弹窗、菜单、通知统一改为面板配色，不再出现蓝黑色块 */
.video-stats { display: none !important; }
.modal-content, .context-menu-background, #notification-list > * {
  background: var(--mlc-bg) !important; color: var(--mlc-fg) !important;
  border: 1px solid var(--mlc-line) !important; border-radius: 12px !important;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .22) !important;
  backdrop-filter: none !important; font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif !important;
}
.sidebar-content {
  background: var(--mlc-bg) !important; border: 1px solid var(--mlc-line) !important;
  border-radius: 12px !important; box-shadow: 0 12px 32px rgba(0, 0, 0, .22) !important;
  backdrop-filter: none !important; color: var(--mlc-fg) !important;
}
.sidebar-content button { color: var(--mlc-fg) !important; }
.mlc-hud {
  position: fixed; top: 14px; right: 14px; z-index: 99999;
  display: flex; align-items: center; gap: 8px;
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.mlc-pill {
  height: 32px; padding: 0 12px; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center;
  background: var(--mlc-bg); color: var(--mlc-fg);
  border: 1px solid var(--mlc-line); border-radius: 9px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, .14);
  font-size: 12px; line-height: 1; white-space: nowrap;
  opacity: .72; transition: opacity .15s ease;
}
.mlc-pill:hover, .mlc-pill:focus-visible, .mlc-pill.mlc-active { opacity: 1; }
.mlc-badge { cursor: pointer; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.mlc-back { cursor: pointer; font-size: 13px; }
.mlc-card {
  position: fixed; top: 54px; right: 14px; z-index: 100000;
  width: 268px; max-width: calc(100vw - 28px); box-sizing: border-box; padding: 12px 14px;
  background: var(--mlc-bg); color: var(--mlc-fg);
  border: 1px solid var(--mlc-line); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .24);
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.mlc-card[hidden] { display: none; }
.mlc-card h3 { margin: 0 0 8px; font-size: 14px; font-weight: 600; }
.mlc-stats { padding: 8px 10px; border-radius: 8px; background: var(--mlc-surface); }
.mlc-stat-line { display: flex; justify-content: space-between; gap: 10px; padding: 2px 0; }
.mlc-stat-line span:first-child { color: var(--mlc-muted); }
.mlc-stat-line span:last-child { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.mlc-note { margin: 8px 0 0; color: var(--mlc-muted); font-size: 11px; }
`;
  document.head.appendChild(css);
  document.body.classList.toggle("ml-hide-native-ui", !showNativeUi);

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
    // 上游 stats 默认 enabled=false，只有启用后才每 100ms 采样 transport.relayToClientRttMs 等字段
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

  const hud = document.createElement("div");
  hud.className = "mlc-hud";

  const badge = document.createElement("button");
  badge.className = "mlc-pill mlc-badge";
  badge.type = "button";
  badge.title = "查看实时统计";
  badge.hidden = true;

  const backBtn = document.createElement("button");
  backBtn.className = "mlc-pill mlc-back";
  backBtn.type = "button";
  backBtn.textContent = "返回控制面板";

  hud.append(badge, backBtn);

  const card = document.createElement("div");
  card.className = "mlc-card";
  card.hidden = true;
  const title = document.createElement("h3");
  title.textContent = "实时统计";
  const statsBox = document.createElement("div");
  statsBox.className = "mlc-stats";
  statsBox.textContent = "等待统计数据…";
  const note = document.createElement("p");
  note.className = "mlc-note";
  note.textContent = "串流参数请在管理面板中按机器设置并保存。";
  card.append(title, statsBox, note);
  document.body.append(hud, card);

  badge.addEventListener("click", (e) => {
    e.stopPropagation();
    card.hidden = !card.hidden;
    badge.classList.toggle("mlc-active", !card.hidden);
    if (!card.hidden) refreshStats();
  });
  card.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => { if (!card.hidden) { card.hidden = true; badge.classList.remove("mlc-active"); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !card.hidden) { e.stopPropagation(); card.hidden = true; badge.classList.remove("mlc-active"); } }, true);

  backBtn.addEventListener("click", () => {
    if (window.top !== window.self) {
      try { window.parent.postMessage({ type: "moonlight-stream-close" }, window.location.origin); } catch (_) {}
      return;
    }
    const prefix = location.pathname.replace(/\/stream\.html.*$/, "") || "/app/moonlight";
    window.location.replace(prefix + "/panel");
  });

  function refreshStats() {
    const flat = flatten(readStats());
    const rtt = flat.relayToClientRttMs;
    if (showLatency && typeof rtt === "number") {
      badge.textContent = "延迟 " + Math.round(rtt) + " ms";
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    if (card.hidden) return;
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

  refreshStats();
  setInterval(refreshStats, 400);
})();
