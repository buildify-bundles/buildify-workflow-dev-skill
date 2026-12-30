#!/usr/bin/env node
/**
 * 步骤 9 试跑一次跑完，输出 result.mjs 的摘要。
 *
 *   node scripts/trial.mjs flow.json -p P --worker WKR [-w W] [--timeout 60] [--profile NAME]
 *        [--cases cases.json] [--base URL] [--request JSON] [--invalid JSON | --no-invalid] [--header "Name: value"]… [--manual]
 *   node scripts/trial.mjs flow.json --cases cases.json --check-only
 *   node scripts/trial.mjs flow.json -p P --worker WKR --start-node 标题或id --inputs '[{"count":3}]'
 *   --check-only 本地核对节点、可达路径和断言写法，不连接服务器、不调用 CLI、不执行流程。
 *   --start-node 单独调试非触发节点，只提交目标节点和空连线。--inputs 为非空、脱敏的消息数组。
 *   节点自身仍会真实执行。结果存 test-run-node.json，不能替代整图验收。
 *
 * CLI 1.6+ 自动连接 WebSocket，启动后 stderr 提示 executionId，结束后才有聚合结果。
 * 失败或超时先用 node scripts/result.mjs test-run 结果文件 --flow flow.json --events 看事件，不盲目重跑。
 *
 * 普通流程（定时、手动等）：直接 test-run，结果存 flow.json 同目录的 test-run.json。
 *
 * HTTP 流程（画布里有 WebhookTriggerNode）：
 *   1. 环境预检：参数里写了 localhost / 127.0.0.1 / 内网地址时提示——它指的是服务器本机，不是你的电脑。
 *   2. 访问地址：按这台服务器在 project workers 里的 accessUrls 顺序（旧版 CLI 是 externalHost / publicIp / httpPort）
 *      逐个测连接（任何 HTTP 状态码都算通）。--base 指定时只测它。都不通：列出原因，退出 5，不试跑。
 *   3. 后台起 test-run，等启动信号后向 BASE + /@test + 触发器 path 发正常请求。请求默认按触发器和 ValidateNode 规则生成
 *      （路径参数、必填字段填示例值）；--request '{"path":"/orders/1","query":{},"body":{},"headers":{}}' 覆盖。
 *   4. 画布里有 ValidateNode 时再试跑一次，发一条不合法请求（缺第一个必填字段或路径参数换成 abc），
 *      检查是否被校验节点拦下（走 Invalid；只有 Success / Failure 时走 Failure 且 output.valid=false）。--invalid 指定这条请求，--no-invalid 跳过。
 *   触发器开了入站认证：用 --header 传用户提供的认证头；没有就加 --manual，脚本打印测试地址并等用户自己调用。
 *   不要猜密钥，也不要从凭证里取明文。
 *
 * --cases：按需求卡的验收用例核对业务结果（写法见 reference/acceptance.md）。
 *   [{ "name": "查到订单", "request": { "pathParams": { "id": "1001" } },
 *      "expect": [{ "node": "返回订单", "path": "output.statusCode", "value": 200 },
 *                 { "node": "返回订单", "path": "output.body.data.0.order_no", "value": "1001" }],
 *      "notRun": ["参数错误"] }]
 *   node 写 summary 或 id；path 相对节点输出的 payload。op: eq ne gt gte lt lte contains exists notExists；
 *   只写 path = exists，写了 value 没写 op = eq。输出有多条时有一条符合就算通过。
 *   HTTP 流程每条用例各试跑一次（结果存 test-run-case-N.json），request 里写了的块（path / method / query / body / headers / pathParams）整块替换默认请求；
 *   有用例已经被校验拦下时不再另发不合法请求。定时、手动等流程只跑一次，所有用例核对同一份结果，不能写 request。
 *   多 Webhook 入口逐条写 request.method 和 request.path，显式覆盖非法输入。测试环境调用方只看到接收确认。
 *   等待应答时核对同一应答节点的 output.statusCode 和 output.body 业务字段，空响应、文件和重定向只要求状态码。
 *   试跑结束写 flow.json 旁的 acceptance.json（每条断言的期望和实际），并打印「证据:」行。不能和 --request 一起用。
 *
 * 流程里有写库、发消息、调外部接口的节点时，试跑会真的执行，跑之前先和用户确认用测试数据还是真实环境。
 *
 * 退出码：0 试跑通过（有不合法请求时也已被拦下，有用例时全部符合）；1 试跑没通过、有用例不符合或不合法请求没被拦下；
 *         5 访问地址都不通（问用户：填地址 / 重新检测 / 换服务器 / 只保存草稿）；3 参数或 CLI 错误。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CaseError, checkCase, loadCases, webhookFor } from './lib/cases.mjs'
import { reachableIds } from './lib/paths.mjs'
import { CatalogError, runCliPayload } from './lib/catalog-store.mjs'
import { printHelp } from './lib/help.mjs'
import { out, runScript, writeJson } from './lib/run.mjs'
import { redactSession, runProblem, terminalEvent } from './lib/test-run.mjs'

const USAGE = 'usage: node scripts/trial.mjs flow.json -p P --worker WKR [-w W] [--timeout 60] [--profile NAME] [--cases FILE | --start-node NODE --inputs JSON] [--base URL] [--request JSON] [--invalid JSON|--no-invalid] [--header "K: V"] [--manual]\n'
const LOCAL_HOST = /\b(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/

function fail(message, code = 3) {
  process.stderr.write(`trial: ${message}\n`)
  process.exit(code)
}

function parseJson(text, what) {
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${what} 不是合法 JSON: ${error.message}`)
  }
}

function parseArgs(argv) {
  const args = {
    flow: null, project: null, worker: null, workflow: null, timeout: 60, profile: null, base: null,
    cases: null, checkOnly: false, request: null, invalid: null, noInvalid: false, headers: {}, manual: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next == null) fail(`${arg} 后面要跟值`)
      return next
    }
    if (arg === '-p' || arg === '--project') args.project = value()
    else if (arg === '--worker') args.worker = value()
    else if (arg === '-w' || arg === '--flow') args.workflow = value()
    else if (arg === '--timeout') args.timeout = Number(value())
    else if (arg === '--start-node') args.startNode = value()
    else if (arg === '--inputs') args.inputs = value()
    else if (arg === '--profile') args.profile = value()
    else if (arg === '--base') args.base = value().replace(/\/+$/, '')
    else if (arg === '--cases') args.cases = value()
    else if (arg === '--check-only') args.checkOnly = true
    else if (arg === '--request') args.request = parseJson(value(), '--request')
    else if (arg === '--invalid') args.invalid = parseJson(value(), '--invalid')
    else if (arg === '--no-invalid') args.noInvalid = true
    else if (arg === '--manual') args.manual = true
    else if (arg === '--header') {
      const raw = value()
      const at = raw.indexOf(':')
      if (at < 1) fail('--header 写成 "Name: value"')
      args.headers[raw.slice(0, at).trim()] = raw.slice(at + 1).trim()
    } else if (arg === '-h' || arg === '--help') printHelp(import.meta.url)
    else if (!args.flow) args.flow = arg
    else fail(`多余的参数: ${arg}`)
  }
  if (!Number.isInteger(args.timeout) || args.timeout < 5) fail('--timeout 至少 5 秒，使用整数')
  if (args.startNode !== undefined || args.inputs !== undefined) {
    if (!args.startNode || !args.inputs) fail('节点调试要同时提供 --start-node 和 --inputs')
    if (args.cases || args.checkOnly || args.request || args.manual || args.base || args.invalid || args.noInvalid || Object.keys(args.headers).length) {
      fail('--start-node 不能与验收用例或 HTTP 试跑选项混用')
    }
    let inputs
    try { inputs = JSON.parse(args.inputs) } catch { fail('--inputs 不是合法 JSON') }
    if (!Array.isArray(inputs) || !inputs.length) fail('--inputs 要传非空 JSON 数组，每项是一条输入消息')
  }
  if (args.checkOnly && !args.cases) fail('--check-only 要带 --cases cases.json')
  if (!args.flow || (!args.checkOnly && (!args.project || !args.worker))) fail(`要有 flow.json、-p 和 --worker。${USAGE}`)
  if (args.cases && args.request) fail('--cases 和 --request 不能一起用，请求写进用例的 request')
  if (!existsSync(args.flow)) fail(`找不到 ${args.flow}`)
  return args
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

// ---------------------------------------------------------------------------
// 画布分析
// ---------------------------------------------------------------------------

function localHostWarnings(flow) {
  const hits = []
  for (const node of flow.nodes) {
    const text = JSON.stringify(node.data?.parameters ?? {})
    const match = LOCAL_HOST.exec(text)
    if (match) hits.push(`${node.data?.summary || node.data?.name}（${match[1]}）`)
  }
  return hits
}

const SAMPLE = { string: 'test', number: 1, integer: 1, boolean: true, array: [], object: {} }

/** 按 ValidateNode 规则给字段一个能通过的示例值。 */
function sampleFor(rules) {
  const find = check => rules.find(rule => rule.check === check)
  const oneOf = find('oneOf')?.oneOf
  if (oneOf) return String(oneOf).split(/[\n,]/)[0].trim()
  const type = find('type')?.typeName
  const pattern = find('pattern')?.pattern
  if (pattern && /\\d|\[0-9\]/.test(pattern)) return type === 'number' || type === 'integer' ? 1 : '1'
  const min = find('min')?.min
  if (min != null && min !== '') return Number(min)
  const minLength = Number(find('minLength')?.minLength) || 0
  if (type && type !== 'string') return SAMPLE[type]
  return 'test'.padEnd(Math.max(4, minLength), 'x')
}

