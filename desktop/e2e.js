'use strict'

/*
 * 端到端测试（仅开发用）：electron e2e.js
 *
 * 用一个窗口扮演「电脑端」，另一个窗口加载手机 PWA 扮演「手机」，
 * 验证：系统声音采集 → 建房间 → 信令 → WebRTC 建连 → 手机端真的收到音频包。
 *
 * 前置条件：信令服务已在 http://127.0.0.1:7801 运行（npm run server）
 */

const path = require('path')
const { app, BrowserWindow, session, desktopCapturer, ipcMain } = require('electron')
const QRCode = require('qrcode')

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:7801'
const FORCE_RELAY = process.env.E2E_FORCE_RELAY === '1' || process.argv.includes('--relay')
const LOW_LATENCY = process.env.E2E_LOW_LATENCY === '1' || process.argv.includes('--ll')
const LOSSLESS = process.env.E2E_LOSSLESS === '1' || process.argv.includes('--lossless')
const TEST_RECONNECT = process.env.E2E_RECONNECT === '1' || process.argv.includes('--reconnect')
const TEST_STALL = process.env.E2E_CAPTURE_STALL === '1' || process.argv.includes('--stall')
const WAIT = (ms) => new Promise((r) => setTimeout(r, ms))

function log (...args) { console.log('[e2e]', ...args) }

function fail (message) {
  console.error('[e2e] FAILED:', message)
  app.exit(1)
}

