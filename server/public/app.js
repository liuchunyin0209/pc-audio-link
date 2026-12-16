'use strict'

/* PC Audio Link - 手机端（PWA）
 * 只接收音频，不采集麦克风，因此没有回声问题。
 */

const $ = (sel) => document.querySelector(sel)

const el = {
  net: $('#netState'),
  viewConnect: $('#viewConnect'),
  viewStream: $('#viewStream'),
  codeInput: $('#codeInput'),
  btnConnect: $('#btnConnect'),
  btnScanConnect: $('#btnScanConnect'),
  btnScan: $('#btnScan'),
  btnToneConnect: $('#btnToneConnect'),
  btnTone: $('#btnTone'),
  btnReconnect: $('#btnReconnect'),
  btnDisconnect: $('#btnDisconnect'),
  takeoverRow: $('#takeoverRow'),
  nativeTakeover: $('#nativeTakeover'),
  streamState: $('#streamState'),
  subState: $('#subState'),
  secureHint: $('#secureHint'),
  orb: $('#orb'),
  audio: $('#audio'),
  volume: $('#volume'),
  volLabel: $('#volLabel'),
  btnMute: $('#btnMute'),
  wakeLock: $('#wakeLock'),
  lowLatency: $('#lowLatency'),
  resume: $('#btnResume'),
  toast: $('#toast'),
  stBitrate: $('#stBitrate'),
  stLoss: $('#stLoss'),
  stJitter: $('#stJitter'),
  stBuffer: $('#stBuffer'),
  stRoute: $('#stRoute'),
  stUptime: $('#stUptime')
}

const state = {
  ws: null,
  pc: null,
  code: '',
  iceServers: [],
  wanted: false,
  retryTimer: null,
  pendingCandidates: [],
  remoteSet: false,
  statsTimer: null,
  prevBytes: 0,
  prevTs: 0,
  connectedAt: 0,
  wakeLock: null,
  muted: false,
  lastVolume: 1,
  lowLatency: false,
  // 双节点：局域网 / 外网地址，扫码时一并带入，可按网络自动切换
  nodes: { lan: '', wan: '' },
  baseUrl: '',
  autoConnect: false,
  // 隧道中继播放（P2P 打不通时由电脑端切换过来）
  relay: { active: false, decoder: null, codec: 'opus', pcm: null, ctx: null, gain: null, nextTime: 0, bytes: 0, frames: 0, prevBytes: 0, prevTs: 0, ts: 0, extraBuffer: 0, underruns: 0, lastUnderrunAt: 0, via: 'ws' },
  // 无损 P2P 数据通道
  pcmCh: null
}

// ---------- 小工具 ----------
let toastTimer = null
function toast (text, ms = 2600) {
  el.toast.textContent = text
  el.toast.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), ms)
}

function setNet (text, cls) {
  el.net.textContent = text
  el.net.className = 'net' + (cls ? ' ' + cls : '')
}

function setStreamState (text, sub = '') {
  el.streamState.textContent = text
  el.subState.textContent = sub
}

function setOrb (mode) {
  el.orb.className = 'orb' + (mode ? ' ' + mode : '')
}

function formatBytesRate (bytes, seconds) {
  if (!bytes || !seconds) return '—'
  const kbps = Math.round((bytes * 8) / seconds / 1000)
  return kbps + ' kbps'
}

function formatDuration (ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// ---------- 音频播放 ----------
function tryPlay () {
  const p = el.audio.play()
  if (p && typeof p.catch === 'function') {
    p.then(() => el.resume.classList.add('hidden'))
      .catch(() => el.resume.classList.remove('hidden'))
  }
}

el.resume.addEventListener('click', () => {
  tryPlay()
  el.resume.classList.add('hidden')
})

function bindRemoteStream (stream) {
  el.audio.srcObject = stream
  tryPlay()
}

// 耳机测试音：确认 Android 当前的媒体输出确实是蓝牙耳机
let toneCtx = null
function playTestTone () {
  try {
    toneCtx = toneCtx || new (window.AudioContext || window.webkitAudioContext)()
    if (toneCtx.state === 'suspended') toneCtx.resume()
    const now = toneCtx.currentTime
    const osc = toneCtx.createOscillator()
    const gain = toneCtx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(660, now)
    osc.frequency.setValueAtTime(880, now + 0.22)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.03)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.5)
    osc.connect(gain).connect(toneCtx.destination)
    osc.start(now)
    osc.stop(now + 0.55)
  } catch (err) {
    toast('测试音播放失败：' + err.message)
  }
}

// ---------- 音量 ----------
function clampVolume (value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1
}
function currentVolume () {
  return clampVolume(Number(el.volume.value) / 100)
}
function saveVolumeState () {
  try {
    localStorage.setItem('pclink.volume', String(currentVolume()))
    localStorage.setItem('pclink.lastVolume', String(state.lastVolume || 1))
  } catch { /* ignore */ }
}
function applyVolume (value) {
  const v = clampVolume(value)
  state.muted = v === 0
  el.audio.volume = v
  if (state.relay && state.relay.native) {
    try { window.PCLinkNative && window.PCLinkNative.setVolume(v) } catch { /* ignore */ }
  }
  el.volume.value = String(Math.round(v * 100))
  el.volLabel.textContent = Math.round(v * 100) + '%'
  el.btnMute.textContent = v === 0 ? '取消静音' : '静音'
}
// 幂等的静音/取消静音：不要把 play/pause 做成 toggle（重复收到同一事件会反转状态）
function setMutedState (nextMuted) {
  if (nextMuted) {
    if (currentVolume() > 0) state.lastVolume = currentVolume()
    applyVolume(0)
  } else {
    if (currentVolume() > 0) { state.muted = false; return }
    applyVolume(state.lastVolume || 1)
  }
  saveVolumeState()
}

el.volume.addEventListener('input', () => {
  const v = clampVolume(Number(el.volume.value) / 100)
  if (v > 0) state.lastVolume = v
  applyVolume(v)
  saveVolumeState()
})

el.btnMute.addEventListener('click', () => setMutedState(!state.muted))

