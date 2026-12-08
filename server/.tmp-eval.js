const http = require('http')
const WebSocket = require('ws')
const expr = process.argv.slice(2).join(' ')
http.get('http://127.0.0.1:9333/json/list', (res) => {
  let s = ''
  res.on('data', (c) => { s += c })
  res.on('end', () => {
    const page = JSON.parse(s).find((x) => x.type === 'page')
    if (!page) { console.log('no page'); process.exit(1) }
    console.log('URL=' + page.url)
    const ws = new WebSocket(page.webSocketDebuggerUrl.replace('ws://localhost', 'ws://127.0.0.1'))
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } })))
    ws.on('message', (d) => {
      const m = JSON.parse(d)
      if (m.id === 1) { console.log(JSON.stringify(m.result)); ws.close() }
    })
    ws.on('error', (e) => { console.log('ws err', e.message); process.exit(1) })
  })
}).on('error', (e) => { console.log('http err', e.message); process.exit(1) })
