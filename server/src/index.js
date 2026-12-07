'use strict'

/*
 * PC Audio Link - 信令 / 配对服务
 *
 * 职责：
 *   1. 桌面端创建房间（配对码），手机端用配对码加入
 *   2. 在两端之间转发 WebRTC 信令（SDP / ICE candidate）
 *   3. 下发 ICE 服务器配置（STUN + TURN，用于跨网络打洞/中继）
 *   4. 托管手机端 PWA 静态页面
 *
 * 媒体音频不经过本服务，走 WebRTC P2P（或 TURN 中继）。
 */

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const express = require('express')
const { WebSocketServer } = require('ws')

// ---------- 读取 server/.env（可选，零依赖） ----------
try {
  const envPath = path.join(__dirname, '..', '.env')
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (m && !m[1].startsWith('#') && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
      }
    }
  }
} catch (err) {
  console.warn('[env] 读取 .env 失败：', err.message)
}

const PORT = Number(process.env.PORT || 7801)
const HOST = process.env.HOST || '0.0.0.0'
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')
const ROOM_TTL_MS = Math.max(60 * 1000, Number(process.env.ROOM_TTL_MS || 12 * 60 * 60 * 1000))
const PUBLIC_DIR = path.join(__dirname, '..', 'public')

// ---------- ICE 配置 ----------
function buildIceServers () {
  const servers = [{
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun.cloudflare.com:3478'
    ]
  }]

  const turnUrls = (process.env.TURN_URLS || '')
    .split(',').map((s) => s.trim()).filter(Boolean)

  if (turnUrls.length > 0) {
    servers.push({
      urls: turnUrls,
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_PASSWORD || ''
    })
  } else if (process.env.DISABLE_PUBLIC_TURN !== '1') {
    // 公共免费 TURN（尽力而为，可能限速或失效）。
    // 正式长期使用请自建 coturn，并通过 TURN_URLS / TURN_USERNAME / TURN_PASSWORD 配置。
    servers.push({
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turns:openrelay.metered.ca:443'
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject'
    })
  }
  return servers
}
const ICE_SERVERS = buildIceServers()

// ---------- 房间 ----------
/** @type {Map<string, Room>} code -> room */
const rooms = new Map()

function sweepRooms () {
  const now = Date.now()
  for (const [code, room] of rooms) {
    if (room.expiresAt <= now) {
      notify(room.desktop, { t: 'error', code: 'room_expired', message: '配对码已过期，请在电脑端重新开始共享' })
      notify(room.phone, { t: 'error', code: 'room_expired', message: '配对码已过期，请在电脑端重新开始共享' })
      rooms.delete(code)
    }
  }
}

function createRoom () {
  sweepRooms()
  let code
  do {
    code = String(crypto.randomInt(100000, 1000000))
  } while (rooms.has(code))
  const room = {
    code,
    token: crypto.randomBytes(16).toString('hex'),
    createdAt: Date.now(),
    expiresAt: Date.now() + ROOM_TTL_MS,
    desktop: null,
    phone: null
  }
  rooms.set(code, room)
  console.log(`[room] 创建房间 ${code}`)
  return room
}

function lanUrls () {
  const urls = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) urls.push(`http://${info.address}:${PORT}`)
    }
  }
  return urls
}

// ---------- HTTP ----------
const app = express()
app.set('trust proxy', true)
app.disable('x-powered-by')
app.use(express.json({ limit: '16kb' }))

// 桌面端 Electron 页面是 file:// 环境，需要 CORS 才能调用本地服务
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.setHeader('Cache-Control', 'no-store')
  }
  if (req.method === 'OPTIONS' && req.path.startsWith('/api/')) return res.sendStatus(204)
  next()
})

app.use((req, res, next) => {
  // 手机端需要跨域探测各节点是否可达（/healthz）
  if (req.path === '/healthz') {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', '*')
    // Chrome 的 Private Network Access：公网页面探测内网地址需要这个头
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
  }
  next()
})

app.get('/healthz', (req, res) => res.json({ ok: true, ts: Date.now() }))

app.get('/api/config', (req, res) => {
  res.json({
    publicBaseUrl: PUBLIC_BASE_URL,
    lanUrls: lanUrls(),
    roomTtlMs: ROOM_TTL_MS
  })
})