// ---------- 低延迟参数 ----------
// 普通模式：120ms 缓冲，抗抖动；低延迟模式：50ms 缓冲
// PCM 无损：起始直接垫 280ms，避开蓝牙编码/路由切换与网络爬升期
function relayTiming () {
  if (state.lowLatency) return { target: 0.05, maxDrift: 0.3, minAnchor: 0.01 }
  if (state.relay && state.relay.codec === 'pcm') return { target: 0.28, maxDrift: 0.8, minAnchor: 0.01 }
  return { target: 0.12, maxDrift: 0.6, minAnchor: 0.01 }
}

function applyLowLatency () {
  el.lowLatency.checked = state.lowLatency
  if (state.pc) tuneReceiver(state.pc)
  // 中继模式正在播放时，立即调整缓冲
  if (state.relay.active && state.relay.ctx) {
    const { target } = relayTiming()
    state.relay.nextTime = state.relay.ctx.currentTime + target
  }
}

// ---------- 屏幕常亮 ----------
async function acquireWakeLock () {
  if (!el.wakeLock.checked) return
  if (!('wakeLock' in navigator)) return
  try {
    state.wakeLock = await navigator.wakeLock.request('screen')
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null })
  } catch { /* 用户可能拒绝或省电模式 */ }
}

async function releaseWakeLock () {
  if (state.wakeLock) {
    try { await state.wakeLock.release() } catch { /* ignore */ }
    state.wakeLock = null
  }
}

el.wakeLock.addEventListener('change', () => {
  if (el.wakeLock.checked) acquireWakeLock()
  else releaseWakeLock()
})

el.lowLatency.addEventListener('change', () => {
  state.lowLatency = el.lowLatency.checked
  try { localStorage.setItem('pclink.lowLatency', state.lowLatency ? '1' : '0') } catch { /* ignore */ }
  applyLowLatency()
  toast(state.lowLatency ? '已开启低延迟模式（约 50ms 缓冲）' : '已切换普通模式（约 120ms 缓冲）')
})

// 后台保活：息屏/切后台回来时尽量把播放拉起来
document.addEventListener('visibilitychange', () => {
  if (!state.wanted) return
  if (document.visibilityState === 'visible') {
    acquireWakeLock()
    ensurePlaying()
    // 亮屏且原生接管已释放：信令断了就主动恢复会话（多次重试，等接管结束）
    let tries = 0
    const tryReconnect = () => {
      tries++
      if (isNativeTakeoverActive()) {
        if (tries < 8) setTimeout(tryReconnect, 500)
        return
      }
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) reconnectNow()
    }
    setTimeout(tryReconnect, 400)
  }
})
window.addEventListener('pageshow', () => { if (state.wanted) ensurePlaying() })

function ensurePlaying () {
  if (!state.wanted) return
  try {
    if (el.audio.srcObject && el.audio.paused) tryPlay()
    if (state.relay.ctx && state.relay.ctx.state === 'suspended') {
      state.relay.ctx.resume().catch(() => {})
    }
  } catch { /* ignore */ }
}

// 系统可能因省电/后台策略暂停媒体元素，自动尝试恢复（不干扰用户主动断开）
el.audio.addEventListener('pause', () => {
  if (!state.wanted) return
  setTimeout(ensurePlaying, 400)
})

// ---------- WebSocket 信令 ----------
function wsUrl () {
  const base = normalizeBase(state.baseUrl || location.origin)
  return base.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws'
}

// 节点地址规范化：只保留 origin，避免把 ?c= 等查询串拼进 /healthz 或 /ws
function normalizeBase (v) {
  if (!v) return ''
  try { return new URL(v).origin } catch { return String(v).replace(/[?#].*$/, '').replace(/\/+$/, '') }
}

// 探测某个节点是否可达（超时 1.5s；App 内优先用原生 TCP 探测，绕开 CORS/混合内容）
function probeBase (base) {
  base = normalizeBase(base)
  if (!base) return Promise.resolve(false)
  if (HAS_NATIVE_PCM) {
    try {
      if (window.PCLinkNative.probeHost) return Promise.resolve(!!window.PCLinkNative.probeHost(base))
    } catch { /* ignore */ }
  }
  return new Promise((resolve) => {
    let done = false
    const finish = (ok) => { if (!done) { done = true; resolve(ok) } }
    const timer = setTimeout(() => finish(false), 1500)
    try {
      fetch(base.replace(/\/+$/, '') + '/healthz', { cache: 'no-store' })
        .then((r) => { clearTimeout(timer); finish(r.ok) })
        .catch(() => { clearTimeout(timer); finish(false) })
    } catch {
      clearTimeout(timer)
      finish(false)
    }
  })
}

// 按当前网络选择最优节点：内网可达优先内网，否则外网
async function pickBase () {
  const lan = normalizeBase(state.nodes && state.nodes.lan)
  const wan = normalizeBase(state.nodes && state.nodes.wan)
  const type = (navigator.connection && navigator.connection.type) || ''
  const order = (type === 'cellular') ? [wan, lan] : [lan, wan]
  for (const base of order) {
    if (base && await probeBase(base)) return base
  }
  return normalizeBase(state.baseUrl) || lan || wan || location.origin
}

// 整页跳转到目标节点（用于 https ↔ http 切换，避开混合内容拦截）
function redirectToNode (base) {
  try {
    const u = new URL(normalizeBase(base))
    u.searchParams.set('c', state.code)
    if (state.nodes.lan) u.searchParams.set('lan', state.nodes.lan)
    if (state.nodes.wan) u.searchParams.set('wan', state.nodes.wan)
    u.searchParams.set('auto', '1')
    console.log('[net] 跳转到节点:', u.toString())
    location.replace(u.toString())
  } catch { /* ignore */ }
}

function send (obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj))
    return true
  }
  return false
}

