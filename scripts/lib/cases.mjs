/**
 * 验收用例（trial.mjs --cases）：读入并核对写法，再拿试跑结果逐条比对节点出口和输出。
 */
import { readFileSync } from 'node:fs'
import { pick } from './run.mjs'

export class CaseError extends Error {}

const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value)
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]))
}

const compare = test => (actual, value) => actual != null && actual !== '' && test(Number(actual), Number(value))

/** 操作符 → [中文说法, 判断, 是否要写 value]。 */
const OPS = {
  eq: ['等于', (actual, value) => same(actual, value), true],
  ne: ['不等于', (actual, value) => !same(actual, value), true],
  gt: ['大于', compare((a, b) => a > b), true],
  gte: ['大于等于', compare((a, b) => a >= b), true],
  lt: ['小于', compare((a, b) => a < b), true],
  lte: ['小于等于', compare((a, b) => a <= b), true],
  contains: ['包含', (actual, value) => (Array.isArray(actual) ? actual.some(item => same(item, value)) : String(actual ?? '').includes(String(value))), true],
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

function nodeIsWebhookResponse(flow, ref) {
  return findNodes(flow, ref).some(node => node.data?.name === 'WebhookResponseNode')
}

function responsePreviewPath(path) {
  if (!path) return false
  const normalized = path.replace(/^msg\./, '')
  return normalized === 'output.statusCode' || normalized.startsWith('output.body') || normalized.startsWith('output.')
}

/** 跑之前先把写法全查一遍：试跑会真的写库、发消息，不能跑到一半才发现用例写错。 */
export function loadCases(file, flow, { http }) {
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
    if (!findNodes(flow, ref).length) problems.push(`${where}: 画布里没有节点「${ref}」，写 summary 或 id（现有: ${names}）`)
  }
  list.forEach((item, index) => {
    const where = `用例 ${index + 1}${item?.name ? `「${item.name}」` : ''}`
    if (!isObject(item) || !item.name) {
      problems.push(`${where}: 要写 name`)
      return
    }
    const expects = item.expect ?? []
    const notRun = item.notRun ?? []
    if (!Array.isArray(expects) || !Array.isArray(notRun)) {
      problems.push(`${where}: expect 和 notRun 都写数组`)
      return
    }
    if (!expects.length && !notRun.length) problems.push(`${where}: expect 和 notRun 至少写一个，否则没有东西可核对`)
    if (item.request !== undefined && !isObject(item.request)) problems.push(`${where}: request 要是对象`)
    if (item.request !== undefined && !http) problems.push(`${where}: 不是 HTTP 流程，request 不生效，去掉它`)

    let hasValuePath = false
    let hasResponsePreview = false
    for (const rule of expects) {
      if (!isObject(rule) || !rule.node) {
        problems.push(`${where}: expect 每项要写 node`)
        continue
      }
      checkNode(where, rule.node)
      const op = ruleOp(rule)
      if (op && !OPS[op]) problems.push(`${where}: 不认识的 op ${op}（可用: ${Object.keys(OPS).join(' / ')}）`)
      else if (op && !rule.path) problems.push(`${where}: 「${rule.node}」写了 op 或 value，还要写 path`)
      else if (op && OPS[op][2] && rule.value === undefined) problems.push(`${where}: 「${rule.node}」的 ${op} 要写 value`)
      if (rule.path) {
        hasValuePath = true
        if (http && nodeIsWebhookResponse(flow, rule.node) && responsePreviewPath(rule.path)) {
          hasResponsePreview = true
        }
      }
    }
    for (const ref of notRun) checkNode(where, ref)

    if (expects.length && !hasValuePath) {
      problems.push(`${where}: 至少一条 expect 要写 path，不能全都只核对「执行到了」`)
    }
    if (http && expects.length && !hasResponsePreview) {
      problems.push(`${where}: HTTP 流程要在 Webhook 应答节点上核对测试预览（如 output.statusCode 或 output.body 里的业务字段）`)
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
  const values = onExit.map(output => pick(output.payload, rule.path))
  const matched = values.find(value => test(value, rule.value))
  const pass = matched !== undefined || (!values.length && op === 'notExists')
  const actualText = values.length ? values.slice(0, 3).map(formatValue).join('、') : '没有输出'
  const expectedText = formatExpected(rule)
  if (pass) {
    return { ...base, actual: matched !== undefined ? formatValue(matched) : actualText, pass: true }
  }
  return {
    ...base,
    actual: actualText,
    problem: `「${rule.node}」的 ${rule.path} 应该${label}${needsValue ? ` ${formatValue(rule.value)}` : ''}，实际是 ${actualText}`,
  }
}

/** 返回 { ok, problems, assertions }。payload 是 test-run 的整份 CLI 响应。 */
export function checkCase(item, payload, flow) {
  const assertions = []
  const problems = []
  const data = payload?.data
  if (payload?.ok === false || !data) {
    problems.push(`试跑没有返回结果: ${payload?.msg ?? '没有 data'}`)
    return { ok: false, problems, assertions }
  }
  if (data.reason === 'timeout') problems.push('试跑超时')
  else if (data.success !== true) problems.push(`试跑没有成功（${data.reason ?? 'success 不是 true'}）`)
  const ran = Array.isArray(data.nodes) ? data.nodes : []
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