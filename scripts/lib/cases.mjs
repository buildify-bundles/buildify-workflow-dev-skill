/**
 * 验收用例（trial.mjs --cases）：读入并核对写法，再拿试跑结果逐条比对节点出口和输出。
 */
import { readFileSync } from 'node:fs'
import { reachableIds, waitsForResponse } from './paths.mjs'
import { pick } from './run.mjs'
import { incompletePath, runProblem } from './test-run.mjs'

export class CaseError extends Error {}

const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value)
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]))
}

const numeric = value => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
const compare = test => (actual, value) => numeric(actual) && numeric(value) && test(Number(actual), Number(value))

/** 操作符 → [中文说法, 判断, 是否要写 value]。 */
const OPS = {
  eq: ['等于', (actual, value) => same(actual, value), true],
  ne: ['不等于', (actual, value) => !same(actual, value), true],
  gt: ['大于', compare((a, b) => a > b), true],
  gte: ['大于等于', compare((a, b) => a >= b), true],
  lt: ['小于', compare((a, b) => a < b), true],
  lte: ['小于等于', compare((a, b) => a <= b), true],
  contains: ['包含', (actual, value) => Array.isArray(actual)
    ? actual.some(item => same(item, value))
    : typeof actual === 'string' && actual.includes(String(value)), true],
  exists: ['有值', actual => actual !== undefined && actual !== null, false],
  notExists: ['没有值', actual => actual === undefined || actual === null, false],
}

const nodeTitle = node => node.data?.summary || node.data?.name || node.id

/** 用例里的节点写 id 或 summary；按来源拆开的同名节点（如多份「处理失败」）会一起命中。 */
function findNodes(flow, ref) {
  const nodes = flow.nodes.filter(node => node.data?.name && node.data?.isLayoutNode !== true)
  const byId = nodes.filter(node => node.id === ref)
  return byId.length ? byId : nodes.filter(node => node.data.summary === ref)
}

/** 多入口画布按用例选择路由，避免沿用第一条接口的校验规则或认证方式。 */
export function webhookFor(flow, request = {}) {
  const triggers = flow.nodes.filter(node => node.data?.name === 'WebhookTriggerNode')
  if (!triggers.length) return null
  if (triggers.length === 1) return triggers[0]
  if (!request.method || !request.path) throw new CaseError('多个 Webhook 入口，要写 request.method 和 request.path')
  const parts = request.path.split('/')
  const matches = triggers.filter(node => {
    const params = node.data.parameters ?? {}
    if (![].concat(params.methods ?? ['GET']).includes(request.method.toUpperCase())) return false
    const route = String(params.path ?? '/').split('/')
    return route.length === parts.length && route.every((part, i) => part.startsWith(':') ? parts[i] : part === parts[i])
  })
  if (matches.length !== 1) throw new CaseError('request.method 和 request.path 没有唯一匹配的 Webhook 入口，请核对路由')
  return matches[0]
}

function checkResponse(expects, candidates, where, problems) {
  const valid = candidates.some(node => {
    const params = node.data.parameters ?? {}
    const rules = expects.filter(rule => rule.nodes.includes(node))
    const status = rules.some(({ path, op, value }) =>
      path === 'output.statusCode' && op === 'eq' && Number.isInteger(value) && value >= 100 && value <= 599)
    if (!status) return false
    if (['noBody', 'redirect'].includes(params.responseType) || (params.responseType === 'custom' && params.outputType === 'file')) return true
    return rules.some(({ path, op }) => op !== 'notExists' &&
      (path.startsWith('output.body.') || (path === 'output.body' && op !== 'exists')))
  })
  if (!valid) problems.push(`${where}: 在同一 Webhook 应答节点核对 output.statusCode 的具体数值和 output.body 业务字段或正文值（空响应、重定向、文件只要求状态码）`)
}

