#!/usr/bin/env node
/**
 * 按控制台「自动排列」重排 flow.json 的坐标。
 *
 *   node scripts/layout.mjs flow.json [--direction TB|LR] [--group <分组 id>] [-o out.json] [--check]
 *
 * 布局函数与控制台 composables/applyLayout.js、edges/routingMetrics.js、edges/edgeLabelSize.js 逐行对应，
 * 改动常量或流程时两边一起改，否则脚本排出的画布和控制台点「自动排列」不一致。
 * 主流程排成一条直线（竖排同一列、横排同一行），其余节点按挂接点分块放在旁边的下一层。
 *
 * 退出码：0 成功；1 --check 发现坐标需要变化；3 文件或图结构有问题。
 */
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const dagre = require('./vendor/dagre.min.js')

// ---------------------------------------------------------------------------
// routingMetrics.js
// ---------------------------------------------------------------------------

/**
 * 回环路由与分组留白共用的尺寸。
 * 分组框要按这些值给组内回环留出通道，否则回环只能绕到框外。
 */
const LOOP_METRICS = {
  /** 非端点节点的避让外扩 */
  obstaclePadding: 20,
  /** 回连离开源节点、进入目标节点前的引线长度 */
  loopLead: 22,
  /** 相邻主干、相邻回环之间的间距 */
  laneGap: 14,
  /** 回环距离区段内最外侧节点的间距 */
  loopMargin: 28,
  /** 与分组边框平行时至少保持的距离，否则算贴边 */
  groupClearance: 18,
  /** 回环主干与分组边框之间留出的空白。两端都在组内时线留在框内，靠分组留白把边框让开 */
  loopGroupGap: 96,
}

/**
 * 顺向边与标签共用的尺寸。自动排版按这些值给标签留层距，否则标签只能贴着箭头或压线。
 */
const LABEL_METRICS = {
  /** 扇出/扇入主干距节点的距离；至少两倍圆角，拐弯才不会被短主干裁掉 */
  busLead: 48,
  /** 标签与节点之间的最小净空 */
  labelNodePadding: 8,
  /** 箭头沿路径占的长度，与 EdgeArrowMarkers 的 markerWidth 一致 */
  arrowLength: 12,
  /** 标签边缘和箭头之间再留的空隙 */
  arrowGap: 10,
}

const CORNER_RADIUS = 24

/** 短于两倍圆角的横移没有中间直线，圆角会被裁成折痕 */
const SMOOTH_JOG = CORNER_RADIUS * 2

/** 嵌套回环在引线方向上每层多伸出的长度，最多算 3 层 */
const LOOP_LEVEL_LEAD = 6

/** 分组留白在路由所需之外再多留一点，避免恰好压在贴边阈值上 */
const INSET_SLACK = 2

function flowAxes(vertical) {
  return vertical
    ? { lo: 'top', hi: 'bottom', crossLo: 'left', crossHi: 'right' }
    : { lo: 'left', hi: 'right', crossLo: 'top', crossHi: 'bottom' }
}

function isBackward(sourceRect, targetRect, axes) {
  return targetRect[axes.lo] < sourceRect[axes.lo] - 0.5
}

/**
 * 折行边：流向上倒退，但目标整体落在源的下一段（横排在下方、竖排在右侧）。
 * 走两段之间的空隙即可，不按回环绕外侧。axes 需含 lo / crossLo / crossHi。
 */
function isWrapRects(sourceRect, targetRect, axes) {
  return Boolean(sourceRect && targetRect)
    && targetRect[axes.lo] < sourceRect[axes.lo] - 0.5
    && targetRect[axes.crossLo] >= sourceRect[axes.crossHi] - 0.5
}

/**
 * 折行边要走的交叉轴空隙是否真有空档。
 * 路由会把节点向外扩 obstaclePadding，看起来有缝、扩完就堵死的不算。
 * 没有空档时会退回侧面回环，分组也要按回环留白，否则线会贴着边框。
 */
function hasOpenWrapGap(source, target, rects, axes) {
  const pad = LOOP_METRICS.obstaclePadding
  const gapLo = source[axes.crossHi]
  const gapHi = target[axes.crossLo]
  const minGap = LOOP_METRICS.laneGap * 2 + 8
  if (gapHi - gapLo < minGap) return false
  const flowLo = Math.min(source[axes.lo], target[axes.lo])
  const flowHi = Math.max(source[axes.hi], target[axes.hi])
  const intervals = []
  for (const rect of rects) {
    if (rect === source || rect === target) continue
    if (rect[axes.hi] + pad <= flowLo || rect[axes.lo] - pad >= flowHi) continue
    const lo = Math.max(rect[axes.crossLo] - pad, gapLo)
    const hi = Math.min(rect[axes.crossHi] + pad, gapHi)
    if (hi > lo) intervals.push([lo, hi])
  }
  intervals.sort((a, b) => a[0] - b[0])
  let reach = gapLo
  for (const [lo, hi] of intervals) {
    if (lo - reach >= minGap) return true
    reach = Math.max(reach, hi)
  }
  return gapHi - reach >= minGap
}

function rectBounds(rects) {
  return {
    left: Math.min(...rects.map((rect) => rect.left)),
    top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)),
    bottom: Math.max(...rects.map((rect) => rect.bottom)),
  }
}

/** 回环引线从节点伸出后与边框保持 loopGroupGap 所需的距离 */
function loopLeadClearance(level) {
  return LOOP_METRICS.loopLead + Math.min(level, 3) * LOOP_LEVEL_LEAD + LOOP_METRICS.loopGroupGap
}

/** 回环外侧通道距内容边缘的距离，再加上与边框的间距 */
function loopChannelClearance(level) {
  return LOOP_METRICS.obstaclePadding
    + LOOP_METRICS.loopMargin
    + level * LOOP_METRICS.laneGap
    + LOOP_METRICS.loopGroupGap
}

/**
 * 分组内部的回连需要的四边最小留白（相对内容外沿）。
 * rects 为组内节点矩形 { id, left, top, right, bottom }，edges 为两端都在组内的边。
 * 竖排时回环绕到两端偏向的一侧，不偏时走右侧；横排一律走底侧，避开左上角的标题。
 */
function getGroupLoopInsets({ rects = [], edges = [], vertical = true, bounds } = {}) {
  const insets = { top: 0, right: 0, bottom: 0, left: 0 }
  if (!rects.length || !edges.length) return insets
  const axes = flowAxes(vertical)
  const rectById = new Map(rects.map((rect) => [rect.id, rect]))
  const content = bounds ?? rectBounds(rects)
  const need = (side, value) => {
    insets[side] = Math.max(insets[side], Math.ceil(value + INSET_SLACK))
  }
  const loops = []
  for (const edge of edges) {
    const source = rectById.get(edge?.source)
    const target = rectById.get(edge?.target)
    if (!source || !target || source === target || !isBackward(source, target, axes)) continue
    // 折行边能从段间空隙穿过时，只需给两端引线留出不贴边的距离。空隙被挡住时会改走侧面回环
    if (isWrapRects(source, target, axes) && hasOpenWrapGap(source, target, rects, axes)) {
      const lead = loopLeadClearance(0)
      need(axes.hi, lead - (content[axes.hi] - source[axes.hi]))
      need(axes.lo, lead - (target[axes.lo] - content[axes.lo]))
      continue
    }
    loops.push({ id: String(edge.id ?? `${edge.source}\0${edge.target}`), source, target, band: [target[axes.lo], source[axes.hi]] })
  }
  if (!loops.length) return insets

  const contentCenter = (content[axes.crossLo] + content[axes.crossHi]) / 2
  const crossCenter = (rect) => (rect[axes.crossLo] + rect[axes.crossHi]) / 2

  for (const loop of loops) {
    const length = loop.band[1] - loop.band[0]
    let level = 0
    for (const other of loops) {
      if (other === loop) continue
      if (!(loop.band[0] <= other.band[1] && other.band[0] <= loop.band[1])) continue
      const otherLength = other.band[1] - other.band[0]
      if (otherLength < length || (otherLength === length && other.id.localeCompare(loop.id) < 0)) level += 1
    }

    const lean = (crossCenter(loop.source) + crossCenter(loop.target)) / 2 - contentCenter
    const low = vertical && lean < -1
    need(low ? axes.crossLo : axes.crossHi, loopChannelClearance(level))

    const lead = loopLeadClearance(level)
    need(axes.hi, lead - (content[axes.hi] - loop.source[axes.hi]))
    need(axes.lo, lead - (loop.target[axes.lo] - content[axes.lo]))
  }
  return insets
}

// ---------------------------------------------------------------------------
// edgeLabelSize.js
// ---------------------------------------------------------------------------

/** 输出关系图标：无自定义图标时回退为 output（utils/mcpServerDefaults.js） */
function relationIcon(icon) {
  let value = String(icon ?? '').trim()
  if (!value) return 'output'
  if (value.includes('/') || value.includes('.')) return 'output'
  if (value.startsWith('icon-')) value = value.slice(5)
  if (!value || value === 'default') return 'output'
  return value
}

function relationHasCustomIcon(icon) {
  return relationIcon(icon) !== 'output'
}

/** 与 DefaultEdge.vue 的 .edge-label / .edge-label-text 保持一致 */
const LABEL_HEIGHT = 22
const PAD_INLINE = 6
const BORDER = 1
const GAP = 4
const ICON = 12
const NAME_MAX = 180
const NAME_MAX_MULTI = 148
const BADGE_PAD = 4
const BADGE_MIN = 16
const BADGE_BORDER = 1
/** 运行态条数按最宽的常见值预留，计数变化不改变标签尺寸 */
const COUNT_SAMPLE = '9,999'
const COUNT_MARGIN = 4
/** running 时 +N 在条数内部，间距是徽章自己的 margin，不是胶囊的 flex gap */
const RUNNING_BADGE_GAP = 2

/** 没有 canvas 时按字号估算：全角字约等于字号，半角约 0.6 倍 */
function estimateText(text) {
  let width = 0
  for (const char of text) width += char.charCodeAt(0) > 255 ? 11 : 6.6
  return width
}

/** 控制台在浏览器里用 canvas 量字宽，脚本用控制台无 canvas 时的估算分支 */
function textWidth(text) {
  return Math.ceil(estimateText(text))
}

/**
 * 连线标签胶囊的外框尺寸。只按第一条关系计算，与渲染一致；没有关系时返回 null。
 * running 时在关系名后预留条数宽度。
 */
function measureEdgeLabelSize(relations, { running = false } = {}) {
  if (!relations?.length) return null
  const multi = relations.length > 1
  const name = String(relations[0]?.label ?? '')
  let width = Math.min(textWidth(name), multi ? NAME_MAX_MULTI : NAME_MAX)
  if (relationHasCustomIcon(relations[0]?.icon)) width += ICON + GAP
  if (running) width += COUNT_MARGIN + textWidth(COUNT_SAMPLE)
  if (multi) {
    const badge = Math.max(BADGE_MIN, textWidth(`+${relations.length - 1}`) + BADGE_PAD * 2 + BADGE_BORDER * 2)
    width += badge + (running ? RUNNING_BADGE_GAP : GAP)
  }
  return { width: width + PAD_INLINE * 2 + BORDER * 2, height: LABEL_HEIGHT }
}

