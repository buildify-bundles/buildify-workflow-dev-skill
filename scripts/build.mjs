#!/usr/bin/env node
/**
 * 按一份简表（spec）生成画布 flow.json，字段从目录缓存里补齐，最后调用 layout.mjs 排版。
 *
 *   node scripts/build.mjs spec.json -o flow.json [--base draft.json] [--dir DIR] [--fetch [--profile NAME]]
 *                          [--no-defaults] [--no-layout] [--max-crossings N]
 *
 * spec 只写业务内容：
 *   {
 *     "direction": "TB",
 *     "versions": { "buildify/core": "1.0.0" },              // 可选；缓存里只有一个版本时不用写
 *     "nodes": [
 *       { "key": "cron", "bundle": "buildify/core", "name": "SchedulerNode", "summary": "每天8点",
 *         "parameters": { "triggerType": "daily", "triggerHours": 8 } },
 *       { "key": "send", "bundle": "buildify/dingtalk-bot", "name": "SendMarkdownMsgNode", "summary": "发送日报",
 *         "credentials": { "credentialsId": { "type": "DingTalkBotCredentials", "name": "test-prod" } } },
 *       { "key": "alarm", "perSource": false, ... },           // 收口节点默认按来源克隆（见下）；写 false 才保持共用
 *       { "key": "g1", "group": "查询" },                       // 分组框；组内节点写 "parent": "g1"
 *       { "key": "doc", "comment": "**接口说明**：…", "width": 480 }  // 批注，只在用户要求时加
 *     ],
 *     "edges": [
 *       ["cron", "http"],                                     // 默认出口 Success
 *       ["http", "alarm", "Failure"],
 *       ["a", "b", "Success,Failure"],                        // 多个出口接同一下游，合成一条边
 *       { "from": "a", "to": "b", "out": ["Failure"], "description": { "Failure": "查不到也继续" } }
 *     ],
 *     "remove": ["n-旧节点", "n-a_n-b"]                        // 只在 --base 时用：删节点（连同它的边）或删边
 *   }
 *
 * HTTP 接口用 http 宏（推荐），一条展开成「Webhook 触发器 + ValidateNode + 校验不通过的 400 应答 + 其他节点 Failure 就近的 500 应答」：
 *   { "key": "api", "http": { "method": "GET", "path": "/orders/:id",
 *       "validate": ["pathParams.id",                          // 只写字段 = 必填
 *                    ["pathParams.id", "pattern", "^\\d+$"],    // [字段, 校验, 值]；校验: required notBlank type min max minLength maxLength pattern oneOf
 *                    ["query.size", "max", 100, { "skipIfMissing": true }]],
 *       "auth": "none",                                       // 可选 httpBasic / apiKey / jwtAuth，凭证写在节点 credentials
 *       "cors": { "allowedOrigins": "https://a.com" },        // 可选；不写 = 关闭跨域
 *       "onError": false,                                     // 可选；默认每个还空着 Failure 的节点就近接一份相同的 500 应答，可写正文对象，false 关掉
 *       "errorShared": true,                                  // 可选；整条接口共用一个 500 应答（线会拉到主链尽头，报收口 WARNING）
 *       "parameters": { "timeout": 30000 } } }                // 可选，触发器的其他参数
 *   method 只写一个（GET 和 POST 各一个宏）；默认 responseMode=WebhookNode、CORS 关闭。确实没有入参写 "validate": []。
 *   400 应答接哪个出口看目录：ValidateNode 有 Invalid 就接 Invalid（Failure 另接 500），只有 Success / Failure 就接 Failure。
 *   边从宏 key 出发（默认出口）时自动接在校验通过之后；宏生成的节点 key 是 <key>.validate、<key>.invalid、<key>.error。
 *   宏生成的节点类型缺目录缓存时自动拉取，catalog.mjs fetch 只列宏以外的节点。
 *
 * 脚本补齐：`n-` + nanoid 的节点 id、`{source}_{target}` 的边 id、目录里的 bundleVersion / icon / label / isTrigger、
 * 表单默认值、边上整份 relation 对象、凭证同时写进 data.credentials 与 parameters、分组框（背景、边框和名称同色，去掉红色系；不写透明度、边框样式、宽度和名称边框）、多段粗略原点、
 * 顶层 direction / errors / viewport。出口名、参数键、凭证槽不在目录里时报 ERROR 并且不写文件。
 * WARNING（都要看）：按显示条件算出的必填没填、凭证槽没绑、表达式写法、JS 下游误用 msg.output、summary 超长、
 * SQL 用 ${} 拼请求值、UPDATE / DELETE 没有 WHERE、多个节点分别写库（要一起成功就放进 TransactionExecuteNode）、
 * HTTP 接口有出口走不到 Webhook 响应（调用方会挂到超时）、收口节点、连线交叉（排版后按坐标估算）、
 * JS 里写了固定次数或 while 循环、手写入参必填校验（提示改用 If / Range / ValidateNode，确实是纯计算可以保留）。
 *
 * 收口节点 = 入边多于 1 条的 WebhookResponseNode，或入边全是 Failure 的节点。本次新建的收口节点默认按 perSource 拆开：
 * 除第一条入边外各克隆一份，并复制只有它能走到的下游。spec 写 "perSource": false 时保持共用并报 WARNING。
 * 连线交叉超过 --max-crossings（默认 0）时报 WARNING 并点名交叉最多的边；用 --base 时还和底稿比，变多就报。
 *
 * --base 在已有画布上改：
 *   - 只改参数 / summary / credentials：`{ "id": "n-旧id", "parameters": {…} }`（不写 name，或 name+bundle 与画布相同）→ 旧 id 不变，parameters 按键合并。
 *   - `{ "id": "n-旧id", "perSource": true }`：这颗节点有多条入边时，除第一条外各克隆一份（含独占下游）。已有节点不自动拆开，只报收口 WARNING，用户同意后再写。
 *   - 类型不变却 remove 后再用新 key 建同类型节点：沿用被删节点的 id（后台算更新，不是新建）。
 *     配对顺序：spec 上的 id 就是被删的那个 → summary 唯一对上 → 该类型被删的和新建的都只剩一颗。
 *     还对不上（多颗且 summary 不同）才 ERROR，列出旧 id，要求写上 id，避免两颗同类型对调身份。
 *     参数按新节点重建，原来的边已随 remove 拆掉，要保留的边在 spec 里重写。改参数优先写旧 id、不要 remove。
 *   - http 宏在 --base 下按同一条接口链写回旧 id：宏上的 id，否则 path + method 唯一命中的触发器；
 *     再沿用它出边指向的校验节点、校验节点上的 400 应答（接在 Invalid 或 Failure），以及这条链上仅有的一个 500 应答。
 *     不因为「画布上只有一个触发器」就占用它（那会覆盖另一条接口）。一个 id 只给一条链。
 *   - 切换节点类型：`{ "id": "n-旧id", "bundle": "…", "name": "新类型", "parameters": {…} }`（name 或包名与画布不同）→
 *     分配新的 n- id，按新类型表单重建 data（不合并旧参数），边的 source/target 与边 id 跟着改；旧 id 本张画布不再用，避开按 id 缓存的旧节点。
 *     切换后出边里新类型没有的出口会删掉；某条边一个出口都不剩就 ERROR。切换不要写 remove（remove 是删了重加，边不会自动接上）。
 *   边的两端、parent 可以写 spec 的 key，也可以写旧节点 id（切换后仍解析到新节点）。base 可以是画布，也可以是 get-draft 的整份响应。
 *
 * 退出码：0 已写入（可能有 WARNING）；1 spec 有 ERROR，没有写文件；3 文件、目录缓存或排版失败。
 */
import { execFileSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CatalogError, cachedVersions, catalogDir, credentialSlots, fetchBundle, loadNodeFile, loadNodes,
  parameterNames, pickCachedVersion, profilesWithCache, readJsonFile, unwrap,
} from './lib/catalog-store.mjs'
import { printHelp } from './lib/help.mjs'
import { crossingWarnings, crossings, mergeNodes, mergeWarnings } from './lib/readability.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const USAGE = 'usage: node scripts/build.mjs spec.json -o flow.json [--base draft.json] [--dir DIR] [--fetch [--profile NAME]] [--no-defaults] [--no-layout] [--max-crossings N]\n'
const DECORATION_TYPES = new Set(['text', 'comment', 'notes'])
const SEGMENT_GAP = 1000
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

