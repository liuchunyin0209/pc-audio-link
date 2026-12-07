'use strict'

/* PC Audio Link - 桌面端渲染进程
 * 负责：采集系统声音（WASAPI 环回）→ 创建配对房间 → WebRTC 推流到手机
 */

const $ = (sel) => document.querySelector(sel)

const el = {
  net: $('#netState'),
  setupCard: $('#setupCard'),
  shareCard: $('#shareCard'),
  liveCard: $('#liveCard'),
  serverUrl: $('#serverUrl'),
  publicUrl: $('#publicUrl'),
  quality: $('#quality'),
  qualityHint: $('#qualityHint'),
  btnStart: $('#btnStart'),
  btnRefreshTunnel: $('#btnRefreshTunnel'),
  setupHint: $('#setupHint'),
  roomCode: $('#roomCode'),
  qrImg: $('#qrImg'),
  qrImgWan: $('#qrImgWan'),
  joinUrlWan: $('#joinUrlWan'),
  lanBlock: $('#lanBlock'),
  wanBlock: $('#wanBlock'),
  qrHint: $('#qrHint'),
  joinUrl: $('#joinUrl'),
  btnCopy: $('#btnCopy'),
  connBadge: $('#connBadge'),
  liveHint: $('#liveHint'),
  iceHint: $('#iceHint'),
  meterFill: $('#meterFill'),
  stBitrate: $('#stBitrate'),
  stRtt: $('#stRtt'),
  stLoss: $('#stLoss'),
  stRoute: $('#stRoute'),
  btnStop: $('#btnStop'),
  version: $('#version')
}

const state = {
  base: '',
  ws: null,
  pc: null,
  stream: null,
  room: null,
  joinUrl: '',
  wanted: false,
  retryTimer: null,
  p2pTimer: null,
  statsTimer: null,
  meterRaf: 0,
  audioCtx: null,
  analyser: null,
  prevBytesSent: 0,
  prevTs: 0,
  candidates: [],
  qualityKbps: 320,
  lossless: false,
  lanUrl: '',
  // 上一次手机在线时使用的传输模式，用于网络切换后快速恢复
  lastMode: '',
  // 无损 P2P（DataChannel 直传 PCM）
  pcm: { active: false, dc: null, ctx: null, reader: null, bytes: 0, prevBytes: 0, prevTs: 0, pending: [], pendingBytes: 0, messages: 0, dropped: 0, flushTimer: null },
  // 隧道中继（P2P 打洞失败时的兜底链路）
  relay: { active: false, encoder: null, ctx: null, reader: null, bytes: 0, prevBytes: 0, prevTs: 0 }
}

// ---------- 工具 ----------
function setNet (text, cls) {
  el.net.textContent = text
  el.net.className = 'net' + (cls ? ' ' + cls : '')
}

function setBadge (text, cls) {
  el.connBadge.textContent = text
  el.connBadge.className = 'badge' + (cls ? ' ' + cls : '')
}

function normalizeBase (raw) {
  let v = String(raw || '').trim()
  if (!v) v = 'http://127.0.0.1:7801'
  if (!/^https?:\/\//i.test(v)) v = 'http://' + v
  return v.replace(/\/+$/, '')
}

async function fetchJson (url, options) {
  const res = await fetch(url, options)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

function showOnly (card) {
  for (const c of [el.setupCard, el.shareCard, el.liveCard]) c.classList.toggle('hidden', c !== card)
}

// ---------- 系统声音采集 ----------
function withTimeout (promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' 超时')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function captureSystemAudio () {
  const errors = []

  // 方式一（首选）：getDisplayMedia + loopback
  // 主进程已注册 setDisplayMediaRequestHandler，自动选定主屏并开启环回音频；
  // 拿到的视频轨道只用于满足接口要求，立即关闭。
  try {
    const s = await withTimeout(navigator.mediaDevices.getDisplayMedia({
      audio: {
        // 关掉音频后处理，否则降噪/AGC 会压动态、伤音乐听感
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        sampleRate: 48000
      },
      video: true
    }), 8000, 'getDisplayMedia')
    s.getVideoTracks().forEach((t) => t.stop())
    if (!s.getAudioTracks().length) throw new Error('未获得环回音频轨道')
    return s
  } catch (err) {
    errors.push('getDisplayMedia: ' + err.message)
  }

  // 方式二（兜底）：Chromium 桌面采集音频通道（Windows 下为 WASAPI 环回，纯音频）
  try {
    return await withTimeout(navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: 'screen:0:0'
        }
      },
      video: false
    }), 5000, 'getUserMedia(desktop)')
  } catch (err) {
    errors.push('getUserMedia(desktop): ' + err.message)
  }

  try {
    return await withTimeout(navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'desktop' } },
      video: false
    }), 5000, 'getUserMedia(loopback)')
  } catch (err) {
    errors.push('getUserMedia(loopback): ' + err.message)
  }

  throw new Error(errors.join('；'))
}