/** 连线对象上的标签尺寸 */
function edgeLabelSize(edge, options) {
  return measureEdgeLabelSize(edge?.data?.relations, options)
}

// ---------------------------------------------------------------------------
// applyLayout.js
// ---------------------------------------------------------------------------

/**
 * 与 DefaultNode `.flow-node` 对齐：宽被 min/max-width 固定为 190，高是 --fn-card-h 58。
 * 脚本没有画布测量，保存的 JSON 也不带 dimensions，所以直接用这个实测尺寸。
 * 长 summary 不再把卡片撑宽。仅作未测到尺寸时的兜底，不作为间距下限。
 */
const DEFAULT_NODE_WIDTH = 190
const DEFAULT_NODE_HEIGHT = 58

/** 与 utils/groupNode.js 的 GROUP_PADDING_* 一致。顶边是标题高度 36 再加同样的留白 */
const GROUP_PAD_X = 48
const GROUP_PAD_TOP = 84
const GROUP_PAD_BOTTOM = 48
/** 标题在框内左上角，不再在框外占高 */
const GROUP_TITLE_OVERHANG = 0
const GROUP_MIN_WIDTH = 240
const GROUP_MIN_HEIGHT = 112
const DECORATION_TYPES = new Set(['text', 'comment', 'notes'])

function parseDim(value, fallback) {
  if (value == null || value === '') return fallback
  const number = typeof value === 'number'
    ? value
    : parseFloat(String(value).replace(/px$/i, ''))
  return Number.isFinite(number) && number > 0 ? number : fallback
}

function resolveDim(values, fallback) {
  for (const value of values) {
    const parsed = parseDim(value, 0)
    if (parsed > 0) return parsed
  }
  return fallback
}

/** 所有布局路径共用同一尺寸优先级：实测 dimensions -> style -> 持久化宽高 -> 兜底。 */
function getNodeSize(node, fallback = {}) {
  const fallbackWidth = fallback.width ?? DEFAULT_NODE_WIDTH
  const fallbackHeight = fallback.height ?? DEFAULT_NODE_HEIGHT
  return {
    w: resolveDim(
      [node?.dimensions?.width, node?.style?.width, node?.width],
      fallbackWidth,
    ),
    h: resolveDim(
      [node?.dimensions?.height, node?.style?.height, node?.height],
      fallbackHeight,
    ),
  }
}

function nodeSizeFallback(node) {
  if (node?.type === 'group') {
    return { width: GROUP_MIN_WIDTH, height: GROUP_MIN_HEIGHT }
  }
  if (DECORATION_TYPES.has(node?.type)) {
    return { width: 120, height: 72 }
  }
  return {}
}

function isLayoutableNode(node) {
  if (!node?.id || DECORATION_TYPES.has(node.type)) return false
  return !(
    node.layout === false
    || node.layoutDisabled === true
    || node.disableLayout === true
    || node.data?.layout === false
    || node.data?.layoutDisabled === true
    || node.data?.disableLayout === true
  )
}

function setNodeSize(node, width, height, writeStyle = node.type === 'group') {
  node.width = width
  node.height = height
  node.dimensions = { ...node.dimensions, width, height }
  if (writeStyle) {
    node.style = {
      ...(node.style && typeof node.style === 'object' ? node.style : {}),
      width: `${width}px`,
      height: `${height}px`,
    }
  }
}

function setHandlePositions(node, direction, sourcePosition, targetPosition) {
  if (node.type === 'group' || DECORATION_TYPES.has(node.type)) return
  if (direction === 'LR') {
    node.sourcePosition = 'right'
    node.targetPosition = 'left'
  } else if (direction === 'RL') {
    node.sourcePosition = 'left'
    node.targetPosition = 'right'
  } else if (direction === 'BT') {
    node.sourcePosition = 'top'
    node.targetPosition = 'bottom'
  } else {
    node.sourcePosition = String(sourcePosition || 'bottom')
    node.targetPosition = String(targetPosition || 'top')
  }
}

function createHierarchy(nodes) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const childrenByParent = new Map()
  const parentOf = new Map()

  for (const node of nodes) {
    const parentId = node.parentNode
    const validParent = parentId && parentId !== node.id && byId.get(parentId)?.type === 'group'
      ? parentId
      : null
    parentOf.set(node.id, validParent)
    const key = validParent || null
    if (!childrenByParent.has(key)) childrenByParent.set(key, [])
    childrenByParent.get(key).push(node)
  }

  return { byId, childrenByParent, parentOf }
}

/** 下游超过该数量时，把同层兄弟收得更紧，避免底下一层被拉得过宽。 */
const FANOUT_SPREAD_AFTER = 2

function isHorizontalDir(direction) {
  return direction === 'LR' || direction === 'RL'
}

function isGroupType(node) {
  return node?.type === 'group'
}

/** 每个节点的出度、入度，以及全图最大出度。 */
function getDegrees(scopeEdges) {
  const outDegree = new Map()
  const inDegree = new Map()
  let maxFanout = 0
  for (const edge of scopeEdges) {
    const next = (outDegree.get(edge.source) || 0) + 1
    outDegree.set(edge.source, next)
    inDegree.set(edge.target, (inDegree.get(edge.target) || 0) + 1)
    maxFanout = Math.max(maxFanout, next)
  }
  return { outDegree, inDegree, maxFanout }
}

/** 标签放进层间空隙之外再留的余量 */
const LABEL_RANK_SLACK = 6

/**
 * 相邻两层之间放下这条边标签所需的层距。标签要落在线段正中，箭头一侧要让出箭头和空隙，
 * 源节点一侧也留同样的距离，否则标签只能偏向源节点。
 * 扇出 / 扇入时标签落在分叉后或汇合前的那段上，再让出共用主干的长度。
 */
function labelRankSeparation(label, horizontal, bus) {
  const along = horizontal ? label.width : label.height
  const arrowSide = LABEL_METRICS.arrowLength + LABEL_METRICS.arrowGap
  return Math.ceil(along
    + arrowSide * 2
    + LABEL_RANK_SLACK
    + (bus ? LABEL_METRICS.busLead : 0))
}

/** 普通层距。组内与画布共用，排出来的节点间距一致。 */
function baseRankSeparation(direction) {
  // 横排：主干分叉后标签落在进入目标的水平段上；竖排单线保持紧凑
  return isHorizontalDir(direction) ? 140 : 74
}

/**
 * 扇出层距。两条及以上的顺向边在源节点附近分叉，标签落在进入目标前的分支上。
 * 竖排时主干留给圆角，其余高度留给标签所在的竖线。
 * 只作用于扇出节点所在的那一层，其余层仍用普通层距。
 */
function fanoutRankSeparation(direction, outDegree) {
  if (outDegree < 2) return baseRankSeparation(direction)
  const horizontal = isHorizontalDir(direction)
  if (horizontal) return outDegree <= FANOUT_SPREAD_AFTER ? 140 : 170
  return outDegree <= FANOUT_SPREAD_AFTER ? 104 : 120
}

function rankExtent(node, horizontal) {
  const { w, h } = getNodeSize(node)
  if (horizontal) return w
  return h + (isGroupType(node) ? GROUP_TITLE_OVERHANG : 0)
}

function rankLead(node, horizontal) {
  const origin = node.position?.[horizontal ? 'x' : 'y'] ?? 0
  if (!horizontal && isGroupType(node)) return origin - GROUP_TITLE_OVERHANG
  return origin
}

function groupUnitsByRank(units, direction) {
  const horizontal = isHorizontalDir(direction)
  const axis = horizontal ? 'x' : 'y'
  const byRank = new Map()
  for (const node of units) {
    const center = Math.round(rankLead(node, horizontal) + rankExtent(node, horizontal) / 2)
    if (!byRank.has(center)) byRank.set(center, [])
    byRank.get(center).push(node)
  }
  return { horizontal, axis, byRank, centers: [...byRank.keys()].sort((a, b) => a - b) }
}

/**
 * 按层重新拉开间距：整层一起沿流向平移，不改变层内顺序和交叉轴坐标，
 * 因此既不会引入交叉也不会造成重叠。相比给单条边加 minlen，这样不会空出整层
 * 让别的分支节点落进去。
 */
function respaceRanks(units, scopeEdges, direction) {
  const { horizontal, axis, byRank, centers } = groupUnitsByRank(units, direction)
  if (centers.length < 2) return

  const { outDegree, inDegree } = getDegrees(scopeEdges)
  const rankOf = new Map()
  centers.forEach((center, index) => {
    for (const node of byRank.get(center)) rankOf.set(node.id, index)
  })
  const labelNeeds = new Map()
  for (const edge of scopeEdges) {
    if (!edge.label) continue
    const from = rankOf.get(edge.source)
    const to = rankOf.get(edge.target)
    if (from == null || to == null || Math.abs(from - to) !== 1) continue
    const gap = Math.max(from, to)
    const bus = (outDegree.get(edge.source) || 0) >= 2 || (inDegree.get(edge.target) || 0) >= 2
    const needed = labelRankSeparation(edge.label, horizontal, bus)
    labelNeeds.set(gap, Math.max(labelNeeds.get(gap) || 0, needed))
  }

  const base = baseRankSeparation(direction)
  let shift = 0
  for (let i = 1; i < centers.length; i++) {
    let needed = Math.max(base, labelNeeds.get(i) || 0)
    for (const node of byRank.get(centers[i - 1])) {
      const degree = isGroupType(node) ? 0 : (outDegree.get(node.id) || 0)
      needed = Math.max(needed, fanoutRankSeparation(direction, degree))
    }
    shift += needed - base
    if (!shift) continue
    for (const node of byRank.get(centers[i])) {
      node.position = { ...node.position, [axis]: (node.position?.[axis] ?? 0) + shift }
    }
  }
}

/**
 * 同一层里分组和普通节点高度差很大时，Dagre 按中心对齐会把小节点吊在分组腰部。
 * 改为沿流向顶齐（TB）或左齐（LR），阅读顺序更接近组内第一排节点。
 */
function alignRankStart(units, direction) {
  if (units.length < 2) return
  const { horizontal, byRank } = groupUnitsByRank(units, direction)
  const startAxis = horizontal ? 'x' : 'y'
  for (const row of byRank.values()) {
    if (row.length < 2) continue
    const start = Math.min(...row.map(node => node.position?.[startAxis] ?? 0))
    for (const node of row) {
      const current = node.position?.[startAxis] ?? 0
      if (current === start) continue
      node.position = { ...node.position, [startAxis]: start }
    }
  }
}

/** 扇出到至少这么多个下游时才考虑拆排 */
const SPLIT_MIN_FANOUT = 6
/** 拆排时一排在交叉轴上最多放几个节点宽（含节点间距） */
const SPLIT_CROSS_CELLS = 8
/** 超出上限这么多才拆排，避免刚好超一点就拆出一小排 */
const SPLIT_TOLERANCE = 1.3

function splitCrossLimit(units, direction, nodesep) {
  const { maxWidth, maxHeight } = typicalNodeSize(units)
  const cell = (isHorizontalDir(direction) ? maxHeight : maxWidth) + nodesep
  return SPLIT_CROSS_CELLS * cell - nodesep
}

