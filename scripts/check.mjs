#!/usr/bin/env node
/**
 * 保存草稿前检查 flow.json 的边、出口关系、节点图标和可读性。
 *
 *   node scripts/check.mjs flow.json [--catalog-dir DIR] [--fetch [--profile NAME]] [--catalog FILE ...] [--fix] [-o out.json]
 *                          [--baseline draft.json] [--max-crossings N]
 *
 * 可读性（只报 WARNING，--fix 不改）：
 *   路径检查  提示缺少触发器、任何入口都走不到的节点、等待应答却无法走到应答的路径
 *   收口节点  入边多于 1 条的 WebhookResponseNode，或入边全是 Failure 的节点，列出来源
 *   连线交叉  按坐标估算正向边的交叉数，超过 --max-crossings（默认 0）或比 --baseline 底稿多时报，点名交叉最多的边
 *
 * 目录来源（可同时用）：
 *   --catalog-dir DIR catalog.mjs / build.mjs 的缓存目录，不写时和它们的默认一致（见 catalog.mjs 文件头，按 --profile 分子目录）。
 *                     每个包只取和画布 bundleVersion 一致的那份；画布上同一个包用了两个版本时不取，交给 --fetch
 *   --fetch           缓存里缺的目录和出口按 catalog.mjs fetch 的规则拉进同一个缓存目录（bundle nodes + 一次 bundle schema），下次直接复用
 *   --catalog FILE    读已保存的上述两条命令的 --json 输出
 * 没有目录时只做结构、格式和一致性检查，图标是否用对、出口名是否存在要靠目录才能判断。
 *
 * 退出码：0 没有 ERROR（可能有 WARNING）；1 还有 ERROR；3 文件、参数或拉目录失败。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { CatalogError, catalogDir, catalogFile, fetchBundle, loadNodes } from './lib/catalog-store.mjs'
import { printHelp } from './lib/help.mjs'
import { crossingWarnings, crossings, mergeWarnings } from './lib/readability.mjs'
import { pathWarnings } from './lib/paths.mjs'

const DECORATION_TYPES = new Set(['text', 'comment', 'notes'])
const ICON_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(svg|png|jpe?g|gif|webp)$/i

function fail(message, code = 3) {
  process.stderr.write(`check: ${message}\n`)
  process.exit(code)
}

const USAGE = 'usage: node scripts/check.mjs flow.json [--catalog-dir DIR] [--fetch [--profile NAME]] [--catalog FILE ...] [--fix] [-o out.json] [--baseline draft.json] [--max-crossings N]\n'

function parseArgs(argv) {
  const args = { file: null, out: null, fix: false, fetch: false, profile: null, catalogs: [], catalogDir: null, baseline: null, maxCrossings: 0 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--fix') args.fix = true
    else if (arg === '--baseline') args.baseline = argv[++i] ?? ''
    else if (arg === '--max-crossings') args.maxCrossings = Number(argv[++i])
    else if (arg === '--fetch') args.fetch = true
    else if (arg === '--catalog-dir') args.catalogDir = argv[++i] ?? ''
    else if (arg === '--profile') args.profile = argv[++i]
    else if (arg === '--catalog') args.catalogs.push(argv[++i])
    else if (arg === '-o' || arg === '--out') args.out = argv[++i]
    else if (arg === '-h' || arg === '--help') printHelp(import.meta.url)
    else if (!args.file) args.file = arg
    else fail(`多余的参数: ${arg}`)
  }
  if (!args.file) fail(`缺少 flow.json 路径。${USAGE}`)
  if (args.catalogs.some(file => !file)) fail('--catalog 后面要跟文件路径')
  if (args.catalogDir === '') fail('--catalog-dir 后面要跟目录')
  if (args.profile === undefined) fail('--profile 后面要跟配置档名称')
  if (args.out && !args.fix) fail('-o 只和 --fix 一起用')
  if (args.baseline === '') fail('--baseline 后面要跟底稿画布路径')
  if (!Number.isInteger(args.maxCrossings) || args.maxCrossings < 0) fail('--max-crossings 要写非负整数')
  args.catalogDir = catalogDir(args.catalogDir, args.profile)
  return args
}

function readJson(file, what) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    fail(`读不到${what} ${file}: ${error.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${what} ${file} 不是合法 JSON: ${error.message}`)
  }
}

/** 底稿可以是画布，也可以是 get-draft 的整份响应（workflowJson 为对象或字符串）。 */
function readCanvas(file) {
  let canvas = readJson(file, '底稿')
  if (canvas?.ok !== undefined && 'data' in canvas) canvas = canvas.data
  if (canvas?.workflowJson !== undefined) canvas = canvas.workflowJson
  if (typeof canvas === 'string') {
    try {
      canvas = JSON.parse(canvas)
    } catch (error) {
      fail(`底稿 ${file} 的 workflowJson 不是合法 JSON: ${error.message}`)
    }
  }
  if (!Array.isArray(canvas?.nodes)) fail(`底稿 ${file} 里没有画布 nodes 数组`)
  return canvas
}

