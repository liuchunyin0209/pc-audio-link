# PC Audio Link

<p align="center">
  <img src="desktop/assets/icon.png" width="112" alt="PC Audio Link" />
</p>

把 Windows 台式机的**系统声音**，通过 WebRTC 低延迟推送到安卓手机，再用手机已连接的**蓝牙耳机**播放。

适用场景：台式机没有蓝牙模块（或蓝牙不支持音频），但手机有蓝牙且能连耳机，手机和电脑又**不一定在同一个内网**。

```
┌──────────────────────────── Windows 台式机 ────────────────────────────┐
│                                                                        │
│  Windows 系统声音                                                       │
│       │ WASAPI 环回采集（Electron / Chromium）                           │
│       ▼                                                                 │
│  桌面端 (Electron)  ── WebSocket 信令 ──►  信令服务 (Node.js)  ◄── HTTPS ──┐
│       │                                        ▲                        │ │
│       │  WebRTC 音频（Opus，P2P 或 TURN 中继）  │ 房间码/扫码             │ │
│       └────────────────────────────────────────┼──────────────────────┐ │ │
│                                                │                      │ │ │
└────────────────────────────────────────────────┼──────────────────────┼─┘ │
                                                 │                      │   │
                                    Cloudflare Tunnel（可选）            │   │
                                                 │                      ▼   │
                                          ┌──────┴──────┐        安卓手机 Chrome
                                          │   公网域名   │        （PWA 页面）
                                          └─────────────┘              │
                                                                       ▼
                                                              蓝牙耳机（A2DP）
```

- **媒体音频优先走 P2P**：WebRTC 直连，连不通时自动切「隧道中继」（音频经信令隧道转发），保证手机用 4G/5G 也能出声；
- 手机端只接收音频、不采集麦克风，所以没有回声问题；
- 手机端可只用网页 PWA（免安装）；推荐使用 Android App，支持息屏 / 锁屏 / 切后台继续播放。

## 下载

- 最新 Release：<https://github.com/liuchunyin0209/pc-audio-link/releases/latest>
- Windows 桌面端：`PC-Audio-Link-win32-x64.zip`（解压后双击 `PCAudioLink.exe`，内置信令服务与隧道）
- 安卓 App：`PC-Audio-Link-debug.apk`（debug 签名，Android 7.0+）

> 仓库当前为私有：Release 下载需要仓库协作者权限；如需对外分发，可将仓库改为公开或使用其他发布渠道。

## 目录结构

```
project/
├─ scripts/
│  ├─ launch.js            # 一键启动：服务 + 隧道 + 桌面端（开发态）
│  ├─ tunnel.js            # 单独启动隧道（带自动降级）
│  ├─ tunnel-lib.js        # 隧道供应商实现（cloudflared/serveo/localhost.run）
│  └─ pack.js              # 打包 Windows 便携版 exe
├─ server/                 # 信令 + 配对服务，同时托管手机端 PWA
│  ├─ src/index.js         # 房间、WebSocket 信令、中继转发、ICE 配置
│  ├─ public/              # 手机端页面（index.html / app.js / style.css / sw.js）
│  ├─ .env.example         # 环境变量示例
│  └─ Dockerfile
├─ desktop/                # 桌面端 Electron（系统声音采集 + 推流）
│  ├─ main.js              # 主进程（环回音频采集、单实例、打包模式内置服务/隧道）
│  ├─ assets/icon.png      # 应用图标
│  └─ renderer/            # 界面 + WebRTC 推流 / 隧道中继逻辑
├─ tools/cloudflared.exe   # 打包时内置的隧道客户端
└─ package.json            # 根脚本（setup / launch / dev / e2e / tunnel / dist）
```

## 快速开始

### 方式 A：直接用 exe（最省事，无需 Node）

已经构建好的便携版：

```
dist\PC Audio Link-win32-x64\PCAudioLink.exe
```

双击即可：自动启动内置信令服务 → 建公网隧道 → 打开窗口并自动填入地址 → 自动开始共享；关闭窗口全部退出。

首次运行 Windows 防火墙会弹窗，选「专用网络」允许；新打包的 exe 可能被 SmartScreen 拦一下，选「仍要运行」。

### 方式 B：源码运行（需要 Node 18+，Windows 10/11）

```powershell
git clone https://github.com/liuchunyin0209/pc-audio-link.git
cd pc-audio-link
.\start.cmd
```

`start.cmd` 会一键完成：