function setPath(target, path, value) {
  const parts = path.split('.')
  let current = target
  for (const part of parts.slice(0, -1)) current = current[part] ??= {}
  current[parts.at(-1)] = value
}

function analyse(flow, trigger) {
  if (!trigger) return null
  const params = trigger.data.parameters ?? {}
  const methods = [].concat(params.methods ?? ['GET'])
  const reachable = reachableIds(flow, [trigger.id])
  const validators = flow.nodes.filter(node => node.data?.name === 'ValidateNode' && reachable.has(node.id))
  const rules = validators.flatMap(node => (node.data.parameters?.rules ?? []).filter(rule => rule?.field))
  const byField = new Map()
  for (const rule of rules) {
    if (!byField.has(rule.field)) byField.set(rule.field, [])
    byField.get(rule.field).push(rule)
  }
  return { trigger, path: String(params.path ?? '/'), method: methods[0], authType: params.authType ?? 'none', validators, byField }
}

function defaultRequest(info) {
  const request = { pathParams: {}, query: {}, body: {}, headers: {} }
  for (const [field, rules] of info.byField) {
    if (!rules.some(rule => ['required', 'notBlank'].includes(rule.check)) && rules.every(rule => rule.skipIfMissing)) continue
    const [root, ...rest] = field.split('.')
    if (!['pathParams', 'query', 'body', 'headers'].includes(root) || !rest.length) continue
    setPath(request[root], rest.join('.'), sampleFor(rules))
  }
  for (const [, name] of info.path.matchAll(/:([A-Za-z0-9_]+)/g)) request.pathParams[name] ??= '1'
  return request
}