// ---------- 电平表 ----------
function startMeter (stream) {
  try {
    state.audioCtx = state.audioCtx || new AudioContext()
    if (state.audioCtx.state === 'suspended') state.audioCtx.resume()
    const source = state.audioCtx.createMediaStreamSource(stream)
    const analyser = state.audioCtx.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.6
    source.connect(analyser)
    state.analyser = analyser

    const buf = new Float32Array(analyser.fftSize)
    const tick = () => {
      if (!state.analyser) return
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
      const rms = Math.sqrt(sum / buf.length)
      const level = Math.min(1, Math.max(0, Math.pow(rms * 4, 0.7)))
      el.meterFill.style.width = (level * 100).toFixed(0) + '%'
      state.meterRaf = requestAnimationFrame(tick)
    }
    cancelAnimationFrame(state.meterRaf)
    tick()
  } catch (err) {
    console.warn('电平表启动失败：', err)
  }
}

function stopMeter () {
  cancelAnimationFrame(state.meterRaf)
  state.meterRaf = 0
  state.analyser = null
  el.meterFill.style.width = '0%'
}

// ---------- 启动 ----------
async function start () {
  el.btnStart.disabled = true
  el.setupHint.textContent = '正在采集系统声音…'
  state.base = normalizeBase(el.serverUrl.value)
  el.serverUrl.value = state.base

  try {
    try {
      localStorage.setItem('pclink.serverUrl', state.base)
      localStorage.setItem('pclink.publicUrl', el.publicUrl.value.trim())
    } catch { /* ignore */ }

    state.stream = await captureSystemAudio()
    const track = state.stream.getAudioTracks()[0]
    const st = (track && track.getSettings) ? track.getSettings() : {}
    console.log('[capture] audio tracks:', state.stream.getAudioTracks().map((t) => `${t.label || 'unknown'} (${t.readyState})`).join(', ') || 'none',
      '| settings:', JSON.stringify({ sampleRate: st.sampleRate, channelCount: st.channelCount, echoCancellation: st.echoCancellation, noiseSuppression: st.noiseSuppression, autoGainControl: st.autoGainControl }))
  } catch (err) {
    console.error(err)
    const needGesture = /gesture|permission|NotAllowed|denied/i.test(err.message || '')
    el.setupHint.textContent = needGesture
      ? '浏览器要求手动确认，请点击「开始共享系统声音」按钮'
      : '系统声音采集失败：' + err.message
    el.btnStart.disabled = false
    return
  }

  try {
    const config = await fetchJson(`${state.base}/api/config`)
    const room = await fetchJson(`${state.base}/api/rooms`, { method: 'POST' })
    state.room = room

    const override = el.publicUrl.value.trim().replace(/\/+$/, '')
    const lanBase = (config.lanUrls || [])[0] || ''
    const wanBase = override || config.publicBaseUrl || ''
    const lanUrl = lanBase ? `${lanBase}/?c=${room.code}` : ''
    const wanUrl = wanBase ? `${wanBase}/?c=${room.code}` : ''

    state.joinUrl = lanUrl || wanUrl
    state.lanUrl = lanUrl
    renderShareCard(room.code, { lanUrl, wanUrl })

    state.wanted = true
    openWs()
    showOnly(el.shareCard)
    el.liveCard.classList.remove('hidden')
    setBadge('等待手机', 'wait')
    el.liveHint.textContent = '正在采集系统声音，手机连接后开始推流。'
    startMeter(state.stream)
    setNet('服务在线', 'online')
    el.setupHint.textContent = ''

    // 监听系统声音电平和测试采集是否正常
    setTimeout(() => {
      if (state.stream && state.stream.getAudioTracks().length === 0) {
        el.liveHint.textContent = '警告：未采集到音频轨道，请检查系统输出设备。'
      }
    }, 800)
  } catch (err) {
    console.error(err)
    stopCapture()
    el.setupHint.textContent = `无法连接信令服务（${state.base}）：${err.message}。请先运行 npm run server。`
    setNet('服务不可用', 'error')
    showOnly(el.setupCard)
  } finally {
    el.btnStart.disabled = false
  }
}

function fillQr (imgEl, urlEl, url) {
  if (!url) {
    imgEl.classList.add('hidden')
    imgEl.removeAttribute('src')
    urlEl.textContent = ''
    return
  }
  urlEl.textContent = url
  window.pclink.makeQr(url).then((dataUrl) => {
    imgEl.src = dataUrl
    imgEl.classList.remove('hidden')
  }).catch(() => {})
}

function buildNodeUrl (base, code, lanUrl, wanUrl) {
  if (!base) return ''
  const originOf = (v) => {
    try { return new URL(v).origin } catch { return String(v || '').replace(/[?#].*$/, '').replace(/\/+$/, '') }
  }
  try {
    const u = new URL(base)
    u.search = ''
    u.hash = ''
    u.searchParams.set('c', code)
    // 节点参数必须是纯 origin（不能带 ?c=），否则手机端拼 /healthz 与 /ws 会错
    if (lanUrl) u.searchParams.set('lan', originOf(lanUrl))
    if (wanUrl) u.searchParams.set('wan', originOf(wanUrl))
    return u.toString()
  } catch {
    return `${originOf(base)}/?c=${code}`
  }
}

function renderShareCard (code, { lanUrl, wanUrl }) {
  el.roomCode.textContent = code
  // 两张二维码都携带 lan + wan + 配对码，手机端按当前网络自动选路
  fillQr(el.qrImg, el.joinUrl, buildNodeUrl(lanUrl, code, lanUrl, wanUrl))
  fillQr(el.qrImgWan, el.joinUrlWan, buildNodeUrl(wanUrl, code, lanUrl, wanUrl))
  el.lanBlock.classList.toggle('hidden', !lanUrl)
  el.wanBlock.classList.toggle('hidden', !wanUrl)

  if (lanUrl || wanUrl) {
    el.qrHint.classList.add('hidden')
    el.qrHint.textContent = ''
  } else {
    el.qrHint.classList.remove('hidden')
    el.qrHint.textContent = '未获取到可用地址，请确认服务在运行或填写隧道域名'
  }
}

// ---------- 信令 ----------
function wsUrl () {
  return state.base.replace(/^http/i, 'ws') + '/ws'
}

function send (obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj))
    return true
  }
  return false
}