1. 检查并安装缺失依赖；
2. 启动信令服务；
3. 自动创建公网隧道（cloudflared → serveo → localhost.run 依次降级）；
4. 打开桌面端，**自动把隧道地址填入「手机访问地址」并自动开始共享**（如环境要求确认，点一下按钮即可）；
5. 关闭桌面端窗口 = 服务与隧道全部停止。

手动启动（开发时常用）：

```powershell
npm.cmd run setup
npm.cmd run launch     # 等价于一键启动；或 npm.cmd run dev 只起服务+桌面端
```

> 若 PowerShell 提示「无法加载文件 …npm.ps1，因为在此系统上禁止运行脚本」，**不是项目问题**，是 Windows 执行策略限制了 npm 的 ps1 包装脚本。任选一种处理：
> - 把命令里的 `npm` 换成 `npm.cmd`（最简单，不改系统设置）；
> - 或直接双击项目根目录的 `start.cmd`；
> - 或一次性放宽当前用户策略（需重开终端）：`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。
>
> 另外注意命令要在项目目录 `d:\project` 下执行，不要在你的用户目录 `C:\Users\lenovo` 下运行。

#### 2. 启动

```powershell
npm.cmd run dev
```

等价于分别运行：

```powershell
npm.cmd run server    # 信令服务，监听 7801
npm.cmd run desktop   # 桌面端窗口
```

### 3. 配对

1. 桌面端点击「开始共享系统声音」；
2. **在家（同一 Wi-Fi）扫左侧「同一 Wi-Fi」二维码**，手机访问的是局域网地址，延迟最低且支持无损；出门用流量时扫右侧「外网 / 4G」二维码（走隧道）；
3. 手机页面点「连接电脑」，几秒后开始播放。

> 同一内网时，Windows 防火墙需要放行 7801 端口（首次运行 Node 时系统会弹窗，选「专用网络」允许即可）。

### 4. 跨网络（推荐：Cloudflare Tunnel）

手机和电脑不在同一网络时，用一个免费隧道把信令服务暴露到公网，同时获得 HTTPS（PWA、WebRTC 都需要安全上下文）。

```powershell
# 安装一次（推荐，但非必需）
winget install --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements

# 每次使用时启动隧道（保持窗口运行）
npm.cmd run tunnel
```

`npm run tunnel` 会自动按顺序尝试三种供应商，前一个失败就自动降级，无需手动切换：

| 顺序 | 供应商 | 依赖 | 说明 |
| --- | --- | --- | --- |
| 1 | Cloudflare 快速隧道 | cloudflared | 速度最好；出口 IP 繁忙时会返回 `429` 限流 |
| 2 | serveo | Windows 自带 OpenSSH | 免账号，域名形如 `https://xxxx.serveousercontent.com` |
| 3 | localhost.run | Windows 自带 OpenSSH | 免账号，域名形如 `https://xxxx.app.lhr.life` |

也可以强制指定：`node scripts/tunnel.js serveo`。

