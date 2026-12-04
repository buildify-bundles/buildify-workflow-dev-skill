/**
 * 画布可读性检查，build.mjs 和 check.mjs 共用。
 *
 * 收口节点：入边多于 1 条，且是 WebhookResponseNode，或所有入边都只带 Failure 出口。
 * 交叉：执行节点按绝对坐标取锚点（TB 底边中点 → 顶边中点，LR 右边中点 → 左边中点）连直线，
 * 只数正向边、不共端点的两两相交。控制台画的是曲线，这里是估算。
 */

const NODE_WIDTH = 190
const NODE_HEIGHT = 58
const DECORATION_TYPES = new Set(['text', 'comment', 'notes'])
const TOP_EDGES = 3

const isExecNode = node => node?.id && node.type !== 'group' && !DECORATION_TYPES.has(node.type)

export function nodeLabel(node) {
  return node?.data?.summary || node?.data?.name || node?.id || '?'
}

function relationNames(edge) {
  return (Array.isArray(edge?.data?.relations) ? edge.data.relations : []).map(rel => rel?.name).filter(Boolean)
}

/** 返回 [{ node, sources: [node] }]，按画布顺序。 */
export function mergeNodes(flow) {
  const byId = new Map((flow.nodes ?? []).map(node => [node.id, node]))
  const incoming = new Map()
  for (const edge of flow.edges ?? []) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    incoming.get(edge.target).push(edge)
  }
  const result = []
  for (const node of flow.nodes ?? []) {
    const edges = incoming.get(node.id) ?? []
    if (!isExecNode(node) || edges.length < 2) continue
    const failureOnly = edges.every(edge => {
      const names = relationNames(edge)
      return names.length && names.every(name => name === 'Failure')
    })
    if (node.data?.name !== 'WebhookResponseNode' && !failureOnly) continue
    result.push({ node, sources: edges.map(edge => byId.get(edge.source)).filter(Boolean) })
  }
  return result
}

function dim(value) {
  const number = typeof value === 'number' ? value : parseFloat(String(value ?? '').replace(/px$/i, ''))
  return Number.isFinite(number) && number > 0 ? number : 0
}

function boxes(flow) {
  const byId = new Map((flow.nodes ?? []).map(node => [node.id, node]))
  const result = new Map()
  for (const node of flow.nodes ?? []) {
    if (!isExecNode(node)) continue
    let x = node.position?.x ?? 0
    let y = node.position?.y ?? 0
    const seen = new Set([node.id])
    let parentId = node.parentNode
    while (parentId && !seen.has(parentId) && byId.has(parentId)) {
      seen.add(parentId)
      const parent = byId.get(parentId)
      x += parent.position?.x ?? 0
      y += parent.position?.y ?? 0
      parentId = parent.parentNode
    }
    const w = dim(node.dimensions?.width) || dim(node.style?.width) || dim(node.width) || NODE_WIDTH
    const h = dim(node.dimensions?.height) || dim(node.style?.height) || dim(node.height) || NODE_HEIGHT
    result.set(node.id, { x, y, w, h })
  }
  return result
}

function orient(a, b, c) {
  const value = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  return Math.abs(value) < 1e-9 ? 0 : Math.sign(value)
}

function intersects(p1, p2, q1, q2) {
  const d1 = orient(q1, q2, p1)
  const d2 = orient(q1, q2, p2)
  const d3 = orient(p1, p2, q1)
  const d4 = orient(p1, p2, q2)
  return d1 * d2 < 0 && d3 * d4 < 0
}

/**
 * 返回 { total, edges: [{ edge, count }] }（按交叉次数从多到少），坐标还没排过时返回 null。
 * 两张执行节点落在同一点就当作没排过。
 */
export function crossings(flow) {
  const box = boxes(flow)
  const spots = new Set()
  for (const { x, y } of box.values()) {
    const spot = `${Math.round(x)},${Math.round(y)}`
    if (spots.has(spot)) return null
    spots.add(spot)
  }
  const lr = flow.direction === 'LR'
  const segments = []
  for (const edge of flow.edges ?? []) {
    const s = box.get(edge.source)
    const t = box.get(edge.target)
    if (!s || !t || edge.source === edge.target) continue
    if (lr ? t.x <= s.x : t.y <= s.y) continue
    const from = lr ? { x: s.x + s.w, y: s.y + s.h / 2 } : { x: s.x + s.w / 2, y: s.y + s.h }
    const to = lr ? { x: t.x, y: t.y + t.h / 2 } : { x: t.x + t.w / 2, y: t.y }
    segments.push({ edge, from, to, count: 0 })
  }
  let total = 0
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i]
      const b = segments[j]
      const ends = new Set([a.edge.source, a.edge.target])
      if (ends.has(b.edge.source) || ends.has(b.edge.target)) continue
      if (!intersects(a.from, a.to, b.from, b.to)) continue
      total += 1
      a.count += 1
      b.count += 1
    }
  }
  const edges = segments.filter(item => item.count).sort((a, b) => b.count - a.count).map(({ edge, count }) => ({ edge, count }))
  return { total, edges }
}

/** 收口节点的 WARNING：[{ where, message }]。 */
export function mergeWarnings(flow) {
  return mergeNodes(flow).map(({ node, sources }) => ({
    where: `节点 ${node.id}（${nodeLabel(node)}）`,
    message: `收口节点：${sources.length} 条入边汇到这里（来源：${sources.map(nodeLabel).join('、')}）。`
      + '应答和失败收尾只接一条入边：spec 里给它写 "perSource": true 让 build 按来源克隆，或各支路复制一份',
  }))
}

/**
 * 交叉的 WARNING：超过 maxCrossings，或给了 baseline 且比底稿多时报。
 * baseline 是底稿的 crossings() 结果（可为 null）。坐标没排过时不报。
 */
export function crossingWarnings(flow, { maxCrossings = 0, baseline = null } = {}) {
  const result = crossings(flow)
  if (!result) return []
  const more = baseline ? result.total - baseline.total : 0
  if (result.total <= maxCrossings && more <= 0) return []
  const byId = new Map((flow.nodes ?? []).map(node => [node.id, node]))
  const top = result.edges.slice(0, TOP_EDGES)
    .map(({ edge, count }) => `${nodeLabel(byId.get(edge.source))} → ${nodeLabel(byId.get(edge.target))}（${count} 处）`)
    .join('、')
  const versus = more > 0 ? `，比底稿多 ${more} 处` : ''
  return [{
    where: '画布',
    message: `连线交叉约 ${result.total} 处（按坐标估算，阈值 ${maxCrossings}${versus}）。交叉最多的边：${top}。`
      + '收口节点按来源拆开、支路复制一份，或调整边的先后让分支不交叉',
  }]
}