// ---------------------------------------------------------------------------
// 目录
// ---------------------------------------------------------------------------

const nodeKey = (bundleName, name) => `${bundleName}\0${name}`

function createCatalog() {
  return { nodes: new Map(), relations: new Map(), bundles: new Set() }
}

/** 收下 `bundle nodes` 或 `bundle node-relations` 的 --json 输出（带不带外层信封都行）。 */
function addToCatalog(catalog, payload, source) {
  const data = payload && typeof payload === 'object' && 'data' in payload && 'ok' in payload ? payload.data : payload
  if (payload?.ok === false) fail(`${source} 是失败的返回: ${payload.msg ?? ''}`)
  if (Array.isArray(data?.nodes) && data.bundleName) {
    catalog.bundles.add(data.bundleName)
    for (const node of data.nodes) {
      if (!node?.name) continue
      catalog.nodes.set(nodeKey(data.bundleName, node.name), {
        icon: node.icon ?? null,
        label: node.label ?? null,
        isTrigger: node.isTrigger === true,
      })
    }
    return
  }
  if (Array.isArray(data?.schema) && data.bundleName && data.name) {
    catalog.relations.set(nodeKey(data.bundleName, data.name), data.schema)
    if (data.icon && !catalog.nodes.has(nodeKey(data.bundleName, data.name))) {
      catalog.nodes.set(nodeKey(data.bundleName, data.name), {
        icon: data.icon,
        label: data.label ?? null,
        isTrigger: null,
      })
    }
    return
  }
  fail(`${source} 不是 bundle nodes / bundle node-relations 的输出`)
}

/** 从缓存目录取版本和画布一致的目录文件，返回文件列表。 */
function catalogFilesFromDir(dir, execNodes, edges) {
  const versions = new Map()
  for (const node of execNodes) {
    const { bundleName, bundleVersion } = node.data ?? {}
    if (!bundleName) continue
    if (!versions.has(bundleName)) versions.set(bundleName, new Set())
    versions.get(bundleName).add(bundleVersion == null ? '' : String(bundleVersion))
  }
  const files = []
  const usable = new Map()
  for (const [bundleName, set] of versions) {
    const [version] = set
    if (set.size !== 1 || !version) continue
    const file = catalogFile(dir, bundleName, version)
    if (!existsSync(file)) continue
    files.push(file)
    usable.set(bundleName, version)
  }
  const byId = new Map(execNodes.map(node => [node.id, node]))
  const seen = new Set()
  for (const edge of edges) {
    const data = byId.get(edge?.source)?.data
    const version = usable.get(data?.bundleName)
    if (!version || !data?.name || seen.has(data.name + data.bundleName)) continue
    seen.add(data.name + data.bundleName)
    const file = catalogFile(dir, data.bundleName, version, data.name, 'relations')
    if (existsSync(file)) files.push(file)
  }
  return files
}