function invalidRequest(info, valid) {
  const request = JSON.parse(JSON.stringify(valid))
  for (const [field, rules] of info.byField) {
    const [root, ...rest] = field.split('.')
    if (root === 'pathParams' && rules.some(rule => rule.check === 'pattern')) {
      request.pathParams[rest.join('.')] = 'abc'
      return { request, why: `路径参数 ${rest.join('.')} 换成 abc` }
    }
    if (rules.some(rule => rule.check === 'required') && ['query', 'body'].includes(root)) {
      let current = request[root]
      for (const part of rest.slice(0, -1)) current = current?.[part]
      if (current) delete current[rest.at(-1)]
      return { request, why: `去掉必填字段 ${field}` }
    }
  }
  return null
}

function buildUrl(base, info, request) {
  const path = (request.path ?? info.path).replace(/:([A-Za-z0-9_]+)/g, (_, name) => encodeURIComponent(String(request.pathParams?.[name] ?? '1')))
  const query = new URLSearchParams(Object.entries(request.query ?? {}).map(([key, value]) => [key, String(value)])).toString()
  return `${base}/@test${path.startsWith('/') ? '' : '/'}${path}${query ? `?${query}` : ''}`
}

// ---------------------------------------------------------------------------
// 访问地址
// ---------------------------------------------------------------------------