function fail(message, code = 3) {
  process.stderr.write(`build: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const args = { spec: null, out: null, base: null, dir: null, fetch: false, profile: null, defaults: true, layout: true, maxCrossings: 0 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next == null) fail(`${arg} 后面要跟值`)
      return next
    }
    if (arg === '-o' || arg === '--out') args.out = value()
    else if (arg === '--base') args.base = value()
    else if (arg === '--dir') args.dir = value()
    else if (arg === '--fetch') args.fetch = true
    else if (arg === '--profile') args.profile = value()
    else if (arg === '--no-defaults') args.defaults = false
    else if (arg === '--no-layout') args.layout = false
    else if (arg === '--max-crossings') {
      args.maxCrossings = Number(value())
      if (!Number.isInteger(args.maxCrossings) || args.maxCrossings < 0) fail('--max-crossings 要写非负整数')
    } else if (arg === '-h' || arg === '--help') printHelp(import.meta.url)
    else if (!args.spec) args.spec = arg
    else fail(`多余的参数: ${arg}`)
  }
  if (!args.spec) fail(`缺少 spec 路径。${USAGE}`)
  if (!args.out) fail(`缺少 -o 输出路径。${USAGE}`)
  args.explicitDir = Boolean(args.dir)
  args.dir = catalogDir(args.dir, args.profile)
  return args
}

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value)

/** get-draft 整份响应、data.workflowJson（对象或字符串）、或画布本身都接受。 */
function readCanvas(file) {
  let canvas = unwrap(readJsonFile(file, '画布'), file)
  if (canvas?.workflowJson !== undefined) canvas = canvas.workflowJson
  if (typeof canvas === 'string') {
    try {
      canvas = JSON.parse(canvas)
    } catch (error) {
      throw new CatalogError(`${file} 的 workflowJson 不是合法 JSON: ${error.message}`)
    }
  }
  if (!canvas || !Array.isArray(canvas.nodes)) throw new CatalogError(`${file} 里没有画布 nodes 数组`)
  if (!Array.isArray(canvas.edges)) canvas.edges = []
  return canvas
}

function createReport() {
  const items = []
  return {
    items,
    error: (where, message) => items.push({ level: 'ERROR', where, message }),
    warn: (where, message) => items.push({ level: 'WARNING', where, message }),
  }
}

// ---------------------------------------------------------------------------
// 目录
// ---------------------------------------------------------------------------

function splitBundle(ref) {
  const [bundleName, version] = String(ref ?? '').split('@')
  return { bundleName, version: version || null }
}

/**
 * 定下每个包用哪个版本，必要时拉缓存，返回 lookup(bundle, version, name)。
 * 只由 http 宏生成的节点类型（macroNames）缺缓存时直接拉，不要求先 catalog.mjs fetch。
 */
async function prepareCatalog(wanted, spec, args, macroNames = new Set()) {
  const versions = new Map()
  for (const { bundleName, version } of wanted) {
    const chosen = version || spec.versions?.[bundleName] || null
    const key = `${bundleName}@${chosen ?? ''}`
    if (!versions.has(key)) versions.set(key, { bundleName, version: chosen, nodes: new Set() })
  }
  for (const item of wanted) {
    const chosen = item.version || spec.versions?.[item.bundleName] || null
    versions.get(`${item.bundleName}@${chosen ?? ''}`).nodes.add(item.name)
  }

  const resolved = new Map()
  for (const [key, entry] of versions) {
    let version = entry.version
    if (!version) {
      version = pickCachedVersion(args.dir, entry.bundleName)
      const cached = cachedVersions(args.dir, entry.bundleName)
      if (!version && cached.length > 1) {
        throw new CatalogError(`缓存里 ${entry.bundleName} 有多个版本（${cached.join(', ')}），在 spec.versions 或节点的 bundle 里写明版本`)
      }
    }
    const missing = name => !version
      || !loadNodeFile(args.dir, entry.bundleName, version, name, 'properties')
      || !loadNodeFile(args.dir, entry.bundleName, version, name, 'relations')
    const absent = [...entry.nodes].filter(missing)
    if (absent.length) {
      if (!args.fetch && !absent.every(name => macroNames.has(`${entry.bundleName}\0${name}`))) {
        const profiles = !args.profile && !args.explicitDir
          ? [...new Set(absent.flatMap(name => profilesWithCache(entry.bundleName, version, name)))]
          : []
        throw new CatalogError(`缓存里缺 ${entry.bundleName}${version ? `@${version}` : ''} 的 ${absent.join(', ')}，`
          + (profiles.length ? `缓存在 --profile ${profiles.join(' / ')} 下，加上它重跑` : '先 catalog.mjs fetch，或加 --fetch'))
      }
      version = await fetchBundle({ dir: args.dir, bundleName: entry.bundleName, version, nodes: [...entry.nodes], profile: args.profile })
    }
    resolved.set(key, version)
  }

  const cache = new Map()
  return (bundleName, version, name) => {
    const chosen = version || spec.versions?.[bundleName] || null
    const resolvedVersion = resolved.get(`${bundleName}@${chosen ?? ''}`) ?? chosen
    const cacheKey = `${bundleName}@${resolvedVersion}\0${name}`
    if (!cache.has(cacheKey)) {
      const entry = loadNodes(args.dir, bundleName, resolvedVersion)?.get(name) ?? null
      cache.set(cacheKey, {
        version: resolvedVersion,
        entry,
        properties: loadNodeFile(args.dir, bundleName, resolvedVersion, name, 'properties'),
        relations: loadNodeFile(args.dir, bundleName, resolvedVersion, name, 'relations'),
      })
    }
    return cache.get(cacheKey)
  }
}

// ---------------------------------------------------------------------------
// http 宏
// ---------------------------------------------------------------------------

const RULE_VALUE_KEY = { type: 'typeName', min: 'min', max: 'max', minLength: 'minLength', maxLength: 'maxLength', pattern: 'pattern', oneOf: 'oneOf' }

/** "body.id" → 必填；[field, check, value?, extra?] → ValidateNode 一条规则；对象原样用。 */
function validateRule(item, where, report) {
  if (typeof item === 'string') return { field: item, check: 'required' }
  if (isObject(item)) return clone(item)
  if (!Array.isArray(item) || !item[0] || !item[1]) {
    report.error(where, `validate 每项写 "字段"、[字段, 校验, 值?, {skipIfMissing}?] 或规则对象，现在是 ${JSON.stringify(item)}`)
    return null
  }
  const [field, check, value, extra] = item
  const rule = { field, check }
  if (value !== undefined) {
    const key = RULE_VALUE_KEY[check]
    if (!key) report.error(where, `校验 ${check} 不带值（带值的只有 ${Object.keys(RULE_VALUE_KEY).join(' / ')}）`)
    else rule[key] = check === 'oneOf' && Array.isArray(value) ? value.join('\n') : value
  }
  return isObject(extra) ? { ...rule, ...extra } : rule
}

function responseStatus(node) {
  const code = node?.data?.parameters?.options?.responseStatusCode
  return code == null || code === '' ? null : Number(code)
}

function nodesOfType(flow, name, bundleName, claimed) {
  return (flow?.nodes ?? []).filter(node => node?.data?.name === name && node?.data?.bundleName === bundleName && !claimed.has(node.id))
}

function reachableIds(flow, rootId) {
  const seen = new Set([rootId])
  const queue = [rootId]
  for (const id of queue) {
    for (const edge of flow?.edges ?? []) {
      if (edge.source !== id || seen.has(edge.target)) continue
      seen.add(edge.target)
      queue.push(edge.target)
    }
  }
  return seen
}

/**
 * --base 时把同一条接口链的旧 id 写回宏展开的节点，类型没变就原地改，而不是新建。
 * 触发器只认宏上的 id，或 path + method 唯一命中；不要因为整张图只剩一个触发器就占用它。
 */
function stampHttpChain(flow, claimed, http, item, method, bundle, pushed) {
  if (!flow) return
  const { bundleName } = splitBundle(bundle)
  const triggerName = http.trigger ?? 'WebhookTriggerNode'
  const triggers = nodesOfType(flow, triggerName, bundleName, claimed)
  let trigger = null
  if (item.id) trigger = triggers.find(node => node.id === item.id) ?? null
  else {
    const hits = triggers.filter(node => {
      const params = node.data?.parameters ?? {}
      const methods = [].concat(params.methods ?? []).map(value => String(value).toUpperCase())
      return params.path === http.path && methods.includes(method)
    })
    if (hits.length === 1) trigger = hits[0]
  }
  if (!trigger) return
  claimed.add(trigger.id)
  const triggerSpec = pushed.get(item.key)
  if (triggerSpec) triggerSpec.id = trigger.id

  const validateHits = (flow.edges ?? [])
    .filter(edge => edge.source === trigger.id)
    .map(edge => (flow.nodes ?? []).find(node => node.id === edge.target))
    .filter(node => node?.data?.name === 'ValidateNode' && node.data?.bundleName === bundleName && !claimed.has(node.id))
  if (validateHits.length === 1) {
    const validate = validateHits[0]
    claimed.add(validate.id)
    const validateSpec = pushed.get(`${item.key}.validate`)
    if (validateSpec) validateSpec.id = validate.id
    const responsesOn = exit => (flow.edges ?? [])
      .filter(edge => edge.source === validate.id && (edge.data?.relations ?? []).some(rel => rel?.name === exit))
      .map(edge => (flow.nodes ?? []).find(node => node.id === edge.target))
      .filter(node => node?.data?.name === 'WebhookResponseNode' && node.data?.bundleName === bundleName && !claimed.has(node.id))
    const onInvalid = responsesOn('Invalid')
    const invalidHits = onInvalid.length ? onInvalid : responsesOn('Failure').filter(node => responseStatus(node) !== 500)
    if (invalidHits.length === 1) {
      claimed.add(invalidHits[0].id)
      const invalidSpec = pushed.get(`${item.key}.invalid`)
      if (invalidSpec) invalidSpec.id = invalidHits[0].id
    }
  }

  if (http.onError === false) return
  const reachable = reachableIds(flow, trigger.id)
  const errors = (flow.nodes ?? []).filter(node => reachable.has(node.id)
    && node.data?.name === 'WebhookResponseNode'
    && node.data?.bundleName === bundleName
    && !claimed.has(node.id)
    && responseStatus(node) === 500)
  if (errors.length !== 1) return
  claimed.add(errors[0].id)
  const errorSpec = pushed.get(`${item.key}.error`)
  if (errorSpec) errorSpec.id = errors[0].id
}

/**
 * 把 `{ key, http: {...} }` 展开成触发器 + ValidateNode + 校验不通过的 400 应答，并补两条边。
 * 400 的边先写 Invalid 并记进 invalidEdges，连边时目录里没有 Invalid 再改接 Failure。
 * 返回 { nodes, edges, aliases, … }：aliases 把宏的 key 指到校验节点，后面的边从宏 key 出发（默认出口）时接在校验通过之后。
 * flow 是 --base 的画布时，展开出的触发器、校验、400 和唯一的 500 沿用这条链上的旧 id。
 */
function expandMacros(spec, report, flow = null) {
  const nodes = []
  const edges = []
  const aliases = new Map()
  const types = new Set()
  const errorTargets = []
  const invalidEdges = new Set()
  const claimed = new Set()
  for (const item of spec.nodes) {
    if (!isObject(item) || !isObject(item.http)) {
      nodes.push(item)
      continue
    }
    const http = item.http
    const where = `节点 ${item.key ?? '?'}（http 宏）`
    if (!item.key) {
      report.error('nodes', 'http 宏要写 key')
      continue
    }
    const method = String(http.method ?? '').toUpperCase()
    if (!method || !http.path) {
      report.error(where, 'http 宏要写 method（一个方法一条触发器）和 path')
      continue
    }
    if (Array.isArray(http.method)) report.error(where, 'method 只写一个；GET 和 POST 各写一个 http 宏')
    const bundle = http.bundle ?? 'buildify/core'
    const auth = http.auth ?? 'none'
    const cors = isObject(http.cors)
      ? { allowedMethods: [method], allowCredentials: false, ...http.cors, enabled: true }
      : { enabled: false, allowedOrigins: '*', allowedMethods: [method] }
    if (cors.enabled && (!cors.allowedOrigins || cors.allowedOrigins === '*')) {
      report.warn(where, '开了跨域却没写具体来源：cors.allowedOrigins 写用户给的域名（每行一个），不要用 *')
    }
    const triggerParams = {
      path: http.path,
      methods: [method],
      authType: auth,
      responseMode: 'WebhookNode',
      ...(http.parameters ?? {}),
      options: { ...(http.parameters?.options ?? {}), cors },
    }
    const triggerName = http.trigger ?? 'WebhookTriggerNode'
    const pushed = new Map()
    const push = node => {
      nodes.push(node)
      pushed.set(node.key, node)
    }
    push({
      key: item.key, bundle, name: triggerName, summary: item.summary ?? http.summary ?? '接收请求',
      parameters: triggerParams, credentials: item.credentials ?? http.credentials, parent: item.parent, id: item.id,
    })
    types.add(`${splitBundle(bundle).bundleName}\0${triggerName}`)
    if (http.onError !== false) {
      const errorKey = `${item.key}.error`
      push({
        key: errorKey, bundle, name: 'WebhookResponseNode', summary: http.errorSummary ?? '处理失败',
        parameters: {
          responseType: 'custom',
          outputType: 'json',
          jsonValue: isObject(http.onError) ? http.onError : { code: 500, message: '服务异常，请稍后重试' },
          options: { responseStatusCode: 500 },
        },
        parent: item.parent,
        ...(http.errorShared === true ? { perSource: false } : {}),
      })
      types.add(`${splitBundle(bundle).bundleName}\0WebhookResponseNode`)
      errorTargets.push({ trigger: item.key, target: errorKey, shared: http.errorShared === true })
    }
    const rules = (http.validate ?? []).map(rule => validateRule(rule, where, report)).filter(Boolean)
    if (rules.length) {
      const validateKey = `${item.key}.validate`
      const invalidKey = `${item.key}.invalid`
      push({
        key: validateKey, bundle, name: 'ValidateNode', summary: http.validateSummary ?? '校验参数',
        parameters: { configType: 'rules', rules, keepOtherFields: true }, parent: item.parent,
      })
      push({
        key: invalidKey, bundle, name: 'WebhookResponseNode', summary: http.invalidSummary ?? '参数错误',
        parameters: {
          responseType: 'custom',
          outputType: 'json',
          jsonValue: http.invalidBody ?? { code: 400, message: '参数不合法', errors: '={{msg.output.errors}}' },
          options: { responseStatusCode: 400 },
        },
        parent: item.parent,
      })
      const invalidEdge = [validateKey, invalidKey, 'Invalid']
      invalidEdges.add(invalidEdge)
      edges.push([item.key, validateKey], invalidEdge)
      aliases.set(item.key, validateKey)
      for (const name of ['ValidateNode', 'WebhookResponseNode']) types.add(`${splitBundle(bundle).bundleName}\0${name}`)
    } else if (http.validate === undefined) {
      report.warn(where, '没写 validate：接口有入参时按 http.md「默认校验入参」写；确实没有入参写 "validate": []')
    }
    stampHttpChain(flow, claimed, http, item, method, bundle, pushed)
  }
  return { nodes, edges, aliases, types, errorTargets, invalidEdges }
}

/**
 * 校验节点只有 Success / Failure 时，Failure 归 400 应答。
 * 底稿按旧目录接过 Invalid → 400、Failure → 500 的，去掉失效的 Invalid，并把 Failure 从 500 应答上摘下来，免得一次失败写两个应答。
 * 返回被摘空、又不归宏管的 500 应答 id，调用方删掉。
 */
function claimValidateFailure(flow, edgeById, source, target, macroErrorIds, byId) {
  const orphans = []
  for (const edge of flow.edges.filter(item => item.source === source)) {
    const relations = edge.data?.relations ?? []
    if (edge.target === target) {
      edge.data.relations = relations.filter(rel => rel.name !== 'Invalid')
      continue
    }
    const sink = byId.get(edge.target)
    if (sink?.data?.name !== 'WebhookResponseNode' || responseStatus(sink) !== 500) continue
    edge.data.relations = relations.filter(rel => rel.name !== 'Failure')
    if (edge.data.relations.length) continue
    flow.edges = flow.edges.filter(item => item !== edge)
    edgeById.delete(edge.id)
    if (!macroErrorIds.has(sink.id) && !flow.edges.some(item => item.target === sink.id)) orphans.push(sink.id)
  }
  return orphans
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

function newIdFactory(taken) {
  return () => {
    for (;;) {
      let id = 'n-'
      for (let i = 0; i < 8; i++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)]
      if (!taken.has(id)) {
        taken.add(id)
        return id
      }
    }
  }
}

function fieldsByName(properties) {
  return new Map((properties?.schema?.properties ?? []).filter(prop => prop?.name).map(prop => [prop.name, prop]))
}

const NESTED = new Set(['Collection', 'Fixed'])

/** Collection / Fixed 里没有显示条件的必填子字段，服务端即使整块没写也会校验。 */
function missingNested(field, value, path = field.name) {
  const missing = []
  const current = isObject(value) ? value : {}
  for (const child of field.options ?? []) {
    if (!child?.name || !child.uiComponent || child.displayOptions || !child.required) continue
    const childValue = current[child.name]
    const childPath = `${path}.${child.name}`
    if (NESTED.has(child.uiComponent)) {
      if (!isObject(childValue)) missing.push(childPath)
      missing.push(...missingNested(child, childValue, childPath))
    } else if (childValue === undefined || childValue === null || childValue === '') missing.push(childPath)
  }
  return missing
}

/** 按 displayOptions.show / hide 判断字段在当前参数下是否显示（显示了才校验必填）。 */
function isVisible(field, parameters) {
  const matches = (key, values) => {
    const allowed = [].concat(values)
    const current = parameters[key]
    return Array.isArray(current) ? current.some(item => allowed.includes(item)) : allowed.includes(current)
  }
  const show = field.displayOptions?.show
  const hide = field.displayOptions?.hide
  if (isObject(show) && !Object.entries(show).every(([key, values]) => matches(key, values))) return false
  if (isObject(hide) && Object.entries(hide).some(([key, values]) => matches(key, values))) return false
  return true
}

function describeCondition(field) {
  const show = field.displayOptions?.show ?? {}
  return Object.entries(show).map(([key, values]) => `${key}=${[].concat(values).join('|')}`).join(' 且 ')
}

/** 触发器在「由 Webhook 响应节点写回」模式下才要求每条路都走到应答。 */
function waitsForResponse(node) {
  const data = node?.data ?? {}
  if (!data.isTrigger) return false
  const mode = data.parameters?.responseMode ?? (data.name === 'WebhookTriggerNode' ? 'WebhookNode' : null)
  return mode === 'WebhookNode'
}

/**
 * 从触发器往下走到 Webhook 响应为止，找出没有出边的出口：[{ node, exit }]。
 * 触发器自己的出口只在 customErrorOutput 打开时算（关着时引擎直接回标准错误）。
 */
function unansweredExits(trigger, flow, byId, lookup) {
  const result = []
  const seen = new Set([trigger.id])
  const queue = [trigger]
  while (queue.length) {
    const node = queue.shift()
    if (node.data?.name === 'WebhookResponseNode') continue
    const outgoing = flow.edges.filter(edge => edge.source === node.id)
    const checkExits = node !== trigger || trigger.data.parameters?.customErrorOutput === true
    if (checkExits) {
      const { schema, custom } = relationSchema(node, lookup)
      const used = new Set(outgoing.flatMap(edge => (edge.data?.relations ?? []).map(rel => rel.name)))
      for (const exit of [...(schema ?? []), ...custom]) {
        if (exit?.name && !used.has(exit.name)) result.push({ node, exit: exit.name })
      }
    }
    for (const edge of outgoing) {
      const next = byId.get(edge.target)
      if (next && !seen.has(next.id)) {
        seen.add(next.id)
        queue.push(next)
      }
    }
  }
  return result
}

/** 给边加一个出口；这对节点还没有边时新建。 */
function addRelation(flow, edgeById, source, target, relation) {
  const id = `${source.id}_${target.id}`
  const kept = edgeById.get(id)
  if (kept) {
    if (!kept.data.relations.some(item => item.name === relation.name)) kept.data.relations.push(clone(relation))
    return
  }
  const created = { id, type: 'default', source: source.id, target: target.id, data: { relations: [clone(relation)] }, label: '', zIndex: 2000 }
  flow.edges.push(created)
  edgeById.set(id, created)
}

function cloneFlowNode(node, id) {
  const copy = clone(node)
  copy.id = id
  copy.position = { x: 0, y: 0 }
  delete copy.selected
  delete copy.dragging
  delete copy.computedPosition
  return copy
}

/** 失败节点跟它的来源走：来源在分组里就留在组内，来源在顶层就不要跟着宏的分组。 */
function followSource(node, source) {
  if (source?.parentNode) {
    node.parentNode = source.parentNode
    if (!DECORATION_TYPES.has(node.type)) node.extent = 'parent'
  } else {
    delete node.parentNode
    delete node.extent
  }
}

function failureRelation(node, lookup) {
  const { schema, custom } = relationSchema(node, lookup)
  return [...(schema ?? []), ...custom].find(item => item.name === 'Failure') ?? null
}

/**
 * http 宏的 onError：每个还空着 Failure 的节点就近接一份 500 应答。
 * 第一份用宏生成的 `{key}.error`，其余克隆（key 记成 api.error2、api.error3…）。
 * errorShared 时全部接到同一份。返回没接上任何边、要删掉的应答节点 id。
 */
function wireErrorTargets(macro, keyToId, flow, byId, edgeById, lookup, newId, rows, order) {
  const unused = []
  for (const { trigger, target, shared } of macro.errorTargets) {
    const triggerNode = byId.get(keyToId.get(trigger))
    const errorNode = byId.get(keyToId.get(target))
    if (!triggerNode || !errorNode) continue
    let index = 0
    for (const { node, exit } of unansweredExits(triggerNode, flow, byId, lookup)) {
      if (exit !== 'Failure' || node === triggerNode || node === errorNode) continue
      const relation = failureRelation(node, lookup)
      if (!relation) continue
      let sink = errorNode
      if (!shared && index > 0) {
        sink = cloneFlowNode(errorNode, newId())
        followSource(sink, node)
        flow.nodes.push(sink)
        byId.set(sink.id, sink)
        rows.push([`${target}${index + 1}`, sink.id, sink.data?.name ?? sink.type, sink.data?.summary ?? ''])
        order.push(sink.id)
      } else if (!shared) followSource(errorNode, node)
      addRelation(flow, edgeById, node, sink, relation)
      index += 1
    }
    if (!flow.edges.some(edge => edge.target === errorNode.id)) unused.push(errorNode.id)
  }
  return unused
}

/** 从 root 往下走，入边全部来自这条链的节点。外面还有别的入边的停住，不复制。 */
function exclusiveDownstream(rootId, edges) {
  const exclusive = new Set([rootId])
  const order = []
  const seen = new Set([rootId])
  const reachable = []
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift()
    for (const edge of edges) {
      if (edge.source !== id || seen.has(edge.target)) continue
      seen.add(edge.target)
      reachable.push(edge.target)
      queue.push(edge.target)
    }
  }
  let grew = true
  while (grew) {
    grew = false
    for (const id of reachable) {
      if (exclusive.has(id)) continue
      const incoming = edges.filter(edge => edge.target === id)
      if (incoming.length && incoming.every(edge => exclusive.has(edge.source))) {
        exclusive.add(id)
        order.push(id)
        grew = true
      }
    }
  }
  return order
}

function retargetEdge(flow, edgeById, edge, targetId) {
  edgeById.delete(edge.id)
  edge.target = targetId
  edge.id = `${edge.source}_${edge.target}`
  const clash = edgeById.get(edge.id)
  if (clash && clash !== edge) {
    for (const rel of edge.data?.relations ?? []) {
      if (!clash.data.relations.some(item => item.name === rel.name)) clash.data.relations.push(clone(rel))
    }
    flow.edges = flow.edges.filter(item => item !== edge)
    return
  }
  edgeById.set(edge.id, edge)
}

function addClonedEdge(flow, edgeById, sourceId, targetId, data) {
  const id = `${sourceId}_${targetId}`
  const relations = clone(data?.relations ?? []) ?? []
  const kept = edgeById.get(id)
  if (kept) {
    for (const rel of relations) {
      if (!kept.data.relations.some(item => item.name === rel.name)) kept.data.relations.push(rel)
    }
    return
  }
  const created = {
    id, type: 'default', source: sourceId, target: targetId,
    data: { ...(data ?? {}), relations }, label: '', zIndex: data?.zIndex ?? 2000,
  }
  flow.edges.push(created)
  edgeById.set(id, created)
}

function specNodeId(item, keyToId, byId) {
  const ref = item.key ?? item.id
  const id = (ref && keyToId.get(ref)) || (item.id && byId.has(item.id) ? item.id : null)
  return id && byId.has(id) ? id : null
}

/** 本次新建、spec 没写 "perSource": false 的收口节点，默认按来源拆开。 */
function autoPerSource(flow, byId, spec, keyToId, baseIds) {
  const keep = new Set()
  for (const item of spec.nodes ?? []) {
    if (!isObject(item) || item.perSource !== false) continue
    const id = specNodeId(item, keyToId, byId)
    if (id) keep.add(id)
  }
  return mergeNodes(flow).map(({ node }) => node.id).filter(id => !baseIds.has(id) && !keep.has(id))
}

/**
 * perSource：除第一条入边外，每条入边各克隆一份这颗节点，并复制只有这条链能走到的下游。
 * 外面还有别的入边的下游不复制，克隆连到原来的节点。克隆的分组跟着这条入边的来源。
 */
function expandPerSource(flow, byId, edgeById, spec, keyToId, newId, rows, order, autoIds = []) {
  const keyOf = new Map()
  for (const [key, id] of rows) if (!keyOf.has(id)) keyOf.set(id, key)
  const jobs = []
  for (const item of spec.nodes ?? []) {
    if (!isObject(item) || item.perSource !== true) continue
    const id = specNodeId(item, keyToId, byId)
    if (!id) continue
    jobs.push({ id, key: item.key || item.id || id })
  }
  for (const id of autoIds) {
    if (!jobs.some(job => job.id === id)) jobs.push({ id, key: keyOf.get(id) ?? id })
  }
  for (const job of jobs) {
    const root = byId.get(job.id)
    if (!root || root.type === 'group' || DECORATION_TYPES.has(root.type)) continue
    const incoming = flow.edges.filter(edge => edge.target === root.id)
    if (incoming.length < 2) continue
    const downstream = exclusiveDownstream(root.id, flow.edges)
    const chain = [root.id, ...downstream]
    const chainSet = new Set(chain)
    const internal = flow.edges.filter(edge => chainSet.has(edge.source))
    incoming.slice(1).forEach((edge, index) => {
      const n = index + 2
      const source = byId.get(edge.source)
      const mapping = new Map()
      for (const oldId of chain) {
        const copy = cloneFlowNode(byId.get(oldId), newId())
        followSource(copy, source)
        mapping.set(oldId, copy.id)
        flow.nodes.push(copy)
        byId.set(copy.id, copy)
        const named = byId.get(oldId)
        const baseKey = oldId === root.id ? job.key : (keyOf.get(oldId) ?? named?.data?.summary ?? `${job.key}.n`)
        rows.push([`${baseKey}.${n}`, copy.id, copy.data?.name ?? copy.type, copy.data?.summary ?? ''])
        order.push(copy.id)
      }
      retargetEdge(flow, edgeById, edge, mapping.get(root.id))
      for (const old of internal) {
        const targetId = chainSet.has(old.target) ? mapping.get(old.target) : old.target
        addClonedEdge(flow, edgeById, mapping.get(old.source), targetId, old.data)
      }
    })
  }
}

function lintUnanswered(flow, byId, lookup, report) {
  for (const trigger of flow.nodes.filter(waitsForResponse)) {
    const missing = unansweredExits(trigger, flow, byId, lookup)
    if (!missing.length) continue
    const p = trigger.data.parameters ?? {}
    const api = `${[].concat(p.methods ?? []).join('/')} ${p.path ?? ''}`.trim()
    const list = missing.map(({ node, exit }) => `${node.data?.summary || node.data?.name || node.id} 的 ${exit}`).join('、')
    report.warn(`节点 ${trigger.id}（${trigger.data.summary || api}）`,
      `接口 ${api} 有 ${missing.length} 个出口走不到 Webhook 响应，调用方会挂到超时（${p.timeout ?? 5000}ms）再收到 504：${list}。`
      + '用 http 宏时 Failure 会自动接 500 应答（别写 "onError": false）；其他出口接到对应的应答节点')
  }
}

const WRITE_SQL = /^\s*(insert|update|delete|replace|merge)\b/i
const USER_INPUT_DOLLAR = /\$\{\s*msg\.(body|query|pathParams|headers)\b/

/** 整张画布的数据写入检查：多条独立写入、UPDATE / DELETE 不带 WHERE、${} 接用户输入。 */
function lintWrites(flow, report) {
  const writers = []
  for (const node of flow.nodes) {
    const data = node.data ?? {}
    if (!data.name || data.name === 'TransactionExecuteNode') continue
    const sqls = Object.entries(data.parameters ?? {})
      .filter(([key, value]) => key !== 'code' && typeof value === 'string'
        && value.split(';').some(statement => /^\s*(select|insert|update|delete|replace|with)\b/i.test(statement)))
      .map(([, value]) => value)
    const where = `节点 ${node.id}（${data.summary || data.name}）`
    for (const sql of sqls) {
      if (USER_INPUT_DOLLAR.test(sql)) report.warn(where, 'SQL 用 ${} 拼了请求里的值，有注入风险；值一律 #{}，${} 只放表名、列名这类可信标识')
      for (const statement of sql.split(';').filter(item => item.trim())) {
        if (/^\s*(update|delete)\b/i.test(statement) && !/\bwhere\b/i.test(statement)) {
          report.warn(where, `${statement.trim().split(/\s+/)[0].toUpperCase()} 没有 WHERE，会改到整张表`)
        }
      }
    }
    if (/^(Insert|Update|Delete|Upsert)/.test(data.name) || sqls.some(sql => WRITE_SQL.test(sql))) writers.push(node)
  }
  if (writers.length > 1) {
    report.warn('数据一致性', `${writers.map(node => node.data.summary || node.id).join('、')} 分别写库；要一起成功时放进同一个 TransactionExecuteNode，`
      + '否则中途失败前面的写入收不回来（见 data-consistency.md）。确实互相独立可以忽略')
  }
}

/** 去掉注释，字符串只留引号，避免文案和网址里的字样误报。 */
function bareScript(code) {
  return code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    part => (part.startsWith('/') ? ' ' : `${part[0]}${part[0]}`))
}

const FIXED_FOR = /\bfor\s*\(\s*(?:let|var)?\s*\w+\s*=\s*\d+\s*;\s*\w+\s*[<>]=?\s*\d+\s*;/
const REJECTS = /^\s*\{?\s*(?:throw\b|return\s*\{[^}]*\b(?:code|errors?|message|msg|valid|ok|success)\s*:)/

/** 脚本里直接取自请求的变量：msg.body.x、const body = msg.body、const { x } = msg.body。 */
function requestRefs(script) {
  const refs = ['msg\\.(?:body|query|pathParams|headers)\\b']
  for (const [, name] of script.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*msg\.(?:body|query|pathParams|headers)\b/g)) refs.push(`${name}\\b`)
  for (const [, names] of script.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*msg\.(?:body|query|pathParams|headers)\b/g)) {
    for (const part of names.split(',')) {
      const name = part.split('=')[0].split(':').pop().trim()
      if (/^\w+$/.test(name)) refs.push(`${name}\\b`)
    }
  }
  return refs.join('|')
}

/** JS 里做了现成节点能做的事：固定次数 / while 循环、手写入参必填校验。只提示。 */
function lintScript(where, code, report) {
  const script = bareScript(code)
  if (/\bwhile\s*\(/.test(script) || FIXED_FOR.test(script)) {
    report.warn(where, 'JS 里写了固定次数或 while 循环：每轮有业务动作用 IfNode 判断后连回去，只产生一串数字用 RangeNode（见 design.md「容易选错的场景」）；只要最终结果的纯计算、或用户点名用代码时可以保留')
  }
  const missing = new RegExp(`!\\s*(?:${requestRefs(script)})|(?:${requestRefs(script)})[\\w.?]*\\s*={2,3}\\s*(?:null|undefined|''|"")`)
  for (const match of script.matchAll(/\bif\s*\(([^;{}]*?)\)(?=\s*(?:\{|throw\b|return\b))/g)) {
    if (!missing.test(match[1]) || !REJECTS.test(script.slice(match.index + match[0].length))) continue
    report.warn(where, 'JS 里手写了入参必填校验：改用 ValidateNode（http 宏写 validate）；只有它表达不了的跨字段规则才留在 JS')
    return
  }
}

/** 表达式写法的常见错误，按 uiComponent 判断。 */
function lintExpressions(where, parameters, fields, report) {
  for (const [key, value] of Object.entries(parameters ?? {})) {
    if (typeof value !== 'string') continue
    const field = fields.get(key)
    const ui = field?.uiComponent
    if (value.includes('$json')) report.warn(where, `参数 ${key} 用了 $json，占位名要写 msg`)
    if (ui === 'SqlEditor') {
      if (value.includes('{{')) report.error(where, `参数 ${key} 是 SqlEditor，变量用 #{msg.x}（值）或 \${msg.x}（表名/列名），不要写 {{ }}`)
      continue
    }
    if (ui === 'BooleanExpressionInput') {
      if (value.startsWith('=') || value.includes('{{')) report.warn(where, `参数 ${key} 是布尔表达式，直接写 SpEL（如 msg.output.ok == true），不要 = 前缀和 {{ }}`)
      continue
    }
    // URL 查询串里的 ip={{msg.x}} 也会拼出 ={{，整段以 = 开头时是合法插值，不算误写
    if (!value.startsWith('=') && value.includes('={{')) {
      report.warn(where, `参数 ${key} 里 = 不在第一个字符，表达式不会生效；写成 "=前缀 {{msg.x}}"`)
    }
    if (ui === 'CodeEditor' && field?.typeOptions?.enableExpression === false && !/\/\/|\/\*/.test(value)) {
      report.warn(where, `参数 ${key} 的脚本没有注释，按 expressions.md「JS 节点代码」分段写中文注释`)
    }
    if (ui === 'CodeEditor' && field?.typeOptions?.enableExpression === false) lintScript(where, value, report)
  }
}