app.get('/api/ice', (req, res) => res.json({ iceServers: ICE_SERVERS }))

// 创建房间（仅桌面端调用）
app.post('/api/rooms', (req, res) => {
  const room = createRoom()
  res.json({
    code: room.code,
    token: room.token,
    expiresAt: room.expiresAt,
    joinUrl: PUBLIC_BASE_URL ? `${PUBLIC_BASE_URL}/?c=${room.code}` : ''
  })
})

// 手机端 PWA 静态资源
app.use(express.static(PUBLIC_DIR, {
  etag: true,
  maxAge: '5m',
  setHeaders (res, filePath) {
    // 代码与页面必须协商缓存，避免更新后手机仍跑旧版本
    if (/\.(html|js|css|webmanifest)$/.test(filePath) || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache')
    }
  }
}))

app.use((req, res) => res.status(404).json({ error: 'not_found' }))

// ---------- WebSocket 信令 ----------
const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

/** 同一 IP 的握手尝试频率限制（防止配对码被暴力枚举） */
const attempts = new Map() // ip -> { count, resetAt }
const ATTEMPT_WINDOW_MS = 60 * 1000
const ATTEMPT_MAX = 30

function allowAttempt (ip) {
  const now = Date.now()
  let item = attempts.get(ip)
  if (!item || item.resetAt <= now) {
    item = { count: 0, resetAt: now + ATTEMPT_WINDOW_MS }
    attempts.set(ip, item)
  }
  item.count += 1
  return item.count <= ATTEMPT_MAX
}

function sendJson (ws, obj) {
  if (ws && ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)) } catch { /* ignore */ }
  }
}

function notify (ws, obj) { sendJson(ws, obj) }

function peerOf (ws) {
  const room = ws.room
  if (!room) return null
  return ws.role === 'desktop' ? room.phone : room.desktop
}

function detach (ws) {
  const room = ws.room
  if (!room) return
  const peer = peerOf(ws)
  // 只有“当前连接”离开才通知对端；被替换的旧连接迟到关闭时不要打扰新会话
  const wasCurrent =
    (ws.role === 'desktop' && room.desktop === ws) ||
    (ws.role === 'phone' && room.phone === ws)
  if (ws.role === 'desktop' && room.desktop === ws) room.desktop = null
  if (ws.role === 'phone' && room.phone === ws) room.phone = null
  ws.room = null
  ws.role = null
  if (peer && wasCurrent) notify(peer, { t: 'peer-left' })
}

function handleHello (ws, msg) {
  if (ws.room) return sendJson(ws, { t: 'error', code: 'already_joined', message: '已加入房间' })

  const code = String(msg.code || '').trim()
  const room = rooms.get(code)
  if (!room || room.expiresAt <= Date.now()) {
    return sendJson(ws, { t: 'error', code: 'room_not_found', message: '配对码不存在或已过期' })
  }

  if (msg.role === 'desktop') {
    if (typeof msg.token !== 'string' || msg.token !== room.token) {
      return sendJson(ws, { t: 'error', code: 'bad_token', message: '房间凭证无效' })
    }
    if (room.desktop && room.desktop !== ws) {
      // 电脑端重连：踢掉旧连接
      notify(room.desktop, { t: 'error', code: 'replaced', message: '该配对码已在另一处连接' })
      try { room.desktop.close() } catch { /* ignore */ }
    }
    room.desktop = ws
    ws.room = room
    ws.role = 'desktop'
    console.log(`[room] 电脑上线 ${code}`)
    sendJson(ws, { t: 'hello-ok', role: 'desktop', iceServers: ICE_SERVERS, peers: { desktop: true, phone: !!room.phone } })
    if (room.phone) notify(room.phone, { t: 'peer-joined', role: 'desktop' })
    return
  }

  if (msg.role === 'phone') {
    if (!allowAttempt(ws.ip)) {
      return sendJson(ws, { t: 'error', code: 'rate_limited', message: '尝试过于频繁，请稍后再试' })
    }
    if (room.phone && room.phone !== ws) {
      notify(room.phone, { t: 'error', code: 'replaced', message: '该配对码已连接另一台手机' })
      try { room.phone.close() } catch { /* ignore */ }
    }
    room.phone = ws
    ws.room = room
    ws.role = 'phone'
    console.log(`[room] 手机加入 ${code}`)
    sendJson(ws, { t: 'hello-ok', role: 'phone', iceServers: ICE_SERVERS, peers: { desktop: !!room.desktop, phone: true } })
    if (room.desktop) notify(room.desktop, { t: 'peer-joined', role: 'phone' })
    return
  }

  sendJson(ws, { t: 'error', code: 'bad_role', message: '未知客户端角色' })
}

