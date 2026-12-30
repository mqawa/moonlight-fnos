# Moonlight for fnOS

> **声明**：本项目由 AI 编写（WorkBuddy / 腾讯混元 Hy），架构与实现决策由项目维护者人工审查与确认。

在飞牛 OS 上运行原生 Moonlight 客户端：通过飞牛统一网关，在浏览器中串流局域网的 Sunshine / Foundation Sunshine 主机，提供应用式管理面板、站点收藏与可选的串流打开方式。

## 特性

- **原生 FPK，非 Docker**：安装后在飞牛桌面保留应用图标，点击即进入管理面板。
- **统一网关直连**：外部远程访问只需飞牛自身的 HTTPS/WSS 入口，无需为串流额外映射 UDP 端口或单独配置证书。
- **管理面板**：主页收藏网格、主机管理（添加 / PIN 配对 / 串流设置 / 删除）、设置（默认打开方式与全局串流默认参数）。
- **参数跟随主机**：在「主机管理」点击对应主机的「设置」，即可按主机单独保存码率、帧率（15 档预设 + 自定义）、分辨率（720p / 1080p / 1440p / 4K 均标注像素，另支持原生与自定义宽高）、HDR、延迟角标，持久化到 `${TRIM_PKGVAR}/panel.json`；未单独设置时继承全局默认，可随时「恢复全局默认」。
- **打开方式可选**：浏览器新标签页（推荐）或面板内应用窗口；每个收藏可单独覆盖全局默认。
- **图标与标题统一**：串流页签复用桌面应用图标，标题显示「主机名 | 收藏名」。
- **真实网络延迟**：右上角显示上游 WebSocket Ping/Pong 测得的真实网络往返延迟（客户端 ↔ 飞牛 NAS，非渲染延迟），点击可展开客户端 ↔ NAS、主机 ↔ NAS 延迟与编码/分辨率；获取不到时自动隐藏。不启用上游统计浮层，不改动上游原生界面配色。
- **原生控制栏可关闭**：默认使用 Moonlight 自带的「隐藏侧边栏按钮（悬停时显示）」设置，鼠标移到屏幕边缘即可唤出；也可在「设置」中切换为常显。
- **活动串流与强制断开**：有串流页打开或正在连接时，顶栏出现「活动串流」计数；点开可按条查看「连接中 / 串流中」、已持续时长，并直接断开单条或全部串流（切断适配层 WebSocket 两端，上游与 Sunshine 随之释放会话）。
- **服务状态与端口配置**：顶栏「服务状态」显示 `moonlight-web-stream` 运行状态、后端与适配层 PID、监听端口、运行时长和最近日志；可修改内部回环端口并只重启后端，适配层不中断、面板仍能返回结果。
- **卸载可选保留数据**：飞牛应用中心卸载时通过向导选择「保留配置卸载」或「完全卸载」，默认保留；命令行卸载不带向导变量时也默认保留。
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

产物输出到 `dist/moonlight_<版本号>_<架构>.fpk`。**语义版本号只在真正发布 GitHub Release 时更新**；发布前的本地包为内部版本，`src/manifest` 保持已发布的语义版本 `0.1.2`，打包时临时追加内部 build 后缀 `-<N>`（例如 `0.1.2-1`，`fnpack` 仅允许 `x.y.z` 或 `x.y.z-<整数>`），打包后自动恢复 manifest。当前已发布产物为 `moonlight_0.1.2_x86.fpk`，最新内部产物为 `moonlight_0.1.2-1_x86.fpk`。

| 支持项 | 说明 |
| --- | --- |
| 已发布 Release | `v0.1.2`（内测 / Pre-release）；`v0.1.1`、`v0.1.0`（内测） |
| 当前内部版本 | `0.1.2-1`（尚未发布到 GitHub） |
| 支持架构 | `x86`（飞牛平台大类；内置 Linux x86_64 / amd64 musl 静态二进制，非 32 位） |
| 最低飞牛 OS 版本 | `1.1.3100` |
| 依赖应用 | `python312` |

> `platform` 是飞牛 FPK 清单的平台大类，合法值仅 `x86` / `arm` / `loongarch` / `risc-v` / `all`（`fnpack` 会强制校验，写 `x64` / `x86_64` / `amd64` 会直接打包失败），因此 `x86` 不表示 32 位。包内上游二进制为 ELF64 x86_64 静态链接 musl，产物名中的 `_x86` 与该字段保持一致。

前置条件：

- 飞牛 OS（已安装 `python312` 应用）
- 局域网内已运行 Foundation Sunshine / Sunshine 的主机

