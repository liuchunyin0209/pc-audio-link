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
- 手机端是网页 PWA，可「添加到主屏幕」，无需安装 APK。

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
2. 手机与电脑在**同一 Wi-Fi** 时，直接扫桌面端二维码（使用局域网地址），或手动打开 `http://<电脑IP>:7801` 输入 6 位配对码；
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
| 统计 | 两端 | 码率、丢包、抖动、缓冲、链路（直连 P2P / 中继隧道） |

音质与延迟：Opus 立体声，最高 160 kbps，桌面端 `minptime=10`，手机端缓冲约 60 ms；一般局域网延迟 60–120 ms，跨网 150–300 ms。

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
   - 电脑端用 WebCodecs 把系统声音编码成 Opus（48 kHz 立体声，约 128 kbps）；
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
- 更新后需要重新打开手机页面：新打包的 exe 自带新版前端；用源码跑的只需刷新页面；
- 若仍被系统杀掉：设置 → 应用 → Chrome（或已安装的 PWA）→ 电量使用 → 改为**无限制**，并关闭省电模式；
- 页面上的「保持屏幕常亮」开关默认开启；如果手动改了省电模式，锁屏仍可能断；
- 浏览器标签页与添加到主屏幕的 PWA 用的是同一个 Chrome 内核，不是“应用模式”导致的问题。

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
```

输出 `PASS: 系统声音已从桌面端推流到手机端 mode=p2p/relay …` 即正常；桌面端单独自检可用 `npm.cmd run desktop` 后观察页面上的电平条。

## 安全说明

- 配对码 6 位数字，有效期 12 小时，同一房间同时只服务一台手机；对配对尝试做了简单的 IP 级限流；
- 信令服务只转发 SDP/ICE，不接触媒体数据；
- 通过隧道暴露时，任何人拿到配对码都可连接，**不要公开分享**；用完点「停止共享」即可让配对码立即失效（房间会保留至过期，但桌面端断开后手机无法推流）。

## 已知限制

- 仅推系统混音，不支持“只推某个应用的声音”（需虚拟声卡或 Windows 进程级环回）；
- 手机端为网页，锁屏后安卓可能限制后台网络，建议保持屏幕常亮或允许 Chrome 后台运行；
- 中继模式需要隧道保持在线，且音频要经过 Cloudflare，建议不超过 160 kbps 码率；
- 未做代码签名，exe 在其他电脑首次运行可能被 SmartScreen 拦截。

## License

[MIT](LICENSE) © liuchunyin0209