function candidates(worker) {
  const list = []
  const add = url => {
    if (url && !list.includes(url)) list.push(url)
  }
  if (Array.isArray(worker?.accessUrls)) {
    for (const url of worker.accessUrls) add(String(url).trim().replace(/\/+$/, ''))
    return list
  }
  const external = String(worker?.externalHost ?? '').trim()
  const port = worker?.httpPort
  let protocol = 'http'
  let host = external
  let explicitPort = null
  if (external) {
    const match = /^(https?):\/\/([^/:]+)(?::(\d+))?/.exec(external)
    if (match) [, protocol, host, explicitPort] = match
    else {
      const [onlyHost, onlyPort] = external.split(':')
      host = onlyHost
      explicitPort = onlyPort ?? null
    }
  }
  const defaultPort = protocol === 'https' ? '443' : '80'
  const usePort = explicitPort ?? (port ? String(port) : null)
  const url = (h, p) => `${protocol}://${h}${p && p !== defaultPort ? `:${p}` : ''}`
  if (host) add(url(host, usePort))
  if (worker?.publicIp && worker.publicIp !== host) add(url(worker.publicIp, usePort))
  if (usePort && usePort !== defaultPort) add(url(worker?.publicIp || host, defaultPort))
  return list
}

async function probe(url) {
  try {
    const response = await fetch(`${url}/`, { method: 'GET', signal: AbortSignal.timeout(8000), redirect: 'manual' })
    return { ok: true, detail: `HTTP ${response.status}` }
  } catch (error) {
    const code = error?.cause?.code ?? error?.name ?? 'ERROR'
    const why = { ECONNREFUSED: '连接被拒绝', ENOTFOUND: '域名解析失败', TimeoutError: '连接超时', UND_ERR_CONNECT_TIMEOUT: '连接超时',
      ECONNRESET: '连接被重置', EHOSTUNREACH: '主机不可达' }[code] ?? code
    return { ok: false, detail: why }
  }
}

// ---------------------------------------------------------------------------
// 试跑
// ---------------------------------------------------------------------------

function testRunArgs(args) {
  return ['workflow', 'test-run', '-p', args.project, '-f', args.target ? '-' : args.flow, '--worker', args.worker, '--timeout', String(args.timeout),
    ...(args.target ? ['--start-node', args.target.id, '--inputs', args.inputs] : []),
    ...(args.workflow ? ['-w', args.workflow] : [])]
}

function legacyCli() {
  let version
  try {
    version = execFileSync('buildify', ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 })
  } catch { fail('无法获取 buildify version，请检查 CLI 和 PATH') }
  const match = version.match(/\b(\d+)\.(\d+)\.\d+/)
  if (!match) fail('无法识别 buildify version，未启动试跑')
  return Number(match[1]) < 1 || (Number(match[1]) === 1 && Number(match[2]) < 6)
}

async function send(url, info, request, headers, ended) {
  const method = (request.method ?? info.method).toUpperCase()
  const hasBody = !['GET', 'HEAD'].includes(method) && request.body && Object.keys(request.body).length
  const label = `${method} ${url.split('?')[0]}`
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        method,
        headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...(request.headers ?? {}), ...headers },
        body: hasBody ? JSON.stringify(request.body) : undefined,
        signal: AbortSignal.timeout(30000), redirect: 'manual',
      })
      const text = await response.text()
      // start 已成功时路由仍可能正在注册。只重试明确的 404，连接中断不能推断请求未被处理。
      if (response.status === 404 && ['GET', 'HEAD'].includes(method) && attempt < 3 && !ended()) {
        await sleep(500)
        if (!ended()) continue
      }
      const body = text.includes('消息已经接收到') ? ' 测试确认（消息已经接收到，业务正文看下面节点结果）' : ''
      return { sent: `${label} → HTTP ${response.status}${body}`, requestFailed: !response.ok }
    } catch (error) {
      return { sent: `${label} → 请求失败 ${error?.cause?.code ?? error.name}，请核实是否已执行`, requestFailed: true }
    }
  }
}

