'use strict'

/*
 * 一键启动：信令服务 + 公网隧道 + 桌面端（自动填入隧道地址）
 *
 *   node scripts/launch.js            # 全自动
 *   node scripts/launch.js --no-tunnel  # 只起服务 + 桌面端（局域网模式）
 *
 * start.cmd 调用的就是这里。关闭桌面端窗口即全部退出。
 */

const net = require('net')
const path = require('path')
const { spawn } = require('child_process')
const { LABELS, startTunnel } = require('./tunnel-lib')

const ROOT = path.join(__dirname, '..')
const PORT = Number(process.env.PORT || 7801)
const SERVER_URL = `http://127.0.0.1:${PORT}`
const NO_TUNNEL = process.argv.includes('--no-tunnel')

const children = []

function log (tag, text) {
  const time = new Date().toTimeString().slice(0, 8)
  console.log(`[${time}][${tag}] ${text}`)
}

function pipeWithTag (child, tag) {
  const onData = (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (line.trim()) log(tag, line.trim())
    }
  }
  if (child.stdout) child.stdout.on('data', onData)
  if (child.stderr) child.stderr.on('data', onData)
}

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

async function waitPort (port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portBusy(port)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

function resolveElectron () {
  try {
    return require(path.join(ROOT, 'desktop', 'node_modules', 'electron'))
  } catch {
    const exe = path.join(ROOT, 'desktop', 'node_modules', 'electron', 'dist',
      process.platform === 'win32' ? 'electron.exe' : 'electron')
    return exe
  }
}

function cleanup () {
  for (const child of children) {
    try { if (child && !child.killed) child.kill() } catch { /* ignore */ }
  }
  children.length = 0
}

async function main () {
  console.log('')
  console.log('  PC Audio Link 一键启动')
  console.log('  ─────────────────────────────────────────────')

  // 1. 信令服务
  let serverChild = null
  if (await portBusy(PORT)) {
    log('server', `端口 ${PORT} 已有服务在运行，直接复用`)
  } else {
    log('server', '正在启动信令服务…')
    serverChild = spawn(process.execPath, [path.join(ROOT, 'server', 'src', 'index.js')], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    children.push(serverChild)
    pipeWithTag(serverChild, 'server')
    serverChild.on('exit', (code) => {
      if (code !== 0 && code !== null) log('server', `进程退出（code=${code}）`)
    })
    if (!(await waitPort(PORT, 15000))) {
      log('server', '启动超时，请检查 server 依赖是否安装（npm.cmd run setup）')
      cleanup()
      process.exit(1)
    }
    log('server', `就绪: ${SERVER_URL}`)
  }

  // 2. 公网隧道
  let tunnelUrl = ''
  let tunnelChild = null
  if (NO_TUNNEL) {
    log('tunnel', '已跳过（--no-tunnel，使用局域网模式）')
  } else {
    const result = await startTunnel({
      log: (text) => log('tunnel', text.replace(/^\[tunnel\]\s*/, ''))
    })
    if (result.ok) {
      tunnelChild = result.child
      tunnelUrl = result.url
      children.push(tunnelChild)
      tunnelChild.on('exit', (code) => {
        log('tunnel', `${LABELS[result.provider]} 已断开（code=${code}）。需要跨网络时请重启 start.cmd`)
      })
    } else {
      log('tunnel', '隧道创建失败，将以局域网模式运行（手机需与电脑同一 Wi-Fi）')
    }
  }

  // 3. 桌面端
  const electronPath = resolveElectron()
  log('desktop', '正在打开桌面端窗口…')
  const env = {
    ...process.env,
    PCLINK_SERVER_URL: SERVER_URL,
    PCLINK_PUBLIC_URL: tunnelUrl || '',
    PCLINK_AUTOSTART: tunnelUrl ? '1' : '0'
  }
  const desktop = spawn(electronPath, ['.'], {
    cwd: path.join(ROOT, 'desktop'),
    stdio: 'inherit',
    env
  })
  children.push(desktop)

  desktop.on('exit', (code) => {
    log('desktop', '桌面端已关闭，正在停止其他进程…')
    cleanup()
    process.exit(code == null ? 0 : code)
  })

  console.log('')
  console.log('  ─────────────────────────────────────────────')
  console.log('  已就绪：')
  if (tunnelUrl) {
    console.log(`  手机访问地址: ${tunnelUrl}`)
    console.log('  桌面端已自动填入该地址，并尝试自动开始共享。')
    console.log('  如果窗口提示需要确认，点一下「开始共享系统声音」即可。')
  } else {
    console.log(`  局域网地址:  http://<电脑IP>:${PORT}`)
    console.log('  桌面端启动后点击「开始共享系统声音」即可。')
  }
  console.log('')
  console.log('  关闭桌面端窗口 = 停止全部（服务 / 隧道）。')
  console.log('  ─────────────────────────────────────────────')
  console.log('')
}

process.on('SIGINT', () => { cleanup(); process.exit(0) })
process.on('SIGTERM', () => { cleanup(); process.exit(0) })
process.on('exit', cleanup)

main().catch((err) => {
  console.error('[launch] 启动失败:', err.message)
  cleanup()
  process.exit(1)
})