function openWs () {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  closeWs()

  let ws
  try {
    ws = new WebSocket(wsUrl())
  } catch (err) {
    setNet('连接失败', 'error')
    return
  }
  state.ws = ws
  setNet('连接中…')
  ws.binaryType = 'arraybuffer'

  ws.onopen = () => {
    setNet('在线', 'online')
    send({ t: 'hello', role: 'phone', code: state.code })
  }

  ws.onmessage = (ev) => {
    if (state.ws !== ws) return
    // 二进制帧 = 中继音频（Opus）
    if (ev.data instanceof ArrayBuffer) {
      handleRelayFrame(ev.data)
      return
    }
    let msg
    try { msg = JSON.parse(ev.data) } catch { return }
    handleMessage(msg)
  }

  ws.onclose = () => {
    // 旧连接的关闭事件迟到时忽略，否则会误杀新连接并触发重复重连
    if (state.ws !== ws) return
    state.ws = null
    if (!state.wanted) return
    // 息屏原生接管中：服务端主动踢掉网页连接是预期行为，不要重连也不停原生播放
    if (isNativeTakeoverActive()) {
      setNet('已断开', 'error')
      setStreamState('息屏原生接管中…', '声音由 App 后台直接播放')
      return
    }
    setNet('已断开', 'error')
    if (state.relay.active) stopRelayPlayback()
    setStreamState(state.pc ? '信令断开，音频继续中' : '信令断开，正在重连…')
    scheduleReconnect()
  }

  ws.onerror = () => {
    if (state.ws !== ws) return
    setNet('网络错误', 'error')
  }

  // 内网 WS 4 秒未建立（如 https 页面被混合内容拦截）时自动回退外网节点
  const fallbackTimer = setTimeout(() => {
    if (state.ws !== ws || ws.readyState === WebSocket.OPEN) return
    const origin = normalizeBase(location.origin)
    const wan = normalizeBase(state.nodes && state.nodes.wan)
    if (state.baseUrl !== origin && wan && state.baseUrl !== wan) {
      console.log('[net] 当前节点连接超时，回退外网:', wan)
      state.baseUrl = wan
      openWs()
    }
  }, 4000)
  ws.addEventListener('open', () => clearTimeout(fallbackTimer))
  ws.addEventListener('close', () => clearTimeout(fallbackTimer))
}

function closeWs () {
  const ws = state.ws
  if (!ws) return
  state.ws = null
  // 主动关闭时摘掉事件，避免旧 socket 的 onclose 干扰新会话
  ws.onopen = null
  ws.onmessage = null
  ws.onclose = null
  ws.onerror = null
  try { ws.close() } catch { /* ignore */ }
}

function scheduleReconnect () {
  if (state.retryTimer) return
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null
    if (isNativeTakeoverActive()) return
    if (state.wanted) openWs()
  }, 2000)
}

// 网络切换（Wi-Fi ⇄ 4G）时立即重连，不等 TCP 超时
function forceReconnect (reason) {
  if (!state.wanted) return
  if (isNativeTakeoverActive()) return
  console.log('[net] 立即重连:', reason)
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  if (state.relay.active) stopRelayPlayback()
  closeWs()
  setStreamState('网络切换，正在重连…')
  setTimeout(() => { if (state.wanted && !isNativeTakeoverActive()) openWs() }, 300)
}

// 是否处于息屏原生接管中（此时网页不得重连/选路，否则会把原生踢掉）
function isNativeTakeoverActive () {
  try { return !!(window.PCLinkNative && window.PCLinkNative.isTakeoverActive && window.PCLinkNative.isTakeoverActive()) } catch { return false }
}

// 网络切换（Wi-Fi ⇄ 4G / 内外网）时重新选路并重连
async function handleNetworkChange (reason) {
  if (!state.wanted) return
  if (isNativeTakeoverActive()) return
  const base = await pickBase()
  if (base && state.baseUrl && base !== state.baseUrl) {
    console.log('[net] 切换线路:', state.baseUrl, '->', base)
    // 从 https 外网页面切到 http 内网：整页跳转，避免 ws:// 混合内容被拦
    if (location.protocol === 'https:' && base.startsWith('http:')) {
      redirectToNode(base)
      return
    }
    state.baseUrl = base
    reconnectNow()
    return
  }
  if (base) state.baseUrl = base
  const wsBad = !state.ws || state.ws.readyState !== WebSocket.OPEN
  const pcBad = !state.pc || state.pc.connectionState === 'failed' || state.pc.connectionState === 'disconnected'
  if (wsBad || pcBad) forceReconnect(reason)
}

window.addEventListener('online', () => handleNetworkChange('网络恢复'))
window.addEventListener('offline', () => {
  if (state.wanted) {
    setNet('无网络', 'error')
    setStreamState('设备已离线', '等待网络恢复后自动重连')
  }
})

if (navigator.connection && navigator.connection.addEventListener) {
  navigator.connection.addEventListener('change', () => {
    handleNetworkChange('网络类型变化')
  })
}

// 定时复核线路（部分系统不触发 connection change，兜底内/外网切换）
setInterval(() => {
  if (state.wanted) handleNetworkChange('定时选路')
}, 30000)

// ---------- 信令消息 ----------
function handleMessage (msg) {
  switch (msg.t) {
    case 'hello-ok':
      state.iceServers = msg.iceServers || []
      if (msg.peers && msg.peers.desktop) {
        setStreamState('已配对，正在等待电脑推流…')
      } else {
        setStreamState('已配对，等待电脑端…', '请确认电脑端仍在共享')
      }
      setOrb('wait')
      break

    case 'peer-joined':
      if (msg.role === 'desktop') {
        setStreamState('电脑已上线，正在建立音频…')
      }
      break

    case 'peer-left':
      // 息屏原生接管中：旧网页连接被服务端替换是预期行为，不要拆原生播放
      if (isNativeTakeoverActive()) return
      setStreamState('电脑已断开', '在电脑端重新点击「开始共享」')
      setOrb('')
      teardownPeer()
      stopRelayPlayback()
      break

    case 'relay':
      // 电脑端决定走中继；PCM 流会先发一条 format（真实采样率）
      if (msg.action === 'start') {
        startRelayPlayback(msg.format || {})
      } else if (msg.action === 'format' && state.relay.active && state.relay.codec === 'pcm') {
        const f = msg.format || {}
        state.relay.pcm = { sampleRate: f.sampleRate || 48000, channels: Math.min(2, f.channels || 2) }
        setStreamState('正在播放电脑声音', `无损模式（PCM ${(f.sampleRate || 48000) / 1000}kHz）`)
      }
      break

    case 'signal':
      handleSignal(msg.data)
      break

    case 'error':
      toast(msg.message || '发生错误')
      if (msg.code === 'room_not_found' || msg.code === 'room_expired' || msg.code === 'room_closed' || msg.code === 'replaced') {
        // 息屏接管时被服务端替换的是旧网页连接，不能因此停掉原生播放
        if (isNativeTakeoverActive()) {
          setNet('已断开', 'error')
          return
        }
        setNet('配对失败', 'error')
        setStreamState(msg.message)
        stopAll(false)
      }
      break
  }
}

