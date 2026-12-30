#!/usr/bin/env node
/**
 * 把 validate / test-run / deploy 的 --json 输出整理成几行要点，不用把整份响应读进对话。
 *
 *   node scripts/result.mjs validate validate.json [--flow flow.json] [--write-errors]
 *   node scripts/result.mjs test-run test-run.json [--flow flow.json] [--node <id 或 summary>] [--events | --path output.body] [--max 2000]
 *   node scripts/result.mjs deploy   deploy.json
 *
 * validate：列出 issues（带节点 summary），按节点汇总表单 ERROR。加 --write-errors 时写回 flow.json 顶层 errors
 *           （环不计入）。只剩环时提醒核对退出条件。
 * test-run：按流程终态、节点状态和出口定位问题。超时和取消时只展示已有证据，仍退出 1。
 *           --events 按 CLI 收到的顺序回放事件摘要，可加 --node 筛选并保留流程终态，不重新执行。
 *           --node 打印这个节点的输出 payload，--path 取其中一段（相对 payload，如 output.body.daily）。
 * deploy：版本号、发布说明、总体状态；服务器一行一个（名称、状态，有 message 才附说明），凭证只打显示名
 *         （displayName，1.4.x 是 label）。照 report.md。
 *
 * 退出码：0 通过（validate 只剩环也算）；1 validate 还有 ERROR / 试跑没通过 / 发布没成功；3 文件或参数错误。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { printHelp } from './lib/help.mjs'
import { pick } from './lib/run.mjs'
import { redactSession, runProblem, terminalEvent } from './lib/test-run.mjs'

const USAGE = 'usage: node scripts/result.mjs validate|test-run|deploy FILE [--flow flow.json] [--write-errors] [--node ID] [--events | --path a.b] [--max N]\n'
const CYCLE = /环|cycle/i

function fail(message, code = 3) {
  process.stderr.write(`result: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const args = { command: argv[0], file: null, flow: null, writeErrors: false, node: null, path: null, max: 2000 }
  if (args.command === '-h' || args.command === '--help') printHelp(import.meta.url)
  if (!['validate', 'test-run', 'deploy'].includes(args.command)) fail(`第一个参数要是 validate、test-run 或 deploy。${USAGE}`)
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next == null) fail(`${arg} 后面要跟值`)
      return next
    }
    if (arg === '--flow' || arg === '-f') args.flow = value()
    else if (arg === '--write-errors') args.writeErrors = true
    else if (arg === '--events') args.events = true
    else if (arg === '--node' || arg === '-n') args.node = value()
    else if (arg === '--path') args.path = value()
    else if (arg === '--max') args.max = Number(value()) || 2000
    else if (!args.file) args.file = arg
    else fail(`多余的参数: ${arg}`)
  }
  if (!args.file) fail(`缺少结果文件。${USAGE}`)
  if (args.events && (args.command !== 'test-run' || args.path)) fail('--events 仅用于 test-run，取字段请另用 --node 和 --path')
  if (args.path && !args.node) fail('--path 需要指定 --node')
  if (args.writeErrors && !args.flow) fail('--write-errors 要和 --flow flow.json 一起用')
  return args
}

function readJson(file, what, reviver) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    fail(`读不到${what} ${file}: ${error.message}`)
  }
  try {
    return JSON.parse(text, reviver)
  } catch (error) {
    if (reviver) fail(`${what} ${file} 不是完整 JSON，请等待 CLI 结束，stdout 和 stderr 分开保存`)
    fail(`${what} ${file} 不是合法 JSON（命令是否加了 --json、输出是否重定向到了文件）: ${error.message}`)
  }
}

function envelope(payload, what) {
  if (payload && typeof payload === 'object' && 'ok' in payload) {
    if (payload.ok === false || payload.data == null) {
      const reason = payload.data?.reason ? `（${payload.data.reason}）` : ''
      process.stdout.write(`${what}失败${reason}: ${payload.msg ?? ''}（HTTP ${payload.http_status ?? '?'}）\n`)
      if (what === 'workflow test-run ') {
        if (payload.data?.executionId) process.stdout.write(`executionId=${payload.data.executionId}\n`)
        if (/websocket|wsUrl/i.test(payload.msg)) process.stdout.write('检查 WebSocket 地址可达性、TLS 证书和代理 Upgrade。不要重发业务请求。\n')
      } else if (payload.data && typeof payload.data === 'object') process.stdout.write(`${truncate(payload.data, 1500)}\n`)
      process.exit(1)
    }
    return payload.data
  }
  return payload
}

function truncate(value, max) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (text == null) return String(value)
  return text.length > max ? `${text.slice(0, max)}\n…（共 ${text.length} 字符，已截断；用 --path 取一段或加大 --max）` : text
}

function loadFlow(file) {
  if (!file) return null
  const flow = readJson(file, '画布')
  if (!Array.isArray(flow?.nodes)) fail(`${file} 顶层没有 nodes 数组`)
  return flow
}

function nodeName(flow, id) {
  const node = flow?.nodes.find(item => item.id === id)
  if (!node) return id
  return `${id}（${node.data?.summary || node.data?.label || node.data?.name || node.type}）`
}

// ---------------------------------------------------------------------------

function validate(args) {
  const data = envelope(readJson(args.file, '校验结果'), 'workflow validate ')
  const flow = loadFlow(args.flow)
  const issues = Array.isArray(data.issues) ? data.issues : []
  const errors = issues.filter(item => item.level === 'ERROR')
  const cycles = errors.filter(item => CYCLE.test(item.message ?? ''))
  const blocking = errors.filter(item => !cycles.includes(item))
  const warnings = issues.filter(item => item.level !== 'ERROR')

  for (const item of issues) {
    const where = item.nodeId ? nodeName(flow, item.nodeId) : '画布'
    process.stdout.write(`${item.level} ${where}${item.path ? ` ${item.path}` : ''}: ${item.message}\n`)
  }

  const counts = {}
  for (const item of blocking) if (item.nodeId) counts[item.nodeId] = (counts[item.nodeId] ?? 0) + 1
  process.stdout.write(`validate: ${blocking.length} 个 ERROR${cycles.length ? `，${cycles.length} 个环` : ''}，${warnings.length} 个 WARNING；`
    + `errors = ${JSON.stringify(counts)}\n`)
  if (cycles.length && !blocking.length) {
    process.stdout.write('只剩环：确认环上至少有一条离开循环的边（If / Switch 另一支、失败出口、次数用尽、超时）。有就照常保存试跑，没有就补退出条件。\n')
  }
  if (warnings.length) process.stdout.write('WARNING 也要修：图标、出口 label、自定义出口 icon / _id 从目录补齐（check.mjs --fix 能补）。\n')

  if (args.writeErrors) {
    const before = JSON.stringify(flow.errors ?? null)
    flow.errors = counts
    if (JSON.stringify(counts) !== before) {
      writeFileSync(args.flow, `${JSON.stringify(flow, null, 2)}\n`)
      process.stdout.write(`已把 errors 写回 ${args.flow}\n`)
    } else process.stdout.write(`${args.flow} 的 errors 已是最新\n`)
  }
  process.exit(blocking.length ? 1 : 0)
}

// ---------------------------------------------------------------------------

function printEvents(data, flow, id) {
  const rows = []
  let matched = false
  for (const [index, event] of (Array.isArray(data.events) ? data.events : []).entries()) {
    const body = event?.data ?? {}
    const nodeId = body.workflowNodeId ?? body.nodeId
    const action = event?.action
    if (typeof action !== 'string' || (id && nodeId !== id && !action.startsWith('workflow.'))) continue
    if (nodeId === id) matched = true
    const name = nodeId ? ` ${nodeName(flow, nodeId)}` : ''
    const detail = action === 'node.running.output' ? `→ ${body.relation ?? '?'}${body.payload?.__truncated ? '（预览截断）' : ''}`
      : String(body.message ?? body.msg ?? body.reason ?? '').replace(/\s+/g, ' ').slice(0, 240)
    rows.push(`#${index + 1} ${action}${name} ${detail}`.trimEnd())
  }
  if (!rows.length) return process.stdout.write('无匹配事件。去掉 --events 查看聚合节点结果。\n')
  if (id && !matched) process.stdout.write(`没有收到节点 ${id} 的事件，仅显示流程事件。\n`)
  const shown = rows.length > 40 ? [...rows.slice(0, 20), `…省略 ${rows.length - 40} 条，可用 --node 筛选`, ...rows.slice(-20)] : rows
  process.stdout.write(`按接收顺序显示事件（并行分支可能交错）\n${shown.join('\n')}\n`)
}

function testRun(args) {
  const data = envelope(readJson(args.file, '试跑结果', redactSession), 'workflow test-run ')
  const flow = loadFlow(args.flow)
  const nodes = Array.isArray(data.nodes) ? data.nodes : []
  const problem = runProblem(data)
  const end = terminalEvent(data)
  process.stdout.write(`test-run: success=${data.success} reason=${data.reason ?? '-'}${data.executionId ? ` executionId=${data.executionId}` : ''}${end ? ` 终态=${end.action}` : ''}\n`)
  if (problem) {
    process.exitCode = 1
    process.stdout.write(`${problem}。已收到的输出仅供定位，不能作为验收通过的依据。\n`)
    if (data.error) process.stdout.write(`error: ${truncate(data.error, 600)}\n`)
    if (problem === '试跑超时' && !end) process.stdout.write('CLI 1.6 会尝试取消。核实执行状态和已发生的写入，仍在运行时按原项目、worker 和 executionId 取消。\n')
  }

  let id
  if (args.node) {
    const matches = flow?.nodes.filter(node => node.data?.summary === args.node) ?? []
    id = args.node
    if (!nodes.some(item => item.nodeId === id) && !flow?.nodes.some(node => node.id === id)) {
      if (matches.length > 1) fail('节点标题不唯一，请用节点 id')
      if (flow && !matches.length) fail(`画布里没有节点 ${args.node}，请核对标题或 id`)
      if (matches.length === 1) id = matches[0].id
    }
  }
  if (args.events) return printEvents(data, flow, id)
  if (id) {
    const target = nodes.find(item => item.nodeId === id)
    if (!target) fail(`试跑结果里没有节点 ${args.node}（收到记录的节点: ${nodes.map(item => nodeName(flow, item.nodeId)).join(', ')}）`, problem ? 1 : 3)
    const outputs = Array.isArray(target.outputs) ? target.outputs : []
    process.stdout.write(`${nodeName(flow, target.nodeId)} ${target.status}，${outputs.length} 条输出\n`)
    if (target.error) process.stdout.write(`error: ${truncate(target.error, 600)}\n`)
    outputs.forEach((output, index) => {
      if (output.payload?.__truncated) process.stdout.write(`预览截断，${truncate(output.payload.__message ?? '用 --path __limits 查范围', 400)}\n`)
      const value = pick(output.payload, args.path)
      const keys = output.payload && typeof output.payload === 'object' ? Object.keys(output.payload).join(', ') : ''
      const body = value === undefined ? `没有 ${args.path}。payload 根级字段: ${keys}` : truncate(value, args.max)
      process.stdout.write(`--- #${index + 1} 出口 ${output.relation ?? '?'}${args.path ? ` ${args.path}` : ''}\n${body}\n`)
    })
    return
  }

  const failed = []
  for (const item of nodes) {
    const outputs = Array.isArray(item.outputs) ? item.outputs : []
    const relations = [...new Set(outputs.map(output => output.relation).filter(Boolean))]
    process.stdout.write(`- ${nodeName(flow, item.nodeId)}: ${item.status}${relations.length ? ` → ${relations.join(', ')}` : ''}`
      + `${outputs.length > 1 ? `（${outputs.length} 条）` : ''}${outputs.some(o => o.payload?.__truncated) ? '（预览截断）' : ''}\n`)
    const finished = item.status === 'completed' || (data.success === true && item.status === 'running' && outputs.length > 0)
    const bad = !finished || relations.some(name => /fail|error/i.test(name)) || outputs.some(output => output.payload?.error)
    if (bad) failed.push(item)
  }
  if (flow && !problem) {
    const ran = new Set(nodes.map(item => item.nodeId))
    const skipped = flow.nodes.filter(node => node.type !== 'group' && !['comment', 'notes', 'text'].includes(node.type)
      && node.data?.isLayoutNode !== true && !ran.has(node.id))
    if (skipped.length) process.stdout.write(`没执行到: ${skipped.map(node => nodeName(flow, node.id)).join(', ')}\n`)
  }
  for (const item of failed) {
    const output = (item.outputs ?? []).find(entry => entry.payload?.error || /fail|error/i.test(entry.relation)) ?? item.outputs?.[0]
    const payload = output?.payload
    process.stdout.write(`\n### ${nodeName(flow, item.nodeId)} ${item.status}${output?.relation ? ` → ${output.relation}` : ''}\n`)
    if (item.error || payload?.error) process.stdout.write(`error: ${truncate(item.error ?? payload.error, 800)}\n`)
  }
  if (problem || failed.length) process.stdout.write('用 --events 检查事件顺序，再用 --node 和 --path 核对关键输出。\n')
}

// ---------------------------------------------------------------------------

/** deployStatus 枚举 → report.md「状态映射」的标题和表格单元格。 */
const DEPLOY_STATUS = {
  success: ['## ✅ 已发布', '✓ 成功'],
  success_with_warnings: ['## ⚠️ 已发布（有警告）', '! 有警告'],
  warning: ['## ⚠️ 已发布（有警告）', '! 有警告'],
  failed: ['## ❌ 发布失败', '✗ 失败'],
  timeout: ['## ⏰ 发布超时', '… 超时'],
  running: ['## 🔄 发布中', '… 部署中'],
  pending: ['## 🔄 发布中', '… 待部署'],
  canceled: ['## 🚫 已取消', '✗ 已取消'],
}
const statusCell = status => DEPLOY_STATUS[status]?.[1] ?? String(status ?? '?')