> 没有 winget 也可以用便携版：下载 `cloudflared-windows-amd64.exe` 改名为 `cloudflared.exe` 放到项目的 `tools\` 目录，启动脚本会自动找到它。

1. 把该 https 域名填入桌面端「手机访问地址」输入框（也可写入 `server/.env` 的 `PUBLIC_BASE_URL`，或启动服务时设置环境变量）；
2. 点击「开始共享系统声音」，二维码/链接就会指向这个公网域名；
3. 手机（可切到 4G/5G）扫码打开即可。

关于隧道域名，实测有几点需要注意：

- **`429` 不是旧域名没关**：Cloudflare 快速隧道按网络出口 IP 限流，校园网/公司网出口共享，容易碰到；脚本已自动降级到 SSH 隧道；
- **新域名需要约 1 分钟全球生效**，刚出来就去访问可能报错，等一会儿再试；
- 部分公司/校园内网 DNS 会拦截或解析不到 `*.trycloudflare.com`，这是**电脑本机**的问题，不影响手机；验证时直接用手机（可切 4G）打开该链接即可；
- 每次重开隧道域名都会变，换域名后要回到桌面端重新点一次「开始共享」，二维码才会更新；
- SSH 隧道（serveo / localhost.run）免费版速度一般，适合应急；日常优先用 Cloudflare。

## 使用说明

| 操作 | 位置 | 说明 |
| --- | --- | --- |
| 开始 / 停止共享 | 桌面端 | 停止后配对码失效 |
| 输入配对码 | 手机端 | 也可通过 `?c=123456` 链接自动填好 |
| 音量 / 静音 | 手机端 | 只影响手机播放音量 |
| 测试耳机 | 手机端 | 播一段提示音，确认蓝牙输出正确 |
| 屏幕常亮 | 手机端 | 关闭可省电；安卓后台播放一般不受影响 |
| 低延迟模式 | 手机端 | 中继缓冲 120ms → 50ms，延迟明显降低；弱网下可能卡顿 |
| 音质档位 | 桌面端 | Opus 160/256/320 kbps，或无损 PCM 48kHz/16bit（仅建议局域网） |
| 统计 | 两端 | 码率、丢包、抖动、缓冲、链路（直连 P2P / 中继隧道） |

音质与延迟：Opus 立体声 48 kHz，码率可在桌面端选 160 / 256 / 320 kbps（默认 320，听歌推荐）；桌面端 `minptime=10` 且关闭降噪/AGC/回声消除，手机端缓冲约 60 ms；一般局域网延迟 60–120 ms，跨网 150–300 ms。

## 音质说明

- **采样率固定 48 kHz**：WebRTC/Opus 的标准采样率就是 48 kHz，流媒体音乐（44.1/48 kHz）不会被降级；无损 PCM 档同样保持 48 kHz（不升采样），96/192 kHz 高解析仍不支持。
- **码率可调**：桌面端设置页可选 160 / 256 / 320 kbps（Opus）或 **无损 PCM 48kHz/16bit**。Opus 320 kbps 立体声已接近透明。
- **无损 PCM 模式**：完全不经编码，PCM 48kHz/16bit **优先走 WebRTC DataChannel 点对点直传（P2P，实测 1536 kbps）**；打洞失败时自动回退到本机 WebSocket 中继（同样约 1.5 Mbps，约 691 MB/小时，跨公网隧道不推荐）。两端均建议同一局域网；为避免小包突发，桌面端按 ~40ms 合包发送（约 20 包/秒）并关闭 TCP Nagle；手机端检测到欠载会自动加大缓冲（最多 +300ms），稳定后缓慢回落。手机端副标题会显示「无损模式」；链路格显示「P2P · 无损」或「无损 PCM」。
- **采集端不做音频后处理**：已关闭降噪、自动增益、回声消除，避免动态被压、高频细节被削。
- **真正的瓶颈通常在蓝牙**：A2DP 的 SBC/AAC 编码会二次有损压缩（SBC ≈ 229~328 kbps）；即使链路无损，耳机支持的编码也决定了最终听感。要追求高保真，优先用支持 LDAC / aptX Adaptive 的耳机。
- 实测：同一局域网 P2P 模式下，测试音可稳定跑到 260–320 kbps；无损 PCM 模式实测 ≈1534 kbps。

## 安卓原生壳（可选，解决息屏停播）

`android/` 是一个极简原生壳，用于替代浏览器/微信内置浏览器：

- **WebView** 加载同一套 PWA 页面（配对码、无损、Opus、统计全部复用）
- **无损音频由原生 AudioTrack 播放**：PCM 通过 JSBridge（`PCLinkNative.postPcm`）交给 Java `PcmPlayer`，固定 48kHz/16bit/立体声 + USAGE_MEDIA，蓝牙从第一秒就走 A2DP；队列上限约 500ms，实测延迟几十毫秒，也避开了 WebView 重采样造成的变调与启动卡顿
- **双节点二维码**：两张码都同时携带局域网与外网地址，手机按当前网络自动探测选路；Wi-Fi ⇄ 4G / 内外网切换时自动换节点重连
- **息屏/锁屏/切后台原生接管（无损）**：息屏、仅锁屏未解锁、或切换到其他 App 时，由前台服务内的 Java WebSocket 客户端接管接收 PCM（不经 WebView），解锁/回前台后自动交还网页并回到 P2P 无损；接管期间网页禁止任何自动重连；页面提供开关，默认开启
- **保活辅助**：首页提供「电池优化：设为无限制」入口；从最近任务划掉 App 时若仍在播放则继续保持前台服务
- **外网节点保活**：桌面端定期检查隧道就绪状态，失效时清空外网码并提示，同时自动重建隧道；首页提供「刷新外网节点」按钮一键重建；隧道供应商按 cloudflared → localhost.run → serveo 降级，429 快速切供应商
- **媒体卡片联动**：通知栏/锁屏显示「电脑声音 · PC Audio Link」播放卡片，支持播放/暂停/停止；主动断开或播放器关闭会同步移除卡片，卡片被删除时也会停止播放
- **前台服务 + 部分唤醒锁 + Wi-Fi 高性能锁 + 音频焦点**：锁屏后不被系统回收，通知栏常驻「正在播放电脑声音」
- **扫码连接**：原生首页与播放页均有扫码入口；扫码页已锁竖屏，不会有横屏闪动
- **离线保护 / 节点重载**：上次节点不可达或页面加载失败时自动回原生首页（不再白屏），可直接选择已保存的内网/外网节点一键重载并自动连接，无需重新扫码
- 长按屏幕可修改电脑地址；返回键退出前确认
- 无 Google 服务依赖（ZXing 扫码），国产机型可用
- 应用图标与桌面端同源（mipmap 自适应多尺寸导出）
- 保活：媒体前台服务 + CPU 部分唤醒锁 + **Wi-Fi 高性能锁** + 音频焦点；MIUI/澎湃机型还需在系统设置里把本应用的省电策略设为「无限制」并允许自启动
- 页面顶部会自动注入状态栏安全区（CSS 变量），避免被状态栏遮挡

构建（需 Android Studio / SDK）：

```powershell
cd android
$env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'
.\gradlew.bat :app:assembleDebug
# 产物: app\build\outputs\apk\debug\app-debug.apk
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

