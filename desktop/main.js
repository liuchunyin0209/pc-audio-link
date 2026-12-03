'use strict'

const path = require('path')
const fs = require('fs')
const net = require('net')
const { spawn } = require('child_process')
const { app, BrowserWindow, ipcMain, session, desktopCapturer, shell } = require('electron')
const QRCode = require('qrcode')

const SMOKE = process.argv.includes('--smoke')
// 打包后的 exe 自带服务与隧道（不需要 Node / start.cmd）；开发态由 scripts/launch.js 编排
const EMBEDDED = app.isPackaged

let win = null
let serverChild = null
let tunnelChild = null

const bootstrap = {
  serverUrl: process.env.PCLINK_SERVER_URL || 'http://127.0.0.1:7801',
  publicUrl: process.env.PCLINK_PUBLIC_URL || '',
  autostart: process.env.PCLINK_AUTOSTART === '1'
}

const ICON_PATH = EMBEDDED
  ? path.join(process.resourcesPath, 'icon.png')
  : path.join(__dirname, 'assets', 'icon.png')

function portBusy (port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const done = (busy) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(busy)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(800, () => done(false))
  })
}

async function waitPort (port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portBusy(port)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

// 打包模式：拉起内置信令服务 + 自动建隧道，然后把地址推给界面
async function ensureEmbeddedServices () {
  if (!EMBEDDED) return
  const port = Number(process.env.PORT || 7801)
  process.env.PORT = String(port)
  bootstrap.serverUrl = `http://127.0.0.1:${port}`

  try {
    if (!(await portBusy(port))) {
      const entry = path.join(process.resourcesPath, 'server', 'src', 'index.js')
      serverChild = spawn(process.execPath, [entry], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore'
      })
      await waitPort(port, 15000)
    }
  } catch (err) {
    console.error('[embedded] 信令服务启动失败:', err.message)
  }

  try {
    const tunnelLib = require(path.join(process.resourcesPath, 'scripts', 'tunnel-lib.js'))
    const result = await tunnelLib.startTunnel({ log: (t) => console.log(t) })
    if (result.ok) {
      tunnelChild = result.child
      bootstrap.publicUrl = result.url
      bootstrap.autostart = true

      // 隧道意外断开时通知界面，避免旧二维码继续被使用
      tunnelChild.on('exit', (code) => {
        bootstrap.publicUrl = ''
        if (win && !win.isDestroyed()) {
          win.webContents.send('bootstrap-updated', { ...bootstrap, autostart: false, tunnelDown: true })
        }
        console.warn('[embedded] 隧道已断开，code=', code)
      })
    }
  } catch (err) {
    console.error('[embedded] 隧道启动失败:', err.message)
  }

  if (win && !win.isDestroyed()) {
    win.webContents.send('bootstrap-updated', bootstrap)
  }
}

function createWindow () {
  win = new BrowserWindow({
    width: 480,
    height: 820,
    minWidth: 420,
    minHeight: 640,
    show: !SMOKE,
    title: 'PC Audio Link',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    backgroundColor: '#080b16',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 最小化后台时保持信令与统计定时器正常运行
      backgroundThrottling: false
    }
  })

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))

  // 页面内的外链（如文档）用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.on('closed', () => { win = null })
}

app.whenReady().then(() => {
  // 单实例：重复双击 start.cmd 时聚焦已有窗口，避免多个实例争用缓存目录
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
  // 系统声音采集：getDisplayMedia 的音频使用 WASAPI 环回（Windows）
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      if (!sources.length) return callback({})
      callback({ video: sources[0], audio: 'loopback' })
    } catch (err) {
      console.error('[capture] 选择采集源失败：', err)
      callback({})
    }
  }, { useSystemPicker: false })

  ipcMain.handle('qr', async (_event, text) => {
    return QRCode.toDataURL(String(text), {
      margin: 1,
      width: 320,
      errorCorrectionLevel: 'M',
      color: { dark: '#06121f', light: '#ffffff' }
    })
  })

  ipcMain.handle('app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome
  }))

  // 一键启动（scripts/launch.js）或打包模式传入的启动参数
  ipcMain.handle('bootstrap', () => bootstrap)

  createWindow()

  if (EMBEDDED) {
    ensureEmbeddedServices()
  }

  if (SMOKE) {
    // 冒烟测试：真实点击「开始共享」，验证 采集 → 建房间 → 信令 全链路
    const hardStop = setTimeout(() => {
      console.error('[smoke] hard timeout')
      app.exit(2)
    }, 40000)

    win.webContents.on('console-message', (event, level, message) => {
      console.log('[renderer]', message)
    })

    win.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 500))
        const pos = await win.webContents.executeJavaScript(`(() => {
          const r = document.querySelector('#btnStart').getBoundingClientRect()
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        })()`)
        win.webContents.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
        win.webContents.sendInputEvent({ type: 'mouseUp', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })

        await new Promise((resolve) => setTimeout(resolve, 9000))

        const result = await win.webContents.executeJavaScript(`({
          code: document.querySelector('#roomCode').textContent.trim(),
          badge: document.querySelector('#connBadge').textContent.trim(),
          live: document.querySelector('#liveHint').textContent.trim(),
          setup: document.querySelector('#setupHint').textContent.trim(),
          net: document.querySelector('#netState').textContent.trim(),
          meter: document.querySelector('#meterFill').style.width,
          hasQr: !!document.querySelector('#qrImg').getAttribute('src')
        })`)
        console.log('[smoke] ui state:', JSON.stringify(result))
      } catch (err) {
        console.error('[smoke] failed:', err.message)
      } finally {
        clearTimeout(hardStop)
        app.quit()
      }
    })
  }
})

app.on('window-all-closed', () => { app.quit() })

app.on('before-quit', () => {
  for (const child of [serverChild, tunnelChild]) {
    try { if (child && !child.killed) child.kill() } catch { /* ignore */ }
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