function buildExecData(spec, lookup, report, useDefaults) {
  const where = `节点 ${spec.key ?? spec.id}`
  const { bundleName, version } = splitBundle(spec.bundle)
  const found = lookup(bundleName, spec.version || version, spec.name)
  if (!found.entry) {
    report.error(where, `${bundleName}@${found.version} 里没有节点 ${spec.name}`)
    return null
  }
  const fields = fieldsByName(found.properties)
  const known = parameterNames(found.properties)
  const slots = new Map(credentialSlots(found.properties).map(slot => [slot.slot, slot]))

  const base = useDefaults ? clone(found.properties?.schema?.defaultValue ?? found.entry.parameters ?? {}) : {}
  const parameters = {}
  if (isObject(base)) for (const [key, value] of Object.entries(base)) if (known.has(key)) parameters[key] = value
  for (const [key, value] of Object.entries(spec.parameters ?? {})) {
    if (!known.has(key)) report.error(where, `参数 ${key} 不在 ${spec.name} 的表单里（可用: ${[...known].join(', ')}）`)
    parameters[key] = clone(value)
  }

  let credentials
  for (const [slot, value] of Object.entries(spec.credentials ?? {})) {
    const info = slots.get(slot)
    if (!info) {
      report.error(where, `${spec.name} 没有凭证槽 ${slot}（${slots.size ? `可用: ${[...slots.keys()].join(', ')}` : '这个节点不需要访问凭证'}）`)
      continue
    }
    if (!value?.type || !value?.name) {
      report.error(where, `凭证槽 ${slot} 要写 { "type", "name" }，取自用户在 project credentials 里点选的那条`)
      continue
    }
    if (info.type && value.type !== info.type) report.error(where, `凭证槽 ${slot} 的类型应为 ${info.type}，现在是 ${value.type}`)
    credentials = { ...credentials, [slot]: { type: value.type, name: value.name } }
    const bound = { type: value.type, name: value.name }
    if (info.path.includes('.')) {
      const [group, name] = info.path.split('.')
      parameters[group] = { ...(isObject(parameters[group]) ? parameters[group] : {}), [name]: bound }
    } else parameters[info.path] = bound
  }

  for (const [name, field] of fields) {
    if (field.uiComponent === 'CredentialSelect' || !isVisible(field, parameters)) continue
    const value = parameters[name]
    const empty = value === undefined || value === null || value === ''
    const when = field.displayOptions ? `（${describeCondition(field)} 时）` : ''
    if (field.required && empty) report.warn(where, `必填参数 ${name}（${field.label ?? name}）${when}还没填`)
    if (NESTED.has(field.uiComponent)) {
      for (const path of missingNested(field, value)) report.warn(where, `${path} 是必填（校验会报），按 catalog.mjs 摘要补上`)
    }
  }
  for (const [slot, info] of slots) {
    const visible = !info.when || isVisible({ displayOptions: info.when }, parameters)
    if (!credentials?.[slot] && visible) {
      report.warn(where, `凭证槽 ${slot}（${info.type ?? '?'}）没绑定；用户选了「使用时再选」时正常（ship 加 --credentials-later），否则按「凭证」三选一`)
    }
  }
  lintExpressions(where, parameters, fields, report)
  if ([...String(spec.summary ?? '')].length > 8) report.warn(where, `summary「${spec.summary}」超过 8 个字，卡片宽度固定，多出来的字会被截断`)
  if (!spec.summary) report.warn(where, '缺少 summary，写这个节点在本流程里的职责（≤8 字）')

  const data = {
    name: spec.name,
    bundleName,
    bundleVersion: found.version,
    icon: found.entry.icon,
    label: found.entry.label,
    summary: spec.summary ?? '',
    parameters,
  }
  if (found.entry.isTrigger) data.isTrigger = true
  if (credentials) data.credentials = credentials
  if (spec.disabled) data.disabled = true
  if (Array.isArray(spec.relations)) data.relations = clone(spec.relations)
  return data
}