/** 跑之前先把写法全查一遍：试跑会真的写库、发消息，不能跑到一半才发现用例写错。 */
export function loadCases(file, flow) {
  let list
  try {
    list = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new CaseError(`用例文件 ${file} 读不了: ${error.message}`)
  }
  if (!Array.isArray(list) || !list.length) throw new CaseError(`用例文件 ${file} 要是非空数组`)

  const problems = []
  const names = [...new Set(flow.nodes.filter(node => node.data?.name && !node.data.isLayoutNode).map(nodeTitle))].join('、')
  const checkNode = (where, ref) => {
    const nodes = findNodes(flow, ref)
    if (!nodes.length) problems.push(`${where}: 画布里没有节点「${ref}」，写 summary 或 id（现有: ${names}）`)
    return nodes
  }
  list.forEach((item, index) => {
    const where = `用例 ${index + 1}${item?.name ? `「${item.name}」` : ''}`
    if (!isObject(item) || typeof item.name !== 'string' || !item.name.trim()) {
      problems.push(`${where}: 要写 name`)
      return
    }
    const expects = item.expect ?? []
    const notRun = item.notRun ?? []
    if (!Array.isArray(expects) || !Array.isArray(notRun)) {
      problems.push(`${where}: expect 和 notRun 都写数组`)
      return
    }
    const request = item.request
    if (request !== undefined && (!isObject(request) ||
        ['method', 'path'].some(key => request[key] !== undefined && typeof request[key] !== 'string') ||
        ['pathParams', 'query', 'headers'].some(key => request[key] !== undefined && !isObject(request[key])))) {
      problems.push(`${where}: request 要是对象，method 和 path 用字符串，pathParams、query、headers 用对象`)
      return
    }
    let trigger
    try {
      trigger = webhookFor(flow, request)
    } catch (error) {
      problems.push(`${where}: ${error.message}`)
      return
    }
    if (request !== undefined && !trigger) problems.push(`${where}: 不是 HTTP 流程，request 不生效，去掉它`)

    const roots = trigger ? [trigger.id] : flow.nodes.filter(node => node.data?.isTrigger).map(node => node.id)
    const excluded = new Set(notRun.flatMap(ref => checkNode(where, ref).map(node => node.id)))
    const reachable = reachableIds(flow, roots, excluded)
    const fields = []
    for (const rule of expects) {
      if (!isObject(rule) || !rule.node) {
        problems.push(`${where}: expect 每项要写 node`)
        continue
      }
      const nodes = checkNode(where, rule.node)
      if (nodes.length && !nodes.some(node => reachable.has(node.id))) {
        problems.push(`${where}: 从入口无法到达「${rule.node}」，检查 notRun 是否排除了必经节点、入口或连线是否正确`)
      }
      const op = ruleOp(rule)
      if (op && (typeof op !== 'string' || !Object.hasOwn(OPS, op))) problems.push(`${where}: 不认识的 op ${op}（可用: ${Object.keys(OPS).join(' / ')}）`)
      else if (op && !rule.path) problems.push(`${where}: 「${rule.node}」写了 op 或 value，还要写 path`)
      else if (op && OPS[op][2] && rule.value === undefined) problems.push(`${where}: 「${rule.node}」的 ${op} 要写 value`)
      if (rule.path === undefined) continue
      const path = typeof rule.path === 'string' ? rule.path.replace(/^msg\./, '') : ''
      if (path.split('.').some(part => !part.trim())) {
        problems.push(`${where}: 「${rule.node}」path 要用点号分隔的非空字段名`)
        continue
      }
      fields.push({ nodes, path, op, value: rule.value })
    }
    if (!fields.length) problems.push(`${where}: 至少一条 expect 要写 path，不能只核对执行或 notRun`)
    if (waitsForResponse(trigger)) {
      const responses = flow.nodes.filter(node => node.data?.name === 'WebhookResponseNode' && reachable.has(node.id))
      checkResponse(fields, responses, where, problems)
    }
  })
  if (problems.length) throw new CaseError(`用例写法有问题，没有试跑:\n  - ${problems.join('\n  - ')}`)
  return list
}

/** 只写 path 是「有值」；写了 value 没写 op 是「等于」；都没写就只看执行和出口。 */
function ruleOp(rule) {
  if (rule.op) return rule.op
  if (rule.value !== undefined) return 'eq'
  return rule.path ? 'exists' : null
}

