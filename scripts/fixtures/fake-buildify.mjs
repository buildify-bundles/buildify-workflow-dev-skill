#!/usr/bin/env node
// smoke.sh 用的假 buildify：把参数记到 $FAKE_CLI_LOG，按 bundle nodes / schema / doc 返回固定数据；
// project workers 返回 $FAKE_BASE_FILE 里的地址；workflow test-run 沿画布走一遍，HTTP 流程等 fake-worker 收到请求再走。
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2).filter((arg, index, all) => arg !== '--json' && arg !== '--profile' && all[index - 1] !== '--profile')
appendFileSync(process.env.FAKE_CLI_LOG, `${argv.join(' ')}\n`)
const option = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null)
const bundleName = option('-b')
const bundleVersion = option('-V') ?? process.env.FAKE_LATEST ?? '2.0.0'
const reply = data => process.stdout.write(JSON.stringify({ ok: true, code: 0, msg: 'ok', data }))
const node = { name: 'EchoNode', label: 'Echo', icon: 'echo.svg', isTrigger: false }

if (argv[0] === 'version') process.stdout.write(process.env.FAKE_VERSION ?? '1.6.0')
else if (argv[0] === 'bundle' && argv[1] === 'nodes') reply({ bundleName, bundleVersion, nodes: [node] })
else if (argv[0] === 'bundle' && argv[1] === 'schema') {
  reply({ bundleName, bundleVersion, nodes: [{ ...node, properties: [], relations: [{ name: 'Success', label: '成功' }] }] })
} else if (argv[0] === 'bundle' && argv[1] === 'doc' && option('--node')) {
  process.stdout.write(JSON.stringify({ ok: false, code: 1, msg: `文档中没有节点 ${option('--node')} 的章节`, data: null }))
} else if (argv[0] === 'bundle' && argv[1] === 'doc') {
  const content = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'doc.md'), 'utf8')
  reply({ bundleName, bundleVersion, content })
} else if (argv[0] === 'project' && argv[1] === 'workers') {
  reply([{ workerId: 'wkr_1', workerName: 'fake', isOnline: true, accessUrls: [readFileSync(process.env.FAKE_BASE_FILE, 'utf8')] }])
} else if (argv[0] === 'workflow' && argv[1] === 'test-run') {
  const flow = JSON.parse(readFileSync(option('-f') === '-' ? 0 : option('-f'), 'utf8'))
  const mode = process.env.FAKE_RUN
  const executionId = 'exec_fake-01'
  if (mode === 'prepare') {
    process.stdout.write(JSON.stringify({ ok: false, msg: 'test-run websocket failed: wss://fake?token=SECRET', data: { wsUrl: 'SECRET' } }))
    process.exitCode = 3
  } else if (process.env.FAKE_VERSION === '1.5.0') {
    reply(await testRun(flow))
  } else {
    if (mode === 'slow') {
      await new Promise(resolve => setTimeout(resolve, 3300))
      if (existsSync(process.env.FAKE_REQUEST)) throw Error('启动信号前已经收到了请求')
    }
    process.stderr.write('wss://private?token=SECRET\nexecution')
    await new Promise(resolve => setTimeout(resolve, 10))
    process.stderr.write(`Id=${executionId}\n`)
    const { nodes } = await testRun(flow)
    if (mode === 'broken') {
      process.stdout.write(JSON.stringify({ ok: false, msg: 'test-run websocket failed: closed', data: null }))
    } else {
      const events = nodes.flatMap(({ nodeId, outputs }) => [
        ...outputs.map(output => ({ action: 'node.running.output', data: { workflowNodeId: nodeId, ...output } })),
        { action: 'node.running.completed', data: { nodeId } },
      ])
      const timeout = mode === 'timeout' || (mode === 'invalidTimeout' && nodes.some(n => n.outputs[0]?.payload?.output?.valid === false))
      const canceled = mode === 'canceled'
      if (!timeout) events.push({ action: canceled ? 'workflow.canceled' : 'workflow.completed', data: {} })
      reply({ executionId, success: !timeout && !canceled, reason: timeout ? 'timeout' : canceled ? '用户停止' : 'finished', nodes, events })
    }
  }
} else {
  process.stdout.write(JSON.stringify({ ok: false, code: 2, msg: `假 buildify 不支持: ${argv.join(' ')}`, data: null }))
}

/** 校验节点只认 pathParams.id 是不是数字；JS 节点固定输出 { id, count: 3 }；其余节点原样往下传。 */
async function testRun(flow) {
  if (option('--start-node')) {
    const nodeId = option('--start-node')
    if (flow.nodes.length !== 1 || flow.nodes[0].id !== nodeId || flow.edges.length) throw Error('未隔离目标节点')
    const outputs = JSON.parse(option('--inputs')).map(payload => ({ relation: 'Success', payload }))
    return { nodes: [{ nodeId, status: 'completed', outputs }] }
  }
  const trigger = flow.nodes.find(item => item.data?.isTrigger)
  let message = {}
  if (trigger.data.name === 'WebhookTriggerNode') {
    const file = process.env.FAKE_REQUEST
    for (let wait = 0; !existsSync(file); wait++) {
      if (wait > 150) return { success: false, reason: 'timeout', nodes: [] }
      await new Promise(done => setTimeout(done, 100))
    }
    const request = JSON.parse(readFileSync(file, 'utf8'))
    rmSync(file)
    message = { ...request, pathParams: { id: request.path.split('/').pop() } }
  }
  const nodes = []
  const queue = [[trigger, message]]
  while (queue.length) {
    const [current, input] = queue.shift()
    let relation = 'Success'
    let payload = input
    if (current.data.name === 'ValidateNode') {
      const valid = /^\d+$/.test(input.pathParams.id)
      const exits = flow.edges.filter(edge => edge.source === current.id).flatMap(edge => edge.data.relations.map(item => item.name))
      if (!valid) relation = exits.includes('Invalid') ? 'Invalid' : 'Failure'
      payload = { ...input, output: { valid, errors: valid ? [] : [{ field: 'pathParams.id' }] } }
    } else if (current.data.name === 'JsFunctionNode') payload = { ...input, id: input.pathParams?.id ?? null, count: 3 }
    else if (current.data.name === 'WebhookResponseNode') {
      const params = current.data.parameters ?? {}
      const statusCode = params.options?.responseStatusCode ?? 200
      let body = input
      if (params.responseType === 'msg') body = input
      else if (params.responseType === 'custom' && params.outputType === 'json' && params.jsonValue != null) {
        if (params.jsonValue === '={{msg.pathParams}}') body = input.pathParams
        else if (typeof params.jsonValue === 'object') {
          body = { ...params.jsonValue }
          if (body.errors === '={{msg.output.errors}}') body.errors = input.output?.errors
        }
      }
      payload = {
        ...input,
        output: {
          statusCode,
          body,
          contentType: params.outputType === 'json' ? 'application/json' : 'text/plain; charset=utf-8',
        },
      }
    }
    nodes.push({ nodeId: current.id, status: 'completed', outputs: [{ relation, payload }] })
    for (const edge of flow.edges) {
      if (edge.source === current.id && edge.data.relations.some(item => item.name === relation)) {
        queue.push([flow.nodes.find(item => item.id === edge.target), payload])
      }
    }
  }
  return { success: true, reason: 'completed', nodes }
}