/**
 * 背景、边框和名称同色。去掉梅子、胭脂、杏橙，避免看成失败。
 * 透明度、边框样式、宽度和名称边框不写，走系统默认。
 */
const GROUP_TONES = ['#2f8a9a', '#5c548e', '#8a64b0', '#c4923a']

function nextGroupTone(state) {
  const free = GROUP_TONES.find(color => !state.used.has(color))
  const color = free ?? GROUP_TONES[state.extra % GROUP_TONES.length]
  if (free) state.used.add(color)
  else state.extra += 1
  return color
}

function groupNode(spec, id, color) {
  const label = String(spec.group)
  return {
    id,
    type: 'group',
    position: { x: 0, y: 0 },
    zIndex: 0,
    data: {
      name: 'GroupNode',
      label: 'group',
      summary: label,
      isLayoutNode: true,
      parameters: {
        groupLabel: label,
        groupColor: color,
        groupBorderColor: color,
        groupTextColor: color,
      },
    },
  }
}

function commentHeight(markdown) {
  const lines = String(markdown).split('\n').filter(line => line.trim())
  const titles = lines.filter(line => /^\s*#/.test(line)).length
  const height = 28 + 17 * (lines.length - titles) + 20 * titles
  return Math.min(480, Math.max(50, height))
}

function commentNode(spec, id) {
  const width = Math.min(480, Math.max(180, Number(spec.width) || 320))
  return {
    id,
    type: 'comment',
    position: { x: 0, y: 0 },
    zIndex: 2,
    style: { width: `${width}px`, height: `${commentHeight(spec.comment)}px` },
    data: {
      name: 'CommentNode',
      label: 'comment',
      summary: '批注',
      hasInput: false,
      hasOutput: false,
      isLayoutNode: true,
      isShowConfigOnAdd: false,
      autoEdit: false,
      parameters: {
        commentMarkdown: String(spec.comment),
        commentBackground: 'ink',
        commentBackgroundOpacity: 0,
        commentBorderWidth: 1.5,
      },
    },
  }
}

// ---------------------------------------------------------------------------
// 边
// ---------------------------------------------------------------------------

function normalizeEdge(raw) {
  if (Array.isArray(raw)) {
    const [from, to, out] = raw
    return { from, to, out: out == null ? null : String(out).split(',').map(name => name.trim()).filter(Boolean), description: {} }
  }
  const out = raw?.out == null ? null : [].concat(raw.out).flatMap(name => String(name).split(',')).map(name => name.trim()).filter(Boolean)
  return { from: raw?.from, to: raw?.to, out, description: isObject(raw?.description) ? raw.description : {} }
}

function relationSchema(node, lookup) {
  const data = node?.data ?? {}
  const custom = Array.isArray(data.relations) ? data.relations : []
  if (!data.bundleName || !data.name) return { schema: null, custom }
  const found = lookup(data.bundleName, data.bundleVersion, data.name)
  return { schema: Array.isArray(found.relations?.schema) ? found.relations.schema : null, custom }
}

/** 把边上所有指向 oldId 的 source/target 改成 newId，边 id 重算为 {source}_{target}；撞车的边按出口名合并。 */
function rewireNodeId(flow, oldId, newId) {
  const result = []
  const byPair = new Map()
  for (const edge of flow.edges) {
    const source = edge.source === oldId ? newId : edge.source
    const target = edge.target === oldId ? newId : edge.target
    const id = `${source}_${target}`
    const relations = clone(edge.data?.relations ?? []) ?? []
    const kept = byPair.get(id)
    if (kept) {
      for (const rel of relations) {
        if (!kept.data.relations.some(item => item.name === rel.name)) kept.data.relations.push(rel)
      }
      continue
    }
    const next = { ...edge, id, source, target, data: { ...(edge.data ?? {}), relations } }
    byPair.set(id, next)
    result.push(next)
  }
  flow.edges = result
}

/**
 * remove 后再建同类型：能对上就沿用旧 id。
 * 顺序：spec 上的 id → summary 唯一对上 → 该类型被删的和新建的都只剩一颗。
 * 对不上的放进 ambiguous，调用方报 ERROR，不分配新 id。
 */
function pairRemovedIds(newSpecs, removedExec) {
  const claims = new Map()
  const used = new Set()
  const bundleOf = item => splitBundle(item.bundle).bundleName
  const same = (entry, item) => entry.name === item.name && entry.bundleName === bundleOf(item)

  for (const item of newSpecs) {
    if (!item.id) continue
    const hit = removedExec.find(entry => entry.id === item.id && same(entry, item) && !used.has(entry.id))
    if (!hit) continue
    claims.set(item, hit.id)
    used.add(hit.id)
  }

  for (const item of newSpecs) {
    if (claims.has(item) || item.summary == null || item.summary === '') continue
    const pool = removedExec.filter(entry => !used.has(entry.id) && same(entry, item) && entry.summary === item.summary)
    const rivals = newSpecs.filter(other => other !== item && !claims.has(other) && other.summary === item.summary
      && other.name === item.name && bundleOf(other) === bundleOf(item))
    if (pool.length === 1 && rivals.length === 0) {
      claims.set(item, pool[0].id)
      used.add(pool[0].id)
    }
  }

  const pending = new Map()
  for (const item of newSpecs) {
    if (claims.has(item)) continue
    const key = `${bundleOf(item)}\0${item.name}`
    if (!pending.has(key)) pending.set(key, [])
    pending.get(key).push(item)
  }
  for (const [key, items] of pending) {
    const splitAt = key.indexOf('\0')
    const bundleName = key.slice(0, splitAt)
    const name = key.slice(splitAt + 1)
    const pool = removedExec.filter(entry => !used.has(entry.id) && entry.name === name && entry.bundleName === bundleName)
    if (pool.length === 1 && items.length === 1) {
      claims.set(items[0], pool[0].id)
      used.add(pool[0].id)
    }
  }

  const ambiguous = new Map()
  for (const item of newSpecs) {
    if (claims.has(item)) continue
    const pool = removedExec.filter(entry => !used.has(entry.id) && same(entry, item))
    if (pool.length) ambiguous.set(item, pool)
  }
  return { claims, ambiguous }
}

function removedLabel(entry) {
  return entry.summary ? `${entry.id}「${entry.summary}」` : entry.id
}

/** 原地改参数 / summary / credentials（类型不变）。 */
function patchExistingNode(item, target, lookup, report, pendingParents, keyToId, rows) {
  const data = target.data ?? (target.data = {})
  if (item.summary !== undefined) data.summary = item.summary
  if (item.disabled !== undefined) {
    if (item.disabled === true) data.disabled = true
    else delete data.disabled
  }
  const mergedParams = { ...(data.parameters ?? {}), ...(item.parameters ?? {}) }
  const mergedCreds = { ...(data.credentials ?? {}), ...(item.credentials ?? {}) }
  if (data.bundleName && data.name) {
    const check = createReport()
    const rebuilt = buildExecData({
      key: item.key ?? item.id, bundle: `${data.bundleName}@${data.bundleVersion}`, name: data.name,
      summary: data.summary, parameters: mergedParams, credentials: mergedCreds,
    }, lookup, check, false)
    for (const entry of check.items) report.items.push(entry)
    if (rebuilt) {
      data.parameters = rebuilt.parameters
      if (rebuilt.credentials) data.credentials = rebuilt.credentials
      else delete data.credentials
    }
  } else data.parameters = mergedParams
  if (item.parent !== undefined) pendingParents.push({ node: target, parent: item.parent })
  if (item.key) {
    if (keyToId.has(item.key) && keyToId.get(item.key) !== target.id) {
      report.error(`节点 ${item.key}`, 'key 重复')
      return
    }
    keyToId.set(item.key, target.id)
  }
  keyToId.set(item.id, target.id)
  rows.push([item.key ?? item.id, target.id, `${data.name ?? target.type}（修改）`, data.summary ?? ''])
}

// ---------------------------------------------------------------------------
// 多段原点
// ---------------------------------------------------------------------------

/** 互不连线的几段各给一个粗略原点，排版脚本按它决定段的先后。 */
function assignSegmentOrigins(nodes, edges, order, direction, baseIds) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const topOf = id => {
    let node = byId.get(id)
    while (node?.parentNode && byId.has(node.parentNode)) node = byId.get(node.parentNode)
    return node?.id ?? id
  }
  const boxes = nodes.filter(node => !node.parentNode && !DECORATION_TYPES.has(node.type))
  const parent = new Map(boxes.map(node => [node.id, node.id]))
  const find = id => {
    while (parent.get(id) !== id) id = parent.get(id)
    return id
  }
  for (const edge of edges) {
    const a = topOf(edge.source)
    const b = topOf(edge.target)
    if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b))
  }
  const components = new Map()
  for (const box of boxes) {
    const root = find(box.id)
    if (!components.has(root)) components.set(root, [])
    components.get(root).push(box)
  }
  if (components.size < 2) return

  const rank = id => {
    const index = order.indexOf(id)
    return index < 0 ? Number.MAX_SAFE_INTEGER : index
  }
  const along = direction === 'LR' ? 'y' : 'x'
  const placed = [...components.values()]
  const existing = placed.flatMap(list => list.filter(box => baseIds.has(box.id)))
  let next = existing.length ? Math.max(...existing.map(box => box.position?.[along] ?? 0)) + SEGMENT_GAP : 0
  const fresh = placed.filter(list => !list.some(box => baseIds.has(box.id)))
    .sort((a, b) => Math.min(...a.map(box => rank(box.id))) - Math.min(...b.map(box => rank(box.id))))

  for (const list of placed) {
    const anchor = list.find(box => baseIds.has(box.id))
    if (!anchor) continue
    for (const box of list) if (!baseIds.has(box.id)) box.position = { ...anchor.position }
  }
  for (const list of fresh) {
    for (const box of list) box.position = direction === 'LR' ? { x: 0, y: next } : { x: next, y: 0 }
    next += SEGMENT_GAP
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const spec = readJsonFile(args.spec, 'spec')
  if (!Array.isArray(spec?.nodes)) fail('spec 顶层要有 nodes 数组')
  const base = args.base ? readCanvas(args.base) : null
  args.baseline = base ? crossings(base) : null
  const flow = base ?? { nodes: [], edges: [] }
  const baseIds = new Set(flow.nodes.map(node => node.id))
  const report = createReport()
  const macro = expandMacros(spec, report, base ? flow : null)
  spec.nodes = macro.nodes
  spec.edges = [...macro.edges.filter(edge => edge.length === 2), ...(spec.edges ?? []), ...macro.edges.filter(edge => edge.length === 3)]

  const removed = new Set()
  const removedExec = []
  for (const ref of spec.remove ?? []) {
    if (!base) {
      report.error('remove', 'remove 只在 --base 时用')
      break
    }
    if (baseIds.has(ref)) {
      removed.add(ref)
      continue
    }
    const before = flow.edges.length
    flow.edges = flow.edges.filter(edge => edge.id !== ref && `${edge.source}_${edge.target}` !== ref)
    if (flow.edges.length === before) report.error('remove', `${ref} 既不是已有节点 id，也不是已有边 id`)
  }
  if (removed.size) {
    for (const node of flow.nodes) {
      if (!removed.has(node.id) || !node.data?.name || !node.data?.bundleName) continue
      removedExec.push({
        id: node.id, name: node.data.name, bundleName: node.data.bundleName, summary: node.data.summary ?? '',
      })
    }
    const orphans = flow.nodes.filter(node => removed.has(node.parentNode)).map(node => node.id)
    if (orphans.length) report.error('remove', `删掉的分组框里还有节点 ${orphans.join(', ')}，先把它们一起删掉或改 parent`)
    flow.nodes = flow.nodes.filter(node => !removed.has(node.id))
    flow.edges = flow.edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target))
  }

  const execSpecs = spec.nodes.filter(item => item?.name)
  const existingSources = flow.nodes.filter(node => node.data?.bundleName && node.data?.name)
  const wanted = [
    ...execSpecs.map(item => {
      const { bundleName, version } = splitBundle(item.bundle)
      return { bundleName, version: item.version || version, name: item.name }
    }),
    ...existingSources.map(node => ({ bundleName: node.data.bundleName, version: node.data.bundleVersion, name: node.data.name })),
  ]
  for (const item of execSpecs) if (!item.bundle) report.error(`节点 ${item.key ?? '?'}`, '缺少 bundle（如 "buildify/core"）')
  if (report.items.some(item => item.level === 'ERROR')) return finish(report, null, args)
  const lookup = await prepareCatalog(wanted.filter(item => item.bundleName), spec, args, macro.types)

  const taken = new Set(flow.nodes.map(node => node.id))
  const newId = newIdFactory(taken)
  const presentIds = new Set(flow.nodes.map(node => node.id))
  const newExec = spec.nodes.filter(item => isObject(item) && item.name && item.group === undefined && item.comment === undefined
    && !(item.id && presentIds.has(item.id)))
  const { claims, ambiguous } = pairRemovedIds(newExec, removedExec)
  const keyToId = new Map()
  const order = []
  const rows = []
  const pendingParents = []
  const switched = []
  const usedGroupTones = {
    used: new Set(
      flow.nodes
        .filter(node => node.type === 'group')
        .flatMap(node => {
          const params = node.data?.parameters ?? {}
          return [params.groupColor, params.groupBorderColor]
            .map(value => String(value ?? '').toLowerCase())
            .filter(color => GROUP_TONES.includes(color))
        }),
    ),
    extra: 0,
  }

  for (const item of spec.nodes) {
    if (!isObject(item)) {
      report.error('nodes', `有一项不是对象: ${JSON.stringify(item)}`)
      continue
    }
    const existing = item.id ? flow.nodes.find(node => node.id === item.id) : null
    if (item.id && existing && item.group === undefined && item.comment === undefined) {
      if (!item.name) {
        patchExistingNode(item, existing, lookup, report, pendingParents, keyToId, rows)
        continue
      }
      if (!item.bundle) {
        report.error(`节点 ${item.key ?? item.id}`, '缺少 bundle（如 "buildify/core"）')
        continue
      }
      const { bundleName } = splitBundle(item.bundle)
      const sameType = existing.data?.name === item.name && existing.data?.bundleName === bundleName
      if (sameType) {
        patchExistingNode(item, existing, lookup, report, pendingParents, keyToId, rows)
        continue
      }
      if (item.key && keyToId.has(item.key)) {
        report.error(`节点 ${item.key}`, 'key 重复')
        continue
      }
      const data = buildExecData(item, lookup, report, args.defaults)
      if (!data) continue
      const id = newId()
      const node = { id, type: 'default', position: { ...(existing.position ?? { x: 0, y: 0 }) }, data }
      if (existing.sourcePosition) node.sourcePosition = existing.sourcePosition
      if (existing.targetPosition) node.targetPosition = existing.targetPosition
      if (existing.parentNode) {
        node.parentNode = existing.parentNode
        if (existing.extent) node.extent = existing.extent
      }
      flow.nodes = flow.nodes.filter(entry => entry.id !== existing.id)
      flow.nodes.push(node)
      rewireNodeId(flow, existing.id, id)
      if (isObject(flow.errors)) delete flow.errors[existing.id]
      baseIds.add(id)
      if (item.key) keyToId.set(item.key, id)
      keyToId.set(existing.id, id)
      order.push(id)
      if (item.parent !== undefined) pendingParents.push({ node, parent: item.parent })
      switched.push(node)
      rows.push([item.key ?? existing.id, id, `${data.name}（切换）`, data.summary ?? ''])
      continue
    }
    if (item.id && !item.name && !item.group && item.comment === undefined && !existing) {
      report.error(`节点 ${item.id}`, '没写 name，又不是 --base 画布里已有的节点 id')
      continue
    }
    if (!item.key) {
      report.error('nodes', `新节点要写 key（spec 内引用用）: ${JSON.stringify(item).slice(0, 80)}`)
      continue
    }
    if (keyToId.has(item.key)) {
      report.error(`节点 ${item.key}`, 'key 重复')
      continue
    }
    let id = null
    if (item.name && item.group === undefined && item.comment === undefined) {
      const pool = ambiguous.get(item)
      if (pool) {
        const { bundleName } = splitBundle(item.bundle)
        report.error(`节点 ${item.key}`,
          `类型没变（${bundleName} ${item.name}），remove 了 ${pool.map(removedLabel).join('、')}，对不上要沿用哪一个。把旧 id 写到这个节点上`)
        continue
      }
      const reused = claims.get(item)
      if (reused) {
        taken.add(reused)
        id = reused
      }
    }
    if (id == null) {
      const blocked = item.id && removedExec.some(entry => entry.id === item.id)
      id = item.id && !taken.has(item.id) && !blocked ? (taken.add(item.id), item.id) : newId()
    }
    let node
    if (item.group !== undefined) node = groupNode(item, id, nextGroupTone(usedGroupTones))
    else if (item.comment !== undefined) node = commentNode(item, id)
    else if (item.name) {
      const data = buildExecData(item, lookup, report, args.defaults)
      if (!data) continue
      node = { id, type: 'default', position: { x: 0, y: 0 }, data }
    } else {
      report.error(`节点 ${item.key}`, '要写 name（执行节点）、group（分组框）或 comment（批注）之一')
      continue
    }
    flow.nodes.push(node)
    keyToId.set(item.key, id)
    order.push(id)
    if (item.parent !== undefined) pendingParents.push({ node, parent: item.parent })
    rows.push([item.key, id, node.data.name, node.data.summary ?? ''])
  }

  const byId = new Map(flow.nodes.map(node => [node.id, node]))
  const resolve = ref => keyToId.get(ref) ?? (byId.has(ref) ? ref : null)
  for (const { node, parent } of pendingParents) {
    if (parent === null || parent === '') {
      delete node.parentNode
      delete node.extent
      continue
    }
    const parentId = resolve(parent)
    if (!parentId || byId.get(parentId)?.type !== 'group') {
      report.error(`节点 ${node.id}`, `parent ${parent} 不是分组框的 key / id`)
      continue
    }
    node.parentNode = parentId
    if (!DECORATION_TYPES.has(node.type)) node.extent = 'parent'
  }

  const edgeById = new Map(flow.edges.map(edge => [edge.id, edge]))
  for (const raw of spec.edges ?? []) {
    const edge = normalizeEdge(raw)
    const alias = macro.aliases.get(edge.from)
    if (alias && edge.to !== alias && (!edge.out || edge.out.every(name => name === 'Success'))) edge.from = alias
    const where = `边 ${edge.from} → ${edge.to}`
    const source = resolve(edge.from)
    const target = resolve(edge.to)
    if (!source || !target) {
      report.error(where, `${!source ? edge.from : edge.to} 不是 spec 里的 key，也不是已有节点 id`)
      continue
    }
    const sourceNode = byId.get(source)
    const targetNode = byId.get(target)
    if ([sourceNode, targetNode].some(node => node.type === 'group' || DECORATION_TYPES.has(node.type))) {
      report.error(where, '边只连执行节点，不连分组框或批注')
      continue
    }
    const { schema, custom } = relationSchema(sourceNode, lookup)
    const pool = [...(schema ?? []), ...custom]
    if (!pool.length) {
      report.error(where, `源节点 ${sourceNode.data?.name ?? source} 没有出口目录，先 catalog.mjs fetch 这个节点`)
      continue
    }
    let names = edge.out ?? [pool.some(item => item.name === 'Success') ? 'Success' : pool[0].name]
    if (macro.invalidEdges.has(raw) && !pool.some(item => item.name === 'Invalid') && pool.some(item => item.name === 'Failure')) {
      names = ['Failure']
      const taken = (spec.edges ?? []).filter(item => item !== raw).map(normalizeEdge)
        .find(item => resolve(item.from) === source && item.out?.includes('Failure'))
      if (taken) {
        report.error(where, `ValidateNode 只有 Success / Failure，校验不通过也走 Failure，已经接了 400 应答；去掉 spec 里 ${taken.from} → ${taken.to} 的 Failure，要改正文写 http.invalidBody`)
        continue
      }
      const macroErrorIds = new Set(macro.errorTargets.map(item => keyToId.get(item.target)))
      for (const id of claimValidateFailure(flow, edgeById, source, target, macroErrorIds, byId)) {
        flow.nodes = flow.nodes.filter(node => node.id !== id)
        byId.delete(id)
        report.warn(where, `校验不通过现在走 Failure，已改接 400 应答；原来接在 Failure 上的 500 应答 ${id} 没有别的来源，已移除`)
      }
    }
    const id = `${source}_${target}`
    const kept = edgeById.get(id)
    const relations = kept ? kept.data.relations : []
    for (const name of names) {
      const known = pool.find(item => item.name === name)
      if (!known) {
        report.error(where, `出口 ${name} 不在 ${sourceNode.data?.name} 的出口目录里（可用: ${pool.map(item => item.name).join(' / ')}）`)
        continue
      }
      if (relations.some(item => item.name === name)) continue
      const relation = clone(known)
      if (edge.description[name]) relation.description = String(edge.description[name])
      relations.push(relation)
    }
    if (!relations.length) continue
    if (kept) continue
    const created = { id, type: 'default', source, target, data: { relations }, label: '', zIndex: 2000 }
    flow.edges.push(created)
    edgeById.set(id, created)
  }

  for (const node of switched) {
    const { schema, custom } = relationSchema(node, lookup)
    const pool = [...(schema ?? []), ...custom]
    const allowed = new Set(pool.map(item => item.name))
    for (const edge of flow.edges.filter(entry => entry.source === node.id)) {
      const relations = Array.isArray(edge.data?.relations) ? edge.data.relations : []
      edge.data.relations = relations.filter(rel => allowed.has(rel.name))
      if (!edge.data.relations.length) {
        report.error(`边 ${edge.source} → ${edge.target}`,
          `切换成 ${node.data.name} 后没有可用出口（可用: ${pool.map(item => item.name).join(' / ') || '无'}）；在 spec.edges 里用旧 id 写上新出口`)
      }
    }
  }

  for (const edge of flow.edges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (source?.data?.name !== 'JsFunctionNode' || !target?.data?.parameters) continue
    if (JSON.stringify(target.data.parameters).includes('msg.output')) {
      report.warn(`节点 ${target.id}（${target.data.summary ?? target.data.name}）`,
        `上游是 JsFunctionNode，它的返回值就是整个 msg，没有 output 这一层；取它返回的字段写 msg.xxx，不是 msg.output.xxx`)
    }
  }

  if (!report.items.some(item => item.level === 'ERROR')) {
    const unused = new Set(wireErrorTargets(macro, keyToId, flow, byId, edgeById, lookup, newId, rows, order))
    if (unused.size) {
      flow.nodes = flow.nodes.filter(node => !unused.has(node.id))
      for (const id of unused) byId.delete(id)
      for (let i = rows.length - 1; i >= 0; i--) if (unused.has(rows[i][1])) rows.splice(i, 1)
      for (let i = order.length - 1; i >= 0; i--) if (unused.has(order[i])) order.splice(i, 1)
    }
    const autoIds = autoPerSource(flow, byId, spec, keyToId, baseIds)
    expandPerSource(flow, byId, edgeById, spec, keyToId, newId, rows, order, autoIds)
    lintUnanswered(flow, byId, lookup, report)
    for (const { where, message } of mergeWarnings(flow)) report.warn(where, message)
  }
  lintWrites(flow, report)

  for (const node of flow.nodes) {
    if (node.type !== 'group' || baseIds.has(node.id)) continue
    if (!flow.nodes.some(child => child.parentNode === node.id)) report.warn(`分组 ${node.id}`, '框里没有节点，组内节点要写 parent')
  }

  flow.direction = ['TB', 'LR'].includes(spec.direction) ? spec.direction : (['TB', 'LR'].includes(flow.direction) ? flow.direction : 'TB')
  if (!isObject(flow.errors)) flow.errors = {}
  if (!flow.viewport) flow.viewport = { x: 0, y: 0, zoom: 1 }
  if (!report.items.some(item => item.level === 'ERROR')) {
    assignSegmentOrigins(flow.nodes, flow.edges, order, flow.direction, baseIds)
  }
  return finish(report, { flow, rows }, args)
}