function sendBinary (buf) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    try { state.ws.send(buf); return true } catch { return false }
  }
  return false
}

function clearP2pTimer () {
  if (state.p2pTimer) {
    clearTimeout(state.p2pTimer)
    state.p2pTimer = null
  }
}

function openWs () {
  closeWs()
  if (!state.wanted || !state.room) return

  let ws
  try {
    ws = new WebSocket(wsUrl())
  } catch (err) {
    el.liveHint.textContent = '信令连接失败：' + err.message
    return
  }
  state.ws = ws
  setNet('连接中…', 'busy')

  ws.onopen = () => {
    setNet('服务在线', 'online')
    send({ t: 'hello', role: 'desktop', code: state.room.code, token: state.room.token })
  }

  ws.onmessage = (ev) => {
    let msg
    try { msg = JSON.parse(ev.data) } catch { return }
    handleMessage(msg)
  }

  ws.onclose = () => {
    if (state.ws === ws) state.ws = null
    if (!state.wanted) return
    setNet('信令已断', 'error')
    // 信令断了，中继音频也无法送达，先停掉，重连后会重新协商
    stopRelay()
    stopPcm()
    if (state.retryTimer) return
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null
      if (state.wanted) openWs()
    }, 2000)
  }

  ws.onerror = () => setNet('连接异常', 'error')
}

function closeWs () {
  if (state.ws) {
    const ws = state.ws
    state.ws = null
    try { ws.close() } catch { /* ignore */ }
  }
}

function handleMessage (msg) {
  switch (msg.t) {
    case 'hello-ok':
      if (msg.peers && msg.peers.phone) {
        // 手机端已在房间（例如电脑端重连）：强制重建，旧连接可能已失效
        teardownPeer()
        stopRelay()
        startOffer()
      }
      break

    case 'peer-joined':
      if (msg.role === 'phone') {
        setBadge('手机已加入', 'wait')
        el.liveHint.textContent = '正在建立 WebRTC 音频通道…'
        // 手机重连后旧 PC 往往还停留在 connected，必须先拆掉，否则 startOffer 会直接返回
        teardownPeer()
        stopRelay()
        startOffer()
      }
      break

    case 'peer-left':
      // 记住本次使用的模式：上次走中继时，重连后缩短 P2P 尝试窗口
      state.lastMode = state.relay.active
        ? 'relay'
        : (state.pc && state.pc.connectionState === 'connected' ? 'p2p' : state.lastMode)
      setBadge('等待手机', 'wait')
      el.liveHint.textContent = '手机已断开，等待重新连接…'
      teardownPeer()
      stopRelay()
      break

    case 'relay':
      // 手机原生接管：请求立即切中继（无损时发 PCM，原生侧不做 WebRTC）
      if (msg.action === 'request' && state.wanted) {
        teardownPeer()
        startRelay()
      }
      break

    case 'signal':
      handleSignal(msg.data)
      break

    case 'error':
      el.liveHint.textContent = msg.message || '发生错误'
      if (msg.code === 'room_not_found' || msg.code === 'room_expired' || msg.code === 'replaced') {
        stopAll()
      }
      break
  }
}

async function handleSignal (data) {
  if (!data || !data.kind) return

  if (data.kind === 'answer') {
    if (state.pc && !state.pc.currentRemoteDescription) {
      try { await state.pc.setRemoteDescription(data.payload) } catch (err) {
        console.warn('setRemoteDescription 失败', err)
      }
    }
    return
  }

  if (data.kind === 'candidate' && data.payload) {
    const pc = state.pc
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(data.payload) } catch { /* ignore */ }
    }
  }
}

// ---------- WebRTC 推流 ----------
function tuneOpusSdp (sdp, bitrateBps) {
  const m = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)
  if (!m) return sdp
  const pt = m[1]
  const params = `stereo=1;sprop-stereo=1;maxaveragebitrate=${bitrateBps};useinbandfec=1;usedtx=0;minptime=10`
  const line = `a=fmtp:${pt} `
  if (sdp.includes(line)) {
    return sdp.replace(new RegExp(`a=fmtp:${pt} [^\\r\\n]*`), line + params)
  }
  return sdp.replace(new RegExp(`a=rtpmap:${pt} [^\\r\\n]*\\r\\n`), (mm) => mm + line + params + '\r\n')
}

async function loadIceServers () {
  try {
    const data = await fetchJson(`${state.base}/api/ice`)
    return data.iceServers || []
  } catch {
    return [{ urls: ['stun:stun.l.google.com:19302'] }]
  }
}