async function handleSignal (data) {
  if (!data || !data.kind) return

  if (data.kind === 'offer') {
    await handleOffer(data.payload)
    return
  }

  if (data.kind === 'answer') {
    if (state.pc && !state.pc.currentRemoteDescription) {
      try { await state.pc.setRemoteDescription(data.payload) } catch (err) {
        console.warn('setRemoteDescription(answer) 失败', err)
      }
    }
    return
  }

  if (data.kind === 'candidate' && data.payload) {
    if (state.pc && state.remoteSet) {
      try { await state.pc.addIceCandidate(data.payload) } catch { /* ignore */ }
    } else {
      if (state.pendingCandidates.length < 200) state.pendingCandidates.push(data.payload)
    }
  }
}

async function flushCandidates () {
  const list = state.pendingCandidates.splice(0)
  for (const c of list) {
    try { await state.pc.addIceCandidate(c) } catch { /* ignore */ }
  }
}

function teardownPeer () {
  if (state.statsTimer) {
    clearInterval(state.statsTimer)
    state.statsTimer = null
  }
  if (state.pc) {
    try {
      state.pc.getSenders().forEach((s) => { try { s.track && s.track.stop() } catch { /* ignore */ } })
      state.pc.close()
    } catch { /* ignore */ }
    state.pc = null
  }
  state.remoteSet = false
  state.pendingCandidates = []
  state.prevBytes = 0
  state.prevTs = 0
  state.connectedAt = 0
  state.pcmCh = null
  el.audio.srcObject = null
}

// ---------- 隧道中继播放（P2P 打不通时，音频经信令隧道转发） ----------
// App 原生 AudioTrack 桥（存在则 PCM 不经 WebView 音频，采样率/路由更可控）
const HAS_NATIVE_PCM = (() => {
  try { return !!(window.PCLinkNative && window.PCLinkNative.isAvailable()) } catch { return false }
})()

// 判断当前页面是否通过局域网地址访问（localhost / 内网 IP）
function isPrivateHost () {
  let h = location.hostname
  try {
    if (state.baseUrl) h = new URL(state.baseUrl).hostname
  } catch { /* ignore */ }
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' ||
    /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
}

function ensureRelayCtx () {
  if (!state.relay.ctx || state.relay.ctx.state === 'closed') {
    state.relay.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 })
  }
  if (state.relay.ctx.state === 'suspended') {
    state.relay.ctx.resume().catch(() => {})
  }
  return state.relay.ctx
}

/** 初始化 PCM 播放沉（WS 中继与 DataChannel 共用），via='dc' 表示为 P2P 直传 */
function initPcmSink (format, via) {
  const rate = format.sampleRate || 48000
  const chn = Math.min(2, format.channels || 2)

  // 优先走 App 原生 AudioTrack：48kHz/16bit/立体声，USAGE_MEDIA
  if (HAS_NATIVE_PCM) {
    try {
      window.PCLinkNative.setCodec('pcm')
      window.PCLinkNative.startPcm(rate, chn)
      window.PCLinkNative.setVolume(currentVolume())
    } catch { /* ignore */ }
    state.relay = {
      active: true, decoder: null, codec: 'pcm', pcm: { sampleRate: rate, channels: chn },
      ctx: null, gain: null, nextTime: 0, bytes: 0, frames: 0, prevBytes: 0, prevTs: 0, ts: 0,
      extraBuffer: 0, underruns: 0, lastUnderrunAt: 0, via: via || 'ws', native: true,
      started: true, loggedFirst: true, loggedUnderruns: 0
    }
    el.audio.srcObject = null
    setNet('已连接', 'online')
    startRelayStats()
    console.log('[pcm] native AudioTrack mode, rate=', rate)
    return
  }

  ensureRelayCtx()
  const ctx = state.relay.ctx
  const gain = ctx.createGain()
  gain.gain.value = 1
  // 通过媒体元素出声，保留锁屏播放能力
  const relayDest = ctx.createMediaStreamDestination()
  gain.connect(relayDest)

  state.relay.active = true
  state.relay.decoder = null
  state.relay.codec = 'pcm'
  state.relay.via = via || 'ws'
  state.relay.pcm = { sampleRate: format.sampleRate || 48000, channels: Math.min(2, format.channels || 2) }
  state.relay.gain = gain
  state.relay.nextTime = 0
  state.relay.ts = 0
  state.relay.bytes = 0
  state.relay.frames = 0
  state.relay.prevBytes = 0
  state.relay.prevTs = 0
  state.relay.extraBuffer = 0
  state.relay.underruns = 0
  state.relay.lastUnderrunAt = 0
  state.relay.started = false
  state.relay.loggedFirst = false
  state.relay.loggedUnderruns = 0
  state.connectedAt = Date.now()

  el.audio.srcObject = relayDest.stream
  el.audio.volume = currentVolume()
  tryPlay()
  console.log('[pcm-sink] formatRate=', format.sampleRate || 48000, 'ctxRate=', ctx.sampleRate, 'via=', via || 'ws')
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.playbackState = 'playing' } catch { /* ignore */ }
  }
  startRelayStats()
}