/** 空、破折号、字面「无描述」都不算描述，名称后不加括号。 */
function serverTitle(server) {
  const name = server.workerName ?? '?'
  const remark = String(server.remark ?? '').trim()
  if (!remark || remark === '—' || remark === '无描述') return name
  return `${name}（${remark}）`
}

/** message 为空或就是「—」时不附说明。 */
function serverLine(server) {
  const status = `${server.isOnline ? '● 在线' : '○ 离线'} · ${statusCell(server.deployStatus)}`
  const message = String(server.message ?? '').trim()
  const head = `- ${serverTitle(server)} | ${status}`
  return message && message !== '—' ? `${head} | ${message}` : head
}

function deploy(args) {
  const data = envelope(readJson(args.file, '发布结果'), 'workflow deploy ')
  const summary = data.summary ?? {}
  const status = data.deployStatus ?? summary.deployStatus
  const lines = [
    `deploy: ${statusCell(status)}（${status ?? '?'}）；标题用「${DEPLOY_STATUS[status]?.[0] ?? status}」`,
    `项目 ${summary.projectName ?? '?'}；流程 ${summary.workflowName ?? '?'}`,
    `版本号 ${data.versionName ?? summary.versionName ?? '?'}；发布说明 ${data.publishRemark ?? summary.publishRemark ?? '—'}`,
    `发布时间 ${data.updatedAt ?? data.createdAt ?? '?'}`,
    '服务器:',
  ]
  for (const server of summary.servers ?? []) lines.push(serverLine(server))
  const credentials = summary.credentials ?? []
  if (!credentials.length) lines.push('凭证: 未引用访问凭证')
  else {
    lines.push('凭证:')
    for (const item of credentials) {
      const label = String(item.displayName ?? item.label ?? item.name ?? '').trim()
      lines.push(`- ${label || '?'}`)
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(['success', 'success_with_warnings', 'warning'].includes(status) ? 0 : 1)
}

const args = parseArgs(process.argv.slice(2))
if (args.command === 'validate') validate(args)
else if (args.command === 'test-run') testRun(args)
else deploy(args)
