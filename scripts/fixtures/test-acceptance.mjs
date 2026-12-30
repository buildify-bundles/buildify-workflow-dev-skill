// 由 smoke.sh 在临时目录运行。直接编译文档里的 spec，防止示例和用例再次脱节。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCase, loadCases, webhookFor } from '../lib/cases.mjs'
import { pathWarnings } from '../lib/paths.mjs'
import { runScript, SCRIPTS } from '../lib/run.mjs'

const dir = process.argv[2]
const casesFile = join(dir, 'example-cases.json')
const specFile = join(dir, 'example-spec.json')
const flowFile = join(dir, 'example-flow.json')
const save = (file, value) => writeFileSync(file, JSON.stringify(value))
const examples = (name, section) => {
  const { status, output: text } = runScript('guide.mjs', [name, section])
  assert.equal(status, 0, text)
  return [...text.matchAll(/```json\s+([\s\S]*?)```/g)].map(match => JSON.parse(match[1]))
}
function build(section, path) {
  const specs = examples('recipes', section)
  assert.equal(specs.length, 1)
  const [spec] = specs
  assert.ok(spec.nodes.some(node => node.http?.path === path), path)
  save(specFile, spec)
  const built = runScript('build.mjs', [specFile, '-o', flowFile, '--offline', '--dir', join(SCRIPTS, 'fixtures/catalog')])
  assert.equal(built.status, 0, built.output)
  const flow = JSON.parse(readFileSync(flowFile, 'utf8'))
  assert.deepEqual(pathWarnings(flow), [])
  return flow
}

const orders = build('2', '/orders/:id')
const [cases] = examples('acceptance', '订单查询示例')
save(casesFile, cases)
assert.deepEqual(loadCases(casesFile, orders), cases)
const [found, missing] = cases
function reject(item, pattern, flow = orders) {
  save(casesFile, [item])
  assert.throws(() => loadCases(casesFile, flow), pattern)
}
reject({ ...missing, expect: missing.expect.slice(1), notRun: ['查询订单'] }, /无法到达/)
reject({ ...found, expect: [] }, /至少一条/)
reject({ ...found, expect: found.expect.slice(0, 2) }, /output.body/)
reject({ ...found, expect: [found.expect[1], { node: '返回订单', path: 'output.body' }] }, /output.body/)
reject({ ...found, expect: found.expect.slice(2) }, /output.statusCode/)
reject({ name: '混用两路应答', expect: [found.expect[1], missing.expect[2]] }, /同一 Webhook/)

const limit = build('3', '/check')
const condition = limit.nodes.find(node => node.data.name === 'IfNode')
const outgoing = limit.edges.filter(edge => edge.source === condition.id)
function target(exit) {
  const edge = outgoing.find(item => item.data.relations.some(relation => relation.name === exit))
  assert.ok(edge, `缺少 ${exit} 出口`)
  return limit.nodes.find(node => node.id === edge.target)
}
assert.equal(target('Failure').data.parameters.options.responseStatusCode, 500)
assert.equal(target('True').data.parameters.jsonValue.pass, false)
assert.equal(target('False').data.parameters.jsonValue.pass, true)
const multi = { nodes: [...orders.nodes, ...limit.nodes], edges: [...orders.edges, ...limit.edges] }
reject(found, /request.method/, multi)
reject({ ...found, request: { method: 'POST', path: '/check' } }, /无法到达/, multi)
save(casesFile, [{ ...found, request: { method: 'GET', path: '/orders/1001' } }])
assert.equal(loadCases(casesFile, multi).length, 1)

const reply = target('False')
const trigger = webhookFor(limit)
const statusOnly = { name: '无正文', expect: [{ node: reply.id, path: 'output.statusCode', value: 204 }] }
const empty = structuredClone(limit)
empty.nodes.find(node => node.id === reply.id).data.parameters = { responseType: 'noBody', options: { responseStatusCode: 204 } }
save(casesFile, [statusOnly])
assert.equal(loadCases(casesFile, empty).length, 1)
const output = { payload: { output: { body: { pass: true }, statusCode: 200 } } }
function verdict(outputs, rule = { path: 'output.body.missing', op: 'notExists' }) {
  const data = { success: true, nodes: [{ nodeId: reply.id, outputs }] }
  return checkCase({ expect: [{ node: reply.id, ...rule }] }, { data }, limit, trigger)
}
assert.ok(verdict([output]).ok)
assert.equal(verdict([]).ok, false)
assert.equal(verdict([output, output]).ok, false)
assert.equal(verdict([output], { path: 'output.body.pass', op: 'gt', value: 0 }).ok, false)
assert.equal(verdict([output], { path: 'output.body', op: 'contains', value: 'object' }).ok, false)
assert.ok(verdict([output], { path: 'output.statusCode', op: 'gte', value: 200 }).ok)

// 断开的应答和没有出口的回环应被同时指出。
const loop = { nodes: limit.nodes, edges: limit.edges.map(edge =>
  edge.source === condition.id ? { ...edge, target: condition.id } : edge) }
assert.ok(pathWarnings(loop).some(warning => warning.where.includes(reply.id)))
assert.ok(pathWarnings(loop).some(warning => warning.message.includes(condition.data.summary)))

save(specFile, { nodes: [{ key: 'api', http: { method: 'GET', path: '/test', validate: [] } }], edges: [] })
const offline = runScript('build.mjs', [specFile, '-o', flowFile, '--offline', '--dir', join(dir, 'empty-catalog')])
assert.equal(offline.status, 3)
assert.match(offline.output, /离线目录缺少.*WebhookTriggerNode/)