/**
 * 过宽的扇出层拆成多排：每个下游作为一块，交错排进几排，
 * 排与排沿流向错开；其余后续节点整体后移，让出拆排多出来的深度。
 * 两排时下排节点正好落在上排的缝隙里，连线不用绕。
 * 只处理整层都来自同一扇出、且下游全是没有出边的叶子的情况；
 * 带子树的扇出拆排后各支交错难以阅读，保持 Dagre 的结果。
 */
function splitWideRanks(units, scopeEdges, direction, nodesep) {
  if (units.length <= SPLIT_MIN_FANOUT) return
  const crossLimit = splitCrossLimit(units, direction, nodesep)
  const horizontal = isHorizontalDir(direction)
  const flowAxis = horizontal ? 'x' : 'y'
  const crossAxis = horizontal ? 'y' : 'x'
  const byId = new Map(units.map(node => [node.id, node]))
  const lead = node => rankLead(node, horizontal)

  const outs = new Map()
  const hasOutbound = new Set(scopeEdges.map(edge => edge.source))
  for (const edge of scopeEdges) {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target || lead(target) <= lead(source)) continue
    if (!outs.has(source.id)) outs.set(source.id, [])
    outs.get(source.id).push(target.id)
  }

  const fanouts = units
    .filter(node => (outs.get(node.id)?.length || 0) >= SPLIT_MIN_FANOUT)
    .sort((a, b) => lead(a) - lead(b))
  const rowGap = baseRankSeparation(direction)

  for (const source of fanouts) {
    const targetIds = new Set(outs.get(source.id))
    const band = flowBands(units, horizontal)
      .find(item => item.nodes.some(node => targetIds.has(node.id)))
    if (!band || band.nodes.length !== targetIds.size) continue
    if (!band.nodes.every(node => targetIds.has(node.id))) continue
    if (band.nodes.some(node => isGroupType(node) || hasOutbound.has(node.id))) continue

    const blocks = band.nodes.map((root) => {
      const nodes = [root]
      const box = boundsOf(nodes)
      return {
        nodes,
        crossMin: horizontal ? box.minY : box.minX,
        crossSize: horizontal ? box.height : box.width,
        flowMin: horizontal ? box.minX : box.minY,
        depth: horizontal ? box.width : box.height,
      }
    }).sort((a, b) => a.crossMin - b.crossMin)

    const crossMin = Math.min(...blocks.map(block => block.crossMin))
    const crossMax = Math.max(...blocks.map(block => block.crossMin + block.crossSize))
    const extent = crossMax - crossMin
    if (extent <= crossLimit * SPLIT_TOLERANCE) continue
    const rowCount = Math.min(Math.ceil(extent / crossLimit), blocks.length)
    if (rowCount < 2) continue

    const slot = blocks.reduce((sum, block) => sum + block.crossSize, 0) / blocks.length + nodesep
    const rows = Array.from({ length: rowCount }, (_, index) => ({
      blocks: [],
      cursor: (index * slot) / rowCount,
      depth: 0,
      start: 0,
    }))
    blocks.forEach((block, index) => {
      const row = rows[index % rowCount]
      block.cross = row.cursor
      row.cursor += block.crossSize + nodesep
      row.depth = Math.max(row.depth, block.depth)
      row.blocks.push(block)
    })
    const width = Math.max(...rows.map(row => row.cursor - nodesep))
    const crossOrigin = (crossMin + crossMax) / 2 - width / 2

    const oldEnd = Math.max(...blocks.map(block => block.flowMin + block.depth))
    let flowCursor = band.start
    for (const row of rows) {
      row.start = flowCursor
      flowCursor += row.depth + rowGap
    }
    const newEnd = flowCursor - rowGap

    const moved = new Set()
    for (const row of rows) {
      for (const block of row.blocks) {
        const dFlow = row.start - block.flowMin
        const dCross = crossOrigin + block.cross - block.crossMin
        for (const node of block.nodes) {
          moved.add(node.id)
          node.position = {
            ...node.position,
            [flowAxis]: (node.position?.[flowAxis] ?? 0) + dFlow,
            [crossAxis]: (node.position?.[crossAxis] ?? 0) + dCross,
          }
        }
      }
    }

    const later = units.filter(node => !moved.has(node.id) && lead(node) >= band.start)
    if (!later.length) continue
    const firstLater = Math.min(...later.map(lead))
    const shift = Math.max(newEnd - oldEnd, newEnd + rowGap - firstLater, 0)
    if (!shift) continue
    for (const node of later) {
      node.position = { ...node.position, [flowAxis]: (node.position?.[flowAxis] ?? 0) + shift }
    }
  }
}

/**
 * 交叉轴间距。多路扇出时收紧，让一簇下游贴在父节点下方/右侧；
 * 交给 Dagre 统一排布，而不是布局后再平移子树——后者会把两棵子树叠在一起。
 */
function crossAxisSeparation(direction, maxFanout, maxWidth, maxHeight) {
  const dense = maxFanout > FANOUT_SPREAD_AFTER
  if (isHorizontalDir(direction)) {
    // 横排时 nodesep 是上下间距
    return dense ? 56 : Math.min(96, Math.max(72, Math.round(maxHeight * 1.15)))
  }
  // 竖排时 nodesep 是左右间距：同层兄弟更紧凑
  return dense
    ? Math.max(40, Math.round(maxWidth * 0.16))
    : Math.min(72, Math.max(48, Math.round(maxWidth * 0.2)))
}

function typicalNodeSize(nodes) {
  const sample = nodes.filter(node => !isGroupType(node))
  let maxWidth = 0
  let maxHeight = 0
  for (const node of sample) {
    const { w, h } = getNodeSize(node)
    maxWidth = Math.max(maxWidth, w)
    maxHeight = Math.max(maxHeight, h)
  }
  return {
    maxWidth: maxWidth > 0 ? maxWidth : DEFAULT_NODE_WIDTH,
    maxHeight: maxHeight > 0 ? maxHeight : DEFAULT_NODE_HEIGHT,
  }
}

function computeSeparations(nodes, direction, maxFanout = 0) {
  const { maxWidth, maxHeight } = typicalNodeSize(nodes)
  return {
    ranksep: baseRankSeparation(direction),
    nodesep: crossAxisSeparation(direction, maxFanout, maxWidth, maxHeight),
  }
}

function directChildForScope(nodeId, scopeId, hierarchy) {
  let current = hierarchy.byId.get(nodeId)
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    const parentId = hierarchy.parentOf.get(current.id)
    if (parentId === scopeId) return current
    if (!parentId) return scopeId == null ? current : null
    current = hierarchy.byId.get(parentId)
  }
  return null
}

function maxLabel(a, b) {
  if (!a) return b
  if (!b) return a
  return { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) }
}

/** 将跨 group 的边折叠到当前层直接子节点代理，并稳定去重；折叠后的标签取各边外框的最大值。 */
function getScopeEdges(scopeId, units, edges, hierarchy) {
  const unitIds = new Set(units.map(node => node.id))
  const byKey = new Map()
  const result = []
  for (const edge of edges) {
    const source = directChildForScope(edge?.source, scopeId, hierarchy)
    const target = directChildForScope(edge?.target, scopeId, hierarchy)
    if (!source || !target || source.id === target.id) continue
    if (!unitIds.has(source.id) || !unitIds.has(target.id)) continue
    const key = `${source.id}\0${target.id}`
    const label = edgeLabelSize(edge)
    const relations = []
    for (const item of edge?.data?.relations ?? []) {
      if (item?.name && !relations.includes(item.name)) relations.push(item.name)
    }
    const existing = byKey.get(key)
    if (existing) {
      existing.label = maxLabel(existing.label, label)
      for (const name of relations) {
        if (!existing.relations.includes(name)) existing.relations.push(name)
      }
      continue
    }
    const entry = { source: source.id, target: target.id, sourceHandle: edge.sourceHandle ?? null, label, relations }
    byKey.set(key, entry)
    result.push(entry)
  }
  return result
}

function connectedComponents(units, edges) {
  const parent = new Map(units.map(node => [node.id, node.id]))
  function find(id) {
    let root = parent.get(id)
    while (root && root !== parent.get(root)) {
      root = parent.get(root)
    }
    return root
  }
  function union(a, b) {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA && rootB && rootA !== rootB) {
      parent.set(rootA, rootB)
    }
  }
  for (const edge of edges) {
    union(edge.source, edge.target)
  }
  const groups = new Map()
  for (const node of units) {
    const root = find(node.id)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(node)
  }
  return [...groups.values()]
}

function componentOrderKey(nodes, direction) {
  const axis = isHorizontalDir(direction) ? 'y' : 'x'
  return Math.min(...nodes.map(node => node.position?.[axis] ?? 0))
}

function boundsOf(nodes) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    const { w, h } = getNodeSize(node)
    const x = node.position?.x ?? 0
    const y = node.position?.y ?? 0
    const top = y - (isGroupType(node) ? GROUP_TITLE_OVERHANG : 0)
    minX = Math.min(minX, x)
    minY = Math.min(minY, top)
    maxX = Math.max(maxX, x + w)
    maxY = Math.max(maxY, y + h)
  }
  return {
    minX,
    minY,
    width: maxX - minX,
    height: maxY - minY,
  }
}

function shiftNodes(nodes, dx, dy) {
  if (!dx && !dy) return
  for (const node of nodes) {
    node.position = {
      x: (node.position?.x ?? 0) + dx,
      y: (node.position?.y ?? 0) + dy,
    }
  }
}

/**
 * 互不连线的几段沿交叉轴依次排开（横排上下叠放、竖排左右并排），每段都从同一流向起点开始，
 * 避免高分组把另一段的后续节点顶开。
 */
function packComponents(components, direction, originX, originY, gap) {
  if (!components.length) return
  const horizontal = isHorizontalDir(direction)
  let cursor = 0
  for (const nodes of components) {
    const box = boundsOf(nodes)
    const place = horizontal ? { x: 0, y: cursor } : { x: cursor, y: 0 }
    shiftNodes(nodes, originX + place.x - box.minX, originY + place.y - box.minY)
    cursor += (horizontal ? box.height : box.width) + gap
  }
}

/**
 * 沿流向把节点归成层。同一层的节点在流向上互相重叠，层与层之间有空隙；
 * 按区间合并而不是按中心分组，同层节点尺寸不一时也不会被拆开。
 */
function flowBands(units, horizontal) {
  const items = units
    .map((node) => {
      const lead = rankLead(node, horizontal)
      return { node, lead, end: lead + rankExtent(node, horizontal) }
    })
    .sort((a, b) => a.lead - b.lead)
  const bands = []
  for (const item of items) {
    const last = bands[bands.length - 1]
    if (last && item.lead < last.end) {
      last.nodes.push(item.node)
      last.end = Math.max(last.end, item.end)
    } else {
      bands.push({ nodes: [item.node], start: item.lead, end: item.end })
    }
  }
  return bands
}

function edgeKey(edge) {
  return `${edge.source}\0${edge.target}`
}

/**
 * 主链：按节点数计的最长路径（回边不计）。拓扑序之外的节点在环里，连到它们的边忽略。
 * 返回主链上各条边的 key。
 */