/** 缓存里缺的目录和出口用 catalog-store 的 fetchBundle 拉进同一个缓存目录（下次 check / build 直接复用），再收进 catalog。 */
async function fetchCatalog(catalog, execNodes, edges, dir, profile) {
  const versions = new Map()
  for (const node of execNodes) {
    const { bundleName, bundleVersion } = node.data ?? {}
    if (bundleName && !versions.has(bundleName)) versions.set(bundleName, bundleVersion == null ? null : String(bundleVersion))
  }
  const byId = new Map(execNodes.map(node => [node.id, node]))
  const sources = new Map()
  for (const edge of edges) {
    const data = byId.get(edge?.source)?.data
    if (!data?.bundleName || !data?.name || catalog.relations.has(nodeKey(data.bundleName, data.name))) continue
    if (!sources.has(data.bundleName)) sources.set(data.bundleName, new Set())
    sources.get(data.bundleName).add(data.name)
  }
  for (const [bundleName, version] of versions) {
    const wanted = [...(sources.get(bundleName) ?? [])]
    if (catalog.bundles.has(bundleName) && !wanted.length) continue
    try {
      const resolved = await fetchBundle({ dir, bundleName, version, profile })
      const known = loadNodes(dir, bundleName, resolved) ?? new Map()
      const names = wanted.filter(name => known.has(name))
      if (names.length) await fetchBundle({ dir, bundleName, version: resolved, nodes: names, profile })
      if (!catalog.bundles.has(bundleName)) {
        addToCatalog(catalog, readJson(catalogFile(dir, bundleName, resolved), '目录'), `bundle nodes -b ${bundleName}`)
      }
      for (const name of names) {
        addToCatalog(catalog, readJson(catalogFile(dir, bundleName, resolved, name, 'relations'), '出口'), `出口 ${bundleName} ${name}`)
      }
    } catch (error) {
      fail(error instanceof CatalogError ? error.message : error.stack)
    }
  }
}

// ---------------------------------------------------------------------------
// 检查
// ---------------------------------------------------------------------------

function isExecNode(node) {
  return node && !DECORATION_TYPES.has(node.type) && node.type !== 'group' && node.data?.isLayoutNode !== true
}

const filled = value => typeof value === 'string' && value.trim() !== ''

function createReport() {
  const items = []
  return {
    items,
    error: (where, message, fixed = false) => items.push({ level: 'ERROR', where, message, fixed }),
    warn: (where, message, fixed = false) => items.push({ level: 'WARNING', where, message, fixed }),
  }
}

/** 同一对 source + target 合成一条边，出口按 name 去重，缺的字段从后来的同名出口补上。 */
function mergeEdges(edges, report, fix) {
  const byPair = new Map()
  const result = []
  for (const edge of edges) {
    const pair = `${edge?.source}\0${edge?.target}`
    const kept = byPair.get(pair)
    if (!kept) {
      byPair.set(pair, edge)
      result.push(edge)
      continue
    }
    report.error(`边 ${edge.id ?? '?'}`, `与 ${kept.id ?? '?'} 是同一对 ${edge.source} → ${edge.target}，多个出口要放进一条边的 data.relations 数组`, fix)
    if (!fix) {
      result.push(edge)
      continue
    }
    const relations = Array.isArray(kept.data?.relations) ? kept.data.relations : []
    for (const relation of Array.isArray(edge.data?.relations) ? edge.data.relations : []) {
      relations.push(relation)
    }
    kept.data = { ...kept.data, relations }
  }
  return result
}

