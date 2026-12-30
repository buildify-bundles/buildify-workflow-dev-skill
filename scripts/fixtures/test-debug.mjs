import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCase } from '../lib/cases.mjs'
import { runScript, writeJson } from '../lib/run.mjs'

const dir = process.argv[2]
const flow = join(dir, 'two-exit.json')
const cases = join(dir, 'http-cases.json')
const read = file => readFileSync(file, 'utf8')
const load = name => JSON.parse(read(join(dir, name)))
const log = process.env.FAKE_CLI_LOG
const trial = (mode, expected, ...args) => {
  writeFileSync(log, '')
  process.env.FAKE_RUN = mode
  const result = runScript('trial.mjs', [flow, '-p', 'p', '--worker', 'wkr_1', '--profile', 'demo', ...args])
  assert.equal(result.status, expected, result.output)
  assert.doesNotMatch(result.output, /SECRET/)
  return result.output
}
const result = (file, status, ...args) => {
  const r = runScript('result.mjs', ['test-run', join(dir, file), '--flow', flow, ...args])
  assert.equal(r.status, status, r.output)
  assert.doesNotMatch(r.output, /SECRET/)
  return r.output
}

for (const mode of ['prepare', 'broken', 'timeout', 'canceled']) {
  const output = trial(mode, 1, '--cases', cases)
  assert.equal(read(log).match(/workflow test-run/g)?.length, 1)
  assert.equal(existsSync(process.env.FAKE_REQUEST), false)
  const record = load('acceptance.json')
  assert.equal(record.summary.passed, 0)
  assert.equal(record.cases[1].skipped, true)
  assert.deepEqual(record.cases[0].assertions, [])
  const file = record.cases[0].file
  assert.doesNotMatch(JSON.stringify(load(file)), /SECRET/)
  if (mode !== 'prepare') assert.equal(record.cases[0].executionId, 'exec_fake-01')
  if (mode === 'timeout') {
    assert.match(output, /试跑超时/)
    assert.match(result(file, 1, '--events', '--node', '返回结果'), /node.running.output/)
    assert.match(result(file, 1, '--node', '返回结果', '--path', 'output.body.id'), /1001/)
  }
  if (mode === 'canceled') assert.match(result(file, 1, '--events'), /workflow.canceled/)
}
assert.match(trial('slow', 0, '--no-invalid'), /executionId=exec_fake-01/)
assert.match(trial('invalidTimeout', 1), /拦截未验证/)
const original = read(flow)
trial('', 3, '--start-node', '返回结果', '--inputs', '{}')
trial('', 3, '--start-node', '返回结果', '--inputs', '[]')
trial('', 3, '--start-node', '返回结果', '--inputs', '[{}]', '--cases', cases)
trial('', 3, '--inputs', '[{}]')
assert.equal(read(log), '')
assert.match(trial('', 0, '--start-node', '返回结果', '--inputs', '[{"count":3}]'), /单节点调试/)
assert.doesNotMatch(read(log), /project workers/)
assert.equal(read(flow), original)
assert.match(result('test-run-node.json', 0, '--node', '返回结果', '--path', 'count'), /\n3$/)
assert.match(result('test-run-node.json', 0, '--events', '--node', '返回结果'), /#1 node.running.output.*Success[\s\S]+#3 workflow.completed/)
assert.match(result('test-run-node.json', 3, '--events', '--node', '不存在'), /画布里没有节点/)

const canvas = JSON.parse(original)
const node = canvas.nodes.find(n => n.data?.summary === '返回结果')
const payload = { __truncated: true, __limits: [{ __path: 'output.body' }], output: { body: [], statusCode: 200 } }
const data = { success: true, nodes: [{ nodeId: node.id, outputs: [{ payload }] }] }
const verify = rule => checkCase({ expect: [{ node: node.id, ...rule }] }, { ok: true, data }, canvas)
assert.equal(verify({ path: 'output.body.10', op: 'notExists' }).ok, false)
assert.equal(verify({ path: 'output.statusCode', value: 200 }).ok, true)
for (const action of ['workflow.failed', 'workflow.timeout', 'workflow.canceled', 'workflow.completed']) {
  data.events = [{ action: 'node.running.failed', data: { workflowNodeId: node.id, message: '连接中断' } }, { action, data: { success: false } }]
  assert.equal(verify({ path: 'output.statusCode', value: 200 }).ok, false)
  writeJson(join(dir, 'events.json'), { ok: true, data })
  assert.match(result('events.json', 1, '--events'), /node.running.failed.*连接中断/)
}
process.env.FAKE_VERSION = '1.5.0'
assert.match(trial('', 0, '--no-invalid'), /旧版等待/)
assert.match(result('test-run.json', 0, '--events'), /无匹配事件/)