function startRelayPlayback (format = {}) {
  teardownPeer()
  stopRelayPlayback()

  const isPcm = format.codec === 'pcm'
  if (HAS_NATIVE_PCM) {
    try { window.PCLinkNative.setCodec(isPcm ? 'pcm' : 'opus') } catch { /* ignore */ }
  }

  if (!isPcm && (typeof window.AudioDecoder !== 'function' || typeof window.EncodedAudioChunk !== 'function')) {
    setStreamState('当前浏览器不支持中继解码', '请更新 Chrome / Edge 到最新版本')
    setOrb('')
    return
  }

  // WebSocket 中继的 PCM（P2P 不可用时的回退）
  if (isPcm) {
    teardownPeer()
    stopRelayPlayback()
    initPcmSink(format, 'ws')
    setStreamState('正在播放电脑声音', isPrivateHost()
      ? `无损模式（PCM ${(format.sampleRate || 48000) / 1000}kHz）`
      : '无损模式 · 经公网隧道，可能卡顿')
    setOrb('live')
    setNet('已连接', 'online')
    if (!isPrivateHost()) {
      toast('无损经公网隧道延迟高、易卡顿，同一 Wi-Fi 请扫左侧局域网二维码', 5000)
    }
    return
  }

  try {
    ensureRelayCtx()
    const ctx = state.relay.ctx
    const gain = ctx.createGain()
    gain.gain.value = 1
    // 关键：把中继音频接到一个媒体流，再交给 <audio> 元素出声。
    // 纯 AudioContext 直出时 Chrome 不把它当成“正在播放媒体”，锁屏后会挂起页面；
    // 走 <audio> 元素则会保持后台播放，并产生系统媒体通知。
    const relayDest = ctx.createMediaStreamDestination()
    gain.connect(relayDest)

    let decoder = null
    if (!isPcm) {
      decoder = new AudioDecoder({
        output: (data) => scheduleRelayAudio(data),
        error: (err) => {
          console.error('[relay] 解码错误', err)
          toast('中继解码失败：' + err.message)
        }
      })
      decoder.configure({
        codec: 'opus',
        sampleRate: format.sampleRate || 48000,
        numberOfChannels: format.channels || 2
      })
    }

    state.relay.active = true
    state.relay.decoder = decoder
    state.relay.codec = isPcm ? 'pcm' : 'opus'
    state.relay.pcm = isPcm
      ? { sampleRate: format.sampleRate || 48000, channels: Math.min(2, format.channels || 2) }
      : null
    state.relay.gain = gain
    state.relay.nextTime = 0
    state.relay.ts = 0
    state.relay.bytes = 0
    state.relay.frames = 0
    state.relay.prevBytes = 0
    state.relay.prevTs = 0
    state.relay.extraBuffer = 0
    state.relay.underruns = 0
    state.relay.lastUnderrunAt = 0
    state.connectedAt = Date.now()

    el.audio.srcObject = relayDest.stream
    el.audio.volume = currentVolume()
    tryPlay()
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'playing' } catch { /* ignore */ }
    }
    setStreamState('正在播放电脑声音', isPcm
      ? (isPrivateHost()
          ? `无损模式（PCM ${(format.sampleRate || 48000) / 1000}kHz）`
          : `无损模式 · 经公网隧道，可能卡顿`)
      : (state.lowLatency ? '中继模式 · 低延迟' : '中继模式（P2P 未打通，音频经隧道转发）'))
    if (isPcm && !isPrivateHost()) {
      toast('无损经公网隧道延迟高、易卡顿，同一 Wi-Fi 请扫左侧局域网二维码', 5000)
    }
    setOrb('live')
    setNet('已连接', 'online')
    startRelayStats()
  } catch (err) {
    console.error('[relay] 启动失败', err)
    setStreamState('中继启动失败：' + err.message)
  }
}

function stopRelayPlayback () {
  const r = state.relay
  if (!r) return
  if (r.native) {
    try { window.PCLinkNative && window.PCLinkNative.stopPcm() } catch { /* ignore */ }
  }
  if (r.decoder) {
    try { if (r.decoder.state !== 'closed') r.decoder.close() } catch { /* ignore */ }
  }
  if (r.ctx) {
    try { r.ctx.close() } catch { /* ignore */ }
  }
  if (state.statsTimer) {
    clearInterval(state.statsTimer)
    state.statsTimer = null
  }
  if (el.audio.srcObject instanceof MediaStream) el.audio.srcObject = null
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.playbackState = 'none' } catch { /* ignore */ }
  }
  state.relay = { active: false, decoder: null, codec: 'opus', pcm: null, ctx: null, gain: null, nextTime: 0, bytes: 0, frames: 0, prevBytes: 0, prevTs: 0, ts: 0, extraBuffer: 0, underruns: 0, lastUnderrunAt: 0 }
}

function handleRelayFrame (buf) {
  const r = state.relay
  if (!r.active) return
  r.bytes += buf.byteLength

  if (r.codec === 'pcm') {
    schedulePcmFrame(buf)
    return
  }

  if (!r.decoder) return
  // Opus 帧间隔 20ms，时间戳仅作占位，实际播放节奏按解码后的帧长排
  r.ts += 20000
  if (r.decoder.state !== 'configured') return
  try {
    r.decoder.decode(new EncodedAudioChunk({
      type: 'key',
      timestamp: r.ts,
      data: new Uint8Array(buf)
    }))
  } catch {
    // 解码队列拥堵时丢弃该帧
  }
}

// 无损 PCM：交织 int16 → AudioBuffer → 按缓冲节奏排程播放
function schedulePcmFrame (buf) {
  const r = state.relay
  try {
    // 原生 AudioTrack：直接把 int16 字节以 base64 交给 Java 播放
    if (r.native) {
      const bytes = new Uint8Array(buf)
      let bin = ''
      const CHUNK = 0x8000
      for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
      }
      try { window.PCLinkNative.postPcm(btoa(bin)) } catch { /* ignore */ }
      r.frames += 1
      return
    }

    const ctx = r.ctx
    const pcm = r.pcm
    if (!r.active || !ctx || !pcm) return

    const channels = pcm.channels
    const int16 = new Int16Array(buf)
    const frames = Math.floor(int16.length / channels)
    if (!frames) return

    const buffer = ctx.createBuffer(channels, frames, pcm.sampleRate)
    if (!r.loggedFirst) {
      r.loggedFirst = true
      console.log('[pcm-frame] first bufferRate=', buffer.sampleRate, 'frames=', frames, 'ctxRate=', ctx.sampleRate)
    }
    for (let ch = 0; ch < channels; ch++) {
      const out = buffer.getChannelData(ch)
      for (let i = 0; i < frames; i++) {
        out[i] = int16[i * channels + ch] / 0x8000
      }
    }
    enqueueRelayBuffer(buffer)
  } catch (err) {
    console.warn('[relay] PCM 调度失败', err)
  }
}