function teardownPeer () {
  clearP2pTimer()
  stopPcm()
  if (state.statsTimer) {
    clearInterval(state.statsTimer)
    state.statsTimer = null
  }
  if (state.pc) {
    try { state.pc.close() } catch { /* ignore */ }
    state.pc = null
  }
  state.prevBytesSent = 0
  state.prevTs = 0
}

function summarizeCandidates (list) {
  if (!list.length) return '尚未收集到候选'
  const byType = { host: 0, srflx: 0, prflx: 0, relay: 0 }
  let v6 = 0
  let protocols = new Set()
  for (const c of list) {
    byType[c.type] = (byType[c.type] || 0) + 1
    if (c.family === 'v6') v6 += 1
    if (c.protocol) protocols.add(c.protocol)
  }
  const parts = []
  if (byType.host) parts.push(`host ${byType.host}`)
  if (byType.srflx) parts.push(`srflx ${byType.srflx}`)
  if (byType.relay) parts.push(`relay ${byType.relay}`)
  return `候选: ${parts.join(' / ') || '无'}；IPv6: ${v6 ? v6 + ' 个' : '无'}；协议: ${[...protocols].join(',') || '—'}`
}

function updateIceHint (extra = '') {
  const base = summarizeCandidates(state.candidates)
  el.iceHint.textContent = extra ? `${base}；${extra}` : base
}

async function startOffer (restartIce = false) {
  if (!state.stream) return

  // 调试开关：E2E 测试时强制走 WebSocket 中继
  if (window.__forceRelay) return startRelay()

  // 中继已建立时不再重复建 P2P
  if (state.relay.active) return

  if (state.pc && !restartIce) {
    // 已有连接在协商中，避免重复 offer
    if (state.pc.connectionState === 'connecting' || state.pc.connectionState === 'connected') return
    teardownPeer()
  }

  const iceServers = await loadIceServers()
  state.candidates = []
  updateIceHint('正在打洞')
  const pc = new RTCPeerConnection({
    iceServers,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    iceTransportPolicy: 'all'
  })

  const isRestart = !!state.pc && restartIce
  state.pc = pc

  if (state.lossless) {
    // 兼容兜底：同时带一条 Opus 音轨（新页面会忽略它，旧页面至少能出声）
    for (const track of state.stream.getAudioTracks()) {
      pc.addTrack(track, state.stream)
    }
    // 无损：主通道用 DataChannel 直接传 PCM（仍为 P2P）
    const dc = pc.createDataChannel('pcmpcm', { ordered: true })
    dc.binaryType = 'arraybuffer'
    dc.onopen = () => {
      clearP2pTimer()
      setBadge('无损 P2P', 'live')
      el.liveHint.textContent = '无损模式：PCM 48kHz/16bit 经 P2P 数据通道发送。'
      startPcmSender(dc)
    }
    dc.onclose = () => {
      if (state.wanted && state.pcm.active) {
        stopPcm()
        startRelay()
      }
    }
  } else {
    for (const track of state.stream.getAudioTracks()) {
      pc.addTrack(track, state.stream)
    }
  }

  pc.onicecandidate = (ev) => {
    if (!ev.candidate) return
    const c = ev.candidate
    state.candidates.push({
      type: c.type,
      protocol: c.protocol,
      family: String(c.address || '').includes(':') ? 'v6' : 'v4'
    })
    updateIceHint('正在打洞')
    send({ t: 'signal', data: { kind: 'candidate', payload: c } })
  }

  pc.oniceconnectionstatechange = () => {
    if (pc !== state.pc) return
    const s = pc.iceConnectionState
    if (s === 'completed' || s === 'connected') {
      clearP2pTimer()
      if (state.lossless) {
        el.liveHint.textContent = 'P2P 已连通，正在建立无损数据通道…'
      } else {
        setBadge('传输中', 'live')
        el.liveHint.textContent = '手机正在播放电脑声音（P2P 直连）。'
        updateIceHint('P2P 已连通')
      }
    } else if (s === 'disconnected') {
      setBadge('连接抖动', 'wait')
    } else if (s === 'failed') {
      // 对称 NAT / 运营商网络下打洞失败，直接切隧道中继
      clearP2pTimer()
      console.warn('[webrtc] ICE failed，切换隧道中继')
      startRelay()
    }
  }

  try {
    if (isRestart) pc.restartIce()
    const offer = await pc.createOffer({ offerToReceiveAudio: false, offerToReceiveVideo: false })
    const kbps = state.qualityKbps
    const tuned = { type: offer.type, sdp: tuneOpusSdp(offer.sdp, kbps * 1000) }
    await pc.setLocalDescription(tuned)

    // 双保险：同时限制/抬升发送器的最大码率（SDP 参数可能被 BWE 压低）
    for (const sender of pc.getSenders()) {
      if (!sender.track || sender.track.kind !== 'audio') continue
      try {
        const params = sender.getParameters()
        params.encodings = params.encodings && params.encodings.length ? params.encodings : [{}]
        params.encodings[0].maxBitrate = kbps * 1000
        await sender.setParameters(params)
      } catch (err) {
        console.warn('[webrtc] setParameters 失败:', err.message)
      }
    }

    send({ t: 'signal', data: { kind: 'offer', payload: pc.localDescription } })
    if (!state.lossless) startStats()

    // 打洞宽限期：超时未连通则改用 WebSocket 中继
    // 如果上一轮就是中继（手机在蜂窝网），缩短尝试窗口，网络切换后恢复更快
    const grace = state.lastMode === 'relay' ? 2500 : 6000
    clearP2pTimer()
    state.p2pTimer = setTimeout(() => {
      if (!state.pc || state.pc.connectionState !== 'connected' || (state.lossless && !state.pcm.active)) {
        console.warn('[webrtc] P2P 超时未就绪，切换中继')
        startRelay()
      }
    }, grace)
  } catch (err) {
    console.error('创建 offer 失败', err)
    el.liveHint.textContent = '推流协商失败：' + err.message
  }
}

