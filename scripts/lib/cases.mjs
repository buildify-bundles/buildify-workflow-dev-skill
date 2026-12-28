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
    }
    for (const ref of notRun) checkNode(where, ref)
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

function short(value) {
  const text = value === undefined ? '没有这个字段' : JSON.stringify(value)
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

function checkRule(rule, flow, ran) {
  const ids = new Set(findNodes(flow, rule.node).map(node => node.id))
  const items = ran.filter(item => ids.has(item.nodeId))
  if (!items.length) return `「${rule.node}」应该执行，实际没执行到`
  const outputs = items.flatMap(item => item.outputs ?? [])
  const onExit = rule.exit ? outputs.filter(output => output.relation === rule.exit) : outputs
  if (rule.exit && !onExit.length) {
    const actual = [...new Set(outputs.map(output => output.relation).filter(Boolean))].join('、') || '没有输出'
    return `「${rule.node}」应该走 ${rule.exit}，实际走 ${actual}`
  }
  const op = ruleOp(rule)
  if (!op) return null
  const [label, test, needsValue] = OPS[op]
  const values = onExit.map(output => pick(output.payload, rule.path))
  // 拆成多条输出时，有一条符合就算通过
  if (values.some(value => test(value, rule.value)) || (!values.length && op === 'notExists')) return null
  return `「${rule.node}」的 ${rule.path} 应该${label}${needsValue ? ` ${short(rule.value)}` : ''}，实际是 ${values.length ? values.slice(0, 3).map(short).join('、') : '没有输出'}`
}

/** 返回不符合的说明，空数组就是通过。payload 是 test-run 的整份响应。 */
export function checkCase(item, payload, flow) {
  const data = payload?.data
  if (payload?.ok === false || !data) return [`试跑没有返回结果: ${payload?.msg ?? '没有 data'}`]
  const problems = []
  if (data.reason === 'timeout') problems.push('试跑超时')
  else if (data.success !== true) problems.push(`试跑没有成功（${data.reason ?? 'success 不是 true'}）`)
  const ran = Array.isArray(data.nodes) ? data.nodes : []
  for (const rule of item.expect ?? []) {
    const problem = checkRule(rule, flow, ran)
    if (problem) problems.push(problem)
  }
  for (const ref of item.notRun ?? []) {
    const ids = new Set(findNodes(flow, ref).map(node => node.id))
    if (ran.some(entry => ids.has(entry.nodeId))) problems.push(`「${ref}」不该执行，实际执行了`)
  }
  return problems
}