// 统一的缓冲排程：欠载自动加缓冲，稳定后缓慢回落
function enqueueRelayBuffer (buffer) {
  const r = state.relay
  const ctx = r.ctx
  if (!ctx) return

  const now = ctx.currentTime
  const base = relayTiming()
  const extra = r.extraBuffer || 0
  const target = base.target + extra
  const maxDrift = base.maxDrift + extra

  // 首包：直接垫满目标缓冲，避免开头连续欠载
  if (!r.started) {
    r.started = true
    r.nextTime = now + target
  } else if (r.nextTime > 0 && r.nextTime < now) {
    // nextTime 已过当前时间 = 缓冲区吃空（网络突发/卡顿），立即加缓冲
    r.underruns = (r.underruns || 0) + 1
    r.extraBuffer = Math.min(0.3, extra + 0.04)
    r.lastUnderrunAt = performance.now()
  }

  if (r.nextTime < now + base.minAnchor || r.nextTime > now + maxDrift) {
    r.nextTime = now + target
  }

  const src = ctx.createBufferSource()
  src.buffer = buffer
  src.connect(r.gain || ctx.destination)
  src.start(r.nextTime)
  r.nextTime += buffer.duration
  r.frames += 1
}

function scheduleRelayAudio (data) {
  const r = state.relay
  try {
    const ctx = r.ctx
    if (!r.active || !ctx) return

    const rate = data.sampleRate || 48000
    const channels = Math.min(2, data.numberOfChannels || 1)
    const frames = data.numberOfFrames
    const duration = frames / rate
    if (!frames) return

    const buffer = ctx.createBuffer(channels, frames, rate)
    const plane = new Float32Array(frames)
    for (let ch = 0; ch < channels; ch++) {
      data.copyTo(plane, { planeIndex: ch, format: 'f32-planar' })
      buffer.getChannelData(ch).set(plane)
    }

    enqueueRelayBuffer(buffer)
  } catch (err) {
    console.warn('[relay] 调度失败', err)
  } finally {
    try { data.close() } catch { /* ignore */ }
  }
}

function startRelayStats () {
  if (state.statsTimer) {
    clearInterval(state.statsTimer)
    state.statsTimer = null
  }
  state.statsTimer = setInterval(() => {
    const r = state.relay
    if (!r.active) return
    const now = performance.now()
    const dt = r.prevTs ? (now - r.prevTs) / 1000 : 0
    if (dt > 0) {
      const kbps = Math.round(((r.bytes - r.prevBytes) * 8) / dt / 1000)
      el.stBitrate.textContent = kbps + ' kbps'
    }
    r.prevBytes = r.bytes
    r.prevTs = now
    el.stLoss.textContent = 'TCP'
    el.stJitter.textContent = '—'
    let bufMs = 0
    if (r.native) {
      let q = 0
      try { q = window.PCLinkNative.queuedMs() } catch { /* ignore */ }
      bufMs = q
      el.stBuffer.textContent = (q > 0 ? q + ' ms' : '—')
    } else {
      bufMs = r.nextTime && r.ctx ? Math.max(0, Math.round((r.nextTime - r.ctx.currentTime) * 1000)) : 0
      el.stBuffer.textContent = bufMs ? bufMs + ' ms' : '—'
    }
    el.stRoute.textContent = state.relay.via === 'dc'
      ? 'P2P · 无损'
      : (r.lossless ? '无损 PCM' : '中继隧道')

    // 稳定运行 8 秒后，把自适应缓冲缓慢回落（每次 10ms）
    if (r.extraBuffer > 0 && performance.now() - (r.lastUnderrunAt || 0) > 8000) {
      r.extraBuffer = Math.max(0, r.extraBuffer - 0.01)
    }
    if (r.underruns !== r.loggedUnderruns) {
      r.loggedUnderruns = r.underruns
      console.log('[pcm-stats] underruns=', r.underruns, 'extraBuffer=', Math.round((r.extraBuffer || 0) * 1000), 'ms', 'buffer=', bufMs, 'ms')
    }
    if (state.connectedAt) el.stUptime.textContent = formatDuration(Date.now() - state.connectedAt)
  }, 1000)
}

function tuneReceiver (pc) {
  const delay = state.lowLatency ? 0.02 : 0.05
  const jitterTarget = state.lowLatency ? 30 : 60
  for (const receiver of pc.getReceivers()) {
    // 尽量压低播放缓冲，交互场景更跟手；抖动大时可调高
    try { receiver.playoutDelayHint = delay } catch { /* ignore */ }
    try { receiver.jitterBufferTarget = jitterTarget } catch { /* ignore */ }
  }
}

async function handleOffer (offer) {
  teardownPeer()
  stopRelayPlayback()

  const pc = new RTCPeerConnection({
    iceServers: state.iceServers,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require'
  })
  state.pc = pc

  // 无损 P2P：电脑端会建立 'pcmpcm' 数据通道直接发裸 PCM
  pc.ondatachannel = (ev) => {
    const ch = ev.channel
    if (!ch || ch.label !== 'pcmpcm') return
    ch.binaryType = 'arraybuffer'
    let sinkReady = false
    const ensureDcSink = (format) => {
      if (sinkReady) return
      sinkReady = true
      initPcmSink(format || { sampleRate: 48000, channels: 2 }, 'dc')
      setStreamState('正在播放电脑声音', '无损模式（P2P 直连）')
      setOrb('live')
      setNet('已连接', 'online')
    }
    ch.onmessage = (e) => {
      // 电脑端首条消息是 {type:'format', sampleRate, channels}（字符串）
      if (typeof e.data === 'string') {
        try {
          const f = JSON.parse(e.data)
          if (f && f.type === 'format') {
            ensureDcSink(f)
            if (state.relay.active && state.relay.pcm) {
              state.relay.pcm.sampleRate = f.sampleRate || 48000
              state.relay.pcm.channels = Math.min(2, f.channels || 2)
            }
          }
        } catch { /* ignore */ }
        return
      }
      if (e.data instanceof ArrayBuffer) {
        if (!sinkReady) ensureDcSink(null)
        state.relay.bytes += e.data.byteLength
        schedulePcmFrame(e.data)
      }
    }
    state.pcmCh = ch
    setStreamState('正在建立无损通道…', 'P2P 数据通道已打开')
  }

  pc.ontrack = (ev) => {
    // 无损 PCM 场景下这条 Opus 音轨只是兼容旧页面的兜底，新页面忽略
    if (state.pcmCh || (state.relay.active && state.relay.codec === 'pcm')) return
    if (HAS_NATIVE_PCM) {
      try { window.PCLinkNative.setCodec('opus') } catch { /* ignore */ }
    }
    const stream = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track])
    bindRemoteStream(stream)
    tuneReceiver(pc)
    state.connectedAt = Date.now()
    setStreamState('正在播放电脑声音')
    setOrb('live')
    startStats()
  }

  pc.onicecandidate = (ev) => {
    if (ev.candidate) send({ t: 'signal', data: { kind: 'candidate', payload: ev.candidate } })
  }

  pc.onconnectionstatechange = () => {
    const s = pc.connectionState
    if (s === 'connected') {
      setStreamState('正在播放电脑声音')
      setOrb('live')
      setNet('已连接', 'online')
    } else if (s === 'disconnected') {
      setStreamState('连接不稳定，正在恢复…')
      setOrb('wait')
    } else if (s === 'failed') {
      setStreamState('连接失败，正在重试…')
      setOrb('')
      try { pc.restartIce() } catch { /* ignore */ }
      scheduleReconnect()
    }
  }

  try {
    await pc.setRemoteDescription(offer)
    state.remoteSet = true
    await flushCandidates()
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    tuneReceiver(pc)
    send({ t: 'signal', data: { kind: 'answer', payload: pc.localDescription } })
    setStreamState('已应答，等待音频…')
  } catch (err) {
    console.error('处理 offer 失败', err)
    setStreamState('协商失败：' + err.message)
    teardownPeer()
  }
}