> 模拟器里访问电脑的地址用 `http://10.0.2.2:7801`；真机用局域网 IP 或隧道域名。
> `android/gradle.properties` 里的代理配置（127.0.0.1:10808）为本机环境，换机器请删除或修改。

## 桌面端打包（exe）

```powershell
npm.cmd run dist
```

产物：`dist\PC Audio Link-win32-x64\`，其中 `PCAudioLink.exe` 就是可执行文件（整包约 190MB，含 Electron 运行时、信令服务、cloudflared 隧道客户端与图标）。

打包版与 `start.cmd` 的区别：

| | `start.cmd` | 打包 exe |
| --- | --- | --- |
| 需要 Node.js | 需要 | **不需要** |
| 启动方式 | 脚本编排：node server + electron + tunnel | 单进程管理：主进程内置启动同样三个组件 |
| 图标 | 命令行窗口 | 独立应用图标（窗口 + exe 文件） |
| 分发 | 拷贝整个项目 | 拷贝 `dist\...\` 文件夹（或压缩包） |
| 使用场景 | 开发、改代码 | 日常使用、给不装 Node 的电脑 |

实质上运行的是同一套东西：Electron 窗口 + 本地 7801 信令服务 + 隧道；exe 只是把这三者打包并由主进程统一管理（`before-quit` 自动回收子进程）。

注意：

- 输出是**便携文件夹**而不是安装包：可以整个目录拷走/压缩，删掉即卸载；
- 未做代码签名，SmartScreen 首次会拦一下；
- 重新打包不会影响 `dist` 里旧版本以外的项目文件；如需清理直接删 `dist` 即可。

## 连接模式：P2P 直连 / 隧道中继

建立配对后，电脑端会先尝试 WebRTC 打洞（P2P）：

1. **局域网 / NAT 类型友好的网络**：1～2 秒内建立直连，延迟最低（典型 60～120 ms）；
2. **手机走 4G/5G、校园网、公司网**：运营商侧多为对称 NAT（CGNAT），UDP 打洞普遍失败。电脑端给出 **6 秒宽限期**，仍未连通就自动切换到「隧道中继」：
   - 电脑端用 WebCodecs 把系统声音编码成 Opus（48 kHz 立体声，码率跟随桌面端音质设置，最高 320 kbps）；
   - 注：选「无损 PCM」时不会走 Opus/音频轨，改用 WebRTC DataChannel 直传裸 PCM；打洞失败后才回退到这条 WebSocket 中继。
   - 音频帧经已建立的 WebSocket 信令隧道（Cloudflare）转发到手机；
   - 手机端 Opus 解码后用 Web Audio 平滑播放（约 120 ms 抖动缓冲）；
   - 额外延迟约 100～300 ms，取决于隧道线路。

两端界面「链路」格子会显示当前模式：`直连 P2P` / `中继隧道`。

> 中继模式的前提是**隧道开着**（手机能打开网页就说明通）。此时手机无需与电脑同网，也无需依赖公共 TURN。

### 手机切换网络时会怎样

- 会短暂断音（约 2～5 秒），随后自动重连，**配对码不变、不需重新扫码**；
- 传输模式自适应：4G ↔ Wi-Fi 切换后，同网时回「直连 P2P」，蜂窝网时回「中继隧道」；
- 手机端监听 `online/offline` 与网络类型变化事件，切换时立即重连，不干等 TCP 超时；
- 若上一轮已是中继，重连后 P2P 尝试窗口从 6 秒缩短到 2.5 秒，恢复更快；
- 切到无网络环境时会持续重试，恢复联网后自动恢复播放。

### 为什么迅雷/BT 能 P2P，这里却常常打洞失败？

两者对“P2P”的要求不一样：

- **迅雷 / BT / P2P 流媒体**：客户端只需要**主动连出去**，对端通常是公网做种端、CDN 节点或已做过端口映射的设备。即使你自己不被别人连，下载也完全正常——校园网里的 BT 其实常常是“半残”的。
- **WebRTC 音频**：需要双方**同时**建立双向 UDP 通道。手机 4G/5G 几乎都在运营商对称 NAT（CGNAT）后，每个目标分配不同外部端口；电脑又在校园/公司 NAT 后，往往还禁 UDP。两边 STUN 学到的端口都对不上，打洞必然失败。

不同链路的延迟参考：

| 链路 | 典型延迟 | 触发条件 |
| --- | --- | --- |
| 局域网直连 | 60～120 ms | 同一 Wi-Fi |
| IPv6 直连 | 80～200 ms | 双方都有公网 IPv6 且防火墙放行 |
| 自建 TURN（UDP 中继） | 120～250 ms | 有公网 VPS 并配好 coturn |
| 隧道中继（默认兜底） | 300～600 ms | 手机 4G/5G、对称 NAT |
| 隧道中继 + 低延迟模式 | 250～450 ms | 手机端打开「低延迟模式」，缓冲 50ms |

想尽量回到 P2P，可以看桌面端状态卡片里新增的**候选诊断行**：

- `候选: host 3 / srflx 1；IPv6: 2 个；协议: udp` —— 说明电脑侧有 IPv6，手机 4G 若也有 IPv6，有机会直连；
- `候选: host 2 / srflx 0；IPv6: 无` —— 典型校园网/严格 NAT + 禁 UDP，P2P 基本无望，中继是唯一可行路径；
- 想稳定拿到低延迟，最实用的是自建 coturn（见下一节），走 TURN 的 UDP 中继，比 WebSocket 隧道快很多。

## 网络打通细节（TURN）

WebRTC 先尝试 P2P（STUN 打洞）。若双方都在对称 NAT / 运营商级 NAT 后，打洞失败就需要 TURN 中继：

- 默认内置了公共 TURN（`openrelay.metered.ca`），**仅作应急**，可能限速或失效；
- 长期使用建议自建 coturn，然后在 `server/.env` 配置：

```ini
TURN_URLS=turn:你的服务器:3478,turns:你的服务器:5349
TURN_USERNAME=pclink
TURN_PASSWORD=改成强密码
```

coturn 最小启动示例（服务器需放行 3478/udp、3478/tcp、5349/tcp 及 49152-65535/udp）：

```bash
docker run -d --network host --name coturn \
  coturn/coturn -n \
  --lt-cred-mech --user=pclink:改成强密码 \
  --realm=pclink --no-cli \
  --min-port=49152 --max-port=65535