// ---------- 隧道中继（P2P 打不通时走信令隧道传音频） ----------
async function startRelay () {
  if (state.relay.active || !state.stream) return
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return

  const track = state.stream.getAudioTracks()[0]
  if (!track) {
    el.liveHint.textContent = '没有采集到音频轨道，无法中继'
    return
  }
  if (typeof window.AudioEncoder !== 'function') {
    el.liveHint.textContent = '当前环境不支持 WebCodecs，无法使用中继模式'
    return
  }

  clearP2pTimer()
  teardownPeer()
  setBadge('切换中继', 'wait')
  el.liveHint.textContent = 'P2P 未打通（常见于手机 4G/5G），正在改用隧道中继…'
  updateIceHint('打洞失败（多为对称 NAT / 禁 UDP）')

  try {
    // 统一重采样为 48kHz 立体声
    const ctx = new AudioContext({ sampleRate: 48000 })
    await ctx.resume()
    const source = ctx.createMediaStreamSource(state.stream)
    const dest = ctx.createMediaStreamDestination()
    dest.channelCount = 2
    source.connect(dest)

    const lossless = state.lossless
    const encoder = lossless ? null : new AudioEncoder({
      output: (chunk) => {
        const r = state.relay
        if (!r.active) return
        const buf = new ArrayBuffer(chunk.byteLength)
        chunk.copyTo(buf)
        r.bytes += buf.byteLength
        sendBinary(buf)
      },
      error: (err) => {
        console.error('[relay] 编码错误', err)
        el.liveHint.textContent = '中继编码失败：' + err.message
      }
    })
    if (encoder) {
      encoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: state.qualityKbps * 1000 })
    }

    state.relay = {
      active: true,
      encoder,
      ctx,
      reader: null,
      bytes: 0,
      prevBytes: 0,
      prevTs: 0,
      lossless,
      formatSent: false,
      sampleRate: 48000,
      // PCM 打包状态：~40ms 合包，减少小包突发
      pendingPcm: [],
      pendingBytes: 0,
      messages: 0,
      dropped: 0,
      flushTimer: null
    }
    send({
      t: 'relay',
      action: 'start',
      format: lossless
        ? { codec: 'pcm', sampleRate: 48000, channels: 2, bitDepth: 16 }
        : { codec: 'opus', sampleRate: 48000, channels: 2 }
    })

    const proc = new MediaStreamTrackProcessor({ track: dest.stream.getAudioTracks()[0] })
    const reader = proc.readable.getReader()
    state.relay.reader = reader
    ;(async () => {
      while (state.relay.active) {
        let chunk
        try {
          chunk = await reader.read()
        } catch {
          break
        }
        if (chunk.done) break
        try {
          if (lossless) sendPcmFrame(chunk.value)
          else if (encoder.state === 'configured') encoder.encode(chunk.value)
        } catch { /* 编码器忙或积压时跳过 */ }
        try { chunk.value.close() } catch { /* ignore */ }
      }
    })()

    if (lossless) {
      state.relay.flushTimer = setInterval(() => flushPcm(true), 60)
    }

    setBadge(lossless ? '无损中继' : '中继中', 'live')
    el.liveHint.textContent = lossless
      ? '无损模式：PCM 48kHz/16bit 立体声经本机中继发送（仅建议局域网，约 1.5 Mbps）。'
      : '已切换到隧道中继模式（P2P 未打通，音频经信令隧道转发）。'
    startRelayStats()
  } catch (err) {
    console.error('[relay] 启动失败', err)
    el.liveHint.textContent = '中继模式启动失败：' + err.message
    stopRelay()
  }
}

// 无损：AudioData(f32 平面) → 交错 int16 裸 PCM
function audioDataToInt16 (audioData) {
  const frames = audioData.numberOfFrames
  if (!frames) return null
  const channels = Math.min(2, audioData.numberOfChannels)
  const out = new Int16Array(frames * 2)
  const tmp = new Float32Array(frames)

  for (let ch = 0; ch < 2; ch++) {
    if (ch < channels) audioData.copyTo(tmp, { planeIndex: ch, format: 'f32-planar' })
    else tmp.fill(0)
    for (let i = 0; i < frames; i++) {
      const v = Math.max(-1, Math.min(1, tmp[i]))
      out[i * 2 + ch] = v < 0 ? v * 0x8000 : v * 0x7fff
    }
  }
  return out
}