// ---------- 统计 ----------
async function readRoute (pc, report) {
  let selectedId = null
  report.forEach((r) => {
    if (r.type === 'transport' && r.selectedCandidatePairId) selectedId = r.selectedCandidatePairId
  })
  let pair = selectedId ? report.get(selectedId) : null
  if (!pair) {
    report.forEach((r) => {
      if (r.type === 'candidate-pair' && (r.selected || r.nominated) && r.state === 'succeeded') pair = r
    })
  }
  if (!pair) return '—'
  const local = report.get(pair.localCandidateId)
  const remote = report.get(pair.remoteCandidateId)
  const relay = [local, remote].some((c) => c && c.candidateType === 'relay')
  return relay ? '中继 TURN' : '直连 P2P'
}

function startStats () {
  if (state.statsTimer) clearInterval(state.statsTimer)
  state.statsTimer = setInterval(async () => {
    const pc = state.pc
    if (!pc || pc.connectionState === 'closed') return
    let report
    try { report = await pc.getStats() } catch { return }

    let inbound = null
    report.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'audio') inbound = r
    })
    if (!inbound) return

    const now = inbound.timestamp || performance.now()
    if (state.prevTs && now > state.prevTs) {
      const dt = (now - state.prevTs) / 1000
      el.stBitrate.textContent = formatBytesRate(inbound.bytesReceived - state.prevBytes, dt)
    }
    state.prevBytes = inbound.bytesReceived || 0
    state.prevTs = now

    const total = (inbound.packetsReceived || 0) + (inbound.packetsLost || 0)
    const loss = total > 0 ? ((inbound.packetsLost || 0) / total) * 100 : 0
    el.stLoss.textContent = loss.toFixed(loss < 1 ? 1 : 0) + '%'
    el.stJitter.textContent = Math.round((inbound.jitter || 0) * 1000) + ' ms'

    if (inbound.jitterBufferDelay != null && inbound.jitterBufferEmittedCount > 0) {
      const ms = (inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount) * 1000
      el.stBuffer.textContent = Math.round(ms) + ' ms'
    } else {
      el.stBuffer.textContent = '—'
    }

    el.stRoute.textContent = await readRoute(pc, report)
    if (state.connectedAt) el.stUptime.textContent = formatDuration(Date.now() - state.connectedAt)
  }, 1000)
}

// ---------- 连接 / 断开 ----------
async function connect (code) {
  const c = String(code || '').trim()
  if (!/^\d{6}$/.test(c)) {
    toast('请输入 6 位数字配对码')
    return
  }
  state.code = c
  state.wanted = true
  try { localStorage.setItem('pclink.code', c) } catch { /* ignore */ }

  // 选路：内网可达优先内网，否则外网（扫码时两个地址都带过来了）
  if (state.autoConnect) {
    // 自动切换后的页面：直接用当前来源，避免重复探测
    state.autoConnect = false
    state.baseUrl = normalizeBase(location.origin)
  } else {
    setStreamState('正在选择线路…')
    try { state.baseUrl = await pickBase() } catch { state.baseUrl = state.baseUrl || location.origin }
  }
  // 告诉原生：当前会话地址与配对码（息屏接管用）
  if (HAS_NATIVE_PCM) {
    try { window.PCLinkNative.setSessionInfo(wsUrl(), c) } catch { /* ignore */ }
    try { window.PCLinkNative.setNodes(state.nodes.lan || '', state.nodes.wan || '', c) } catch { /* ignore */ }
  }

  const url = new URL(location.href)
  url.searchParams.set('c', c)
  history.replaceState(null, '', url.toString())

  el.viewConnect.classList.add('hidden')
  el.viewStream.classList.remove('hidden')
  setStreamState('正在连接信令服务…')
  setOrb('wait')
  openWs()
  acquireWakeLock()
  setupMediaSession()
}

function stopAll (updateUrl = true) {
  state.wanted = false
  // 主动断开：同时清除锁屏/通知栏媒体卡片
  if (HAS_NATIVE_PCM) {
    try { window.PCLinkNative.stopAndClear() } catch { /* ignore */ }
  }
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  send({ t: 'bye' })
  closeWs()
  teardownPeer()
  stopRelayPlayback()
  releaseWakeLock()

  el.viewStream.classList.add('hidden')
  el.viewConnect.classList.remove('hidden')
  setNet('离线')
  setStreamState('')

  if (updateUrl) {
    const url = new URL(location.href)
    url.searchParams.delete('c')
    history.replaceState(null, '', url.toString())
  }
}

el.btnConnect.addEventListener('click', () => connect(el.codeInput.value))
el.codeInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') connect(el.codeInput.value)
})
el.codeInput.addEventListener('input', () => {
  el.codeInput.value = el.codeInput.value.replace(/\D/g, '').slice(0, 6)
})

el.btnDisconnect.addEventListener('click', () => stopAll())
el.btnReconnect.addEventListener('click', () => reconnectNow())

