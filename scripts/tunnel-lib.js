'use strict'

/*
 * 隧道供应商集合（供 tunnel.js 与 launch.js 复用）
 *
 * 每个供应商尝试启动后从输出里匹配公网 https 地址；成功返回 { provider, url, child }。
 */

const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const PORT = process.env.PORT || '7801'
const TARGET = process.env.TUNNEL_TARGET || `http://localhost:${PORT}`
const LOCAL_HOSTPORT = `127.0.0.1:${PORT}`

const URL_PATTERNS = {
  // 排除 api.trycloudflare.com（429 报错文本里会出现）
  cloudflared: /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i,
  serveo: /https:\/\/[a-z0-9.-]+\.serveousercontent\.com/i,
  'localhost.run': /https:\/\/[a-z0-9]+\.(?:app\.)?lhr\.life/i
}

const LABELS = {
  cloudflared: 'Cloudflare 快速隧道',
  serveo: 'serveo（SSH，免账号）',
  'localhost.run': 'localhost.run（SSH，免账号）'
}

function exists (p) {
  try { return fs.existsSync(p) } catch { return false }
}

function hasCommand (name) {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  const r = spawnSync(cmd, [name], { encoding: 'utf8' })
  return r.status === 0
}

function resolveCloudflared () {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  const r = spawnSync(cmd, ['cloudflared'], { encoding: 'utf8' })
  if (r.status === 0) {
    const first = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]
    if (first) return first
  }
  const candidates = [
    path.join(ROOT, 'tools', 'cloudflared.exe'),
    path.join(ROOT, 'tools', 'cloudflared')
  ]
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'))
  }
  candidates.push('C:\\Program Files (x86)\\cloudflared\\cloudflared.exe')
  candidates.push('C:\\Program Files\\cloudflared\\cloudflared.exe')
  return candidates.find(exists) || null
}

function sshCommand () {
  return process.platform === 'win32' ? 'ssh.exe' : 'ssh'
}

const PROVIDERS = {
  cloudflared () {
    const exe = resolveCloudflared()
    if (!exe) return null
    return spawn(exe, ['tunnel', '--url', TARGET], { stdio: ['ignore', 'pipe', 'pipe'] })
  },
  serveo () {
    if (!hasCommand('ssh')) return null
    return spawn(sshCommand(), [
      '-R', `80:${LOCAL_HOSTPORT}`,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=20',
      '-o', 'ExitOnForwardFailure=yes',
      '-T', 'serveo.net'
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
  },
  'localhost.run' () {
    if (!hasCommand('ssh')) return null
    return spawn(sshCommand(), [
      '-R', `80:${LOCAL_HOSTPORT}`,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=20',
      '-o', 'ExitOnForwardFailure=yes',
      '-T', 'nokey@localhost.run'
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
  }
}

/**
 * 启动一个供应商，等待公网地址出现。
 * @returns {Promise<{ok:boolean, provider?:string, url?:string, child?:import('child_process').ChildProcess, reason?:string, skipped?:boolean}>}
 */
function startProvider (name, { timeoutMs = 25000, log = console.log, echo = false } = {}) {
  return new Promise((resolve) => {
    if (!PROVIDERS[name]) return resolve({ ok: false, reason: '未知供应商', skipped: true })

    let child = null
    try {
      child = PROVIDERS[name]()
    } catch (err) {
      return resolve({ ok: false, reason: err.message })
    }
    if (!child) {
      return resolve({ ok: false, skipped: true, reason: '未安装或不可用' })
    }

    let settled = false
    let url = null
    let output = ''

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!result.ok && child) {
        try { child.kill() } catch { /* ignore */ }
      }
      resolve(result)
    }

    const timer = setTimeout(() => {
      finish({ ok: false, reason: '等待公网地址超时' })
    }, timeoutMs)

    const onData = (buf) => {
      const text = String(buf)
      if (echo) process.stdout.write(text)
      output += text
      // 明确限流时立即失败，尽快切换下一个供应商
      if (!url && /429|too many requests|rate limit/i.test(output)) {
        return finish({ ok: false, reason: '被供应商限流（429）' })
      }
      if (!url) {
        const m = URL_PATTERNS[name].exec(output)
        if (m) {
          url = m[0]
          log(`[tunnel] ${LABELS[name]} 已分配地址: ${url}`)
          finish({ ok: true, provider: name, url, child })
        }
      }
    }

    if (child.stdout) child.stdout.on('data', onData)
    if (child.stderr) child.stderr.on('data', onData)

    child.on('error', (err) => finish({ ok: false, reason: err.message }))
    child.on('exit', (code) => {
      if (url) return // 已经交付，后续退出由调用方处理
      const limited = /429|too many|rate limit/i.test(output)
      finish({
        ok: false,
        reason: limited ? '被供应商限流（429）' : `启动失败（code=${code}）`
      })
    })
  })
}

/**
 * 按顺序尝试多个供应商，返回第一个成功的。
 */
async function startTunnel ({ order = ['cloudflared', 'localhost.run', 'serveo'], log = console.log, echo = false } = {}) {
  for (const name of order) {
    if (!LABELS[name]) {
      log(`[tunnel] 跳过未知供应商: ${name}`)
      continue
    }
    log(`[tunnel] 尝试 ${LABELS[name]} …`)
    const result = await startProvider(name, {
      timeoutMs: name === 'cloudflared' ? 25000 : 40000,
      log,
      echo
    })
    if (result.ok) return result

    if (result.skipped) log(`[tunnel] ${LABELS[name]} 不可用：${result.reason}，换下一个`)
    else log(`[tunnel] ${LABELS[name]} 失败：${result.reason}，换下一个`)
  }
  return { ok: false, reason: '所有供应商均失败' }
}

module.exports = {
  LABELS,
  startTunnel,
  startProvider,
  resolveCloudflared
}