// 按 ~40ms 打包后经 WebSocket 发送（P2P 失败时的回退通道）
function sendPcmFrame (audioData) {
  const r = state.relay
  if (!r.active || !r.lossless) return

  // 首帧上报真实采样率（WebSocket 回退通道）
  if (!r.formatSent) {
    r.formatSent = true
    r.sampleRate = audioData.sampleRate
    console.log('[pcm] WS 实际采样率:', audioData.sampleRate, '通道:', audioData.numberOfChannels)
    send({ t: 'relay', action: 'format', format: { codec: 'pcm', sampleRate: audioData.sampleRate, channels: Math.min(2, audioData.numberOfChannels || 2) } })
  }

  const out = audioDataToInt16(audioData)
  if (!out) return

  r.pendingPcm.push(out)
  r.pendingBytes += out.byteLength

  if (r.pendingBytes >= 7680) flushPcm(false)
}

function flushPcm (force) {
  const r = state.relay
  if (!r.active || !r.lossless || r.pendingBytes === 0) return
  if (!force && r.pendingBytes < 7680) return

  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    r.pendingPcm = []
    r.pendingBytes = 0
    return
  }

  // 积压保护：网络跟不上时整体丢弃当前包，避免延迟越积越大
  if (state.ws.bufferedAmount > 400_000) {
    r.dropped += 1
    r.pendingPcm = []
    r.pendingBytes = 0
    return
  }

  let merged
  if (r.pendingPcm.length === 1) {
    merged = r.pendingPcm[0]
  } else {
    merged = new Int16Array(r.pendingBytes / 2)
    let offset = 0
    for (const chunk of r.pendingPcm) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
  }

  r.bytes += merged.byteLength
  r.messages += 1
  sendBinary(merged.buffer)

  r.pendingPcm = []
  r.pendingBytes = 0
}

// ---------- 无损 P2P：DataChannel 直接传 PCM ----------
async function startPcmSender (dc) {
  if (state.pcm.active) return
  try {
    const ctx = new AudioContext({ sampleRate: 48000 })
    await ctx.resume()
    const source = ctx.createMediaStreamSource(state.stream)
    const dest = ctx.createMediaStreamDestination()
    dest.channelCount = 2
    source.connect(dest)

    state.pcm = {
      active: true,
      dc,
      ctx,
      reader: null,
      bytes: 0,
      prevBytes: 0,
      prevTs: 0,
      pending: [],
      pendingBytes: 0,
      messages: 0,
      dropped: 0,
      formatSent: false,
      sampleRate: 48000,
      flushTimer: setInterval(() => flushPcmDc(true), 60)
    }

    const proc = new MediaStreamTrackProcessor({ track: dest.stream.getAudioTracks()[0] })
    const reader = proc.readable.getReader()
    state.pcm.reader = reader
    ;(async () => {
      while (state.pcm.active) {
        let chunk
        try {
          chunk = await reader.read()
        } catch {
          break
        }
        if (chunk.done) break
        try {
          const ad = chunk.value
          // 首帧上报真实采样率，避免 44.1k/48k 错位导致变调与欠载
          if (!state.pcm.formatSent) {
            state.pcm.formatSent = true
            state.pcm.sampleRate = ad.sampleRate
            console.log('[pcm] DataChannel 实际采样率:', ad.sampleRate, '通道:', ad.numberOfChannels)
            try {
              dc.send(JSON.stringify({ type: 'format', sampleRate: ad.sampleRate, channels: Math.min(2, ad.numberOfChannels || 2) }))
            } catch { /* ignore */ }
          }
          const out = audioDataToInt16(ad)
          if (out) {
            state.pcm.pending.push(out)
            state.pcm.pendingBytes += out.byteLength
            if (state.pcm.pendingBytes >= 7680) flushPcmDc(false)
          }
        } catch { /* ignore */ }
        try { chunk.value.close() } catch { /* ignore */ }
      }
    })()

    startPcmStats()
  } catch (err) {
    console.error('[pcm] DataChannel 发送启动失败', err)
    stopPcm()
    startRelay()
  }
}

function flushPcmDc (force) {
  const s = state.pcm
  if (!s.active || s.pendingBytes === 0) return
  if (!force && s.pendingBytes < 7680) return

  const dc = s.dc
  if (!dc || dc.readyState !== 'open') {
    s.pending = []
    s.pendingBytes = 0
    return
  }
  // 积压保护：SCTP 发送缓冲区过大时丢弃当前包
  if (dc.bufferedAmount > 400_000) {
    s.dropped += 1
    s.pending = []
    s.pendingBytes = 0
    return
  }

  let merged
  if (s.pending.length === 1) {
    merged = s.pending[0]
  } else {
    merged = new Int16Array(s.pendingBytes / 2)
    let offset = 0
    for (const chunk of s.pending) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
  }

  try {
    dc.send(merged.buffer)
    s.bytes += merged.byteLength
    s.messages += 1
  } catch {
    s.dropped += 1
  }
  s.pending = []
  s.pendingBytes = 0
}

function stopPcm () {
  const s = state.pcm
  if (!s || (!s.active && !s.ctx)) return
  s.active = false
  try { s.flushTimer && clearInterval(s.flushTimer) } catch { /* ignore */ }
  try { s.reader && s.reader.cancel() } catch { /* ignore */ }
  try { s.ctx && s.ctx.state !== 'closed' && s.ctx.close() } catch { /* ignore */ }
  state.pcm = { active: false, dc: null, ctx: null, reader: null, bytes: 0, prevBytes: 0, prevTs: 0, pending: [], pendingBytes: 0, messages: 0, dropped: 0, formatSent: false, sampleRate: 48000, flushTimer: null }
}

