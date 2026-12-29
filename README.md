# Moonlight for fnOS

在飞牛 OS 上运行原生 Moonlight 客户端：通过飞牛统一网关，在浏览器中串流局域网的 Sunshine / Foundation Sunshine 主机，提供应用式管理面板、站点收藏与可选的串流打开方式。

## 特性

- **原生 FPK，非 Docker**：安装后在飞牛桌面保留应用图标，点击即进入管理面板。
- **统一网关直连**：外部远程访问只需飞牛自身的 HTTPS/WSS 入口，无需为串流额外映射 UDP 端口或单独配置证书。
- **管理面板**：主页收藏网格、主机管理（添加 / PIN 配对 / 删除）、设置（默认打开方式、码率、帧率、分辨率、HDR）。
- **打开方式可选**：浏览器新标签页（推荐）或面板内应用窗口；每个收藏可单独覆盖全局默认。
- **图标与标题统一**：串流页签复用桌面应用图标，标题显示收藏名称。
- **WebSocket 传输**：固定使用 `dataTransport=websocket`，兼容统一网关只转发 HTTP/WebSocket 的限制。

## 工作原理

```
外部浏览器
  → 飞牛统一网关  /app/moonlight
  → ${TRIM_APPDEST}/app.sock
  → app/server.py（认证直通与 HTTP/WS 字节级代理 + 面板 API）
  → 127.0.0.1:8080  moonlight-web-stream v3.1.1
  → Foundation Sunshine / Sunshine
```

网关注入的 `X-Trim-Userid` 透传为上游所需的 `X-Forwarded-User`，并剥离客户端伪造的同名头；面板收藏与配对数据保存在 `${TRIM_PKGVAR}`，与程序文件分离。

## 安装

前置条件：

- 飞牛 OS（已安装 `python312` 应用）
- 局域网内已运行 Foundation Sunshine / Sunshine 的主机

1. 从本仓库 [Releases](https://github.com/mqawa/moonlight-fnos/releases) 下载 `moonlight.fpk`。
2. 在飞牛应用中心安装该 FPK。
3. 从桌面图标打开面板（入口 `/app/moonlight/panel`）。

> **升级说明**：同 `appname` 的 FPK 不支持就地覆盖升级（会报 `10236`）。升级时请先卸载再全新安装；收藏、设置与配对凭据保存在 `${TRIM_PKGVAR}`，不会因卸载丢失。

## 快速开始

1. 进入 **主机管理 → 添加主机**，填写 Windows 主机的局域网 IP 与 HTTP 端口（默认 `47989`；不是 `47990`，也不是 `localhost`）。
2. 点击新主机的 **配对**，面板显示 4 位 PIN。
3. 在 Windows 的 Foundation Sunshine 桌面控制面板，或访问 `https://localhost:47990` 的「PIN 码 / 客户端与配对」页面，输入该 PIN 并点击 **发送**（不会自动弹窗）。
4. 配对成功后点击 **添加收藏**，选择主机与应用（如 `Desktop`）。
5. 回到 **主页** 点击收藏卡片启动串流。

打开方式可在 **设置** 中全局切换，也可在收藏的「编辑」里单独指定「跟随全局默认 / 新标签 / 应用内窗口」。浏览器拦截弹窗时会自动降级为应用内窗口。

## 构建与打包

源码位于 `src/`，根目录 `build.ps1` 负责更新版本号并打包：

```
.
├── build.ps1                # 打包脚本
├── moonlight.fpk            # 打包产物
├── LICENSE                  # GPL-3.0 全文
├── THIRD-PARTY-NOTICES.md   # 上游组件与许可声明
└── src/                     # FPK 源内容（manifest / app / cmd / config / 图标）
```

在 PowerShell 中运行：

| 命令 | 说明 |
| --- | --- |
| `.\build.ps1` | 显示当前版本，提示输入新版本号（回车保持当前版本），更新 `src/manifest` 后打包 |
| `.\build.ps1 -Version 1.1.7` | 跳过输入，直接设为指定版本并打包 |
| `.\build.ps1 -KeepVersion` | 跳过输入，保持当前版本打包 |
| `.\build.ps1 -Version 1.1.7 -Fnpack <路径>` | 手动指定 `fnpack.exe` |

脚本会自动查找 `fnpack.exe`（PATH、项目根目录、`_tools` 或 `%USERPROFILE%\WorkBuddy\spaces` 下）；打包源固定为 `src`，产物输出到根目录 `moonlight.fpk`。根目录的 `LICENSE` 与 `THIRD-PARTY-NOTICES.md` 是唯一维护源，脚本打包前会自动把两者合并写入 `src/LICENSE`，使 FPK 内随附完整许可文本与第三方声明。

## 已知限制与排障

- **复制串流 URL 到其他浏览器提示 invalid token**：会话凭证不跨浏览器共享，且新串流连接会终止同主机同应用的旧会话，原窗口随之显示 `The stream connection was lost`。Foundation Sunshine 同一时间只维护一个活动视频会话，不支持两个窗口并行观看同一路画面；切换浏览器或窗口时请先关闭原串流。
- **串流结束后显示器分辨率不恢复**：由 Foundation Sunshine 的会话策略决定，需在 Foundation 桌面 GUI 开启「自动结束串流」（最后一个视频客户端断开时才结束串流并恢复显示器）；「断开后同时结束应用」按是否需要关闭远端程序自行开启。
- **仅 WebSocket 传输**：飞牛统一网关不转发 UDP，因此不使用 WebRTC/UDP 直连模式；手柄、键盘锁定、WebCodecs 等特性需要浏览器安全上下文（HTTPS）。
- **配对失败**：确认主机 IP 可达、HTTP 端口为 `47989`，并在 Foundation Sunshine 页面输入面板显示的 PIN 后点击「发送」。

## 开源许可与致谢

本项目以 **GPL-3.0-or-later** 开源，详见 [LICENSE](LICENSE)。

内置上游组件 **Moonlight Web Stream v3.1.1**（<https://github.com/MrCreativ3001/moonlight-web-stream>，GPL-3.0-or-later）的预编译二进制与前端资源；本项目对 `stream.html` / `stream.js` 的修改、其他静态链接依赖及上游对应源码获取方式，均记录在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

相关上游项目：[Moonlight](https://moonlight-stream.org/) · [Sunshine](https://github.com/LizardByte/Sunshine) · [moonlight-web-stream](https://github.com/MrCreativ3001/moonlight-web-stream)