function formatValue(value) {
  if (value === undefined) return '—'
  const text = JSON.stringify(value)
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

function formatExpected(rule) {
  const op = ruleOp(rule)
  if (!op) {
    if (rule.exit) return `执行且走 ${rule.exit}`
    return '执行到该节点'
  }
  const [label, , needsValue] = OPS[op]
  if (needsValue) return `${rule.path} ${label} ${formatValue(rule.value)}`
  return `${rule.path} ${label}`
}

function ruleLabel(rule) {
  const exit = rule.exit ? ` · ${rule.exit}` : ''
  const op = ruleOp(rule)
  if (!op) return `${rule.node}${exit} · 执行`
  return `${rule.node}${exit} · ${rule.path}`
}

function evaluateRule(rule, flow, ran) {
  const ids = new Set(findNodes(flow, rule.node).map(node => node.id))
  const items = ran.filter(item => ids.has(item.nodeId))
  const base = { type: 'expect', node: rule.node, check: ruleLabel(rule), expected: formatExpected(rule), actual: '—', pass: false }
  if (!items.length) {
    return { ...base, actual: '没执行到', problem: `「${rule.node}」应该执行，实际没执行到` }
  }
  const outputs = items.flatMap(item => item.outputs ?? [])
  const onExit = rule.exit ? outputs.filter(output => output.relation === rule.exit) : outputs
  if (rule.exit && !onExit.length) {
    const actual = [...new Set(outputs.map(output => output.relation).filter(Boolean))].join('、') || '没有输出'
    return { ...base, actual: `走 ${actual}`, problem: `「${rule.node}」应该走 ${rule.exit}，实际走 ${actual}` }
  }
  const op = ruleOp(rule)
  if (!op) {
    return { ...base, actual: rule.exit ? `走 ${rule.exit}` : '已执行', pass: true }
  }
  const [label, test, needsValue] = OPS[op]
  const complete = onExit.filter(output => !incompletePath(output.payload, rule.path))
  const values = complete.map(output => pick(output.payload, rule.path))
  // find 无法区分「命中了缺失字段」和「整组都没命中」。
  const index = values.findIndex(value => (value !== undefined || op === 'notExists') && test(value, rule.value))
  const actualText = values.length ? values.slice(0, 3).map(formatValue).join('、') : '没有输出'
  if (index >= 0) {
    return { ...base, actual: values[index] === undefined ? '字段缺失' : formatValue(values[index]), pass: true }
  }
  if (complete.length < onExit.length) {
    return { ...base, actual: '预览被截断，未验证', problem: `「${rule.node}」的 ${rule.path} 受调试输出截断影响` }
  }
  return {
    ...base,
    actual: actualText,
    problem: `「${rule.node}」的 ${rule.path} 应该${label}${needsValue ? ` ${formatValue(rule.value)}` : ''}，实际是 ${actualText}`,
  }
}

/** 返回 { ok, problems, assertions }。payload 是 test-run 的整份 CLI 响应。 */
export function checkCase(item, payload, flow, trigger = null) {
  const assertions = []
  const problems = []
  const data = payload?.data
  if (payload?.ok === false || !data) {
    problems.push(`试跑没有返回结果: ${payload?.msg ?? '没有 data'}`)
    return { ok: false, problems, assertions }
  }
  const problem = runProblem(data)
  if (problem) return { ok: false, problems: [problem], assertions }
  const ran = Array.isArray(data.nodes) ? data.nodes : []
  if (waitsForResponse(trigger)) {
    const responses = new Set(flow.nodes.filter(node => node.data?.name === 'WebhookResponseNode').map(node => node.id))
    const count = ran.filter(entry => responses.has(entry.nodeId)).reduce((total, entry) => total + (entry.outputs?.length ?? 0), 0)
    if (count !== 1) problems.push(`等待应答的请求应只产生一次应答，实际输出 ${count} 条`)
  }
  for (const rule of item.expect ?? []) {
    const result = evaluateRule(rule, flow, ran)
    assertions.push(result)
    if (result.problem) problems.push(result.problem)
  }
  for (const ref of item.notRun ?? []) {
    const ids = new Set(findNodes(flow, ref).map(node => node.id))
    const executed = ran.some(entry => ids.has(entry.nodeId))
    const row = {
      type: 'notRun',
      node: ref,
      check: `${ref} · 不应执行`,
      expected: '未执行',
      actual: executed ? '执行了' : '未执行',
      pass: !executed,
    }
    assertions.push(row)
    if (executed) problems.push(`「${ref}」不该执行，实际执行了`)
  }
  return { ok: problems.length === 0, problems, assertions }
}