function startPcmStats () {
  if (state.statsTimer) clearInterval(state.statsTimer)
  state.statsTimer = setInterval(() => {
    const s = state.pcm
    if (!s.active) return
    const now = performance.now()
    if (s.prevTs) {
      const dt = (now - s.prevTs) / 1000
      el.stBitrate.textContent = Math.round(((s.bytes - s.prevBytes) * 8) / dt / 1000) + ' kbps'
    }
    s.prevBytes = s.bytes
    s.prevTs = now
    el.stRtt.textContent = '—'
    el.stLoss.textContent = 'SCTP'
    el.stRoute.textContent = 'P2P · PCM（无损）'
  }, 1000)
}

function stopRelay () {
  const r = state.relay
  if (!r || (!r.active && !r.encoder && !r.ctx)) return
  r.active = false
  try { r.flushTimer && clearInterval(r.flushTimer) } catch { /* ignore */ }
  try { r.reader && r.reader.cancel() } catch { /* ignore */ }
  try { r.encoder && r.encoder.state !== 'closed' && r.encoder.close() } catch { /* ignore */ }
  try { r.ctx && r.ctx.state !== 'closed' && r.ctx.close() } catch { /* ignore */ }
  state.relay = {
    active: false,
    encoder: null,
    ctx: null,
    reader: null,
    bytes: 0,
    prevBytes: 0,
    prevTs: 0,
    lossless: false,
    formatSent: false,
    sampleRate: 48000,
    pendingPcm: [],
    pendingBytes: 0,
    messages: 0,
    dropped: 0,
    flushTimer: null
  }
}

function startRelayStats () {
  if (state.statsTimer) clearInterval(state.statsTimer)
  state.statsTimer = setInterval(() => {
    const r = state.relay
    if (!r.active) return
    const now = performance.now()
    if (r.prevTs) {
      const dt = (now - r.prevTs) / 1000
      const kbps = Math.round(((r.bytes - r.prevBytes) * 8) / dt / 1000)
      el.stBitrate.textContent = kbps + ' kbps'
    }
    r.prevBytes = r.bytes
    r.prevTs = now
    el.stRtt.textContent = '—'
    el.stLoss.textContent = 'TCP'
    el.stRoute.textContent = r.lossless ? '无损 PCM' : '中继隧道'
  }, 1000)
}

// ---------- 统计 ----------
function readRoute (pc, report) {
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
    if (!pc) return
    let report
    try { report = await pc.getStats() } catch { return }

    let outbound = null
    let remoteIn = null
    report.forEach((r) => {
      if (r.type === 'outbound-rtp' && r.kind === 'audio') outbound = r
      if (r.type === 'remote-inbound-rtp' && r.kind === 'audio') remoteIn = r
    })
    if (!outbound) return

    const now = outbound.timestamp || performance.now()
    if (state.prevTs && now > state.prevTs) {
      const dt = (now - state.prevTs) / 1000
      const kbps = Math.round(((outbound.bytesSent - state.prevBytesSent) * 8) / dt / 1000)
      el.stBitrate.textContent = kbps + ' kbps'
    }
    state.prevBytesSent = outbound.bytesSent || 0
    state.prevTs = now

    if (remoteIn) {
      if (remoteIn.roundTripTime != null) el.stRtt.textContent = Math.round(remoteIn.roundTripTime * 1000) + ' ms'
      const lost = remoteIn.packetsLost || 0
      const sent = outbound.packetsSent || 0
      const loss = sent > 0 ? (lost / sent) * 100 : 0
      el.stLoss.textContent = loss.toFixed(loss < 1 ? 1 : 0) + '%'
    }

    el.stRoute.textContent = readRoute(pc, report)
  }, 1000)
}

// ---------- 停止 ----------
function stopCapture () {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => { try { t.stop() } catch { /* ignore */ } })
    state.stream = null
  }
  stopMeter()
}

function stopAll () {
  state.wanted = false
  if (state.retryTimer) {
    clearTimeout(state.retryTimer)
    state.retryTimer = null
  }
  send({ t: 'bye' })
  closeWs()
  teardownPeer()
  stopRelay()
  stopCapture()
  state.room = null
  state.joinUrl = ''

  showOnly(el.setupCard)
  setNet('未启动')
  setBadge('等待手机', 'wait')
  el.roomCode.textContent = '------'
  el.joinUrl.textContent = ''
  el.joinUrlWan.textContent = ''
  el.qrImg.classList.add('hidden')
  el.qrImg.removeAttribute('src')
  el.qrImgWan.classList.add('hidden')
  el.qrImgWan.removeAttribute('src')
  el.lanBlock.classList.remove('hidden')
  el.wanBlock.classList.remove('hidden')
  el.qrHint.classList.remove('hidden')
  el.qrHint.textContent = '填入隧道域名后可生成二维码'
  el.iceHint.textContent = ''
  el.stBitrate.textContent = '—'
  el.stRtt.textContent = '—'
  el.stLoss.textContent = '—'
  el.stRoute.textContent = '—'
}

