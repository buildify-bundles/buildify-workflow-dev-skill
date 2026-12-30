/** 从一组入口沿边查可达节点。验收时排除明确不应执行的节点。 */
export function reachableIds(flow, roots, excluded = new Set()) {
  const targets = new Map()
  for (const edge of flow.edges ?? []) {
    if (!targets.has(edge.source)) targets.set(edge.source, [])
    targets.get(edge.source).push(edge.target)
  }
  const seen = new Set(roots.filter(id => !excluded.has(id)))
  for (const id of seen) {
    for (const target of targets.get(id) ?? []) {
      if (!excluded.has(target)) seen.add(target)
    }
  }
  return seen
}

export function waitsForResponse(node) {
  const data = node?.data ?? {}
  if (!data.isTrigger) return false
  const mode = data.parameters?.responseMode ?? (data.name === 'WebhookTriggerNode' ? 'WebhookNode' : null)
  return mode === 'WebhookNode'
}

/** 只检查结构。分支条件、批次数和循环是否推进仍需结合业务核对。 */
export function pathWarnings(flow) {
  const nodes = flow.nodes.filter(node => node.data?.name && !node.data.isLayoutNode && node.type !== 'group')
  const triggers = nodes.filter(node => node.data.isTrigger)
  if (!nodes.length) return []
  if (!triggers.length) return [{ where: '画布', message: '缺少触发器，检查流程入口' }]
  const warnings = []
  const label = node => node.data.summary || node.data.name
  const reachable = reachableIds(flow, triggers.map(node => node.id))
  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      warnings.push({ where: `节点 ${node.id}（${label(node)}）`, message: '从任何触发器都无法到达，检查遗漏的连线或移除多余节点' })
    }
  }

  const waiting = triggers.filter(waitsForResponse)
  if (!waiting.length) return warnings
  // 应答后的动作无需再应答。反向遍历还能找到每个出口都有连线、却无法离开的一整段环。
  const responses = nodes.filter(node => node.data.name === 'WebhookResponseNode').map(node => node.id)
  const stops = new Set(responses)
  const edges = (flow.edges ?? []).filter(edge => !stops.has(edge.source))
  const beforeReply = reachableIds({ edges }, waiting.map(node => node.id))
  const reverse = edges.map(({ source, target }) => ({ source: target, target: source }))
  const canReply = reachableIds({ edges: reverse }, responses)
  const stuck = nodes.filter(node => beforeReply.has(node.id) && !canReply.has(node.id))
  if (stuck.length) {
    warnings.push({ where: '等待应答的接口', message: `这些节点没有通往 Webhook 应答的路径：${stuck.map(label).join('、')}。检查分支终点和循环出口` })
  }
  return warnings
}