// 手动重连：彻底清掉旧会话（信令/WebRTC/中继/原生播放器）再重开，避免残留状态
function reconnectNow () {
  if (!state.code) return
  // 息屏接管还没结束时先等一下（亮屏时原生会先释放）
  try {
    if (window.PCLinkNative && window.PCLinkNative.isTakeoverActive && window.PCLinkNative.isTakeoverActive()) {
      setTimeout(reconnectNow, 600)
      return
    }
  } catch { /* ignore */ }
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  teardownPeer()
  stopRelayPlayback()
  closeWs()
  setNet('连接中…')
  setStreamState('正在重新连接…', '重新建立音频通道')
  setOrb('wait')
  acquireWakeLock()
  openWs()
}
el.btnTone.addEventListener('click', playTestTone)
el.btnToneConnect.addEventListener('click', playTestTone)

// 息屏原生接管开关（仅 App 内可用）
if (HAS_NATIVE_PCM) {
  try {
    el.takeoverRow.style.display = ''
    const saved = localStorage.getItem('pclink.takeover')
    const on = saved == null ? true : saved === '1'
    el.nativeTakeover.checked = on
    window.PCLinkNative.setTakeoverEnabled(on)
    el.nativeTakeover.addEventListener('change', () => {
      const v = el.nativeTakeover.checked
      try { localStorage.setItem('pclink.takeover', v ? '1' : '0') } catch { /* ignore */ }
      try { window.PCLinkNative.setTakeoverEnabled(v) } catch { /* ignore */ }
    })
    // App 内提供原生扫码入口
    if (window.PCLinkNative.scanQr) {
      el.btnScanConnect.classList.remove('hidden')
      el.btnScan.classList.remove('hidden')
    }
  } catch { /* ignore */ }
}

function scanNative () {
  try {
    if (window.PCLinkNative && window.PCLinkNative.scanQr) {
      window.PCLinkNative.scanQr()
      return true
    }
  } catch { /* ignore */ }
  return false
}

el.btnScanConnect.addEventListener('click', () => { if (!scanNative()) toast('仅 App 内支持扫码') })
el.btnScan.addEventListener('click', () => { if (!scanNative()) toast('仅 App 内支持扫码') })

function setupMediaSession () {
  if (!('mediaSession' in navigator)) return
  try {
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: '电脑系统声音',
      artist: 'PC Audio Link',
      album: '蓝牙耳机播放'
    })
    navigator.mediaSession.setActionHandler('stop', () => stopAll())
    // App 内由原生 MediaPlaybackService 的 MediaSession 负责锁屏/通知栏控制；
    // 网页 MediaSession 不再注册 pause/play，避免锁屏/解锁时系统事件把网页音量误切到 0。
    // 浏览器 PWA 用幂等的 mute/unmute 映射，避免重复 play/pause 反转状态。
    if (!HAS_NATIVE_PCM) {
      navigator.mediaSession.setActionHandler('pause', () => setMutedState(true))
      navigator.mediaSession.setActionHandler('play', () => setMutedState(false))
    }
  } catch { /* ignore */ }
}

// ---------- 初始化 ----------
function init () {
  let savedVolume = 1
  let savedLast = 1
  try {
    savedVolume = clampVolume(Number(localStorage.getItem('pclink.volume') ?? '1'))
    savedLast = clampVolume(Number(localStorage.getItem('pclink.lastVolume') ?? String(savedVolume || 1)))
    if (savedLast === 0) savedLast = 1
  } catch { /* ignore */ }
  state.lastVolume = savedLast
  applyVolume(savedVolume)

  // 低延迟模式：优先取 URL 参数 ll=1，其次取上次设置
  try {
    const params = new URLSearchParams(location.search)
    const isLL = params.get('ll') === '1' || localStorage.getItem('pclink.lowLatency') === '1'
    state.lowLatency = isLL
  } catch { /* ignore */ }
  applyLowLatency()

  // 局域网 http 不是安全上下文：Wake Lock / PWA 安装等能力受限，提前说明
  if (!window.isSecureContext) {
    el.secureHint.textContent = '当前是局域网 http 地址：屏幕常亮不可用，息屏后系统可能暂停音频。长时间听歌建议用 https 地址打开，或手动保持亮屏。'
  } else {
    el.secureHint.textContent = ''
  }

  const params = new URLSearchParams(location.search)
  const code = params.get('c') || ''
  el.codeInput.value = code.replace(/\D/g, '').slice(0, 6)

  // 双节点：扫码 URL 同时携带 lan/wan，并持久化供下次直接使用
  try {
    const saved = JSON.parse(localStorage.getItem('pclink.nodes') || '{}')
    if (saved.lan) state.nodes.lan = normalizeBase(saved.lan)
    if (saved.wan) state.nodes.wan = normalizeBase(saved.wan)
  } catch { /* ignore */ }
  if (params.get('lan')) state.nodes.lan = normalizeBase(params.get('lan'))
  if (params.get('wan')) state.nodes.wan = normalizeBase(params.get('wan'))
  if (params.get('auto') === '1') state.autoConnect = true
  // 旧二维码没有双参数时，用当前来源捜平
  if (!state.nodes.lan && isPrivateHost()) state.nodes.lan = location.origin
  if (!state.nodes.wan && location.protocol === 'https:') state.nodes.wan = location.origin
  try { localStorage.setItem('pclink.nodes', JSON.stringify(state.nodes)) } catch { /* ignore */ }
  // 告诉原生：保存内网/外网节点与配对码，供原生首页一键重载
  if (HAS_NATIVE_PCM) {
    try { window.PCLinkNative.setNodes(state.nodes.lan || '', state.nodes.wan || '', code) } catch { /* ignore */ }
  }

  // 扫码进入且已有配对码：仍需一次点击以解锁自动播放
  if (el.codeInput.value.length === 6) {
    el.btnConnect.textContent = '连接电脑（配对码已填好）'
  }

  // 自动切换节点后免再点一次（native 下无需手势；浏览器会自动重连）
  if (state.autoConnect && el.codeInput.value.length === 6) {
    setTimeout(() => { if (!state.wanted) connect(el.codeInput.value) }, 300)
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  }
}

window.addEventListener('beforeunload', () => {
  if (state.wanted) send({ t: 'bye' })
})

// 调试句柄：浏览器控制台可直接查看连接状态
window.__pcaudio = state

init()
