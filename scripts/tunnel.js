'use strict'

/*
 * 把本机信令服务暴露到公网（单独运行版）。
 * 一键全自动启动请用 start.cmd（内部走 scripts/launch.js）。
 *
 * 用法：
 *   node scripts/tunnel.js                 # 自动选择供应商
 *   node scripts/tunnel.js serveo          # 指定供应商
 *   TUNNEL_PROVIDER=serveo node scripts/tunnel.js
 */

const { LABELS, startTunnel } = require('./tunnel-lib')

function printBanner (provider, url) {
  const line = '='.repeat(64)
  console.log('')
  console.log(line)
  console.log(`  隧道已建立（${LABELS[provider]}）`)
  console.log(`  手机访问地址: ${url}`)
  console.log('')
  console.log('  把这个地址填到桌面端「手机访问地址」，然后点「开始共享」。')
  console.log('  手机扫码或直接打开该地址即可（可用 4G 验证跨网）。')
  console.log('')
  console.log('  注意：每次启动地址都会变化；关闭本窗口隧道即断开。')
  console.log(line)
  console.log('')
}

async function main () {
  const forced = process.argv[2] || process.env.TUNNEL_PROVIDER || ''
  const order = forced ? [forced] : ['cloudflared', 'serveo', 'localhost.run']

  if (forced && !LABELS[forced]) {
    console.error(`[tunnel] 未知供应商: ${forced}（可选: cloudflared / serveo / localhost.run）`)
    process.exit(1)
  }

  console.log('')
  console.log(`[tunnel] 供应商顺序: ${order.join(' -> ')}`)
  console.log('')

  const result = await startTunnel({ order })
  if (!result.ok) {
    console.error('')
    console.error('  所有隧道供应商都失败了。可以尝试：')
    console.error('  1) 等 5~10 分钟后重试（Cloudflare 快速隧道有出口 IP 限流）')
    console.error('  2) winget install --id Cloudflare.cloudflared')
    console.error('  3) 手机与电脑在同一局域网时，直接用局域网地址，无需隧道')
    console.error('')
    process.exit(1)
  }

  printBanner(result.provider, result.url)

  const child = result.child
  child.on('exit', (code) => {
    console.log(`\n[tunnel] ${LABELS[result.provider]} 已断开（code=${code}）。重新运行即可更换新地址。`)
    process.exit(code == null ? 0 : code)
  })

  const stop = () => {
    try { child.kill() } catch { /* ignore */ }
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

main()