function mainChainEdges(units, scopeEdges) {
  const ids = new Set(units.map(node => node.id))
  const outs = new Map()
  const pending = new Map(units.map(node => [node.id, 0]))
  for (const edge of scopeEdges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue
    if (!outs.has(edge.source)) outs.set(edge.source, [])
    outs.get(edge.source).push(edge.target)
    pending.set(edge.target, pending.get(edge.target) + 1)
  }
  const order = units.filter(node => pending.get(node.id) === 0).map(node => node.id)
  for (let index = 0; index < order.length; index++) {
    for (const target of outs.get(order[index]) || []) {
      const left = pending.get(target) - 1
      pending.set(target, left)
      if (left === 0) order.push(target)
    }
  }

  const depth = new Map(order.map(id => [id, 1]))
  const previous = new Map()
  let tail = order[0]
  for (const id of order) {
    for (const target of outs.get(id) || []) {
      if (!depth.has(target)) continue
      if (depth.get(id) + 1 > depth.get(target)) {
        depth.set(target, depth.get(id) + 1)
        previous.set(target, id)
      }
    }
    if (depth.get(id) > depth.get(tail)) tail = id
  }

  const keys = new Set()
  let current = tail
  while (previous.has(current)) {
    const source = previous.get(current)
    keys.add(edgeKey({ source, target: current }))
    current = source
  }
  return keys
}

/** 主链权重最高，一进一出的链式边次之，Dagre 会优先把它们排短排直，旁支分到两侧 */
const MAIN_CHAIN_WEIGHT = 4
const CHAIN_WEIGHT = 2

function edgeWeights(units, scopeEdges) {
  const { outDegree, inDegree } = getDegrees(scopeEdges)
  const main = mainChainEdges(units, scopeEdges)
  return new Map(scopeEdges.map((edge) => {
    const key = edgeKey(edge)
    if (main.has(key)) return [key, MAIN_CHAIN_WEIGHT]
    const chain = outDegree.get(edge.source) === 1 && inDegree.get(edge.target) === 1
    return [key, chain ? CHAIN_WEIGHT : 1]
  }))
}

function crossCenter(node, horizontal) {
  const { w, h } = getNodeSize(node)
  return horizontal ? (node.position?.y ?? 0) + h / 2 : (node.position?.x ?? 0) + w / 2
}

/**
 * Dagre 排完后常留下几十像素的错位，画出来是一段短 Z 形或曲线。
 * 按流向逐层处理只有一条入边的节点：与上游中心线的偏差在阈值内、且挪过去与同层节点仍隔着 nodesep 时，
 * 沿交叉轴对齐上游。逐层推进，单线链会整段跟着对齐；同一上游的多条出边只拉直偏差最小的一支，
 * 上游有多个出口把手时把手不在中线上，不处理。分组的把手不在中线上，两端是分组也不处理。
 */
function straightenJogs(units, scopeEdges, direction, nodesep) {
  if (units.length < 2) return
  const { horizontal, byRank, centers } = groupUnitsByRank(units, direction)
  if (centers.length < 2) return
  const reversed = direction === 'BT' || direction === 'RL'
  const crossAxis = horizontal ? 'y' : 'x'
  const flowOrder = reversed ? [...centers].reverse() : centers
  const stepOf = new Map()
  flowOrder.forEach((center, index) => {
    for (const node of byRank.get(center)) stepOf.set(node.id, index)
  })
  const byId = new Map(units.map(node => [node.id, node]))
  const inbound = new Map()
  const handlesBySource = new Map()
  for (const edge of scopeEdges) {
    if (!inbound.has(edge.target)) inbound.set(edge.target, [])
    inbound.get(edge.target).push(edge.source)
    if (!handlesBySource.has(edge.source)) handlesBySource.set(edge.source, new Set())
    handlesBySource.get(edge.source).add(edge.sourceHandle ?? null)
  }
  const threshold = Math.max(SMOOTH_JOG, nodesep)
  const flowSpan = (node) => {
    const lead = rankLead(node, horizontal)
    return [lead, lead + rankExtent(node, horizontal)]
  }
  const fits = (node, crossStart) => {
    const size = horizontal ? getNodeSize(node).h : getNodeSize(node).w
    const [flowLo, flowHi] = flowSpan(node)
    return units.every((other) => {
      if (other === node) return true
      const [otherLo, otherHi] = flowSpan(other)
      if (otherHi <= flowLo || otherLo >= flowHi) return true
      const otherStart = other.position?.[crossAxis] ?? 0
      const otherSize = horizontal ? getNodeSize(other).h : getNodeSize(other).w
      return crossStart + size + nodesep <= otherStart || otherStart + otherSize + nodesep <= crossStart
    })
  }

  const straightened = new Set()
  for (let step = 1; step < flowOrder.length; step++) {
    const moves = []
    for (const node of byRank.get(flowOrder[step])) {
      if (isGroupType(node)) continue
      const sources = inbound.get(node.id) || []
      if (sources.length !== 1) continue
      const source = byId.get(sources[0])
      if (!source || isGroupType(source) || stepOf.get(source.id) !== step - 1) continue
      if ((handlesBySource.get(source.id)?.size ?? 0) > 1) continue
      const delta = crossCenter(source, horizontal) - crossCenter(node, horizontal)
      if (Math.abs(delta) < 0.5 || Math.abs(delta) >= threshold) continue
      moves.push({ node, source, delta })
    }
    moves.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))
    for (const { node, source, delta } of moves) {
      if (straightened.has(source.id)) continue
      const next = (node.position?.[crossAxis] ?? 0) + delta
      if (!fits(node, next)) continue
      node.position = { ...node.position, [crossAxis]: next }
      straightened.add(source.id)
    }
  }
}

/** 同一源节点的出边：按把手首次出现的顺序归组，组内保持原有边的顺序 */
function orderedOutEdges(scopeEdges) {
  const outs = new Map()
  for (const edge of scopeEdges) {
    if (!outs.has(edge.source)) outs.set(edge.source, [])
    outs.get(edge.source).push(edge)
  }
  for (const [source, list] of outs) {
    const handleRank = new Map()
    for (const edge of list) {
      const handle = edge.sourceHandle ?? null
      if (!handleRank.has(handle)) handleRank.set(handle, handleRank.size)
    }
    outs.set(source, list
      .map((edge, index) => ({ edge, index }))
      .sort((a, b) => handleRank.get(a.edge.sourceHandle ?? null) - handleRank.get(b.edge.sourceHandle ?? null)
        || a.index - b.index)
      .map(item => item.edge))
  }
  return outs
}

/**
 * 从入口做 DFS，把指向递归栈中节点的边记为回边（回环）。
 * 入口取入度为 0 的节点，按画布位置从流向起点排起；整段都在环里时取最靠前的节点。
 * 返回顺向边、回边，以及 DFS 访问顺序。
 */
function splitBackEdges(units, scopeEdges, direction) {
  const ids = new Set(units.map(node => node.id))
  const edges = scopeEdges.filter(edge => ids.has(edge.source) && ids.has(edge.target))
  const outs = orderedOutEdges(edges)
  const inDegree = new Map(units.map(node => [node.id, 0]))
  for (const edge of edges) inDegree.set(edge.target, inDegree.get(edge.target) + 1)

  const horizontal = isHorizontalDir(direction)
  const flowAxis = horizontal ? 'x' : 'y'
  const crossAxis = horizontal ? 'y' : 'x'
  const byPosition = [...units].sort((a, b) =>
    (a.position?.[flowAxis] ?? 0) - (b.position?.[flowAxis] ?? 0)
    || (a.position?.[crossAxis] ?? 0) - (b.position?.[crossAxis] ?? 0))
  const entries = byPosition.filter(node => inDegree.get(node.id) === 0)

  const back = new Set()
  const state = new Map()
  const order = []
  const visit = (rootId) => {
    if (state.has(rootId)) return
    state.set(rootId, 1)
    order.push(rootId)
    const stack = [{ id: rootId, next: 0 }]
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const list = outs.get(frame.id) || []
      if (frame.next >= list.length) {
        state.set(frame.id, 2)
        stack.pop()
        continue
      }
      const edge = list[frame.next++]
      const seen = state.get(edge.target)
      if (seen === 1) {
        back.add(edge)
      } else if (!seen) {
        state.set(edge.target, 1)
        order.push(edge.target)
        stack.push({ id: edge.target, next: 0 })
      }
    }
  }
  for (const node of entries) visit(node.id)
  // 剩下的都在环里，从最靠前的未访问节点继续
  for (const node of byPosition) visit(node.id)

  return {
    forward: scopeEdges.filter(edge => !back.has(edge)),
    back: scopeEdges.filter(edge => back.has(edge)),
    order,
  }
}

function layoutGraph(units, scopeEdges, direction, marginx, marginy, options = {}) {
  if (!units.length) return false
  const { maxFanout } = getDegrees(scopeEdges)
  const graph = new dagre.graphlib.Graph()
  const { ranksep, nodesep } = computeSeparations(units, direction, maxFanout)
  graph.setGraph({
    rankdir: direction,
    ranksep,
    nodesep,
    edgesep: 10,
    marginx,
    marginy,
  })
  graph.setDefaultEdgeLabel(() => ({}))
  // 横排按框体中线对齐，标题占位上下对称，组外节点才能和组内节点同一水平线
  const horizontal = isHorizontalDir(direction)
  const titleTop = node => (isGroupType(node) ? GROUP_TITLE_OVERHANG : 0)
  const titleBottom = node => (horizontal && isGroupType(node) ? GROUP_TITLE_OVERHANG : 0)
  // Dagre 的初始排序依赖插入顺序：按 DFS 顺序插节点、按出口顺序插边，分支左右顺序每次一致
  const byId = new Map(units.map(node => [node.id, node]))
  const order = options.order?.filter(id => byId.has(id)) ?? []
  const inserted = new Set(order)
  const orderedUnits = [...order.map(id => byId.get(id)), ...units.filter(node => !inserted.has(node.id))]
  for (const node of orderedUnits) {
    const { w, h } = getNodeSize(node)
    graph.setNode(node.id, { width: w, height: h + titleTop(node) + titleBottom(node) })
  }
  const weights = edgeWeights(units, scopeEdges)
  const outs = orderedOutEdges(scopeEdges)
  for (const node of orderedUnits) {
    for (const edge of outs.get(node.id) || []) {
      graph.setEdge(edge.source, edge.target, { weight: weights.get(edgeKey(edge)) ?? 1, minlen: 1 })
    }
  }

  try {
    dagre.layout(graph)
  } catch (error) {
    console.warn('[applyLayout] dagre.layout failed, preserving node positions', error)
    return false
  }

  for (const node of units) {
    const position = graph.node(node.id)
    if (!position) continue
    const { w, h } = getNodeSize(node)
    const boxH = h + titleTop(node) + titleBottom(node)
    node.position = {
      x: position.x - w / 2,
      y: position.y - boxH / 2 + titleTop(node),
    }
  }

  straightenJogs(units, scopeEdges, direction, nodesep)
  respaceRanks(units, scopeEdges, direction)
  alignRankStart(units, direction)
  if (options.splitWide) splitWideRanks(units, scopeEdges, direction, nodesep)
  return true
}