function checkRelations(edge, sourceNode, catalog, report, fix) {
  const where = `边 ${edge.id}`
  const relations = edge.data?.relations
  if (!Array.isArray(relations) || !relations.length) {
    report.error(where, 'data.relations 必须是至少一项的数组，写上接到这个下游的所有出口')
    return
  }

  const merged = []
  const byName = new Map()
  for (const relation of relations) {
    if (!filled(relation?.name)) {
      report.error(where, '有出口缺少 name')
      merged.push(relation)
      continue
    }
    const same = byName.get(relation.name)
    if (!same) {
      byName.set(relation.name, relation)
      merged.push(relation)
      continue
    }
    report.error(where, `出口 ${relation.name} 重复出现，同一条边里每个出口只写一次`, fix)
    if (!fix) merged.push(relation)
    else for (const [key, value] of Object.entries(relation)) if (same[key] == null || same[key] === '') same[key] = value
  }
  if (fix) edge.data.relations = merged

  const data = sourceNode?.data ?? {}
  const schema = catalog.relations.get(nodeKey(data.bundleName, data.name))
  const custom = Array.isArray(data.relations) ? data.relations : []
  for (const relation of edge.data.relations) {
    if (!filled(relation?.name)) continue
    const known = schema?.find(item => item?.name === relation.name)
      ?? custom.find(item => item?.name === relation.name)
    if (schema && !known) {
      const names = schema.map(item => item.name).join(' / ')
      report.error(where, `出口 ${relation.name} 不在 ${data.name} 的关系目录里（可用: ${names}）`)
    }
    if (!filled(relation.label)) {
      const canFill = fix && filled(known?.label)
      if (canFill) relation.label = known.label
      const hint = known?.label ? `，目录里是「${known.label}」` : '，从 bundle node-relations 原样拷贝'
      report.error(where, `出口 ${relation.name} 缺少 label${hint}`, canFill)
    }
    if (known && filled(known.label) && filled(relation.label) && relation.label !== known.label) {
      report.warn(where, `出口 ${relation.name} 的 label「${relation.label}」与目录「${known.label}」不同，画布出口文字会和其他流程不一致`)
    }
    for (const field of ['icon', '_id']) {
      if (known?.[field] && !relation[field]) {
        if (fix) relation[field] = known[field]
        report.error(where, `自定义出口 ${relation.name} 缺少 ${field}，要和源节点 data.relations 那份一致`, fix)
      }
    }
  }
}

function checkEdges(flow, byId, catalog, report, fix) {
  const edges = Array.isArray(flow.edges) ? flow.edges : []
  const result = mergeEdges(edges, report, fix)
  if (fix) flow.edges = result

  for (const edge of result) {
    const expected = `${edge?.source}_${edge?.target}`
    const label = `边 ${edge?.id ?? '?'}`
    if (!edge?.source || !edge?.target) {
      report.error(label, '缺少 source 或 target')
      continue
    }
    if (!byId.has(edge.source) || !byId.has(edge.target)) {
      report.error(label, `source / target 指向不存在的节点（${edge.source} → ${edge.target}）`)
    }
    if (edge.id !== expected) {
      report.error(label, `id 应为 ${expected}，一对节点之间只有一条边，不按出口拆 id`, fix)
      if (fix) edge.id = expected
    }
    if (edge.data == null || typeof edge.data !== 'object') edge.data = {}
    checkRelations(edge, byId.get(edge.source), catalog, report, fix)
    if (edge.label != null && edge.label !== '') {
      report.warn(`边 ${edge.id}`, `边自身 label 要留空，出口文字写在 relations[].label`, fix)
      if (fix) edge.label = ''
    }
  }
}