function finish(report, result, args) {
  for (const item of report.items) process.stdout.write(`${item.level} ${item.where}: ${item.message}\n`)
  const errors = report.items.filter(item => item.level === 'ERROR').length
  if (errors || !result) {
    process.stdout.write(`build: ${errors} 个 ERROR，没有写文件。改 spec 后重跑。\n`)
    process.exit(1)
  }
  const { flow, rows } = result
  writeFileSync(args.out, `${JSON.stringify(flow, null, 2)}\n`)
  const width = Math.max(3, ...rows.map(row => String(row[0]).length))
  process.stdout.write(`${rows.map(([key, id, name, summary]) => `${String(key).padEnd(width)}  ${id}  ${name}  ${summary}`).join('\n')}\n`)
  process.stdout.write(`build: ${flow.nodes.length} 个节点，${flow.edges.length} 条边，`
    + `${report.items.length} 个 WARNING，已写入 ${args.out}\n`)
  if (args.layout) {
    try {
      execFileSync(process.execPath, [join(HERE, 'layout.mjs'), args.out], { stdio: 'inherit' })
    } catch (error) {
      process.exit(error.status ?? 3)
    }
    const laid = readJsonFile(args.out, '画布')
    for (const { where, message } of crossingWarnings(laid, { maxCrossings: args.maxCrossings, baseline: args.baseline })) {
      process.stdout.write(`WARNING ${where}: ${message}\n`)
    }
  }
}

main().catch(error => fail(error instanceof CatalogError ? error.message : error.stack))