/** 至少这么多条入边汇到同一个节点时，才考虑把它当成共用收尾节点 */
const SHARED_SINK_MIN_INBOUND = 3

/**
 * 共用收尾节点：本层没有出边，且至少 SHARED_SINK_MIN_INBOUND 个上游还有别的出边，
 * 即主链上各节点旁支汇到的同一个节点（例如统一的失败返回）。
 * 普通汇合的上游只有这一条出边，不算在内。
 */
function findSharedSinks(units, scopeEdges) {
  if (units.length <= SHARED_SINK_MIN_INBOUND) return []
  const outDegree = new Map()
  const sources = new Map()
  for (const edge of scopeEdges) {
    outDegree.set(edge.source, (outDegree.get(edge.source) || 0) + 1)
    if (!sources.has(edge.target)) sources.set(edge.target, [])
    sources.get(edge.target).push(edge.source)
  }
  return units.filter((node) => {
    if (isGroupType(node) || outDegree.get(node.id)) return false
    const upstream = sources.get(node.id) || []
    if (upstream.length < SHARED_SINK_MIN_INBOUND) return false
    return upstream.filter(id => (outDegree.get(id) || 0) >= 2).length >= SHARED_SINK_MIN_INBOUND
  })
}

/**
 * 收尾节点排在主体之后（竖排在下方、横排在右侧），多个时并排，交叉轴上对齐主体中线。
 */
function placeSharedSinks(sinks, core, coreEdges, sinkEdges, direction) {
  const horizontal = isHorizontalDir(direction)
  const reversed = direction === 'BT' || direction === 'RL'
  const box = boundsOf(core)
  const { nodesep } = computeSeparations(core, direction, getDegrees(coreEdges).maxFanout)
  // 只有最后一层直连收尾节点的边，标签落在这段空隙里
  const bands = flowBands(core, horizontal)
  const lastBand = reversed ? bands[0] : bands[bands.length - 1]
  const lastIds = new Set(lastBand?.nodes.map(node => node.id))
  const gap = sinkEdges.reduce(
    (needed, edge) => (edge.label && lastIds.has(edge.source)
      ? Math.max(needed, labelRankSeparation(edge.label, horizontal, true))
      : needed),
    fanoutRankSeparation(direction, SHARED_SINK_MIN_INBOUND),
  )
  const sizes = sinks.map(node => getNodeSize(node))
  const crossTotal = sizes.reduce((sum, size) => sum + (horizontal ? size.h : size.w), 0)
    + nodesep * (sinks.length - 1)
  const coreCrossMin = horizontal ? box.minY : box.minX
  const coreCrossSize = horizontal ? box.height : box.width
  const coreFlowMin = horizontal ? box.minX : box.minY
  const coreFlowEnd = coreFlowMin + (horizontal ? box.width : box.height)
  let cross = coreCrossMin + (coreCrossSize - crossTotal) / 2
  sinks.forEach((node, index) => {
    const { w, h } = sizes[index]
    const depth = horizontal ? w : h
    const flow = reversed ? coreFlowMin - gap - depth : coreFlowEnd + gap
    node.position = horizontal ? { x: flow, y: cross } : { x: cross, y: flow }
    cross += (horizontal ? h : w) + nodesep
  })
}

/** 一样长时优先这些出口，主流程走成功的那一支 */
const PREFERRED_EXITS = new Set(['Success', 'success', 'true', 'True', '是', 'yes', 'YES'])

function exitRank(edge) {
  return (edge.relations ?? []).some(name => PREFERRED_EXITS.has(name)) ? 0 : 1
}

function failureOnlyEdge(edge) {
  const names = edge.relations ?? []
  return names.length > 0 && names.every(name => name === 'Failure')
}

function rankedOuts(edges) {
  const ordered = orderedOutEdges(edges)
  const outs = new Map()
  for (const [source, list] of ordered) {
    outs.set(source, list
      .map((edge, index) => ({ edge, index }))
      .sort((a, b) => exitRank(a.edge) - exitRank(b.edge) || a.index - b.index)
      .map(item => item.edge))
  }
  return outs
}

/**
 * 竖排主流程。去掉只含 Failure 的边后，从原本的入口走最长的一条。
 * 失败处理内部的长链不会因此变成主流程。一样长时取靠前的出口。
 */
function mainPath(units, forward) {
  if (!units.length) return []
  const byId = new Map(units.map(node => [node.id, node]))
  const kept = forward.filter(edge => byId.has(edge.source) && byId.has(edge.target) && !failureOnlyEdge(edge))
  const fullIn = new Map(units.map(node => [node.id, 0]))
  for (const edge of forward) {
    if (byId.has(edge.source) && byId.has(edge.target)) fullIn.set(edge.target, fullIn.get(edge.target) + 1)
  }
  const ranked = rankedOuts(kept)
  const indegree = new Map(units.map(node => [node.id, 0]))
  for (const edge of kept) indegree.set(edge.target, indegree.get(edge.target) + 1)
  const order = units.filter(node => fullIn.get(node.id) === 0).map(node => node.id)
  const queued = new Set(order)
  for (let index = 0; index < order.length; index++) {
    for (const edge of ranked.get(order[index]) || []) {
      const left = indegree.get(edge.target) - 1
      indegree.set(edge.target, left)
      if (left === 0 && !queued.has(edge.target)) {
        queued.add(edge.target)
        order.push(edge.target)
      }
    }
  }

  const depth = new Map(order.map(id => [id, 1]))
  const previous = new Map()
  let tail = order[0]
  for (const id of order) {
    for (const edge of ranked.get(id) || []) {
      const next = depth.get(id) + 1
      if (next > (depth.get(edge.target) ?? 0)) {
        depth.set(edge.target, next)
        previous.set(edge.target, id)
        if (next > depth.get(tail)) tail = edge.target
      }
    }
    if ((depth.get(id) ?? 0) > (depth.get(tail) ?? 0)) tail = id
  }

  const nodes = []
  const seen = new Set()
  let current = tail
  while (current && !seen.has(current)) {
    seen.add(current)
    nodes.push(byId.get(current))
    current = previous.get(current)
  }
  return nodes.reverse().filter(Boolean)
}

/** 主流程以外的节点按连通分块。每块记下从主流程进来的第一条边，以及汇回主流程的边 */
function sideBlocks(units, forward, path) {
  const pathIds = new Set(path.map(node => node.id))
  const pathIndex = new Map(path.map((node, index) => [node.id, index]))
  const rest = units.filter(node => !pathIds.has(node.id))
  if (!rest.length) return []
  const restIds = new Set(rest.map(node => node.id))
  const inner = forward.filter(edge => restIds.has(edge.source) && restIds.has(edge.target))
  const ranked = rankedOuts(forward)
  const edgeOrder = new Map()
  let seq = 0
  for (const node of path) {
    for (const edge of ranked.get(node.id) || []) edgeOrder.set(edgeKey(edge), seq++)
  }
  const incomingRank = (edge) => (pathIndex.get(edge.source) ?? 0) * 100000
    + (edgeOrder.get(edgeKey(edge)) ?? 0)
  return connectedComponents(rest, inner).map((nodes) => {
    const ids = new Set(nodes.map(node => node.id))
    const incoming = forward
      .filter(edge => pathIds.has(edge.source) && ids.has(edge.target))
      .sort((a, b) => incomingRank(a) - incomingRank(b))
    const rejoins = forward
      .filter(edge => ids.has(edge.source) && pathIds.has(edge.target))
      .sort((a, b) => pathIndex.get(a.target) - pathIndex.get(b.target))
    return { nodes, attach: incoming[0] ?? null, rejoins }
  }).sort((a, b) => incomingRank(a.attach ?? { source: '', target: '' })
    - incomingRank(b.attach ?? { source: '', target: '' }))
}

function boxesOverlap(a, b) {
  return a.minX < b.minX + b.width && a.minX + a.width > b.minX
    && a.minY < b.minY + b.height && a.minY + a.height > b.minY
}

/**
 * 一个节点到下一张卡片的净空。出口 2 个、3 个以上各加一档（竖排 104 / 120，横排 140 / 170）。
 * 扇出层距已经留了分叉主干，出口文字只在自己比这一档更宽时再加，避免 2 个出口被抬到和 3 个一样。
 */
function segmentGap(direction, degree, labels) {
  const horizontal = isHorizontalDir(direction)
  const count = Math.max(degree, 1)
  let gap = fanoutRankSeparation(direction, count)
  for (const label of labels) {
    if (!label) continue
    gap = Math.max(gap, labelRankSeparation(label, horizontal, false))
  }
  return gap
}

/**
 * 主流程排成一条直线：竖排同一列，横排同一行。
 * 其余按挂接点分块放到旁边的下一层（竖排右侧、横排下方）。
 * 和已经放下的块重叠时沿交叉轴往外挪。汇回主流程时不够远就把后面的主流程往后推。
 */