1. 从本仓库 [Releases](https://github.com/mqawa/moonlight-fnos/releases) 下载对应版本的 `.fpk` 文件。
2. 在飞牛应用中心安装该 FPK。
3. 从桌面图标打开面板（入口 `/app/moonlight/panel`）。

> **升级说明**：在飞牛应用中心安装更高版本号的 FPK 即可直接更新，无需卸载；收藏、设置与配对凭据保存在 `${TRIM_PKGVAR}`，升级后保留。内部 build 后缀 `-N` 在 SemVer 中低于正式版 `x.y.z`；从正式版 `0.1.2` 改装 `0.1.2-1` 等内部包，或本机曾装过开发期 `0.1.3`–`0.1.6` 的高版本内部包再装 `0.1.2`，飞牛会判为降级，需先在应用中心卸载一次再安装（数据目录保留，不会丢失配对与收藏）。

> **卸载说明**：应用中心卸载时会弹出向导，可选择「保留配置卸载」（默认，保留 `${TRIM_PKGVAR}` 下的收藏、配对、串流设置与日志，重装后继续可用）或「完全卸载」（按路径护栏仅清理本应用运行数据，不触碰数据共享目录）。命令行或系统内部卸载不带向导变量时同样默认保留。

## 快速开始

1. 进入 **主机管理 → 添加主机**，填写 Windows 主机的局域网 IP 与 HTTP 端口（默认 `47989`；不是 `47990`，也不是 `localhost`）。
2. 点击新主机的 **配对**，面板显示 4 位 PIN。
3. 在 Windows 的 Foundation Sunshine 桌面控制面板，或访问 `https://localhost:47990` 的「PIN 码 / 客户端与配对」页面，输入该 PIN 并点击 **发送**（不会自动弹窗）。
4. 配对成功后点击 **添加收藏**，选择主机与应用（如 `Desktop`）。
5. 回到 **主页** 点击收藏卡片启动串流。

打开方式可在 **设置** 中全局切换，也可在收藏的「编辑」里单独指定「跟随全局默认 / 新标签 / 应用内窗口」。浏览器拦截弹窗时会自动降级为应用内窗口。

串流画质与性能参数在 **主机管理 → 对应主机的「设置」** 中按主机保存，主机卡片会直接显示当前生效的码率、帧率与分辨率；如需改回全局值，点击「恢复全局默认」。原生控制栏与延迟角标开关在 **设置** 中调整（控制栏默认为悬停显示）。

有串流页打开（包括「正在连接」卡住的情况）时，顶栏会出现 **活动串流** 计数；点开后可查看每条串流的状态与时长，点击 **断开** 或 **全部断开** 可强制终止，无需回到卡住的串流标签页手动关闭。

顶栏 **服务状态** 用于监控 `moonlight-web-stream`：显示运行状态、监听端口、进程 PID、运行时长与最近日志。**后端监听端口** 只是内部回环端口（外部访问仍走统一网关），修改后自动重启后端，当前串流会中断、适配层不重启；**重启后端** 可单独执行，无需在飞牛应用中心启停整个应用。

## 构建与打包

源码位于 `src/`，根目录 `build.ps1` 负责版本与打包：默认构建内部版本（语义版本取 `src/manifest`，自动追加 `-<N>`，打包后恢复 manifest）；只有指定 `-Version x.y.z` 才是真实发布模式，更新语义版本并写入 `src/manifest`。

```
.
├── build.ps1                # 打包脚本
├── dist/                    # 打包产物目录（已 gitignore）
│   └── moonlight_<ver>_<arch>.fpk
├── LICENSE                  # GPL-3.0 全文
├── THIRD-PARTY-NOTICES.md   # 上游组件与许可声明
└── src/                     # FPK 源内容（manifest / app / cmd / config / 图标）
```

在 PowerShell 中运行：

| 命令 | 说明 |
| --- | --- |
| `.\build.ps1` | 内部构建：语义版本保持 `0.1.2`，自动递增 `-N` 打包；manifest 打包后恢复 |
| `.\build.ps1 -Build 7` | 内部构建并指定 build 编号为 `7` |
| `.\build.ps1 -KeepVersion` | 同默认内部构建（跳过交互） |
| `.\build.ps1 -Version 0.1.3` | **真实发布模式**：将 `src/manifest` 语义版本更新为 `0.1.3`，无内部后缀 |
| `.\build.ps1 -Version 0.1.3 -Fnpack <路径>` | 真实发布并手动指定 `fnpack.exe` |

脚本会自动查找 `fnpack.exe`（PATH、项目根目录、`_tools` 或 `%USERPROFILE%\WorkBuddy\spaces` 下）；打包源固定为 `src`，产物按 manifest 中的版本与架构输出到 `dist/moonlight_<版本号>_<架构>.fpk`，并在控制台显示支持版本、最低飞牛 OS 版本与支持架构。根目录的 `LICENSE` 与 `THIRD-PARTY-NOTICES.md` 是唯一维护源，脚本打包前会自动把两者合并写入 `src/LICENSE`，使 FPK 内随附完整许可文本与第三方声明。

## 开源许可与致谢

本项目以 **GPL-3.0-or-later** 开源，详见 [LICENSE](LICENSE)。

内置上游组件 **Moonlight Web Stream v3.1.1**（<https://github.com/MrCreativ3001/moonlight-web-stream>，GPL-3.0-or-later）的预编译二进制与前端资源；本项目对 `stream.html` / `stream.js` 的修改、其他静态链接依赖及上游对应源码获取方式，均记录在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

相关上游项目：[Moonlight](https://moonlight-stream.org/) · [Sunshine](https://github.com/LizardByte/Sunshine) · [moonlight-web-stream](https://github.com/MrCreativ3001/moonlight-web-stream)