function checkNodes(execNodes, catalog, report, fix) {
  const iconsByType = new Map()
  for (const node of execNodes) {
    const data = node.data ?? {}
    const where = `节点 ${node.id}`
    const type = `${data.bundleName ?? '?'} ${data.name ?? '?'}`
    const entry = catalog.nodes.get(nodeKey(data.bundleName, data.name))

    if (catalog.bundles.has(data.bundleName) && !entry) {
      report.error(where, `${type} 不在 bundle nodes 目录里，节点名要以目录为准`)
    }

    if (!filled(data.icon)) {
      const canFill = fix && filled(entry?.icon)
      if (canFill) data.icon = entry.icon
      report.error(where, `缺少 data.icon${entry?.icon ? `，目录里是 ${entry.icon}` : '，从 bundle nodes 原样拷贝'}`, canFill)
    } else if (!ICON_FILE.test(data.icon)) {
      const canFill = fix && filled(entry?.icon)
      report.error(where, `data.icon「${data.icon}」不是目录里的图标文件名（如 js.svg），不要写 URL、路径或 emoji`, canFill)
      if (canFill) data.icon = entry.icon
    } else if (entry?.icon && data.icon !== entry.icon) {
      report.error(where, `${type} 的图标应为 ${entry.icon}，现在是 ${data.icon}`, fix)
      if (fix) data.icon = entry.icon
    }

    if (entry?.label && data.label !== entry.label) {
      report.warn(where, `data.label 应为目录里的「${entry.label}」，本流程职责写在 summary`, fix)
      if (fix) data.label = entry.label
    }
    if (entry?.isTrigger != null && (data.isTrigger === true) !== entry.isTrigger) {
      report.error(where, `data.isTrigger 应为 ${entry.isTrigger}`, fix)
      if (fix) data.isTrigger = entry.isTrigger
    }

    if (filled(data.icon)) {
      const key = nodeKey(data.bundleName, data.name)
      if (!iconsByType.has(key)) iconsByType.set(key, new Map())
      const icons = iconsByType.get(key)
      if (!icons.has(data.icon)) icons.set(data.icon, [])
      icons.get(data.icon).push(node.id)
    }
  }

  for (const [key, icons] of iconsByType) {
    if (icons.size < 2) continue
    const [bundleName, name] = key.split('\0')
    if (catalog.nodes.has(key)) continue
    const detail = [...icons].map(([icon, ids]) => `${icon}（${ids.join(', ')}）`).join('；')
    report.error(`${bundleName} ${name}`, `同一种节点用了不同图标: ${detail}。复制节点时图标要一起照抄`)
  }
}

// ---------------------------------------------------------------------------
// 命令行
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const flow = readJson(args.file, '画布')
  if (!flow || !Array.isArray(flow.nodes)) fail('顶层缺少 nodes 数组（要传画布 JSON，而不是整个草稿响应）')

  const byId = new Map(flow.nodes.filter(node => node?.id).map(node => [node.id, node]))
  const execNodes = flow.nodes.filter(isExecNode)
  const catalog = createCatalog()
  const edgeList = Array.isArray(flow.edges) ? flow.edges : []
  const dirFiles = existsSync(args.catalogDir) ? catalogFilesFromDir(args.catalogDir, execNodes, edgeList) : []
  for (const file of [...dirFiles, ...args.catalogs]) addToCatalog(catalog, readJson(file, '目录'), file)
  if (args.fetch) await fetchCatalog(catalog, execNodes, edgeList, args.catalogDir, args.profile)

  const report = createReport()
  checkEdges(flow, byId, catalog, report, args.fix)
  checkNodes(execNodes, catalog, report, args.fix)
  const baseline = args.baseline ? crossings(readCanvas(args.baseline)) : null
  for (const { where, message } of [
    ...pathWarnings(flow),
    ...mergeWarnings(flow),
    ...crossingWarnings(flow, { maxCrossings: args.maxCrossings, baseline }),
  ]) report.warn(where, message)

  const open = report.items.filter(item => !item.fixed)
  const fixed = report.items.filter(item => item.fixed)
  for (const item of open) process.stdout.write(`${item.level} ${item.where}: ${item.message}\n`)
  for (const item of fixed) process.stdout.write(`FIXED ${item.where}: ${item.message}\n`)

  const errors = open.filter(item => item.level === 'ERROR').length
  const warnings = open.length - errors
  const scope = catalog.nodes.size ? '已对照目录' : '没有目录，图标和出口名只查了格式与一致性（加 --fetch 对照目录）'
  process.stdout.write(`check: ${execNodes.length} 个节点，${(flow.edges ?? []).length} 条边；${errors} 个 ERROR，${warnings} 个 WARNING`
    + `${fixed.length ? `，已修 ${fixed.length} 处` : ''}。${scope}\n`)

  if (args.fix && fixed.length) {
    writeFileSync(args.out || args.file, `${JSON.stringify(flow, null, 2)}\n`)
    process.stdout.write(`已写入 ${args.out || args.file}\n`)
  }
  process.exit(errors ? 1 : 0)
}

main().catch(error => fail(error.stack))