function layoutMainColumn(units, forward, direction, marginx, marginy, splitWide) {
  if (!units.length) return false
  const path = mainPath(units, forward)
  if (!path.length) return false
  const horizontal = isHorizontalDir(direction)
  const byId = new Map(units.map(node => [node.id, node]))
  const flowSize = node => (horizontal ? getNodeSize(node).w : getNodeSize(node).h)
  const crossSize = node => (horizontal ? getNodeSize(node).h : getNodeSize(node).w)
  const flowOf = node => (horizontal ? node.position.x : node.position.y)
  const setFlow = (node, value) => {
    node.position = horizontal ? { ...node.position, x: value } : { ...node.position, y: value }
  }
  const outCount = new Map()
  const outLabels = new Map()
  for (const edge of forward) {
    outCount.set(edge.source, (outCount.get(edge.source) || 0) + 1)
    if (!outLabels.has(edge.source)) outLabels.set(edge.source, [])
    if (edge.label) outLabels.get(edge.source).push(edge.label)
  }
  const gapAfter = node => segmentGap(direction, outCount.get(node.id) || 0, outLabels.get(node.id) ?? [])
  const maxCross = Math.max(...path.map(crossSize))
  const crossOrigin = horizontal ? marginy : marginx
  const center = crossOrigin + maxCross / 2
  const pathIndex = new Map(path.map((node, index) => [node.id, index]))
  let flow = horizontal ? marginx : marginy
  for (const node of path) {
    const cross = center - crossSize(node) / 2
    node.position = horizontal ? { x: flow, y: cross } : { x: cross, y: flow }
    flow += flowSize(node) + gapAfter(node)
  }

  const { maxWidth, maxHeight } = typicalNodeSize(units)
  const laneGap = crossAxisSeparation(direction, 0, maxWidth, maxHeight)
  const mainCrossEnd = Math.max(...path.map(node => (horizontal ? node.position.y : node.position.x) + crossSize(node)))
  // 失败处理先占靠近主列的道，其他支路再往外排，失败节点不会被挤到远处、连线也不交叉
  const failureFirst = block => ((block.attach?.relations ?? []).includes('Failure') ? 0 : 1)
  const blocks = sideBlocks(units, forward, path)
    .map((block, index) => ({ block, index }))
    .sort((a, b) => failureFirst(a.block) - failureFirst(b.block) || a.index - b.index)
    .map(item => item.block)
  const placed = []
  const branchEnd = new Map()
  const shiftAfter = (index, delta) => {
    if (delta <= 0) return
    for (let cursor = index; cursor < path.length; cursor++) setFlow(path[cursor], flowOf(path[cursor]) + delta)
    for (const block of placed) {
      if (block.anchorIndex >= index) shiftNodes(block.nodes, horizontal ? delta : 0, horizontal ? 0 : delta)
    }
  }

  for (const block of blocks) {
    const innerIds = new Set(block.nodes.map(node => node.id))
    const inner = forward.filter(edge => innerIds.has(edge.source) && innerIds.has(edge.target))
    if (!layoutGraph(block.nodes, inner, direction, 0, 0, { splitWide })) return false
    const entryCross = mainCrossEnd + laneGap
    const merge = !block.attach && block.rejoins[0]
    let anchorIndex
    if (merge) {
      // 另一个入口汇入主流程：汇回源节点和汇入点的上一层同层，入口排成一行
      const source = byId.get(merge.source)
      const index = pathIndex.get(merge.target) ?? 0
      anchorIndex = Math.max(index - 1, 0)
      const sourceFlow = index > 0
        ? flowOf(path[index - 1])
        : flowOf(path[index]) - segmentGap(direction, outCount.get(source.id) || 1, []) - flowSize(source)
      const box = boundsOf(block.nodes)
      shiftNodes(
        block.nodes,
        horizontal ? sourceFlow - source.position.x : entryCross - box.minX,
        horizontal ? entryCross - box.minY : sourceFlow - source.position.y,
      )
      const start = horizontal ? boundsOf(block.nodes).minX : boundsOf(block.nodes).minY
      const origin = horizontal ? marginx : marginy
      if (start < origin) {
        shiftNodes(block.nodes, horizontal ? origin - start : 0, horizontal ? 0 : origin - start)
        shiftAfter(0, origin - start)
      }
    } else {
      const entry = (block.attach && byId.get(block.attach.target)) || block.nodes[0]
      const anchor = (block.attach && byId.get(block.attach.source)) || path[0]
      anchorIndex = pathIndex.get(anchor.id) ?? 0
      const entryFlow = flowOf(anchor) + flowSize(anchor) + gapAfter(anchor)
      shiftNodes(
        block.nodes,
        (horizontal ? entryFlow : entryCross) - entry.position.x,
        (horizontal ? entryCross : entryFlow) - entry.position.y,
      )
    }
    const siblingEnd = branchEnd.get(anchorIndex)
    if (siblingEnd != null) {
      const box = boundsOf(block.nodes)
      const start = horizontal ? box.minY : box.minX
      const need = siblingEnd + laneGap - start
      if (need > 0) shiftNodes(block.nodes, horizontal ? 0 : need, horizontal ? need : 0)
    }

    const obstacles = [
      ...path.map(node => boundsOf([node])),
      ...placed.map(item => boundsOf(item.nodes)),
    ]
    let guard = 0
    while (guard++ <= obstacles.length) {
      const box = boundsOf(block.nodes)
      const start = horizontal ? box.minY : box.minX
      const across = horizontal ? 'height' : 'width'
      let next = start
      let hit = false
      for (const other of obstacles) {
        if (!boxesOverlap(box, other)) continue
        hit = true
        next = Math.max(next, (horizontal ? other.minY : other.minX) + other[across] + laneGap)
      }
      if (!hit || next <= start) break
      shiftNodes(block.nodes, horizontal ? 0 : next - start, horizontal ? next - start : 0)
    }

    for (const edge of block.rejoins) {
      const target = byId.get(edge.target)
      const index = pathIndex.get(edge.target)
      if (!target || index == null || index <= anchorIndex) continue
      const gap = segmentGap(direction, outCount.get(edge.source) || 1, edge.label ? [edge.label] : [])
      const box = boundsOf(block.nodes)
      const blockEnd = horizontal ? box.minX + box.width : box.minY + box.height
      shiftAfter(index, blockEnd + gap - flowOf(target))
    }
    placed.push({ nodes: block.nodes, anchorIndex })
    if (failureFirst(block)) {
      const box = boundsOf(block.nodes)
      const end = horizontal ? box.minY + box.height : box.minX + box.width
      branchEnd.set(anchorIndex, Math.max(branchEnd.get(anchorIndex) ?? -Infinity, end))
    }
  }
  centerBranchParents(path, forward, byId, horizontal, units)
  centerMergeEntries(path, forward, byId, horizontal, units, laneGap)
  return true
}

/**
 * 几个入口（入度 0、只有一条出边）汇入主流程同一个节点时，入口排在同一行（横排同一列），
 * 整排以汇入节点的中线对称排开。汇入节点和后面的主流程不动。挪过去会压住其他卡片时保持原样。
 */
function centerMergeEntries(path, forward, byId, horizontal, obstacles, gap) {
  const inCount = new Map()
  const outCount = new Map()
  for (const edge of forward) {
    inCount.set(edge.target, (inCount.get(edge.target) || 0) + 1)
    outCount.set(edge.source, (outCount.get(edge.source) || 0) + 1)
  }
  const size = node => getNodeSize(node)
  const crossOf = node => (horizontal ? node.position.y : node.position.x)
  const crossSize = node => (horizontal ? size(node).h : size(node).w)
  const flowOf = node => (horizontal ? node.position.x : node.position.y)
  path.forEach((target, index) => {
    if (index === 0) return
    const head = path[index - 1]
    const sources = [...new Set(forward.filter(edge => edge.target === target.id).map(edge => edge.source))]
      .map(id => byId.get(id))
      .filter(Boolean)
    if (sources.length < 2 || !sources.includes(head)) return
    if (!sources.every(node => !inCount.get(node.id) && outCount.get(node.id) === 1)) return
    if (!sources.every(node => Math.abs(flowOf(node) - flowOf(head)) < 0.5)) return
    const row = [head, ...sources.filter(node => node !== head).sort((a, b) => crossOf(a) - crossOf(b))]
    const total = row.reduce((sum, node) => sum + crossSize(node), 0) + gap * (row.length - 1)
    let cursor = crossOf(target) + crossSize(target) / 2 - total / 2
    const next = row.map((node) => {
      const position = horizontal ? { ...node.position, y: cursor } : { ...node.position, x: cursor }
      cursor += crossSize(node) + gap
      return { node, position }
    })
    const ids = new Set(row.map(node => node.id))
    const hit = next.some(({ node, position }) => {
      const box = boundsOf([{ ...node, position }])
      return obstacles.some(other => !ids.has(other.id) && boxesOverlap(box, boundsOf([other])))
    })
    if (hit) return
    for (const { node, position } of next) node.position = position
  })
}

/**
 * 出口 2 个以上、且没有失败出口的节点，居中到下一层子节点的中间。
 * 它上面只有一个出口、直接连过来的主流程节点跟着对齐，连线保持竖直。
 * 挪过去会压住其他卡片时保持在主列。
 */
function centerBranchParents(path, forward, byId, horizontal, obstacles) {
  const outs = new Map()
  for (const edge of forward) {
    if (!outs.has(edge.source)) outs.set(edge.source, [])
    outs.get(edge.source).push(edge)
  }
  const crossCenter = node => {
    const size = getNodeSize(node)
    return horizontal ? node.position.y + size.h / 2 : node.position.x + size.w / 2
  }
  const tryCenter = (node, center, ignore) => {
    const size = getNodeSize(node)
    const cross = center - (horizontal ? size.h : size.w) / 2
    const position = horizontal ? { ...node.position, y: cross } : { ...node.position, x: cross }
    const box = boundsOf([{ ...node, position }])
    const hit = obstacles.some(other => other.id !== node.id && !ignore.has(other.id)
      && boxesOverlap(box, boundsOf([other])))
    if (hit) return false
    node.position = position
    return true
  }
  path.forEach((node, index) => {
    const edges = outs.get(node.id) ?? []
    if (edges.length < 2) return
    if (edges.some(edge => (edge.relations ?? []).includes('Failure'))) return
    const children = edges.map(edge => byId.get(edge.target)).filter(Boolean)
    if (children.length < 2) return
    const centers = children.map(crossCenter)
    const mid = (Math.min(...centers) + Math.max(...centers)) / 2
    if (!tryCenter(node, mid, new Set(children.map(child => child.id)))) return
    for (let cursor = index - 1; cursor >= 0; cursor--) {
      const above = path[cursor]
      const below = path[cursor + 1]
      const aboveOuts = outs.get(above.id) ?? []
      if (aboveOuts.length !== 1 || aboveOuts[0].target !== below.id) break
      if (!tryCenter(above, mid, new Set([below.id]))) break
    }
  })
}

/**
 * 回边不参与分层，回连交给连线路由在外侧绕。
 * 主流程排成一条直线，其余分块放在旁边的下一层。排不出时退回 Dagre。
 * 共用收尾节点先拿出去，主体排好后再放到尽头。
 */
function layoutScopeUnits(units, scopeEdges, direction, marginx, marginy, splitWide = false) {
  const { forward, order } = splitBackEdges(units, scopeEdges, direction)
  const sinks = findSharedSinks(units, forward)
  const sinkIds = new Set(sinks.map(node => node.id))
  const core = sinkIds.size ? units.filter(node => !sinkIds.has(node.id)) : units
  const coreEdges = sinkIds.size
    ? forward.filter(edge => !sinkIds.has(edge.source) && !sinkIds.has(edge.target))
    : forward
  const options = { order, splitWide }
  const laid = layoutMainColumn(core, coreEdges, direction, marginx, marginy, splitWide)
    || (core.length > 0 && layoutGraph(core, coreEdges, direction, marginx, marginy, options))
  if (laid && sinkIds.size) {
    placeSharedSinks(sinks, core, coreEdges, forward.filter(edge => sinkIds.has(edge.target)), direction)
    return true
  }
  if (laid) return true
  return layoutGraph(units, forward, direction, marginx, marginy, options)
}

function layoutDirectChildren(scopeId, children, edges, direction, hierarchy) {
  const units = children.filter(isLayoutableNode)
  if (!units.length) return

  const scopeEdges = getScopeEdges(scopeId, units, edges, hierarchy)
  const marginx = scopeId == null ? 45 : 0
  const marginy = scopeId == null ? 24 : 0
  // 宽扇出拆排只在外层做，分组内部保持 Dagre 的结果
  const splitWide = scopeId == null
  const components = connectedComponents(units, scopeEdges)
  if (components.length <= 1) {
    layoutScopeUnits(units, scopeEdges, direction, marginx, marginy, splitWide)
    return
  }

  const ordered = components
    .map(nodes => ({ nodes, key: componentOrderKey(nodes, direction) }))
    .sort((a, b) => a.key - b.key || String(a.nodes[0]?.id).localeCompare(String(b.nodes[0]?.id)))
  const laidOut = []
  for (const component of ordered) {
    const ids = new Set(component.nodes.map(node => node.id))
    const componentEdges = scopeEdges.filter(edge => ids.has(edge.source) && ids.has(edge.target))
    if (layoutScopeUnits(component.nodes, componentEdges, direction, 0, 0, splitWide)) {
      laidOut.push(component.nodes)
    }
  }
  const gap = isHorizontalDir(direction) ? 72 : 64
  packComponents(laidOut, direction, marginx, marginy, gap)
}