async function runOnce(args, file, info, base, request) {
  let executionId, ready, timer
  let ended = false
  const started = new Promise(resolve => { ready = resolve })
  const pending = runCliPayload(testRunArgs(args), args.profile, {
    stdin: args.target ? JSON.stringify({ nodes: [args.target], edges: [] }) : undefined,
    reviver: redactSession,
    onExecutionId(id) {
      if (executionId) return
      executionId = id
      process.stderr.write(`executionId=${id}\n`)
      ready(true)
    },
  }).catch(error => ({ ok: false, msg: error instanceof CatalogError ? error.message : '试跑命令执行失败', data: null })).finally(() => {
    ended = true
    clearTimeout(timer)
    ready(false)
  })
  let http = {}
  if (info && args.legacy) timer = setTimeout(() => ready(true), 3000)
  if (info && await started && !ended) {
    const url = buildUrl(base, info, request)
    if (args.manual) {
      process.stdout.write(`请调用测试地址（${args.timeout} 秒内）: ${(request.method ?? info.method).toUpperCase()} ${url}\n`)
    } else http = await send(url, info, request, args.headers, () => ended)
  }
  const raw = await pending
  const payload = typeof raw?.ok === 'boolean' ? raw : { ok: false, msg: '试跑命令未返回有效 JSON 信封', data: null }
  if (executionId) {
    if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) payload.data = {}
    payload.data.executionId ??= executionId
    if (payload.data.executionId !== executionId) {
      payload.ok = false
      payload.msg = '启动信号和结果的 executionId 不一致，请核对试跑会话'
    } else if (payload.ok && payload.data.success === true && !terminalEvent(payload.data)) {
      payload.ok = false
      payload.msg = 'WebSocket 试跑缺少终态事件，请核实执行记录'
    }
  }
  if (info && !args.legacy && !executionId && payload.ok) {
    http = { sent: '未收到启动信号，未发送测试请求', requestFailed: true }
  }
  writeJson(file, payload)
  return { payload, ...http }
}

/** 请求被校验节点拦下：走 Invalid；目录里没有 Invalid 时走 Failure 且 output.valid 为 false（规则写错的 Failure 没有 valid）。 */
function invalidCaught(payload, info) {
  const nodes = payload?.data?.nodes ?? []
  const ids = new Set(info.validators.map(node => node.id))
  return nodes.some(item => ids.has(item.nodeId) && (item.outputs ?? [])
    .some(output => output.relation === 'Invalid' || (output.relation === 'Failure' && output.payload?.output?.valid === false)))
}

const NOT_VERIFIED = '业务结果: 只确认能跑通，没有核对业务结果；按需求卡写 cases.json，加 --cases 再跑。'

/** 发一条不合法请求，返回是否被拦下；构造不出反例时返回 null。 */
async function tryInvalid(args, folder, info, base, request) {
  const bad = args.invalid ? { request: args.invalid, why: '按 --invalid' } : invalidRequest(info, request)
  if (!bad) {
    out('不合法请求: 校验规则里没有能构造反例的必填字段或格式规则，跳过。')
    return null
  }
  const second = await runOnce(args, join(folder, 'test-run-invalid.json'), info, base, { ...request, ...bad.request })
  if (!second.payload.ok || runProblem(second.payload.data) || second.requestFailed) {
    out([`不合法请求试跑未通过，拦截未验证。${second.sent ?? ''}`,
      runScript('result.mjs', ['test-run', join(folder, 'test-run-invalid.json'), '--flow', args.flow, '--events']).output])
    return false
  }
  const caught = invalidCaught(second.payload, info)
  out([`不合法请求（${bad.why}）: ${second.sent ?? ''}`,
    caught ? '不合法请求: 已被校验节点拦下。' : '不合法请求: 没有被校验节点拦下，检查 ValidateNode 规则。'])
  return caught
}