wss.on('connection', (ws, req) => {
  // 关掉 Nagle，避免小包攒批导致音频突发/卡顿
  try { if (ws._socket) ws._socket.setNoDelay(true) } catch { /* ignore */ }

  ws.ip = String((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '')
  ws.isAlive = true
  ws.room = null
  ws.role = null

  ws.on('pong', () => { ws.isAlive = true })

  ws.on('message', (raw, isBinary) => {
    // 二进制帧：音频中继（桌面端 → 手机），仅透传不解析
    if (isBinary) {
      const peer = peerOf(ws)
      if (peer && ws.role === 'desktop' && peer.readyState === peer.OPEN) {
        try { peer.send(raw) } catch { /* ignore */ }
      }
      return
    }

    let msg
    try {
      msg = JSON.parse(String(raw))
    } catch {
      return sendJson(ws, { t: 'error', code: 'bad_json', message: '消息格式错误' })
    }
    if (!msg || typeof msg !== 'object') return

    if (msg.t === 'hello') return handleHello(ws, msg)

    if (!ws.room) return sendJson(ws, { t: 'error', code: 'not_joined', message: '请先加入房间' })

    if (msg.t === 'signal') {
      const peer = peerOf(ws)
      if (!peer) return sendJson(ws, { t: 'error', code: 'peer_offline', message: '对端不在线' })
      return sendJson(peer, { t: 'signal', data: msg.data })
    }

    // 中继模式控制消息：通知手机开始/停止接收隧道音频
    if (msg.t === 'relay') {
      const peer = peerOf(ws)
      if (!peer) return sendJson(ws, { t: 'error', code: 'peer_offline', message: '对端不在线' })
      return sendJson(peer, msg)
    }

    if (msg.t === 'bye') {
      const isDesktop = ws.role === 'desktop'
      const room = ws.room
      detach(ws)
      if (isDesktop && room) {
        // 电脑端主动停止：立即作废配对码，避免手机扫到旧码一直等待
        rooms.delete(room.code)
        notify(room.phone, { t: 'error', code: 'room_closed', message: '电脑端已停止共享' })
      }
      try { ws.close() } catch { /* ignore */ }
    }
  })

  ws.on('close', () => {
    const wasDesktop = ws.role === 'desktop'
    const room = ws.room
    detach(ws)
    // 电脑端异常退出且无手机在线：回收房间
    if (wasDesktop && room && !room.phone) rooms.delete(room.code)
  })
  ws.on('error', () => detach(ws))
})

// 心跳，清理半死连接
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      try { ws.terminate() } catch { /* ignore */ }
      continue
    }
    ws.isAlive = false
    try { ws.ping() } catch { /* ignore */ }
  }
}, 30 * 1000)
heartbeat.unref?.()

const sweeper = setInterval(sweepRooms, 5 * 60 * 1000)
sweeper.unref?.()

server.listen(PORT, HOST, () => {
  console.log('')
  console.log('  PC Audio Link 信令服务已启动')
  console.log(`  本机:   http://localhost:${PORT}`)
  for (const url of lanUrls()) console.log(`  局域网: ${url}`)
  if (PUBLIC_BASE_URL) console.log(`  公网:   ${PUBLIC_BASE_URL}`)
  else console.log('  公网:   未设置 PUBLIC_BASE_URL（跨网络请在电脑端填写隧道域名）')
  const turn = ICE_SERVERS.find((s) => String(s.urls).includes('turn'))
  console.log(`  TURN:   ${process.env.TURN_URLS ? '已使用自定义 TURN' : (turn ? '使用公共 TURN（可能失效，建议自建）' : '未配置')}`)
  console.log('')
})

process.on('SIGINT', () => { server.close(() => process.exit(0)) })
process.on('SIGTERM', () => { server.close(() => process.exit(0)) })