// ---------- 复制链接 ----------
async function copyJoinUrl () {
  if (!state.joinUrl) {
    el.btnCopy.textContent = '无可复制链接'
    setTimeout(() => { el.btnCopy.textContent = '复制链接' }, 1500)
    return
  }
  try {
    await navigator.clipboard.writeText(state.joinUrl)
    el.btnCopy.textContent = '已复制'
  } catch {
    el.btnCopy.textContent = '复制失败'
  }
  setTimeout(() => { el.btnCopy.textContent = '复制链接' }, 1500)
}

// ---------- 初始化 ----------
function init () {
  try {
    el.serverUrl.value = localStorage.getItem('pclink.serverUrl') || 'http://127.0.0.1:7801'
    el.publicUrl.value = localStorage.getItem('pclink.publicUrl') || ''
  } catch { /* ignore */ }

  // 音质档位：160/256/320 kbps（Opus）或 lossless（PCM 48kHz/16bit）
  function applyQuality (value) {
    const v = ['160', '256', '320', 'lossless'].includes(String(value)) ? String(value) : '320'
    state.lossless = v === 'lossless'
    state.qualityKbps = state.lossless ? 320 : Number(v)
    el.quality.value = v
    el.qualityHint.textContent = state.lossless
      ? '无损模式走本机中继，不走 WebRTC：请确保手机与电脑同一局域网；经隧道约 691 MB/小时。'
      : ''
  }
  
  applyQuality(localStorage.getItem('pclink.quality') || '320')
  el.quality.addEventListener('change', () => {
    applyQuality(el.quality.value)
    try { localStorage.setItem('pclink.quality', el.quality.value) } catch { /* ignore */ }
    if (state.wanted) el.qualityHint.textContent += '（重新开始共享后生效）'
  })

  window.pclink.appInfo().then((info) => {
    el.version.textContent = `v${info.version} · Electron ${info.electron}`
  }).catch(() => {})

  el.btnStart.addEventListener('click', start)
  
  // 首页「刷新外网节点」：仅打包版可用
  if (el.btnRefreshTunnel) {
    if (!window.pclink || typeof window.pclink.restartTunnel !== 'function') {
      el.btnRefreshTunnel.classList.add('hidden')
    } else {
      el.btnRefreshTunnel.addEventListener('click', async () => {
        const old = el.btnRefreshTunnel.textContent
        el.btnRefreshTunnel.disabled = true
        el.btnRefreshTunnel.textContent = '获取中…'
        el.setupHint.textContent = '正在重新获取外网节点…'
        try {
          const r = await window.pclink.restartTunnel()
          if (r && r.ok) {
            el.setupHint.textContent = '外网节点已更新，二维码将自动刷新。'
          } else {
            el.setupHint.textContent = '获取失败：' + ((r && r.error) || '请稍后重试')
          }
        } catch (err) {
          el.setupHint.textContent = '获取失败：' + err.message
        } finally {
          el.btnRefreshTunnel.disabled = false
          el.btnRefreshTunnel.textContent = old
        }
      })
    }
  }
  el.btnStop.addEventListener('click', stopAll)
  el.btnCopy.addEventListener('click', copyJoinUrl)

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') stopAll()
  })

  // 电脑端网络恢复时立即重连信令
  window.addEventListener('online', () => {
    if (state.wanted && (!state.ws || state.ws.readyState !== WebSocket.OPEN)) openWs()
  })

  applyBootstrap()
}

// 一键启动（start.cmd → scripts/launch.js）或打包 exe 传入的参数
function handleBootstrap (info) {
  if (!info) return
  if (info.serverUrl) el.serverUrl.value = info.serverUrl

  if (info.tunnelDown) {
    el.publicUrl.value = ''
    if (state.room) {
      state.joinUrl = state.lanUrl || ''
      renderShareCard(state.room.code, { lanUrl: state.lanUrl, wanUrl: '' })
      el.liveHint.textContent = '公网隧道已断开：外网二维码失效，点「刷新外网节点」或重启程序恢复。'
    } else {
      el.setupHint.textContent = '公网隧道已断开或失效，点「刷新外网节点」重新获取。'
    }
    return
  }

  if (info.publicUrl) {
    el.publicUrl.value = info.publicUrl
    if (!state.wanted) {
      el.setupHint.textContent = info.autostart
        ? '已自动填入公网地址，正在开始共享…'
        : '外网节点已更新，二维码将自动刷新。'
    }
    // 共享中隧道地址更新（比如重启后域名变化）：同步刷新二维码
    if (state.room) {
      const wanUrl = `${info.publicUrl.replace(/\/+$/, '')}/?c=${state.room.code}`
      if (wanUrl !== state.joinUrl) {
        state.joinUrl = state.lanUrl || wanUrl
        renderShareCard(state.room.code, { lanUrl: state.lanUrl, wanUrl })
      }
    }
  }
  if (info.autostart && !state.wanted) {
    // 桌面端已拿到采集授权（setDisplayMediaRequestHandler），可直接开始；
    // 个别环境如要求手势，会提示用户点一下按钮。
    setTimeout(() => { if (!state.wanted) start() }, 800)
  }
}

async function applyBootstrap () {
  try {
    const info = await window.pclink.bootstrap()
    handleBootstrap(info)
    // 打包 exe：隧道建好后主进程会再次推送地址
    window.pclink.onBootstrapUpdated(handleBootstrap)
  } catch { /* 手动启动模式 */ }
}

// 调试句柄：开发者工具控制台可直接查看连接状态
window.__pcdesktop = state

init()