function evidenceLine(assertion) {
  const mark = assertion.pass ? '✓' : '✗'
  return `  证据: ${mark} ${assertion.check} | 期望 ${assertion.expected} | 实际 ${assertion.actual}`
}

function assertionRecord(assertion) {
  return {
    type: assertion.type,
    node: assertion.node,
    check: assertion.check,
    expected: assertion.expected,
    actual: assertion.actual,
    pass: assertion.pass,
  }
}

/** 逐条跑用例并核对，返回 { passed, caught }：caught 表示有用例已经被校验节点拦下。 */
async function runCases(args, cases, flow, folder, routes, base) {
  const marks = []
  const acceptance = { cases: [] }
  let caught = false
  let shared = null
  let explained = false
  for (const [index, item] of cases.entries()) {
    const info = routes[index]
    const file = join(folder, info ? `test-run-case-${index + 1}.json` : 'test-run.json')
    let result = shared
    if (!result) {
      const request = info ? { ...defaultRequest(info), ...(item.request ?? {}) } : {}
      if (info && args.manual) out(`用例「${item.name}」请按用例数据调用，等待下方测试地址。`)
      result = await runOnce(args, file, info, base, request)
      if (!info) shared = result
    }
    if (info && invalidCaught(result.payload, info)) caught = true
    const verdict = checkCase(item, result.payload, flow, info?.trigger)
    if (result.requestFailed) {
      verdict.ok = false
      verdict.problems.push('测试请求未确认送达，请核对 HTTP 地址、认证和执行记录')
    }
    marks.push(`${verdict.ok ? '✓' : '✗'} ${item.name}`)
    acceptance.cases.push({
      name: item.name,
      executionId: result.payload.data?.executionId,
      file: info ? `test-run-case-${index + 1}.json` : 'test-run.json',
      pass: verdict.ok,
      problems: verdict.problems,
      request: result.sent ?? null,
      assertions: verdict.assertions.map(assertionRecord),
    })
    out([
      `用例 ${index + 1}「${item.name}」: ${verdict.ok ? '符合' : '不符合'}`,
      result.sent ? `  请求: ${result.sent}` : null,
      ...verdict.assertions.map(evidenceLine),
      ...verdict.problems.filter(text => !verdict.assertions.some(row => row.problem === text))
        .map(text => `  - ${text}`),
    ])
    if (!verdict.ok && (info || !explained)) {
      out(runScript('result.mjs', ['test-run', file, '--flow', args.flow]).output)
      explained = true
    }
    if (info && (result.requestFailed || !result.payload.ok || runProblem(result.payload.data))) {
      for (const rest of cases.slice(index + 1)) {
        marks.push(`未验证 ${rest.name}`)
        acceptance.cases.push({ name: rest.name, pass: false, skipped: true, problems: ['上一轮执行异常，未发起请求'], assertions: [] })
      }
      break
    }
  }
  const passed = marks.filter(mark => mark.startsWith('✓')).length
  const line = `验收: ${marks.join('；')}（${passed}/${marks.length} 符合）`
  acceptance.summary = { passed, total: marks.length, marks: line }
  writeJson(join(folder, 'acceptance.json'), acceptance)
  out(line)
  return { passed: passed === marks.length, caught }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const flow = JSON.parse(readFileSync(args.flow, 'utf8'))
  const folder = dirname(args.flow)
  const cases = args.cases ? loadCases(args.cases, flow) : null
  if (args.checkOnly) return out(`用例预检: ${cases.length} 条通过，未执行流程。`)
  if (args.startNode) {
    const target = flow.nodes.find(node => node.id === args.startNode)
    const matches = target ? [target] : flow.nodes.filter(node => node.data?.summary === args.startNode)
    if (matches.length !== 1) fail('节点不存在或标题不唯一，请用画布节点 id')
    args.target = matches[0]
    const data = args.target.data
    if (!data?.name || data.isLayoutNode || data.disabled || data.isTrigger || args.target.type === 'group') {
      fail('--start-node 仅用于启用的非触发业务节点，触发器请从完整流程试跑')
    }
  }
  const routes = args.target ? [] : (cases ?? [args]).map(item => analyse(flow, webhookFor(flow, item.request ?? {})))
  const info = routes[0]
  const lines = []

  const local = localHostWarnings(args.target ? { nodes: [args.target] } : flow)
  if (local.length) {
    lines.push(`环境预检: ${local.join('、')} 写的是本机或内网地址，试跑时指的是服务器 ${args.worker} 那台机器；`
      + '服务器不在这台电脑上、或那个服务没启动时会连不上。')
  }

  let base = null
  if (info) {
    args.legacy = legacyCli()
    if (args.legacy) out('CLI 低于 1.6，使用旧版等待方式，建议升级以启用 WebSocket 调试。')
    const secured = routes.find(route => route.authType !== 'none')
    if (secured && !Object.keys(args.headers).length && !args.manual) {
      out([...lines, `trial: 触发器开了入站认证（${secured.authType}）。请用户提供认证头后用 --header 传入，或加 --manual 让用户自己调用测试地址。`])
      process.exit(3)
    }
    const workers = await runCliPayload(['project', 'workers', '-p', args.project], args.profile)
    if (!workers?.ok || !Array.isArray(workers.data)) fail(`读取服务器失败: ${workers?.msg ?? '无法识别的响应'}`)
    const worker = (workers?.data ?? []).find(item => item.workerId === args.worker)
    if (worker && !worker.isOnline) {
      out([...lines, `trial: 服务器 ${worker.workerName} 离线，不能试跑，请换一台在线的。`])
      process.exit(5)
    }
    const list = args.base ? [args.base] : candidates(worker)
    const tried = []
    for (const url of list) {
      const result = await probe(url)
      tried.push(`${url}：${result.detail}`)
      if (result.ok) {
        base = url
        break
      }
    }
    if (!base) {
      out([...lines, list.length ? '访问地址都不通:' : '控制台还没有这台服务器的访问地址。', ...tried.map(item => `  - ${item}`),
        'trial: 没有试跑。问用户：填访问地址（--base）/ 已处理重新检测 / 换一台服务器 / 先只保存草稿。'])
      process.exit(5)
    }
    lines.push(`访问地址: ${base}${base !== list[0] ? `（控制台登记的 ${list[0]} 不通，提示用户到「节点管理」改访问地址）` : ''}`)
  }

  if (cases) {
    out(lines)
    const { passed, caught } = await runCases(args, cases, flow, folder, routes, base)
    if (!passed) process.exit(1)
    if (new Set(routes.map(route => route?.trigger.id)).size > 1) {
      return out('多入口用例仅执行已列出的请求，请按入口显式覆盖不合法请求。')
    }
    if (!info || !info.validators.length || args.noInvalid || args.manual || caught) return
    process.exit(await tryInvalid(args, folder, info, base, defaultRequest(info)) === false ? 1 : 0)
  }

  const request = info ? { ...defaultRequest(info), ...(args.request ?? {}) } : null
  const file = join(folder, args.target ? 'test-run-node.json' : 'test-run.json')
  if (args.target) out('单节点调试，仅提交目标节点，结果不能代替整图验收。')
  const first = await runOnce(args, file, info, base, request ?? {})
  if (first.sent) lines.push(`正常请求: ${first.sent}`)
  out(lines)
  const summary = runScript('result.mjs', ['test-run', file, '--flow', args.flow, ...(args.target ? ['--events'] : [])])
  out(summary.output)
  if (summary.status !== 0 || first.requestFailed) process.exit(1)
  if (args.target) {
    const node = first.payload.data?.nodes?.find(item => item.nodeId === args.target.id)
    if (!node || node.status === 'failed') fail('未确认目标节点成功执行，请检查调试事件', 1)
    return out('请核对 test-run-node.json 中的实际出口和字段。')
  }

  if (info && invalidCaught(first.payload, info)) out('注意: 这条正常请求被校验节点拦下了，下游没执行；用 --request 或 --cases 给一条合法的请求再跑。')
  out(NOT_VERIFIED)
  if (!info || !info.validators.length || args.noInvalid || args.manual) return
  if (await tryInvalid(args, folder, info, base, request) === false) process.exit(1)
}

main().catch(error => fail(error instanceof CatalogError || error instanceof CaseError ? error.message : error.stack))
