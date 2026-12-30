/** CLI 1.6 的会话地址含短期令牌。解析时即屏蔽，避免异常响应进入文件、摘要或验收证据。 */
export function redactSession(key, value) {
  if (/^wsUrl$/i.test(key)) return '[已隐藏]'
  return typeof value === 'string' ? value.replace(/wss?:\/\/[^\s"'<>]+/gi, '[已隐藏 WebSocket 地址]') : value
}

export function terminalEvent(data) {
  return Array.isArray(data?.events)
    ? data.events.find(event => /^workflow\.(completed|failed|canceled|timeout)$/.test(event?.action))
    : undefined
}

/** ok 只代表命令成功。旧版只有聚合结果，1.6 的终态原因也可能是服务端给出的自由文本。 */
export function runProblem(data) {
  const end = terminalEvent(data)
  const reason = data?.reason ?? end?.action ?? '未确认成功'
  if (end?.action === 'workflow.timeout' || /^(workflow\.)?timeout$/.test(reason)) return '试跑超时'
  if (end?.action === 'workflow.canceled' || /^(workflow\.)?canceled$/.test(reason)) return '试跑已取消'
  if (data?.success !== true || end?.action === 'workflow.failed' || end?.data?.success === false
      || /^(workflow\.)?failed$/.test(reason)) return `试跑没有成功（${reason}）`
  if (!end && Array.isArray(data.events) && data.events.some(event => /^node\.running\./.test(event?.action))) return '没有收到流程终态'
  return null
}

/** 截断的数组、长文本及受影响的父子字段不能作为完整值验收。 */
export function incompletePath(payload, path) {
  if (payload?.__truncated !== true) return false
  if (!Array.isArray(payload.__limits) || !payload.__limits.length) return true
  const field = path.replace(/^msg\./, '')
  return payload.__limits.some(limit => {
    const cut = String(limit?.__path ?? '').replace(/\[(\d+)\]/g, '.$1')
    return !cut || field === cut || field.startsWith(`${cut}.`) || cut.startsWith(`${field}.`)
  })
}
