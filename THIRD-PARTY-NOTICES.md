# 第三方组件与许可声明 / Third-Party Notices

本项目 `moonlight-fnos` 整体以 **GNU GPL-3.0-or-later** 授权，全文见 `LICENSE`。
本项目内置了上游开源程序的编译产物与前端资源，以下为归属、许可、修改记录与对应源码获取方式。

## 1. Moonlight Web Stream（上游核心程序）

- 上游项目：<https://github.com/MrCreativ3001/moonlight-web-stream>
- 使用版本：`v3.1.1`，发布资产 `moonlight-web-x86_64-unknown-linux-musl.tar.gz`
- 上游许可：**GPL-3.0-or-later**（上游仓库 `LICENSE`）
- 包含文件：`src/app/runtime/web-server`、`src/app/runtime/static/*`
- 本项目对上游文件的修改：
  - `src/app/runtime/static/stream.html`：页签标题支持 `title` 查询参数；favicon 指向本应用图标 `/app/moonlight/icon.png`；按 `sidebar` 查询参数写入上游原生设置 `mlSettings.hideSidebarButton`（悬停显示 / 常显，不改动上游样式）；修正上游失效的 `resources/moonlight.svg` 路径并移除重复图标链接；新增本项目自有的会话标记脚本（为上游 WebSocket 连接附加 `mlsid` 查询参数并在 `pagehide` 时通知适配层，用于面板展示活动串流与强制断开，不改动上游逻辑）；末尾引入本项目自有的 `./ml-controls.js` 以提供真实网络延迟 HUD 与返回控制面板入口，不改动上游原生界面样式。
  - `src/app/runtime/static/stream.js`：连接完成后的标题赋值改为尊重自定义标题（`window.__mlTitle`），避免覆盖为 `Stream: <app>`；关闭串流/正常结束时的退出逻辑改为返回本应用控制面板 `E("/panel")`（顶层标签页直接跳转，解决移动端 `window.close()` 无效导致停留在原页的问题），应用内 iframe 则向父窗口发送 `moonlight-stream-close` 消息由其关闭串流层。
  - 其余上游文件保持不变。
- 对应源码（Corresponding Source）获取：
  - <https://github.com/MrCreativ3001/moonlight-web-stream/archive/refs/tags/v3.1.1.tar.gz>
  - 或 `git clone --branch v3.1.1 https://github.com/MrCreativ3001/moonlight-web-stream.git`（含 `.gitmodules` 子模块）
  - 本项目自身全部源码（含上述修改、适配层与面板）在本仓库公开。

## 2. 静态链接于 `web-server` 的上游依赖

| 组件 | 来源 | 许可 |
| --- | --- | --- |
| moonlight-common-rust (`a61d76c`) | <https://github.com/MrCreativ3001/moonlight-common-rust> | GPL-3.0-or-later |
| moonlight-common-c | <https://github.com/moonlight-stream/moonlight-common-c> | GPL-3.0-or-later |
| webrtc-rs / rtc `0.21.5` | <https://github.com/webrtc-rs/webrtc> | BSD-3-Clause |
| rustls `0.23` / aws-lc-rs | <https://github.com/rustls/rustls>、<https://github.com/aws/aws-lc-rs> | Apache-2.0 / ISC |
| actix-web、tokio、serde 等 Rust crate | crates.io | MIT / Apache-2.0 等 GPLv3 兼容许可 |

完整依赖与精确版本见上游 v3.1.1 的 `Cargo.toml` 与 `Cargo.lock`。
Python 3.12 运行环境由飞牛 OS 的 `python312` 应用提供，不属于本包分发内容。

## 3. 本项目自有内容

- `src/app/server.py`、`src/app/panel/*`、`src/app/runtime/static/ml-controls.js`、`src/cmd/*`、`src/config/*`、`build.ps1`、应用图标及文档由本项目作者编写，按 GPL-3.0-or-later 一并开源。
- 应用图标为本应用原创绘制；新标签页与面板的 favicon 通过 `/app/moonlight/icon.png` 直接复用桌面入口图标，无需额外维护独立图标文件。

## 4. 再分发义务

重新分发本项目的源码、FPK 或二进制时，请随附 `LICENSE` 与 `THIRD-PARTY-NOTICES.md`，保留上游版权、许可声明与本文件中的源码获取信息，并保持衍生作品在 GPL-3.0-or-later 下开放源码。