function makeWindow (fileOrUrl, preload) {
  return new BrowserWindow({
    width: 460,
    height: 800,
    show: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
}

async function click (win, selector) {
  const pos = await win.webContents.executeJavaScript(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })()`)
  if (!pos) throw new Error('找不到元素: ' + selector)
  win.webContents.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
  win.webContents.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
}

async function poll (win, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = await win.webContents.executeJavaScript(expression)
      if (value) return value
    } catch { /* 页面可能还未就绪 */ }
    await WAIT(400)
  }
  throw new Error('等待超时: ' + label)
}

app.whenReady().then(async () => {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] })
      callback({ video: sources[0], audio: 'loopback' })
    } catch (err) {
      callback({})
    }
  })

  // 与 main.js 保持一致，避免渲染进程报“无 IPC handler”
  ipcMain.handle('qr', (_e, text) => QRCode.toDataURL(String(text), { margin: 1, width: 320 }))
  ipcMain.handle('app-info', () => ({ version: 'e2e', platform: process.platform, electron: process.versions.electron, chrome: process.versions.chrome }))
  ipcMain.handle('bootstrap', () => ({ serverUrl: BASE, publicUrl: '', autostart: false }))

  const desktopWin = makeWindow(path.join(__dirname, 'renderer', 'index.html'), path.join(__dirname, 'preload.js'))
  const phoneWin = makeWindow('about:blank')

  desktopWin.webContents.on('console-message', (e, level, message) => log('[desktop]', message))
  phoneWin.webContents.on('console-message', (e, level, message) => log('[phone]', message))

  try {
    await desktopWin.loadFile(path.join(__dirname, 'renderer', 'index.html'))
    await WAIT(600)

    log('点击「开始共享系统声音」')
    // 音质档位：无损用 lossless，其余统一 320 kbps
    const qualityValue = LOSSLESS ? 'lossless' : '320'
    await desktopWin.webContents.executeJavaScript(`(() => { const q = document.querySelector('#quality'); q.value = '${qualityValue}'; q.dispatchEvent(new Event('change')); return q.value })()`)
    if (FORCE_RELAY) {
      await desktopWin.webContents.executeJavaScript('window.__forceRelay = true')
      log('已开启强制中继模式（--relay / E2E_FORCE_RELAY=1）')
    }
    await click(desktopWin, '#btnStart')

    const code = await poll(
      desktopWin,
      `/^\\d{6}$/.test(document.querySelector('#roomCode').textContent.trim()) && document.querySelector('#roomCode').textContent.trim()`,
      20000,
      '生成配对码'
    )
    log('配对码:', code)

    log('打开手机页面并输入配对码')
    // 清掉 HTTP 缓存，确保测的是最新前端代码（之前遇到过 5 分钟缓存导致跑旧 app.js）
    await phoneWin.webContents.session.clearCache()
    await phoneWin.loadURL(`${BASE}/?c=${code}${LOW_LATENCY ? '&ll=1' : ''}`)
    await WAIT(600)
    await click(phoneWin, '#btnConnect')

    // 等待媒体真正流动：P2P 音频包或中继解码帧
    const phoneState = await poll(phoneWin, `(async () => {
      const s = window.__pcaudio
      if (!s) return null
      if (s.relay && s.relay.active && s.relay.frames > 20) {
        const audio = document.querySelector('#audio')
        return {
          mode: 'relay',
          frames: s.relay.frames,
          bytes: s.relay.bytes,
          ctx: s.relay.ctx ? s.relay.ctx.state : null,
          codec: s.relay.codec,
          pcmChannel: !!s.pcmCh,
          audio: !!audio.srcObject,
          paused: audio.paused,
          underruns: s.relay.underruns,
          extraBuffer: s.relay.extraBuffer,
          ll: s.lowLatency
        }
      }
      if (!s.pc) return null
      const report = await s.pc.getStats()
      let inbound = null
      report.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'audio') inbound = x })
      if (!inbound || !inbound.packetsReceived) return null
      return {
        mode: 'p2p',
        conn: s.pc.connectionState,
        ice: s.pc.iceConnectionState,
        track: !!document.querySelector('#audio').srcObject,
        bytes: inbound.bytesReceived,
        packets: inbound.packetsReceived,
        jitterMs: Math.round((inbound.jitter || 0) * 1000),
        ll: s.lowLatency
      }
    })()`, 25000, '手机端收到音频')
    log('手机端状态:', JSON.stringify(phoneState))

    const desktopState = await desktopWin.webContents.executeJavaScript(`(async () => {
      const s = window.__pcdesktop
      if (s.relay && s.relay.active) return { mode: 'relay', bytes: s.relay.bytes, messages: s.relay.messages, dropped: s.relay.dropped }
      if (s.pcm && s.pcm.active) return { mode: 'pcm-dc', bytes: s.pcm.bytes, messages: s.pcm.messages, dropped: s.pcm.dropped }
      if (!s.pc) return null
      const report = await s.pc.getStats()
      let outbound = null
      report.forEach((x) => { if (x.type === 'outbound-rtp' && x.kind === 'audio') outbound = x })
      return {
        mode: 'p2p',
        conn: s.pc.connectionState,
        ice: s.pc.iceConnectionState,
        bytesSent: outbound ? outbound.bytesSent : 0,
        packetsSent: outbound ? outbound.packetsSent : 0
      }
    })()`)
    log('电脑端状态:', JSON.stringify(desktopState))

    const relayMode = phoneState && phoneState.mode === 'relay'
    if (LOW_LATENCY && phoneState && phoneState.ll !== true) return fail('低延迟模式未生效')
    if (relayMode) {
      if (!phoneState.bytes) return fail('中继模式未收到音频数据')
      if (LOSSLESS && phoneState.codec !== 'pcm') return fail('无损模式未使用 PCM 帧: ' + phoneState.codec)
      if (LOSSLESS && !FORCE_RELAY && !phoneState.pcmChannel) return fail('无损 P2P 未建立数据通道')
      if (LOSSLESS && !FORCE_RELAY && (!desktopState || desktopState.mode !== 'pcm-dc')) return fail('桌面端未走 DataChannel: ' + (desktopState && desktopState.mode))
      if (LOSSLESS) {
        const avg = desktopState && desktopState.messages ? Math.round(desktopState.bytes / desktopState.messages) : 0
        log('无损打包统计:', 'messages=' + (desktopState && desktopState.messages), 'avg=' + avg + 'B', 'dropped=' + (desktopState && desktopState.dropped))
        if (avg && (avg < 4000 || avg > 14000)) return fail('PCM 合包大小异常: ' + avg + 'B')
      }
      if (!LOSSLESS && phoneState.codec !== 'opus') return fail('Opus 中继模式帧类型异常: ' + phoneState.codec)
      // 锁屏/后台能继续播放的前提：音频必须通过 <audio> 元素输出
      if (!phoneState.audio) return fail('中继模式未接入媒体元素（锁屏会被挂起）')
      if (phoneState.paused) return fail('中继模式媒体元素处于暂停状态')
    } else {
      if (!phoneState || phoneState.packets < 10) return fail('手机端未收到足够的音频包')
      if (!desktopState || desktopState.packetsSent < 10) return fail('电脑端未发送音频包')
      // 验证高音质设置真正写进了 SDP
      const sdpOk = await desktopWin.webContents.executeJavaScript(`(() => {
        const s = window.__pcdesktop
        return !!(s.pc && s.pc.localDescription && s.pc.localDescription.sdp.includes('maxaveragebitrate=320000'))
      })()`)
      if (!sdpOk) return fail('SDP 未使用 320 kbps 音质参数')
    }

    // 在电脑端播放一段测试音，验证“真实声音”能被采集并通过环路到达手机
    log('在电脑端播放 660Hz 测试音，测量 3 秒内手机端码率变化')
    await desktopWin.webContents.executeJavaScript(`(() => {
      window.__e2eTone = new AudioContext()
      const osc = window.__e2eTone.createOscillator()
      const gain = window.__e2eTone.createGain()
      osc.frequency.value = 660
      gain.gain.value = 0.35
      osc.connect(gain).connect(window.__e2eTone.destination)
      osc.start()
      return 'tone started'
    })()`)

    const media = await phoneWin.webContents.executeJavaScript(`(async () => {
      const s = window.__pcaudio
      const read = async () => {
        if (s.relay && s.relay.active) return { mode: 'relay', bytes: s.relay.bytes, frames: s.relay.frames }
        const report = await s.pc.getStats()
        let ib = null
        report.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'audio') ib = x })
        return ib ? { mode: 'p2p', bytes: ib.bytesReceived, packets: ib.packetsReceived } : null
      }
      const a = await read()
      const t0 = performance.now()
      await new Promise((r) => setTimeout(r, 3000))
      const b = await read()
      const dt = (performance.now() - t0) / 1000
      return {
        mode: b.mode,
        kbps: Math.round(((b.bytes - a.bytes) * 8) / dt / 1000),
        packets: b.packets,
        frames: b.frames,
        paused: document.querySelector('#audio').paused,
        ctx: s.relay && s.relay.ctx ? s.relay.ctx.state : null
      }
    })()`)
    log('测试音期间手机端接收:', JSON.stringify(media))

    await desktopWin.webContents.executeJavaScript(`(() => { try { window.__e2eTone.close() } catch (e) {} return 'tone stopped' })()`)

    if (TEST_RECONNECT) {
      log('点击手机端「重新连接」，验证会话能自动恢复')
      await phoneWin.webContents.executeJavaScript(`document.querySelector('#btnReconnect').click(); 'clicked'`)
      const recovered = await phoneWin.webContents.executeJavaScript(`(async () => {
        const t0 = performance.now()
        while (performance.now() - t0 < 15000) {
          const s = window.__pcaudio
          const relayOk = s.relay && s.relay.active && s.relay.bytes > 0
          const p2pOk = s.pc && s.pc.connectionState === 'connected'
          if (relayOk || p2pOk) return true
          await new Promise((r) => setTimeout(r, 300))
        }
        return false
      })()`)
      if (!recovered) return fail('重新连接后 15 秒内未恢复音频通道')
      const extra = await phoneWin.webContents.executeJavaScript(`(async () => {
        const s = window.__pcaudio
        const read = async () => {
          if (s.relay && s.relay.active) return s.relay.bytes
          if (!s.pc) return 0
          const report = await s.pc.getStats()
          let ib = null
          report.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'audio') ib = x })
          return ib ? ib.bytesReceived : 0
        }
        const a = await read()
        await new Promise((r) => setTimeout(r, 2500))
        const b = await read()
        return b - a
      })()`)
      if (!(extra > 0)) return fail('重新连接后音频未继续传输')
      log('[reconnect] ok bytes+' + extra)
    }

    if (!(media.kbps >= 8)) return fail('测试音期间码率过低，音频可能未真正传输: ' + media.kbps + ' kbps')
    if (LOSSLESS && !(media.kbps >= 1000)) return fail('无损模式码率异常偏低（预期 ≈1500 kbps）: ' + media.kbps + ' kbps')
    if (media.mode === 'relay' && media.ctx !== 'running') return fail('中继模式音频上下文未运行: ' + media.ctx)

    if (TEST_STALL) {
      log('模拟桌面端采集失效：直接停掉当前采集轨道，等待采集心跳自愈')
      const before = await desktopWin.webContents.executeJavaScript(`({ captureAt: window.__pcdesktop.captureAt, seq: window.__pcdesktop.sessionSeq })`)
      await phoneWin.webContents.executeJavaScript(`(() => {
        window.__stallOldPc = window.__pcaudio.pc || null
        window.__stallOldRelay = window.__pcaudio.relay || null
        return true
      })()`)
      const stopped = await desktopWin.webContents.executeJavaScript(`(() => {
        const s = window.__pcdesktop
        if (!s.stream) return 'no-stream'
        s.stream.getAudioTracks().forEach(t => { try { t.stop() } catch {} })
        return 'stopped'
      })()`)
      log('已停掉桌面端采集轨道:', stopped)
      const recaptured = await desktopWin.webContents.executeJavaScript(`(async () => {
        const s = window.__pcdesktop
        const t0 = performance.now()
        while (performance.now() - t0 < 20000) {
          if (s.captureAt > ${before.captureAt} && s.stream && s.stream.getAudioTracks().some(t => t.readyState === 'live')) {
            return { captureAt: s.captureAt, seq: s.sessionSeq }
          }
          await new Promise(r => setTimeout(r, 250))
        }
        return null
      })()`)
      if (!recaptured) return fail('采集失效后 20 秒内未自动重新采集')
      log('桌面端已自动重新采集:', JSON.stringify(recaptured))
      const resumed = await poll(phoneWin, `(async () => {
        const s = window.__pcaudio
        if (s.relay && s.relay.active && s.relay !== window.__stallOldRelay && s.relay.frames > 20) {
          return { mode: 'relay', frames: s.relay.frames }
        }
        if (!s.pc || s.pc === window.__stallOldPc) return null
        const report = await s.pc.getStats()
        let inbound = null
        report.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'audio') inbound = x })
        if (inbound && inbound.packetsReceived > 20 && s.pc.connectionState === 'connected') {
          return { mode: 'p2p', packets: inbound.packetsReceived, conn: s.pc.connectionState }
        }
        return null
      })()`, 30000, '采集自愈后手机端重新收到音频')
      log('采集自愈后手机端状态:', JSON.stringify(resumed))
    }

    log('PASS: 系统声音已从桌面端推流到手机端',
      'mode=' + media.mode, 'tone=' + media.kbps + 'kbps',
      'phoneBytes=' + (phoneState.bytes || 0), 'desktopBytes=' + (desktopState.bytesSent || desktopState.bytes || 0))
    app.exit(0)
  } catch (err) {
    fail(err.message)
  }
})

setTimeout(() => fail('总超时'), 60000)
