#!/usr/bin/env node
// smoke.sh 用的假服务器：/@test/… 的请求写进 $FAKE_REQUEST，由 fake-buildify 的 test-run 取走。启动后把地址写进 $FAKE_BASE_FILE。
import { renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const server = createServer((request, response) => {
  let text = ''
  request.on('data', chunk => { text += chunk })
  request.on('end', () => {
    const url = new URL(request.url, 'http://local')
    if (url.pathname.startsWith('/@test/')) {
      const record = {
        method: request.method, path: url.pathname.slice('/@test'.length),
        query: Object.fromEntries(url.searchParams), body: text ? JSON.parse(text) : {},
      }
      writeFileSync(`${process.env.FAKE_REQUEST}.tmp`, JSON.stringify(record))
      renameSync(`${process.env.FAKE_REQUEST}.tmp`, process.env.FAKE_REQUEST)
    }
    response.end('消息已经接收到')
  })
})
server.listen(0, '127.0.0.1', () => writeFileSync(process.env.FAKE_BASE_FILE, `http://127.0.0.1:${server.address().port}`))