/** 组内回连所需的留白，与默认的 GROUP_PAD_* 逐边取大 */
function groupPadding(children, scopeEdges, direction) {
  const rects = children.map((node) => {
    const { w, h } = getNodeSize(node, nodeSizeFallback(node))
    const left = node.position?.x ?? 0
    const top = node.position?.y ?? 0
    return { id: node.id, left, top, right: left + w, bottom: top + h }
  })
  const insets = getGroupLoopInsets({ rects, edges: scopeEdges, vertical: !isHorizontalDir(direction) })
  return {
    top: Math.max(GROUP_PAD_TOP, insets.top),
    right: Math.max(GROUP_PAD_X, insets.right),
    bottom: Math.max(GROUP_PAD_BOTTOM, insets.bottom),
    left: Math.max(GROUP_PAD_X, insets.left),
  }
}

function clampOffset(centered, min, max) {
  return Math.min(Math.max(centered, min), Math.max(min, max))
}

function fitGroupToChildren(group, children, padding = {
  top: GROUP_PAD_TOP,
  right: GROUP_PAD_X,
  bottom: GROUP_PAD_BOTTOM,
  left: GROUP_PAD_X,
}) {
  const current = getNodeSize(group, {
    width: GROUP_MIN_WIDTH,
    height: GROUP_MIN_HEIGHT,
  })
  if (!children.length) {
    setNodeSize(
      group,
      Math.max(current.w, GROUP_MIN_WIDTH),
      Math.max(current.h, GROUP_MIN_HEIGHT),
    )
    return
  }

  const rects = children.map(node => {
    const { w, h } = getNodeSize(node, nodeSizeFallback(node))
    return {
      node,
      x: node.position?.x ?? 0,
      y: node.position?.y ?? 0,
      w,
      h,
    }
  })

  const minX = Math.min(...rects.map(rect => rect.x))
  const minY = Math.min(...rects.map(rect => rect.y))
  const maxX = Math.max(...rects.map(rect => rect.x + rect.w))
  const maxY = Math.max(...rects.map(rect => rect.y + rect.h))
  const contentW = maxX - minX
  const groupW = Math.max(Math.round(contentW + padding.left + padding.right), GROUP_MIN_WIDTH)
  const contentH = maxY - minY
  const groupH = Math.max(Math.round(contentH + padding.top + padding.bottom), GROUP_MIN_HEIGHT)
  // 内容比最小尺寸小时居中，但每一边都不少于各自的留白
  const offsetX = clampOffset(Math.round((groupW - contentW) / 2), padding.left, groupW - contentW - padding.right) - minX
  const offsetY = clampOffset(Math.round((groupH - contentH) / 2), padding.top, groupH - contentH - padding.bottom) - minY
  for (const rect of rects) {
    rect.node.position = {
      x: rect.x + offsetX,
      y: rect.y + offsetY,
    }
  }
  setNodeSize(
    group,
    groupW,
    groupH,
  )
}

/** 批注与被说明节点之间的最小净空 */
const DECORATION_GAP = 24

function nodeRect(node) {
  const { w, h } = getNodeSize(node, nodeSizeFallback(node))
  const x = node.position?.x ?? 0
  const y = node.position?.y ?? 0
  const top = isGroupType(node) ? y - GROUP_TITLE_OVERHANG : y
  return { x, y: top, w, h: h + (y - top) }
}

function rectDistance(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(dx, dy)
}

function rectsOverlap(a, b, gap) {
  return a.x < b.x + b.w + gap
    && a.x + a.w + gap > b.x
    && a.y < b.y + b.h + gap
    && a.y + a.h + gap > b.y
}

/** 批注 / 文本跟随离它最近的节点，记下相对该节点的偏移。 */
function anchorDecorations(decorations, units) {
  if (!decorations.length || !units.length) return []
  return decorations.map((node) => {
    const rect = nodeRect(node)
    let anchor = units[0]
    let best = Infinity
    for (const unit of units) {
      const distance = rectDistance(rect, nodeRect(unit))
      if (distance < best) {
        best = distance
        anchor = unit
      }
    }
    return {
      node,
      anchor,
      dx: (node.position?.x ?? 0) - (anchor.position?.x ?? 0),
      dy: (node.position?.y ?? 0) - (anchor.position?.y ?? 0),
    }
  })
}

/**
 * 跟着锚点节点移动；落在节点上时沿交叉轴（竖排左右、横排上下）挪到最近的空位，
 * 不挡主链，也不会被推过一整列节点。
 */
/** 节点会按 Dagre 重排到新坐标，批注先跟回原来旁边的节点，避免分组补边距后一轮轮下移。 */
function restoreAnchoredPositions(anchors) {
  for (const item of anchors) {
    item.node.position = {
      x: (item.anchor.position?.x ?? 0) + item.dx,
      y: (item.anchor.position?.y ?? 0) + item.dy,
    }
  }
}

function placeDecorations(anchors, units, direction) {
  if (!anchors.length) return 0
  const horizontal = isHorizontalDir(direction)
  const axis = horizontal ? 'y' : 'x'
  const placed = []
  let moved = 0
  for (const item of anchors) {
    const { node, anchor } = item
    node.position = {
      x: (anchor.position?.x ?? 0) + item.dx,
      y: (anchor.position?.y ?? 0) + item.dy,
    }
    const obstacles = [...units, ...placed].map(nodeRect)
    const rect = nodeRect(node)
    const isFree = (value) => {
      const probe = { ...rect, [axis]: value }
      return !obstacles.some(box => rectsOverlap(probe, box, DECORATION_GAP))
    }
    const current = rect[axis]
    if (!isFree(current)) {
      const size = horizontal ? rect.h : rect.w
      const candidates = obstacles.flatMap(box => (horizontal
        ? [box.y - DECORATION_GAP - size, box.y + box.h + DECORATION_GAP]
        : [box.x - DECORATION_GAP - size, box.x + box.w + DECORATION_GAP]))
      const best = candidates
        .filter(isFree)
        .sort((a, b) => Math.abs(a - current) - Math.abs(b - current))[0]
      if (best != null) {
        node.position = { ...node.position, [axis]: best }
        moved += 1
      }
    }
    placed.push(node)
  }
  return moved
}

const COMMENT_TYPES = new Set(['comment', 'notes'])

function isCommentDecoration(node) {
  return COMMENT_TYPES.has(node?.type)
}

function contentBounds(rects) {
  const x = Math.min(...rects.map(rect => rect.x))
  const y = Math.min(...rects.map(rect => rect.y))
  const right = Math.max(...rects.map(rect => rect.x + rect.w))
  const bottom = Math.max(...rects.map(rect => rect.y + rect.h))
  return { x, y, w: right - x, h: bottom - y, right, bottom }
}

/**
 * 在节点外框内部，从左上角找第一块不压住节点的位置。
 * 不放到外框左边。放不下时返回 null，改由外侧落位，避免盖住节点。
 */
function upperLeftInside(width, height, bounds, isFree) {
  const x0 = bounds.x
  const y0 = bounds.y
  const limitX = Math.max(x0, bounds.right - width)
  const limitY = Math.max(y0, bounds.bottom - height)
  if (isFree(x0, y0)) {
    return { x: x0, y: y0 }
  }
  const step = 24
  for (let y = y0; y <= limitY; y += step) {
    for (let x = x0; x <= limitX; x += step) {
      if (isFree(x, y)) {
        return { x, y }
      }
    }
  }
  return null
}

/**
 * 节点范围里放不下时，贴着外框外侧放：竖排在右侧，横排在下侧。
 * 多条批注沿流程方向接着排，分组会随之撑开。
 */
function placeOutsideContent(width, height, bounds, occupied, direction) {
  const horizontal = isHorizontalDir(direction)
  let x = horizontal ? bounds.x : bounds.right + DECORATION_GAP
  let y = horizontal ? bounds.bottom + DECORATION_GAP : bounds.y
  let guard = 0
  while (guard < 16) {
    const blocked = occupied.filter(box => rectsOverlap({ x, y, w: width, h: height }, box, DECORATION_GAP))
    if (!blocked.length) break
    if (horizontal) {
      x = Math.max(...blocked.map(box => box.x + box.w)) + DECORATION_GAP
    } else {
      y = Math.max(...blocked.map(box => box.y + box.h)) + DECORATION_GAP
    }
    guard += 1
  }
  return { x: Math.round(x), y: Math.round(y) }
}

/**
 * 批注优先放进节点范围左上角已有的空白，多条时继续往右下找。
 * 空白放不下时放到节点外侧，不盖住节点，也不伸出外框的左边和上边。
 */
function placeCommentsInBlank(comments, units, blockers, direction = 'TB') {
  if (!comments.length || !units.length) return 0
  let moved = 0
  const occupied = [...units.map(nodeRect), ...blockers.map(nodeRect)]
  const bounds = contentBounds(units.map(nodeRect))
  const ordered = [...comments].sort((a, b) => (
    (a.position?.y ?? 0) - (b.position?.y ?? 0)
    || (a.position?.x ?? 0) - (b.position?.x ?? 0)
    || String(a.id).localeCompare(String(b.id))
  ))
  for (const node of ordered) {
    const { w, h } = getNodeSize(node, nodeSizeFallback(node))
    const isFree = (x, y) => {
      const probe = { x, y, w, h }
      return !occupied.some(box => rectsOverlap(probe, box, DECORATION_GAP))
    }
    const spot = upperLeftInside(w, h, bounds, isFree)
      ?? placeOutsideContent(w, h, bounds, occupied, direction)
    const x = Math.round(spot.x)
    const y = Math.round(spot.y)
    if ((node.position?.x ?? 0) !== x || (node.position?.y ?? 0) !== y) moved += 1
    node.position = { x, y }
    occupied.push(nodeRect(node))
  }
  return moved
}

/** 组内文字靠左：顶边与组内节点对齐，宽高保持原样。 */
function placeGroupCommentsLeft(decorations, units) {
  if (!decorations.length || !units.length) return 0
  let moved = 0
  let minX = Infinity
  let minY = Infinity
  for (const unit of units) {
    const rect = nodeRect(unit)
    if (rect.x < minX) minX = rect.x
    if (rect.y < minY) minY = rect.y
  }
  let cursorY = minY
  for (const node of decorations) {
    const { w, h } = getNodeSize(node, nodeSizeFallback(node))
    const x = minX - DECORATION_GAP - w
    if ((node.position?.x ?? 0) !== x || (node.position?.y ?? 0) !== cursorY) moved += 1
    node.position = { x, y: cursorY }
    cursorY += h + DECORATION_GAP
  }
  return moved
}

/**
 * 按作用域递归布局：每个 group 先递归布局直接子节点，再作为代理参与父层 Dagre。
 * 批注优先放进节点范围里的空白；放不下就贴在节点外侧，分组随之撑开。文字节点仍跟随锚点或靠左。
 * 分组只改尺寸和子节点坐标，自身 position 不变。
 * 各层都不折行，回边不参与分层；宽扇出拆排只在外层做。
 */
