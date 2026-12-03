'use strict'

/*
 * 打包 Windows 便携版（无需安装器、无需管理员权限）
 *
 *   node scripts/pack.js
 *
 * 产物: dist/PC Audio Link-win32-x64/PCAudioLink.exe
 * 说明: 打包后的 exe 自带信令服务与隧道客户端，不需要 Node / start.cmd。
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const DESKTOP = path.join(ROOT, 'desktop')
const OUT = path.join(ROOT, 'dist')
const ICON_PNG = path.join(DESKTOP, 'assets', 'icon.png')
const ICON_256 = path.join(DESKTOP, 'assets', 'icon-256.png')
const ICON_ICO = path.join(DESKTOP, 'assets', 'icon.ico')

function req (name) {
  return require(path.join(DESKTOP, 'node_modules', name))
}

// 按 ICO 规范拼装（单帧 256x256 PNG，Windows Vista+ 原生支持）
async function makeIco () {
  const png = fs.existsSync(ICON_256)
    ? fs.readFileSync(ICON_256)
    : fs.readFileSync(ICON_PNG) // 兜底：直接用原图（可能被系统忽略尺寸）

  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(1, 4) // count

  const entry = Buffer.alloc(16)
  entry.writeUInt8(0, 0) // width 0 = 256
  entry.writeUInt8(0, 1) // height 0 = 256
  entry.writeUInt8(0, 2) // color count
  entry.writeUInt8(0, 3) // reserved
  entry.writeUInt16LE(1, 4) // planes
  entry.writeUInt16LE(32, 6) // bit count
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(6 + 16, 12) // image offset

  const ico = Buffer.concat([header, entry, png])
  fs.writeFileSync(ICON_ICO, ico)
  console.log('[pack] icon.ico 已生成:', path.relative(ROOT, ICON_ICO), ico.length, 'bytes')
}

async function main () {
  if (!fs.existsSync(ICON_PNG)) {
    console.error('[pack] 缺少图标:', ICON_PNG)
    process.exit(1)
  }
  if (!fs.existsSync(path.join(DESKTOP, 'node_modules', 'electron', 'dist'))) {
    console.error('[pack] 未找到 electron，请先运行: npm.cmd install --prefix desktop')
    process.exit(1)
  }

  await makeIco()

  // @electron/packager 新版为 ESM，用动态 import 兼容
  const { pathToFileURL } = require('url')
  const entry = require.resolve('@electron/packager', { paths: [DESKTOP] })
  const mod = await import(pathToFileURL(entry).href)
  const packager = mod.packager || mod.default || mod
  const electronVersion = req('electron/package.json').version

  // 优先用本地缓存的 Electron zip，避免打包时重新下载（网络不稳时会失败）
  const zipDir = process.env.ELECTRON_ZIP_DIR ||
    path.join(process.env.LOCALAPPDATA || '', 'electron', 'Cache')
  const zipFile = path.join(zipDir, `electron-v${electronVersion}-win32-x64.zip`)
  const electronZipDir = fs.existsSync(zipFile) ? zipDir : undefined
  if (electronZipDir) console.log('[pack] 使用本地 Electron 缓存:', zipFile)

  console.log('[pack] 开始打包（Electron', electronVersion, '）…')
  const appPaths = await packager({
    dir: DESKTOP,
    out: OUT,
    platform: 'win32',
    arch: 'x64',
    name: 'PC Audio Link',
    executableName: 'PCAudioLink',
    appVersion: '1.0.0',
    electronVersion,
    icon: ICON_ICO,
    asar: true,
    overwrite: true,
    prune: true,
    electronZipDir,
    extraResource: [
      path.join(ROOT, 'server'),
      path.join(ROOT, 'scripts'),
      path.join(ROOT, 'tools'),
      ICON_PNG
    ]
  })

  console.log('')
  for (const p of appPaths) {
    console.log('[pack] 完成:', p)
    console.log('[pack] 可执行文件:', path.join(p, 'PCAudioLink.exe'))
  }
  console.log('')
  console.log('[pack] 双击 PCAudioLink.exe 即可使用（自带服务与隧道，无需 Node）。')
}

main().catch((err) => {
  console.error('[pack] 打包失败:', err)
  process.exit(1)
})