```

也可以在云端直接跑服务端：`docker build -t pclink ./server`，`docker run -p 7801:7801 -e PUBLIC_BASE_URL=... pclink`。

## 排障

**系统声音采集失败 / 没有声音**
- 确认 Windows 有可用的输出设备（扬声器或 3.5mm 输出），并**不要静音**：WASAPI 环回采集的是输出端点的混音，静音或音量为 0 时可能采到静音；
- 检查桌面端底部电平条是否有跳动——有跳动说明采集正常，问题在传输或手机端；
- 若装过虚拟声卡（VB-Cable 等），可在「设置 → 系统 → 声音」确认默认输出设备。

**手机打开页面白屏 / 无法连接**
- 跨网络必须用隧道提供的 **https** 域名（`http://` 公网地址浏览器会限制）；
- 局域网模式检查防火墙 7801 端口是否放行；
- 桌面端「信令服务地址」要填 `http://127.0.0.1:7801`（本机运行时）。

**能连上但没声音**
- 手机已连接蓝牙耳机后，在「测试耳机」里确认声音走耳机；
- 页面提示「点击继续播放」时点一下（浏览器自动播放策略）；
- 手机上划看通知栏媒体卡片，确认没有暂停。

**手机黑屏/锁屏后没声音**
- 中继模式已改为通过 `<audio>` 元素出声：Chrome 会把它当成“正在播放媒体”，锁屏后继续播放并出现媒体通知（旧版纯 Web Audio 会被挂起，已修复）；
- **重要：局域网 http 地址不是安全上下文**，`Wake Lock`（屏幕常亮）在这种页面不可用，页面会直接显示提示；想息屏长时间听，要么手动保持亮屏，要么改用 **https 隧道地址** 打开（此时 Opus 档适用，无损不建议走隧道）；
- **微信内置浏览器（X5/WebView）基本不支持可靠的网页后台音频**，长听请用 Chrome/Edge，并「添加到主屏幕」；
- 更新后需要重新打开手机页面：新打包的 exe 自带新版前端；用源码跑的只需刷新页面；
- 若仍被系统杀掉：设置 → 应用 → Chrome（或已安装的 PWA）→ 电量使用 → 改为**无限制**，并关闭省电/省流量模式；部分机型还需要在 Wi-Fi 高级设置里开启「休眠时保持网络连接」；
- 页面上的「保持屏幕常亮」开关默认开启（仅 https 可用）；
- 已做自动恢复：媒体被系统暂停后会尝试重播，回到前台会自动 resume；若仍无声，点一下「重新连接」；
- 浏览器标签页与添加到主屏幕的 PWA 用的是同一个 Chrome 内核，不是“应用模式”导致的问题；彻底可靠的息屏播放需要原生 App 的前台服务，当前版本未提供。