function createScopeLayout(list, edgeList, direction, stats) {
  const hierarchy = createHierarchy(list)
  const visited = new Set()

  function layoutScope(scopeId) {
    if (scopeId && visited.has(scopeId)) return
    if (scopeId) visited.add(scopeId)
    const children = hierarchy.childrenByParent.get(scopeId || null) || []
    for (const child of children) {
      if (child.type === 'group') layoutScope(child.id)
    }
    const layoutable = children.filter(isLayoutableNode)
    const decorations = children.filter(node => !isLayoutableNode(node))
    const comments = decorations.filter(isCommentDecoration)
    const others = decorations.filter(node => !isCommentDecoration(node))
    const anchors = scopeId ? [] : anchorDecorations(others, layoutable)
    const commentAnchors = anchorDecorations(comments, layoutable)
    layoutDirectChildren(scopeId, children, edgeList, direction, hierarchy)
    restoreAnchoredPositions(commentAnchors)
    const scopeEdges = getScopeEdges(scopeId, layoutable, edgeList, hierarchy)
    stats.decorations += scopeId
      ? placeGroupCommentsLeft(others, layoutable)
      : placeDecorations(anchors, layoutable, direction)
    stats.decorations += placeCommentsInBlank(comments, layoutable, others, direction)
    if (scopeId) {
      const group = hierarchy.byId.get(scopeId)
      if (group) {
        fitGroupToChildren(group, children, groupPadding(layoutable, scopeEdges, direction))
        stats.groups += 1
      }
    }
  }

  return { hierarchy, layoutScope }
}

/** 用户主动自动布局：整张画布重新排布。 */
function doApplyLayout(
  nodes,
  edges,
  direction = 'TB',
  sourcePosition = 'bottom',
  targetPosition = 'top',
) {
  const stats = { groups: 0, decorations: 0 }
  if (!Array.isArray(nodes)) return stats
  const list = nodes
  const edgeList = Array.isArray(edges) ? edges : []
  const { layoutScope } = createScopeLayout(list, edgeList, direction, stats)
  layoutScope(null)
  for (const node of list) {
    setHandlePositions(node, direction, sourcePosition, targetPosition)
  }
  return stats
}

function groupAncestors(groupId, hierarchy) {
  const ancestors = []
  const seen = new Set([groupId])
  let parentId = hierarchy.parentOf.get(groupId)
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    ancestors.push(hierarchy.byId.get(parentId))
    parentId = hierarchy.parentOf.get(parentId)
  }
  return ancestors
}

function groupDescendants(groupId, hierarchy) {
  const result = []
  const stack = [groupId]
  const seen = new Set(stack)
  while (stack.length) {
    for (const child of hierarchy.childrenByParent.get(stack.pop()) || []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      result.push(child)
      if (isGroupType(child)) stack.push(child.id)
    }
  }
  return result
}

/**
 * 只重新排列某个分组（含嵌套子分组）内的节点：分组左上角不动，尺寸按内容重算。
 * 分组外的节点不动；祖先分组装不下时只向右、向下放大，不缩小也不移动。
 * 与整图自动布局时该分组的样子一致。
 */
function doApplyGroupLayout(
  nodes,
  edges,
  groupId,
  direction = 'TB',
  sourcePosition = 'bottom',
  targetPosition = 'top',
) {
  const stats = { groups: 0, decorations: 0 }
  if (!Array.isArray(nodes)) return stats
  const list = nodes
  const edgeList = Array.isArray(edges) ? edges : []
  const { hierarchy, layoutScope } = createScopeLayout(list, edgeList, direction, stats)
  const group = hierarchy.byId.get(groupId)
  if (!isGroupType(group)) return stats

  const ancestors = groupAncestors(groupId, hierarchy)
  layoutScope(groupId)

  let child = group
  for (const parent of ancestors) {
    const current = getNodeSize(parent, nodeSizeFallback(parent))
    const { w, h } = getNodeSize(child, nodeSizeFallback(child))
    const width = Math.max(current.w, Math.ceil((child.position?.x ?? 0) + w + GROUP_PAD_X))
    const height = Math.max(current.h, Math.ceil((child.position?.y ?? 0) + h + GROUP_PAD_BOTTOM))
    if (width === current.w && height === current.h) break
    setNodeSize(parent, width, height)
    child = parent
  }

  for (const node of groupDescendants(groupId, hierarchy)) {
    setHandlePositions(node, direction, sourcePosition, targetPosition)
  }
  return stats
}

// ---------------------------------------------------------------------------
// 命令行
// ---------------------------------------------------------------------------

const MIN_X = 40
const MIN_Y = 24
const USAGE = 'usage: node scripts/layout.mjs flow.json [--direction TB|LR] [--group <分组 id>] [-o out.json] [--check]'

function fail(message, code = 3) {
  process.stderr.write(`layout: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const args = { file: null, out: null, direction: null, group: null, check: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') args.check = true
    else if (arg === '-o' || arg === '--out') args.out = argv[++i]
    else if (arg === '--direction' || arg === '-d') args.direction = String(argv[++i] || '').toUpperCase()
    else if (arg === '--group' || arg === '-g') args.group = argv[++i] || ''
    else if (arg === '-h' || arg === '--help') {
      process.stdout.write(`${USAGE}\n`)
      process.exit(0)
    } else if (!args.file) args.file = arg
    else fail(`多余的参数: ${arg}`)
  }
  if (!args.file) fail(`缺少 flow.json 路径。${USAGE}`)
  if (args.direction && !['TB', 'LR'].includes(args.direction)) fail('--direction 只能是 TB 或 LR')
  if (args.group === '') fail('--group 后面要跟分组框的 id')
  return args
}

/** 排版前先拦下会让控制台画错的结构。 */
function checkGraph(nodes, edges) {
  const problems = []
  const byId = new Map()
  for (const node of nodes) {
    if (!node?.id) problems.push('有节点缺少 id')
    else if (byId.has(node.id)) problems.push(`节点 id 重复: ${node.id}`)
    else byId.set(node.id, node)
  }
  for (const node of nodes) {
    if (!node?.parentNode) continue
    const parent = byId.get(node.parentNode)
    if (!parent) problems.push(`${node.id} 的 parentNode 指向不存在的节点 ${node.parentNode}`)
    else if (parent.type !== 'group') problems.push(`${node.id} 的 parentNode ${node.parentNode} 不是分组框（type 应为 "group"）`)
  }
  for (const edge of edges) {
    for (const end of ['source', 'target']) {
      const node = byId.get(edge?.[end])
      if (!node) problems.push(`边 ${edge?.id ?? '?'} 的 ${end} 指向不存在的节点 ${edge?.[end]}`)
      else if (node.type === 'group') problems.push(`边 ${edge.id ?? '?'} 连到了分组框 ${node.id}，应连组内业务节点`)
      else if (DECORATION_TYPES.has(node.type)) problems.push(`边 ${edge.id ?? '?'} 连到了批注 ${node.id}，批注不连线`)
    }
  }
  return problems
}

function snapshot(node) {
  return JSON.stringify([
    node.position?.x, node.position?.y,
    node.sourcePosition, node.targetPosition,
    node.type === 'group' ? [node.style?.width, node.style?.height] : null,
  ])
}

function shiftTopLevelIntoView(nodes) {
  const ids = new Set(nodes.map(node => node.id))
  const topLevel = nodes.filter(node => !(node.parentNode && ids.has(node.parentNode)))
  if (!topLevel.length) return
  const minX = Math.min(...topLevel.map(node => node.position?.x ?? 0))
  const minY = Math.min(...topLevel.map(node => node.position?.y ?? 0))
  const dx = minX < MIN_X ? MIN_X - minX : 0
  const dy = minY < MIN_Y ? MIN_Y - minY : 0
  shiftNodes(topLevel, dx, dy)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  let text
  try {
    text = readFileSync(args.file, 'utf8')
  } catch (error) {
    fail(`读不到 ${args.file}: ${error.message}`)
  }
  let flow
  try {
    flow = JSON.parse(text)
  } catch (error) {
    fail(`${args.file} 不是合法 JSON: ${error.message}`)
  }
  if (!flow || !Array.isArray(flow.nodes)) fail('顶层缺少 nodes 数组（要传画布 JSON，而不是整个草稿响应）')
  const edges = Array.isArray(flow.edges) ? flow.edges : []

  const problems = checkGraph(flow.nodes, edges)
  if (problems.length) fail(`图结构有问题，先修再排版:\n  - ${problems.join('\n  - ')}`)

  if (args.group != null) {
    const group = flow.nodes.find(node => node.id === args.group)
    if (!group) fail(`找不到分组框 ${args.group}`)
    if (group.type !== 'group') fail(`${args.group} 不是分组框（type 应为 "group"）`)
    if (args.direction && args.direction !== (flow.direction || 'TB')) {
      fail('--group 只排组内，沿用画布的 direction；要改方向就去掉 --group 整图重排')
    }
  }

  const direction = args.direction || (['TB', 'LR'].includes(flow.direction) ? flow.direction : 'TB')
  const before = new Map(flow.nodes.map(node => [node.id, snapshot(node)]))
  const sizeKeys = new Map(flow.nodes.map(node => [node.id, {
    width: Object.hasOwn(node, 'width'),
    height: Object.hasOwn(node, 'height'),
    dimensions: Object.hasOwn(node, 'dimensions'),
  }]))
  for (const node of flow.nodes) {
    node.position = { x: node.position?.x ?? 0, y: node.position?.y ?? 0 }
  }

  const sourcePosition = direction === 'LR' ? 'right' : 'bottom'
  const targetPosition = direction === 'LR' ? 'left' : 'top'
  let stats
  if (args.group != null) {
    stats = doApplyGroupLayout(flow.nodes, edges, args.group, direction, sourcePosition, targetPosition)
  } else {
    stats = doApplyLayout(flow.nodes, edges, direction, sourcePosition, targetPosition)
    shiftTopLevelIntoView(flow.nodes)
  }

  // 控制台保存时只留 position 与分组 style；临时宽高不写回，否则会把卡片锁死在兜底尺寸
  for (const node of flow.nodes) {
    const had = sizeKeys.get(node.id)
    if (!had.dimensions) delete node.dimensions
    if (!had.width) delete node.width
    if (!had.height) delete node.height
  }

  const directionChanged = flow.direction !== direction
  flow.direction = direction
  if (!flow.errors || typeof flow.errors !== 'object') flow.errors = {}
  const moved = flow.nodes.filter(node => before.get(node.id) !== snapshot(node)).length
  const scope = args.group != null ? `分组 ${args.group}` : `${flow.nodes.length} 个节点`
  const summary = `layout ${direction}: ${scope}，${moved} 个有变化，`
    + `${stats.groups} 个分组重算尺寸，${stats.decorations} 张批注挪动`

  if (args.check) {
    if (moved || directionChanged) {
      process.stdout.write(`${summary}。坐标与自动排版不一致，去掉 --check 重新运行。\n`)
      process.exit(1)
    }
    process.stdout.write(`${summary}。已是自动排版结果。\n`)
    return
  }

  writeFileSync(args.out || args.file, `${JSON.stringify(flow, null, 2)}\n`)
  process.stdout.write(`${summary}。已写入 ${args.out || args.file}\n`)
}

main()