**连接不稳定 / 一直显示“正在建立”**
- 先看状态卡片里的**候选**行与「链路」格子：显示「中继隧道」说明 P2P 没打通、已自动走兜底链路，属于预期行为；
- `IPv6: 无` 且 `srflx 0` 基本宣告 P2P 不可行（对称 NAT / 禁 UDP）；
- 若手机用 4G/5G 且长时间无声音，检查手机浏览器是否过旧（中继解码需要 WebCodecs，Chrome/Edge 94+）；
- 公司/校园网常禁 UDP，这种情况一定走中继，不会影响可用性，只是延迟略高。

**蓝牙延迟偏大**
- 这是 A2DP 编码本身的延迟（约 150–250 ms），耳机支持 aptX LL / LC3 可明显降低；
- 视频场景可在手机端把缓冲调低（当前已默认 60 ms）。

## 自检 / 开发测试

仓库自带一个真正的端到端测试：开两个窗口分别扮演电脑和手机，验证「系统声音采集 → 配对 → 信令 → WebRTC → 手机端收到音频包」，并在电脑端播放 660Hz 测试音、检查手机端码率与音频电平。

```powershell
# 终端 1：先起服务
npm.cmd run server

# 终端 2：跑端到端测试（约 15 秒，自动退出）
npm.cmd run e2e

# 强制走隧道中继再测一次（验证 4G 场景的兜底链路）
npm.cmd --prefix desktop run e2e:relay

# 模拟桌面端采集卡死（停掉当前采集轨道），验证采集心跳自动重新采集并恢复推流
npm.cmd --prefix desktop run e2e:stall
```

输出 `PASS: 系统声音已从桌面端推流到手机端 mode=p2p/relay …` 即正常；桌面端单独自检可用 `npm.cmd run desktop` 后观察页面上的电平条。

## 安全说明

- 配对码 6 位数字，有效期 12 小时，同一房间同时只服务一台手机；对配对尝试做了简单的 IP 级限流；
- 信令服务只转发 SDP/ICE，不接触媒体数据；
- 通过隧道暴露时，任何人拿到配对码都可连接，**不要公开分享**；用完点「停止共享」即可让配对码立即失效（房间会保留至过期，但桌面端断开后手机无法推流）。

## 已知限制

- 仅推系统混音，不支持“只推某个应用的声音”（需虚拟声卡或 Windows 进程级环回）；
- 手机端为网页，锁屏后安卓可能限制后台网络，建议保持屏幕常亮或允许 Chrome 后台运行；
- 中继模式需要隧道保持在线，且音频要经过 Cloudflare；320 kbps 听歌约 144 MB/小时，流量受限时降到 160 或 256；
- 无损 PCM（≈1.5 Mbps）依赖本机中继，仅建议局域网使用，且受手机端缓冲与 Wi-Fi 稳定性影响。
- 未做代码签名，exe 在其他电脑首次运行可能被 SmartScreen 拦截。

## License

[MIT](LICENSE) © liuchunyin0209
