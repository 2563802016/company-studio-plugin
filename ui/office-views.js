export const POLICY_META = {
  report_to_boss: { short: '汇报老板' },
  auto_handoff: { short: '直交下一棒' },
  cc_and_handoff: { short: '抄送并直交' }
}

export const HAIR_STYLES = [
  { id: 'bob', label: '波波头' },
  { id: 'bun', label: '丸子头' },
  { id: 'short', label: '短发' },
  { id: 'ponytail', label: '马尾' },
  { id: 'spiky', label: '刺猬头' }
]

export const ACCESSORIES = [
  { id: 'none', label: '无' },
  { id: 'glasses', label: '眼镜' },
  { id: 'beret', label: '贝雷帽' },
  { id: 'headphones', label: '耳机' },
  { id: 'mic', label: '耳麦' }
]

export const LOOK_SWATCHES = [
  { outfitColor: '#7cb5ec', chairColor: '#74a8dc', hairColor: '#2e2c2f', hairStyle: 'bob', accessory: 'glasses' },
  { outfitColor: '#f2a2ba', chairColor: '#e895ae', hairColor: '#7a4b2a', hairStyle: 'bun', accessory: 'beret' },
  { outfitColor: '#6b9be0', chairColor: '#5c8bd0', hairColor: '#252830', hairStyle: 'short', accessory: 'headphones' },
  { outfitColor: '#b592e3', chairColor: '#a682d6', hairColor: '#4a3560', hairStyle: 'ponytail', accessory: 'none' },
  { outfitColor: '#6ec49e', chairColor: '#5eb58f', hairColor: '#4f3a2c', hairStyle: 'bun', accessory: 'none' },
  { outfitColor: '#8d929c', chairColor: '#7d828c', hairColor: '#262426', hairStyle: 'spiky', accessory: 'glasses' },
  { outfitColor: '#f0a672', chairColor: '#e09662', hairColor: '#3a2b22', hairStyle: 'short', accessory: 'mic' },
  { outfitColor: '#6cc0d9', chairColor: '#5cb0c9', hairColor: '#2c3a47', hairStyle: 'bob', accessory: 'none' }
]

const DECISION_META = {
  pending: { label: '待处理', cls: 'pending' },
  replied: { label: '已回复', cls: 'replied' },
  forwarded: { label: '已转交', cls: 'forwarded' },
  acknowledged: { label: '已阅', cls: 'ack' },
  rejected: { label: '已打回', cls: 'rejected' }
}

const FILE_ATTACH_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M21 11.5 12 20.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L15 6.3"></path>
  </svg>
`

export function departmentAccent(value) {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : '#8a7b6b'
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Keep worker and standalone panel previews identical, including legacy flattened replies.
export function stripMarkdownForPreview(raw, maxLen = 260) {
  const text = String(raw ?? '')
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))/gm,
      (_, marker, code) => code.length > 100 ? ' [代码片段] ' : code)
    .replace(/`{3,}\w*|~{3,}\w*/g, ' ')
    .replace(/!?\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/(^|\s)(?:>\s*)+/g, '$1')
    .replace(/(^|\s)#{1,6}(?=\s)|#{2,}/g, ' ')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
    .replace(/\|+|:?-{3,}:?/g, ' ')
    .replace(/[*`]+|_{2,}|~~/g, '')
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2')
    .replace(/\s+/g, ' ').trim()
  if (maxLen <= 0) return ''
  if (text.length <= maxLen) return text
  const chars = Array.from(text.slice(0, maxLen * 2 + 1))
  return chars.length > maxLen ? chars.slice(0, maxLen - 1).join('').trimEnd() + '…' : text
}

/** Escape once before parsing. Inline tokens never reprocess generated HTML or attributes. */
export function renderSafeMarkdown(raw) {
  const lines = esc(raw).split(/\r?\n/)
  const out = []
  const inline = (line) => line.replace(
    /`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|__([^_]+)__/g,
    (token, code, label, url, bold, strong) => {
      if (code) return `<code>${code}</code>`
      if (url) {
        if (/&(?:quot|#39|lt|gt);|[`\\]/.test(url)) return label
        return `<span class="md-link" title="${url}">${label}</span>`
      }
      return `<strong>${bold || strong}</strong>`
    })
  const cells = (line) => line.trim().slice(1, -1).split('|')
  const row = (line, tag) => `<tr>${cells(line).map((cell) =>
    `<${tag}>${inline(cell.trim())}</${tag}>`).join('')}</tr>`
  const tableRow = /^\s*\|.*\|\s*$/
  const listItem = /^(?:(\d+)[.)]|[-*+•])\s+(.+)$/
  for (let i = 0; i < lines.length;) {
    const line = lines[i++].trim()
    if (!line) continue
    const fence = line.match(/^(`{3,}|~{3,})/)
    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    const item = line.match(listItem)
    if (fence) {
      const start = i
      while (i < lines.length && lines[i].trim() !== fence[1]) i++
      out.push(`<pre><code>${lines.slice(start, i).join('\n')}</code></pre>`)
      i++
    } else if (tableRow.test(line) && tableRow.test(lines[i]) &&
        cells(lines[i]).every((v) => /^\s*:?-{3,}:?\s*$/.test(v))) {
      i++
      out.push(`<div class="md-table-wrap"><table class="md-table"><thead>${row(line, 'th')}</thead><tbody>`)
      while (i < lines.length && tableRow.test(lines[i])) out.push(row(lines[i++], 'td'))
      out.push('</tbody></table></div>')
    } else if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      out.push('<hr class="md-hr" />')
    } else if (line.startsWith('&gt;')) {
      const quote = [line]
      while (i < lines.length && lines[i].trim().startsWith('&gt;')) quote.push(lines[i++].trim())
      out.push(`<blockquote class="md-quote">${quote.map((q) => inline(q.slice(4).trim())).join('<br>')}</blockquote>`)
    } else if (heading) {
      const tag = heading[1].length === 4 ? 'h4' : 'h3'
      out.push(`<${tag}>${inline(heading[2])}</${tag}>`)
    } else if (item) {
      const tag = item[1] ? 'ol' : 'ul'
      out.push(`<${tag}><li>${inline(item[2])}</li>`)
      while (i < lines.length) {
        const next = lines[i].trim().match(listItem)
        if (!next || Boolean(next[1]) !== Boolean(item[1])) break
        out.push(`<li>${inline(next[2])}</li>`)
        i++
      }
      out.push(`</${tag}>`)
    } else out.push(`<p>${inline(line)}</p>`)
  }
  return out.join('') || '<div class="empty-hint">暂无内容</div>'
}

function getModelPickerOptions(catalog, selectedAgent, selectedModel) {
  const agents =
    catalog.length > 0
      ? catalog
      : [{ id: selectedAgent || 'antigravity', name: selectedAgent || 'Antigravity', models: [] }]
  const activeAgent = agents.find((a) => a.id === selectedAgent) ?? agents[0]
  const models = activeAgent?.models ?? []
  const activeModel =
    models.find((m) => m.id === selectedModel) ??
    models.find((m) => m.isDefault) ??
    models[0] ??
    null
  const efforts = activeModel?.efforts ?? []
  return { agents, activeAgent, models, activeModel, efforts }
}

export function renderAgentModelPickers(catalog, selectedAgent, selectedModel, selectedEffort, prefix) {
  const { agents, activeAgent, models, activeModel, efforts } = getModelPickerOptions(
    catalog,
    selectedAgent,
    selectedModel
  )
  return `
    <div class="field-row" style="grid-template-columns:repeat(3,minmax(0,1fr));">
      <div class="field-group">
        <div class="field-label">引擎</div>
        <select class="select" id="${prefix}-agent">
          ${agents
            .map(
              (a) =>
                `<option value="${esc(a.id)}" ${a.id === activeAgent.id ? 'selected' : ''}>${esc(a.name)}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="field-group">
        <div class="field-label">模型</div>
        <select class="select" id="${prefix}-model">
          ${
            models.length > 0
              ? models
                  .map(
                    (m) =>
                      `<option value="${esc(m.id)}" ${m.id === activeModel?.id ? 'selected' : ''}>${esc(m.label)}</option>`
                  )
                  .join('')
              : '<option value="">默认</option>'
          }
        </select>
      </div>
      <div class="field-group">
        <div class="field-label">思考强度</div>
        <select class="select" id="${prefix}-effort" ${efforts.length === 0 ? 'disabled' : ''}>
          ${
            efforts.length > 0
              ? efforts
                  .map(
                    (e) =>
                      `<option value="${esc(e.value)}" ${e.value === (selectedEffort || activeModel?.defaultEffort) ? 'selected' : ''}>${esc(e.label)}</option>`
                  )
                  .join('')
              : '<option value="">标准</option>'
          }
        </select>
      </div>
    </div>
  `
}

export function renderProjectMenu(snap, mode, follow, confirmReset = false) {
  const sidebar = mode === 'sidebar'
  const items = (snap.scopes || []).filter((scope) => (scope.workspacePath || scope.projectId) && !scope.pathMissing)
  const missingCount = (snap.scopes || []).filter((scope) => scope.pathMissing && scope.scopeKey !== snap.scopeKey).length
  return `
    <div class="project-menu" id="project-menu">
      ${sidebar
        ? `<button type="button" class="project-menu-item${follow ? ' active' : ''}" data-pick-project="">自动跟随当前工作区</button>`
        : '<div class="scope-menu-note">切换项目将在新标签页打开独立大厅，当前标签页保持锁定。</div>'}
      ${items.map((item) => {
        const active = item.scopeKey === snap.scopeKey && !follow
        const stats = [
          item.workingCount > 0 ? `<span class="scope-mini-stat working">● ${item.workingCount}忙</span>` : '',
          item.unreadCount > 0 ? `<span class="scope-mini-stat unread">${item.unreadCount}待</span>` : ''
        ].filter(Boolean).join('')
        return `
          <button type="button" class="project-menu-item${active ? ' active' : ''}"
            data-pick-project="${esc(item.scopeKey)}" title="${esc(item.workspacePath)}">
            <span class="project-menu-row">
              <span class="truncate">${esc(item.workspaceName)}</span>
              ${stats ? `<span class="project-menu-stats">${stats}</span>` : ''}
            </span>
            <span class="project-menu-path">${esc(item.workspacePath)}</span>
          </button>`
      }).join('')}
      <div class="project-menu-foot">
        ${snap.activeScope?.workspacePath ? `<div class="project-menu-curpath" title="${esc(snap.activeScope.workspacePath)}">${esc(snap.activeScope.workspacePath)}</div>` : ''}
        <div class="project-menu-actions">
          <button type="button" class="project-menu-util${confirmReset ? ' danger' : ''}" id="btn-reset-scope-sessions" title="清空当前项目所有员工的对话上下文（保留会议记录与项目记忆，不影响其他项目）">
            ${confirmReset ? '⚠ 确认重置本项目会话？' : '🔄 重置本项目会话'}
          </button>
          ${
            missingCount > 0
              ? `<button type="button" class="project-menu-util" id="btn-prune-missing-scopes" title="清理磁盘目录已删除的旧项目作用域">🧹 清理失效项目 (${missingCount})</button>`
              : ''
          }
        </div>
      </div>
    </div>
  `
}

function renderSameProjectBusyHint(snap, excludeSeatIds = []) {
  const skip = new Set(excludeSeatIds)
  const busyOthers = (snap.liveSeats || []).filter(
    (s) => s.liveStatus === 'working' && !s.seat.locked && s.seat.roleId !== 'hr' && !skip.has(s.seat.id)
  )
  if (busyOthers.length === 0) return ''
  const names = busyOthers.slice(0, 2).map((s) => s.seat.name).join('、') + (busyOthers.length > 2 ? '等' : '')
  return `<div class="same-project-busy-hint">⚠ ${esc(names)} 正在「${esc(snap.activeScope.workspaceName)}」执行中，并发改同一目录代码请注意文件冲突</div>`
}

function subtaskDot(st) {
  const style = st.state === 'waiting' ? 'waiting' : st.state === 'working' ? 'running' : 'settled'
  return `<span class="subtask-dot ${style}" title="${esc(st.stateLabel)}" aria-label="${esc(st.stateLabel)}"></span>`
}

function renderSubtaskRows(ls, compact) {
  if (!ls.activeSubtasks?.length) return ''
  return `<div class="working-subtasks">${ls.activeSubtasks.map((st) => `
    <div class="working-subtask-row" role="button" tabindex="0" data-watch-subtask="${esc(st.dispatchId)}"
      data-watch-seat="${esc(ls.seat.id)}" title="${esc(stripMarkdownForPreview([st.title, st.stateLabel, st.activityText].filter(Boolean).join(' · ')))}">
      <span aria-hidden="true">↳</span>${subtaskDot(st)}
      ${st.agent ? `<span class="subtask-agent truncate">${esc(st.agent)}</span>` : ''}
      <span class="truncate subtask-title">${esc(stripMarkdownForPreview(st.title))}</span>
      ${!compact && st.activityText ? `<span class="truncate subtask-activity">· ${esc(stripMarkdownForPreview(st.activityText))}</span>` : ''}
      <button type="button" class="subtask-open" data-watch-seat="${esc(ls.seat.id)}" data-watch-subtask="${esc(st.dispatchId)}">看进程</button>
      <button type="button" class="pill-btn danger-soft" data-stop-subtask="${esc(st.dispatchId)}" data-stop-seat="${esc(ls.seat.id)}">⏹ 停止</button>
    </div>`).join('')}</div>`
}

export function renderWorkingStrip(liveSeats, compact = false) {
  const working = liveSeats.filter((s) => s.liveStatus === 'working')
  if (working.length === 0) return ''
  return working
    .map(
      (ls) => `
      <div class="working-card">
        <div class="working-card-top">
        <div class="working-card-main">
          <span class="spin-ring"></span>
          ${ls.stopRequested
            ? `<strong class="stop-status">${esc(ls.seat.name)} ${ls.stopRequestDelivered === false ? '停止请求未确认送达' : '已发停止 · 请确认原对话'}</strong>`
            : `<div class="truncate">
                <strong>${esc(ls.seat.name)} ${ls.activeSubtaskCount ? esc(ls.liveBubbleText) : '工作中'}</strong>
                <span style="opacity:0.82;"> · ${esc(stripMarkdownForPreview(ls.liveActivityText || ls.liveBubbleText))}</span>
              </div>`}
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;">
          <button type="button" class="pill-btn" style="padding:3px 9px;font-size:11px;" data-watch-seat="${esc(ls.seat.id)}">看进度</button>
          ${
            !compact && !ls.stopRequested
              ? `<button type="button" class="pill-btn" style="padding:3px 9px;font-size:11px;" data-goto-seat="${esc(ls.seat.id)}">↗ 详情</button>`
              : ''
          }
          ${ls.stopRequested
            ? `<button type="button" class="pill-btn" data-goto-seat="${esc(ls.seat.id)}">↗ 去原对话停</button>`
            : `<button type="button" class="pill-btn danger-soft" data-stop-seat="${esc(ls.seat.id)}" title="强停子任务，并向主聊天发送停止请求">⏹ 终止</button>`}
        </div>
        </div>
        ${renderSubtaskRows(ls, compact)}
        <div class="working-bar"></div>
      </div>
    `
    )
    .join('')
}

export function renderDockNotifications(snap, selected, compact = false) {
  const seats = snap.liveSeats
  return `
    ${renderWorkingStrip(seats, compact)}
    ${seats
      .filter(
        (ls) =>
          ls.liveStatus === 'replied' &&
          ls.seat.id !== selected?.seat.id &&
          (ls.lastOutputPreview || ls.lastOutputFull)
      )
      .map(
        (ls) => `
      <div class="reply-strip" data-watch-seat="${esc(ls.seat.id)}">
        <div class="reply-strip-text">
          <strong>${esc(ls.seat.name)} 已完成</strong>：${esc(stripMarkdownForPreview(ls.lastOutputPreview || ls.lastOutputFull))}
        </div>
        <div class="reply-strip-actions">
          <button type="button" class="pill-btn mint" data-watch-seat="${esc(ls.seat.id)}">查看结果</button>
          ${
            !compact
              ? `<button type="button" class="pill-btn" data-goto-seat="${esc(ls.seat.id)}">↗ 详情</button>`
              : ''
          }
        </div>
      </div>
    `
      )
      .join('')}
  `.trim()
}

export function renderMeetingEvent(m) {
  const icon = m.kind === 'handoff' ? '🔀' : m.content.startsWith('⏹') ? '' : '🎉'
  return `
    <div class="meeting-event-strip" data-meeting-message="${esc(m.id)}">
      <span>${icon}</span>
      <span class="meeting-event-text">${esc(stripMarkdownForPreview(m.content))}</span>
      ${m.kind === 'system' && m.seatId && m.content.includes('去原对话')
        ? `<button type="button" class="pill-btn event-jump" data-goto-seat="${esc(m.seatId)}">↗ 去原对话</button>` : ''}
      <time class="meeting-event-time">${esc(formatMsgTime(m.createdAt))}</time>
    </div>
  `
}

function renderChatTurns(history) {
  return history.map((t) => {
    if (t.role === 'user') return `<div class="chat-bubble-user">${esc(t.text)}</div>`
    if (t.role === 'tool') return `<div class="chat-tool-pill">⚙ 执行工具：${esc(stripMarkdownForPreview(t.text))}</div>`
    return `<div class="chat-bubble-assistant"><div class="md-content">${renderSafeMarkdown(t.text)}</div></div>`
  }).join('')
}

export function filterSeatConversationMessages(snap, seatId) {
  if (!seatId) return []
  return (snap?.state?.meetingFeed ?? []).filter((m) =>
    (!m.scopeKey || !snap.scopeKey || m.scopeKey === snap.scopeKey) &&
    (m.seatId === seatId || (Array.isArray(m.targetSeatIds) && m.targetSeatIds.includes(seatId)))
  ).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
}

// Rendering and reply actions share the same ordered messages, including ID-less native turns.
export function employeeConversation(snap, sel, ui = {}) {
  const seat = sel.seat
  const messages = filterSeatConversationMessages(snap, seat.id)
  const last = messages.findLast((m) => m.kind === 'employee_report')
  const output = (sel.lastOutputFull || sel.lastOutputPreview || '').trim()
  const fallback = output && output !== last?.content.trim()
    ? { kind: 'employee_report', content: output, createdAt: seat.lastReplyAt, unread: seat.hasUnreadReply }
    : null
  const key = `${snap.scopeKey}:${seat.id}`
  const entry = ui.employeeNativeCache?.get(key)
  const cache = entry && (!entry.sessionId || entry.sessionId === sel.scopedSessionId) ? entry : null
  const hasBoss = messages.some((m) => m.kind === 'boss')
  const native = ui.employeeChatMode === 'native' || Boolean(sel.scopedSessionId && !hasBoss && !ui.employeePreferFeed &&
    cache?.turns?.some((t) => t.role === 'user'))
  let items = fallback ? [...messages, fallback] : messages
  if (native) {
    const turns = cache?.turns?.length ? cache.turns : cache?.text ? [{ role: 'assistant', text: cache.text }] : []
    items = turns.map((turn) => ({
      kind: turn.role === 'user' ? 'boss' : turn.role === 'tool' ? 'tool' : 'employee_report',
      content: turn.text, createdAt: turn.createdAt
    }))
  }
  return { messages, items, key, cache, hasBoss, native, count: items.length }
}

function renderSeatInstruction(m, seat) {
  const targets = m.targetSeatIds?.length || 0
  const source = targets > 1
    ? /@全员|@all\b/i.test(m.content) ? '会议室 · @全员' : `会议室 · ${targets} 人`
    : m.source === 'meeting' || m.quoteMessageId ? '会议室' : ''
  const prefix = `@${seat.name}`
  const text = targets <= 1 && m.content.startsWith(prefix)
    ? m.content.slice(prefix.length).replace(/^[\s:：,，]+/, '') || m.content
    : m.content
  // Direct sends carry a one-line excerpt in the prompt, meeting messages have structured quote fields.
  const quoted = m.source === 'direct' && text.match(/^(引用 [^\n]+：[^\n]*)\n\n/)
  const excerpt = m.quoteAuthorName ? `引用 ${m.quoteAuthorName}：${m.quotePreview || ''}` : quoted?.[1]
  return `<div class="employee-chat-msg is-user">
    ${source || m.autoHandoff === true ? `<div class="employee-chat-meta">
      ${source ? `<span>${esc(source)}</span>` : ''}
      ${m.autoHandoff === true ? '<span>自动交接</span>' : ''}
    </div>` : ''}
    <div class="employee-chat-bubble-user">
      ${excerpt ? `<div class="employee-chat-quote">${esc(excerpt)}</div>` : ''}
      <div class="employee-chat-text">${esc(quoted ? text.slice(quoted[0].length) : text)}</div>
      ${m.attachments?.length ? `<div class="meeting-att-row">${m.attachments.map((a) =>
        `<span class="meeting-att-chip">${isImageAttachment(a) ? '🖼' : '📄'} ${esc(a.name)}</span>`).join('')}</div>` : ''}
    </div>
  </div>`
}

function workDuration(ms) {
  if (!Number.isFinite(ms) || ms < 1000 || ms >= 86400000) return ''
  const seconds = Math.floor(ms / 1000)
  return `工作了 ${seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : ''}${seconds % 60} 秒`
}

export function employeeForwardKey(m, seatId) {
  return JSON.stringify([seatId, m.id || null, m.id ? null : m.content])
}

export function employeeForwardInput(m, fromSeatId, toSeatId) {
  return { ...(m.id ? { messageId: m.id } : {}), fromSeatId, toSeatId, summary: m.content }
}

function renderSeatReply(m, index, latest, sel, ui, colleagues) {
  const id = esc(m.id)
  const key = m.id || `native-${sel.seat.id}-${index}`
  const long = !latest && (m.content.length > 1200 || m.content.split('\n').length > 30)
  const collapsed = long && !ui.expandedSeatChatIds?.has(key)
  const duration = workDuration(m.durationMs)
  const previous = latest && sel.liveStatus === 'working'
  const next = colleagues.find((s) => s.seat.id === sel.seat.nextSeatId)
  const disabled = ui.employeeForwarding?.has(employeeForwardKey(m, sel.seat.id)) ? ' disabled' : ''
  return `<div class="employee-chat-msg employee-chat-reply${latest ? ' is-latest' : ''}" data-seat-chat-index="${index}"${!m.id ? ' data-seat-chat-fallback="1"' : ''}>
    ${duration || m.unread || previous ? `<div class="employee-chat-meta">
      ${duration ? `<span class="employee-chat-duration">${esc(duration)}</span>` : ''}
      ${m.unread ? '<span class="employee-chat-new">新回复</span>' : ''}
      ${previous ? '<span>上一轮结果</span>' : ''}
    </div>` : ''}
    <div class="md-content employee-chat-content${collapsed ? ' is-collapsed' : ''}">${renderSafeMarkdown(m.content)}</div>
    ${long ? `<button type="button" data-seat-chat-expand="${esc(key)}" aria-expanded="${!collapsed}">${collapsed ? '展开全文 ▾' : '收起全文 ▴'}</button>` : ''}
    <div class="employee-chat-actions">
      <button type="button" data-seat-chat-copy="${id}">复制</button>
      <button type="button" data-seat-chat-quote="${id}" title="引用回复" aria-label="引用回复">↩</button>
      ${next ? `<button type="button" class="truncate" data-seat-forward-next="${id}"${disabled}>交给 ${esc(next.seat.name)} →</button>` : ''}
      ${colleagues.length ? `<select data-seat-forward-select="${id}" aria-label="将这条回复交给同事"${disabled}>
        <option value="">交给… ▾</option>
        ${colleagues.map(({ seat }) => `<option value="${esc(seat.id)}">${esc(seat.name)}</option>`).join('')}
      </select>` : ''}
      ${m.decisionState === 'forwarded' ? '<span>已转交</span>' : ''}
      ${m.unread && m.id ? `<button type="button" data-seat-chat-read="${id}">✓ 已读</button>` : ''}
      <time>${esc(formatMsgTime(m.createdAt))}</time>
    </div>
  </div>`
}

export function renderEmployeeChatBody(snap, sel, ui = {}) {
  const { items, cache, native } = employeeConversation(snap, sel, ui)
  const colleagues = snap.liveSeats.filter((s) => s.seat.id !== sel.seat.id)
  const last = items.findLastIndex((m) => m.kind === 'employee_report')
  const status = cache?.loading ? '正在读取原会话…' : cache?.error || '暂无原会话记录'
  const feed = items.map((m, index) => {
    if (m.kind === 'boss') return renderSeatInstruction(m, sel.seat)
    if (m.kind === 'employee_report') return renderSeatReply(m, index, index === last, sel, ui, colleagues)
    if (m.kind === 'tool') return `<div class="chat-tool-pill">⚙ ${esc(stripMarkdownForPreview(m.content))}</div>`
    return renderMeetingEvent(m)
  }).join('')
  return `<div class="employee-chat-thread">${feed || (native || cache?.error ? esc(status) : '')}</div>`
}

export function renderEmployeeResultHead(snap, sel, compact, ui = {}) {
  const { cache, native } = employeeConversation(snap, sel, ui)
  const seat = sel.seat
  const model = sel.modelDisplayLabel || seat.model || seat.agent
  return `<header class="employee-chat-topbar" id="employee-chat-topbar">
    <div class="employee-chat-title">
      <span class="status-dot" style="background:${departmentAccent(seat.look?.outfitColor)}"></span>
      <strong class="truncate">${esc(seat.name)}</strong>
      ${!compact && model ? `<span class="truncate">${esc(model)}</span>` : ''}
      ${sel.liveStatus === 'working' ? '<span class="employee-chat-working">执行中</span>' : ''}
    </div>
    <div class="employee-chat-controls">
      ${native ? `<button type="button" id="btn-seat-back-feed">← 返回聊天</button>
        <button type="button" id="btn-seat-refresh-native"${cache?.loading ? ' disabled' : ''}>↻ 刷新</button>`
        : sel.scopedSessionId ? `<button type="button" id="btn-seat-load-native" title="查看原会话与工具调用"${cache?.loading ? ' disabled' : ''}>原会话</button>` : ''}
      ${seat.hasUnreadReply ? '<button type="button" id="btn-result-read">✓ 已读</button>' : ''}
      <button type="button" data-watch-seat="${esc(seat.id)}">完整对话</button>
      ${!compact ? `<button type="button" data-goto-seat="${esc(seat.id)}">↗ 详情</button>` : ''}
    </div>
  </header>`
}

export function renderEmployeeResult(snap, sel, compact, ui = {}) {
  if (!sel) return ''
  return `<article class="employee-chat-pane">
    ${renderEmployeeResultHead(snap, sel, compact, ui)}
    <div id="employee-result-body" class="employee-result-body">${renderEmployeeChatBody(snap, sel, ui)}</div>
    <button type="button" class="employee-chat-jump" id="btn-employee-scroll-bottom" hidden>↓ 回到最新</button>
  </article>`
}

export function renderEmployeeQuote(sel, ui) {
  const quote = ui.employeeQuote
  if (!quote || quote.seatId !== sel.seat.id) return ''
  return `<div class="meeting-quote-banner">
    <span class="truncate"><strong>引用 ${esc(quote.authorName)}</strong>：${esc(stripMarkdownForPreview(quote.content, 140))}</span>
    <button type="button" class="chip-x" id="btn-employee-clear-quote" title="取消引用">×</button>
  </div>`
}

export function renderDockLiveFeedback(snap, selected, compact = false, ui = {}) {
  return `<div id="slot-employee-result">${renderEmployeeResult(snap, selected, compact, ui)}</div>
    <div id="slot-dock-alerts">${renderDockNotifications(snap, selected, compact)}</div>
    <div id="slot-employee-quote">${renderEmployeeQuote(selected, ui)}</div>`
}

export function employeePlaceholder(sel) {
  if (sel.stopRequested && sel.stopRequestDelivered === false) return '停止请求未确认送达（已禁自动交接），请点上方「↗ 去原对话停」'
  if (sel.stopRequested) return '已发送停止请求（已禁自动交接），若仍在运行请点上方「↗ 去原对话停」'
  if (sel.liveStatus === 'working') {
    return `「${sel.seat.name}」正在执行中… 直接发消息将实时插话纠偏，可粘贴或拖入文件/图片，点 ⏹ 终止可请求停止`
  }
  if (sel.seat.locked || sel.seat.roleId === 'hr') {
    return '直接告诉安人事你想做什么：招程序员并配齐技能包、建部门、连工作流、找 GitHub 技能、制定规则… 支持 @ / 粘贴或拖入文件/图片与语音'
  }
  return `给「${sel.seat.name} · ${sel.seat.title}」派活… 输入 @ 引用文件、/ 唤起技能、Ctrl+V 粘贴或拖入文件/图片或语音输入`
}

export function renderHrLiveFeedback(snap) {
  const hrSeat = snap.liveSeats.find((s) => s.seat.locked || s.seat.roleId === 'hr') ?? null
  if (!hrSeat) return ''
  if (hrSeat.liveStatus === 'working') {
    return renderWorkingStrip([hrSeat], false)
  }
  if (hrSeat.lastOutputPreview || hrSeat.lastOutputFull) {
    return `
      <div class="reply-strip" data-watch-seat="${esc(hrSeat.seat.id)}">
        <div class="reply-strip-text"><strong>安人事汇报</strong>：${esc(stripMarkdownForPreview(hrSeat.lastOutputPreview || hrSeat.lastOutputFull))}</div>
        <div class="reply-strip-actions">
          <button type="button" class="pill-btn mint" data-watch-seat="${esc(hrSeat.seat.id)}">查看结果</button>
          <button type="button" class="pill-btn" data-goto-seat="${esc(hrSeat.seat.id)}">↗ 详情</button>
        </div>
      </div>
    `
  }
  return ''
}

function renderComposerModelPopover(snap, seat) {
  const { agents, activeAgent, models, activeModel, efforts } = getModelPickerOptions(
    snap.agentCatalog,
    seat.agent,
    seat.model,
    seat.effort
  )
  return `
    <div class="composer-model-popover" id="composer-model-popover">
      <div style="font-size:12px;font-weight:700;display:flex;justify-content:space-between;align-items:center;">
        <span>${esc(seat.name)} · 模型设置</span>
        <button type="button" class="chip-x" id="btn-close-model-pop">×</button>
      </div>
      <div class="field-group">
        <div class="field-label">引擎</div>
        <select class="select" id="pop-agent">
          ${agents
            .map(
              (a) =>
                `<option value="${esc(a.id)}" ${a.id === activeAgent.id ? 'selected' : ''}>${esc(a.name)}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="field-group">
        <div class="field-label">模型</div>
        <select class="select" id="pop-model">
          ${
            models.length > 0
              ? models
                  .map(
                    (m) =>
                      `<option value="${esc(m.id)}" ${m.id === activeModel?.id ? 'selected' : ''}>${esc(m.label)}</option>`
                  )
                  .join('')
              : '<option value="">默认</option>'
          }
        </select>
      </div>
      <div class="field-group">
        <div class="field-label">思考强度</div>
        <select class="select" id="pop-effort" ${efforts.length === 0 ? 'disabled' : ''}>
          ${
            efforts.length > 0
              ? efforts
                  .map(
                    (e) =>
                      `<option value="${esc(e.value)}" ${e.value === (seat.effort || activeModel?.defaultEffort) ? 'selected' : ''}>${esc(e.label)}</option>`
                  )
                  .join('')
              : '<option value="">标准</option>'
          }
        </select>
      </div>
    </div>
  `
}

export function isImageAttachment(att) {
  if (att.kind) return att.kind === 'image'
  return /^image\//i.test(att.mimeType) || /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico|tiff?|heic|heif)$/i.test(att.name)
}

function attachmentSize(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${Number(bytes) || 0} B`
}

export function renderComposerAttachmentsMarkup(attachments) {
  let imageIndex = 0
  return (attachments || []).map((att, idx) => {
    const name = esc(att.name || '附件')
    const remove = `<button type="button" class="att-remove" data-rm-att-idx="${idx}" title="移除附件" aria-label="移除 ${name}">×</button>`
    if (isImageAttachment(att)) {
      imageIndex++
      return `<div class="att-thumb${att.uploading ? ' uploading' : ''}" title="${name}">
        ${att.previewUrl ? `<img src="${esc(att.previewUrl)}" alt="${name}" />` : ''}
        <span class="att-thumb-badge">${att.uploading ? '保存中…' : '#' + imageIndex}</span>
        ${remove}
      </div>`
    }
    const ext = att.name?.match(/\.([a-z0-9]{1,10})$/i)?.[1].toUpperCase() || 'FILE'
    return `<div class="att-file-chip" title="${name}">
      <span class="att-file-ext">${esc(ext)}</span>
      <div class="att-file-meta"><strong class="truncate">${name}</strong>
        <span>${att.uploading ? '保存中…' : attachmentSize(att.size)}</span>
      </div>
      ${remove}
    </div>`
  }).join('')
}

function formatVoiceTimer(sec) {
  const s = Math.max(0, Math.floor(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r < 10 ? '0' : ''}${r}`
}

export function renderVoiceControlMarkup(voice, targetKey) {
  const isThisTarget = voice?.targetKey === targetKey
  const isRec = isThisTarget && voice.status === 'recording'
  const isTrans = isThisTarget && voice.status === 'transcribing'
  const micSvg = isTrans
    ? '<span class="spin-ring" style="width:13px;height:13px;border-width:1.8px;"></span>'
    : `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"></path>
        <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
        <line x1="12" x2="12" y1="19" y2="22"></line>
        ${isRec ? '<path d="M4.5 2.5a3.5 3.5 0 0 0 0 5M19.5 2.5a3.5 3.5 0 0 1 0 5"></path>' : ''}
      </svg>
    `
  return `
    ${
      isRec
        ? `<span class="voice-live-pill"><span class="voice-rec-dot"></span><span>${formatVoiceTimer(voice.elapsedSec)}</span><button type="button" class="chip-x" style="color:#b91c1c;" data-voice-cancel="${esc(targetKey)}" title="取消录音">×</button></span>`
        : isTrans
          ? '<span class="voice-live-pill transcribing">转写中…</span>'
          : ''
    }
    <button
      type="button"
      class="composer-mic-btn${isRec ? ' recording' : isTrans ? ' transcribing' : ''}"
      data-voice-toggle="${esc(targetKey)}"
      title="${isRec ? '停止录音并转写文字' : isTrans ? '正在本地语音转写…' : '语音输入（Orca 本地 SenseVoice 识别）'}"
      ${isTrans ? 'disabled' : ''}
    >${micSvg}</button>
  `
}

export function renderOfficialBotSyncBar(snap, ui, compact = false) {
  const seats = snap.liveSeats ?? []
  if (seats.length === 0) return ''
  const botCount = seats.filter((s) => s.isOfficialBot).length
  const unboundCount = seats.length - botCount
  if (unboundCount === 0) return ''
  const hasAnyOfficialBot = (snap.officialBots ?? []).length > 0
  return `
    <div class="bot-sync-bar">
      <div class="bot-sync-meta">
        <span class="bot-badge">官方 Bots</span>
        <span class="truncate">
          ${
            hasAnyOfficialBot
              ? compact
                ? `<strong>${botCount}/${seats.length}</strong> 已接官方 Bots`
                : `<strong>${botCount}/${seats.length}</strong> 位已接入左侧官方 Bots（完整记忆 MEMORY.md / MCP）`
              : '请先在左侧 Bots 点「＋」建首个官方 Bot（如安人事），即可一键同步全员'
          }
        </span>
      </div>
      <div class="bot-sync-actions">
        ${
          hasAnyOfficialBot
            ? `<button type="button" class="pill-btn primary" style="padding:4px 10px;font-size:11.5px;" id="btn-propose-all-bots" ${ui.proposingBots ? 'disabled' : ''}>${ui.proposingBots ? '发送提议中…' : compact ? `✦ 全部转官方 Bot (${unboundCount})` : `✦ 一键提议全部转为左侧官方 Bot (${unboundCount})`}</button>`
            : ''
        }
        <button type="button" class="pill-btn" style="padding:4px 9px;font-size:11.5px;" id="btn-sync-official-bots" title="扫描左侧官方 Bots 并自动绑定迁移技能">↻ 同步</button>
      </div>
    </div>
  `
}

function renderUnifiedSeatPillRow(snap, selected) {
  const seats = snap.liveSeats ?? []
  const isMeeting = !selected
  const unread = snap.meetingUnreadCount || 0
  return `
    <div class="seat-pill-row">
      <button
        type="button"
        class="seat-pill meeting-pill${isMeeting ? ' selected' : ''}"
        data-meeting-home="1"
        title="返回集成会议大厅，查看全员汇报与调度"
      >
        <span>🏛️ 会议大厅</span>
        <span class="meeting-unread-badge" id="meeting-pill-badge" style="${unread > 0 ? '' : 'display:none;'}">${unread}</span>
      </button>
      ${seats
        .map((ls) => {
          const isSel = selected && ls.seat.id === selected.seat.id
          const isHr = Boolean(ls.seat.locked || ls.seat.roleId === 'hr')
          const dotCol =
            ls.liveStatus === 'replied'
              ? '#229662'
              : ls.liveStatus === 'approval'
                ? '#d98824'
                : isHr
                  ? '#229662'
                  : '#b5a898'
          return `
            <button
              type="button"
              class="seat-pill${isSel ? ' selected' : ''}${ls.liveStatus === 'replied' ? ' replied' : ''}${ls.liveStatus === 'working' ? ' working' : ''}"
              data-select-seat="${esc(ls.seat.id)}"
            >
              <span class="seat-avatar" style="background:${esc(ls.seat.look.outfitColor || '#7cb5ec')}">${esc(ls.seat.name.slice(0, 1))}</span>
              <span>${esc(ls.seat.name)}</span>
              ${ls.isOfficialBot ? '<span class="bot-badge">BOT</span>' : ''}
              ${ls.busyInOtherScopes?.length ? `<span class="other-scope-busy">另在 ${esc(ls.busyInOtherScopes.join('、'))} 忙碌</span>` : ''}
              <span class="seat-live-indicator">
                ${
                  ls.liveStatus === 'working'
                    ? renderSeatWorking(ls)
                    : `<span class="status-dot" style="background:${dotCol}"></span>`
                }
              </span>
            </button>
          `
        })
        .join('')}
    </div>
  `
}

function formatMsgTime(ts) {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

// Keep token matching in sync with extractMeetingMentionTargets in src/worker.ts.
// The ranges let the mention chips remove just the name, preserving adjacent prose.
export function* meetingMentions(text, seats) {
  const names = seats.map(({ id, name }) => ({ id, name: name.toLowerCase() }))
    .filter((s) => s.name).sort((a, b) => b.name.length - a.name.length)
  // Require a boundary before @ and never split an ASCII identifier after a name.
  for (const match of text.matchAll(/(?:^|(?![_@])[\s\p{P}])@([^\s@，。！？,!?：:、；;()（）\[\]【】]+)/gu)) {
    const token = match[1].toLowerCase()
    const fits = (name) => token.startsWith(name) && !/^\w/.test(token.slice(name.length))
    const all = ['全员', 'all'].find(fits)
    const seat = all ? undefined : names.find((s) => fits(s.name))
    if (!all && !seat) continue
    const start = match.index + match[0].indexOf('@')
    yield { id: all ? 'all' : seat.id, start, end: start + 1 + (all || seat.name).length }
  }
}

export function extractMentionedSeatIds(draft, liveSeats) {
  const seats = liveSeats.map((ls) => ls.seat)
  const matched = new Set()
  let hasAll = false
  for (const { id } of meetingMentions(String(draft || ''), seats)) {
    if (id === 'all') hasAll = true
    else matched.add(id)
  }
  if (hasAll) {
    for (const seat of seats) if (!seat.locked && seat.roleId !== 'hr') matched.add(seat.id)
  }
  return { hasAll, seatIds: [...matched] }
}

export function computeHandoffToggleState(targetSeats, allLiveSeats, overrideVal) {
  const liveById = new Map(allLiveSeats.map(({ seat }) => [seat.id, seat]))
  const nextIds = new Set()
  let defaultEnabled = false
  for (const { seat } of targetSeats) {
    if (!seat.nextSeatId || seat.nextSeatId === seat.id || !liveById.has(seat.nextSeatId)) continue
    nextIds.add(seat.nextSeatId)
    if (seat.handoffPolicy === 'auto_handoff' || seat.handoffPolicy === 'cc_and_handoff') {
      defaultEnabled = true
    }
  }
  const hasWorkflowLink = nextIds.size > 0
  const enabled = hasWorkflowLink && (overrideVal ?? defaultEnabled)
  const nextName = nextIds.size === 1 ? liveById.get([...nextIds][0]).name : '下一棒'
  return { hasWorkflowLink, defaultEnabled, enabled, nextName }
}

export function renderHandoffToggleMarkup(id, targetSeats, allLiveSeats, overrideVal, compact = false) {
  const { hasWorkflowLink, enabled, nextName } = computeHandoffToggleState(targetSeats, allLiveSeats, overrideVal)
  let label = '交下一棒'
  let title = '当前未配置下一棒工作流，完成后默认直接汇报给你'
  if (enabled) {
    label = compact ? '交下一棒' : `交${nextName}`
    title = `本次完成后自动交给${nextName}；点击改为仅汇报给我`
  } else if (hasWorkflowLink) {
    label = compact ? '仅汇报我' : '交下一棒 · 关'
    title = '本次完成后仅直接汇报给我，不交给下一棒；点击重新开启'
  }
  return `<button type="button" class="composer-chip handoff-toggle${enabled ? ' active' : ''}"
    id="${esc(id)}" title="${esc(title)}" aria-pressed="${enabled}"${hasWorkflowLink ? '' : ' disabled'}>
    <span class="handoff-dot"></span><span>${esc(label)}</span></button>`
}

export function renderSeatWorking(ls) {
  return '<span class="spin-ring" style="width:10px;height:10px;border-width:1.6px;"></span>' +
    (ls.activeSubtaskCount ? `<span class="seat-subtask-count">${esc(ls.activeSubtaskCount)}</span>` : '')
}

export function renderMeetingWorkingMarkup(snap, compact = false) {
  return renderWorkingStrip(snap.liveSeats ?? [], compact)
}

export const MEETING_DEFAULT_LIMIT = 10

export function renderMeetingFeedMarkup(snap, ui, compact = false) {
  const seats = snap.liveSeats ?? []
  const feed = Array.isArray(snap.state.meetingFeed) ? snap.state.meetingFeed : []
  const filter = ui.meetingFilter || 'all'
  const q = String(ui.meetingSearch || '').trim().toLowerCase()
  const employeeFilter = ui.meetingEmployeeFilter || ''
  const expanded = ui.expandedFeedIds instanceof Set ? ui.expandedFeedIds : new Set()

  const visible = feed
    .filter((m) => {
      if (filter === 'todo' && !(m.unread || m.decisionState === 'pending')) return false
      if (filter === 'reports' && m.kind !== 'employee_report') return false
      if (filter === 'handoff' && !['handoff', 'boss', 'system'].includes(m.kind)) return false
      if (
        employeeFilter &&
        m.seatId !== employeeFilter &&
        !(Array.isArray(m.targetSeatIds) && m.targetSeatIds.includes(employeeFilter))
      ) {
        return false
      }
      if (
        q &&
        !`${m.content || ''} ${m.authorName || ''} ${m.departmentName || ''} ${(m.targetNames || []).join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      return true
    })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))

  if (visible.length === 0) {
    const hint =
      feed.length === 0
        ? '会议室暂无动态，点下方 @员工 发起第一条指令，或点击右上角「同步汇报」拉取最新回复。'
        : '当前筛选条件下暂无匹配动态，可切换为「全部动态」或清空搜索词。'
    return `<div class="empty-hint meeting-empty">${hint}</div>`
  }

  const limit = Math.max(MEETING_DEFAULT_LIMIT, Number(ui.meetingVisibleLimit) || MEETING_DEFAULT_LIMIT)
  const hiddenCount = Math.max(0, visible.length - limit)
  const shown = hiddenCount > 0 ? visible.slice(-limit) : visible

  const historyBar =
    hiddenCount > 0 || limit > MEETING_DEFAULT_LIMIT
      ? `
        <div class="meeting-history-bar">
          ${
            hiddenCount > 0
              ? `
                <button type="button" class="pill-btn meeting-history-btn" id="btn-meeting-load-history">
                  📜 查看历史记录（还有 ${hiddenCount} 条）
                </button>
                ${
                  hiddenCount > MEETING_DEFAULT_LIMIT
                    ? `<button type="button" class="pill-btn" id="btn-meeting-load-all">查看全部 (${visible.length})</button>`
                    : ''
                }
              `
              : `<span class="meeting-history-done">已加载全部 ${visible.length} 条历史记录</span>`
          }
          ${
            limit > MEETING_DEFAULT_LIMIT
              ? `<button type="button" class="pill-btn" id="btn-meeting-collapse-history">仅看最近 ${MEETING_DEFAULT_LIMIT} 条</button>`
              : ''
          }
        </div>
      `
      : ''

  return historyBar + shown
    .map((m) => {
      if (m.kind === 'handoff' || m.kind === 'system') {
        return renderMeetingEvent(m)
      }

      if (m.kind === 'boss') {
        const targets = Array.isArray(m.targetNames) ? m.targetNames : []
        const atts = Array.isArray(m.attachments) ? m.attachments : []
        return `
          <article class="meeting-message boss-message" data-meeting-message="${esc(m.id)}">
            <div class="meeting-message-head">
              <span class="seat-avatar" style="background:#b9822c;">老</span>
              <strong>老板指令</strong>
              ${targets.map((n) => `<span class="meeting-target-pill">@${esc(n)}</span>`).join('')}
              ${m.autoHandoff === false ? '<span class="meeting-handoff-flag off">仅汇报老板</span>' : ''}
              ${m.autoHandoff === true ? '<span class="meeting-handoff-flag on">完工交下一棒</span>' : ''}
              ${m.projectName ? `<span class="meeting-dept">📁 ${esc(m.projectName)}</span>` : ''}
              <time>${esc(formatMsgTime(m.createdAt))}</time>
            </div>
            ${
              m.quoteAuthorName
                ? `<div class="meeting-quote">引用 ${esc(m.quoteAuthorName)}：${esc(stripMarkdownForPreview(m.quotePreview, 240))}</div>`
                : ''
            }
            <div class="meeting-message-content md-content">${renderSafeMarkdown(m.content)}</div>
            ${
              atts.length > 0
                ? `<div class="meeting-att-row">${atts.map((a) => `<span class="meeting-att-chip">${isImageAttachment(a) ? '🖼' : '📄'} ${esc(a.name)}</span>`).join('')}</div>`
                : ''
            }
          </article>
        `
      }

      // Employee report card
      const seatView = seats.find((s) => s.seat.id === m.seatId) ?? null
      const avatarCol = seatView?.seat.look?.outfitColor || m.authorColor || '#7cb5ec'
      const nextSeat =
        seatView && !seatView.seat.locked && seatView.seat.roleId !== 'hr' && seatView.seat.nextSeatId
          ? seats.find((s) => s.seat.id === seatView.seat.nextSeatId) ?? null
          : null
      const forwardCandidates = seats.filter((s) => s.seat.id !== m.seatId)
      const contentStr = String(m.content || '')
      const isLong = contentStr.length > 360 || contentStr.split(/\r?\n/).length > 8
      const isExpanded = expanded.has(m.id)
      const decMeta = m.decisionState ? DECISION_META[m.decisionState] : null

      return `
        <article class="meeting-message employee-message${m.unread ? ' is-unread' : ''}" data-meeting-message="${esc(m.id)}">
          <div class="meeting-message-head">
            <span class="seat-avatar" style="background:${esc(avatarCol)}">${esc((m.authorName || '员').slice(0, 1))}</span>
            <strong>${esc(m.authorName)}</strong>
            ${m.isOfficialBot || seatView?.isOfficialBot ? '<span class="bot-badge">BOT</span>' : ''}
            ${
              m.departmentName || m.authorTitle
                ? `<span class="meeting-dept truncate">${esc([m.departmentName, m.authorTitle].filter(Boolean).join(' · '))}</span>`
                : ''
            }
            ${
              !compact && (m.modelLabel || seatView?.modelDisplayLabel)
                ? `<span class="meeting-model-tag truncate">${esc(m.modelLabel || seatView?.modelDisplayLabel)}</span>`
                : ''
            }
            ${decMeta ? `<span class="meeting-decision-badge ${decMeta.cls}">${decMeta.label}</span>` : ''}
            <time>${esc(formatMsgTime(m.createdAt))}</time>
            ${m.unread ? '<span class="meeting-unread-dot" title="新汇报"></span>' : ''}
          </div>
          <div class="meeting-message-content md-content${isLong && !isExpanded ? ' is-collapsed' : ''}">
            ${renderSafeMarkdown(contentStr)}
          </div>
          ${
            isLong
              ? `<button type="button" class="meeting-expand-btn" data-meeting-expand="${esc(m.id)}">${isExpanded ? '收起全文 ▴' : '展开全文 ▾'}</button>`
              : ''
          }
          <div class="meeting-decision-row">
            ${
              m.seatId
                ? `<button type="button" class="pill-btn" data-meeting-reply-msg="${esc(m.id)}">↩ 回复</button>`
                : ''
            }
            ${
              m.seatId && nextSeat
                ? `<button type="button" class="pill-btn mint" data-meeting-forward-next="${esc(m.id)}" data-from-seat="${esc(m.seatId)}" data-to-seat="${esc(nextSeat.seat.id)}">➜ 交给 ${esc(nextSeat.seat.name)}</button>`
                : ''
            }
            ${
              m.seatId && forwardCandidates.length > 0
                ? `
                  <select class="meeting-forward-select" data-meeting-forward-select="${esc(m.id)}" data-from-seat="${esc(m.seatId)}" title="将该汇报转交给公司内任意同事继续处理">
                    <option value="">转发给… ▾</option>
                    ${forwardCandidates
                      .map((c) => `<option value="${esc(c.seat.id)}">➜ ${esc(c.seat.name)} (${esc(c.seat.title)})</option>`)
                      .join('')}
                  </select>
                `
                : ''
            }
            ${
              m.seatId
                ? `<button type="button" class="pill-btn" data-meeting-reject-msg="${esc(m.id)}">🔄 打回</button>`
                : ''
            }
            ${
              m.unread
                ? `<button type="button" class="pill-btn mint" data-meeting-read="${esc(m.id)}">✓ 已读</button>`
                : ''
            }
            ${
              m.seatId
                ? `<button type="button" class="pill-btn" data-meeting-open="${esc(m.seatId)}">💬 完整对话</button>`
                : ''
            }
            ${
              !compact && m.seatId
                ? `<button type="button" class="pill-btn" data-goto-seat="${esc(m.seatId)}">↗ 原窗口</button>`
                : ''
            }
          </div>
        </article>
      `
    })
    .join('')
}

export function meetingWorkingText(seats) {
  const count = seats.filter((s) => s.liveStatus === 'working').length
  const tasks = seats.reduce((sum, s) => sum + (s.activeSubtaskCount || 0), 0)
  return count ? `● ${count} 工作中${tasks ? ` · ${tasks} 个子任务` : ''}` : ''
}

export function renderMeetingDock(snap, ui, compact = false) {
  const seats = snap.liveSeats ?? []
  const feed = Array.isArray(snap.state.meetingFeed) ? snap.state.meetingFeed : []
  const filter = ui.meetingFilter || 'all'
  const employeeFilter = ui.meetingEmployeeFilter || ''
  const unreadCount = snap.meetingUnreadCount || 0
  const botCount = seats.filter((s) => s.isOfficialBot).length
  const activeProjName = snap.activeScope.workspaceName

  const { hasAll, seatIds: mentionedIds } = extractMentionedSeatIds(ui.meetingDraft, seats)
  const mentionedSet = new Set(mentionedIds)
  const mentionedSeats = seats.filter((ls) => mentionedSet.has(ls.seat.id))
  const filterOptions = compact
    ? [
        ['all', '全部'],
        ['todo', '待处理'],
        ['reports', '汇报'],
        ['handoff', '交接']
      ]
    : [
        ['all', '全部动态'],
        ['todo', '待我处理'],
        ['reports', '仅员工汇报'],
        ['handoff', '交接与决策']
      ]

  return `
    <div class="command-dock meeting-dock">
      ${renderUnifiedSeatPillRow(snap, null)}

      <div class="meeting-room-card">
        <div class="meeting-room-head">
          <div style="min-width:0;">
            <div class="meeting-room-title">
              <span>🏛️ 公司会议室</span>
              ${!compact ? `<span class="meeting-room-sub">独立作用域：${esc(activeProjName)} · 员工会话与汇报完全隔离</span>` : ''}
            </div>
            ${compact ? `<div class="meeting-room-sub">独立作用域：${esc(activeProjName)} · 员工会话与汇报完全隔离</div>` : ''}
            <div class="meeting-kpis">
              <span class="kpi-working" id="meeting-kpi-working">${esc(meetingWorkingText(seats))}</span>
              <span class="${unreadCount > 0 ? 'kpi-unread' : ''}" id="meeting-kpi-unread">${unreadCount} 待处理</span>
              <span>${feed.length} 条动态</span>
              <span>${botCount} 官方 Bots</span>
            </div>
          </div>
          <div class="meeting-actions">
            <button type="button" class="pill-btn" id="btn-meeting-standup" title="一键向全体业务员工发起站会同步">📢 ${compact ? '站会' : '站会同步'}</button>
            <button type="button" class="pill-btn" id="btn-meeting-readall" ${unreadCount === 0 ? 'disabled style="opacity:0.45;"' : ''} title="将所有员工汇报标为已读">✓ ${compact ? '已读' : '全部已读'}</button>
            <button type="button" class="pill-btn" id="btn-meeting-sync" title="同步本项目专属会话的回复">↻ ${compact ? '同步' : '同步汇报'}</button>
          </div>
        </div>

        <div class="meeting-filters">
          <div class="meeting-filter-pills">
            ${filterOptions
              .map(
                ([id, label]) =>
                  `<button type="button" class="pill-btn${filter === id ? ' active' : ''}" data-meeting-filter="${id}">${label}${id === 'todo' && unreadCount > 0 ? ` (${unreadCount})` : ''}</button>`
              )
              .join('')}
          </div>
          <div class="meeting-filter-right">
            <select class="select meeting-employee-filter" id="meeting-employee-filter" title="按员工筛选">
              <option value="">全部员工</option>
              ${seats
                .map(
                  (s) =>
                    `<option value="${esc(s.seat.id)}" ${employeeFilter === s.seat.id ? 'selected' : ''}>${esc(s.seat.name)}</option>`
                )
                .join('')}
            </select>
            ${
              !compact
                ? `<input class="input meeting-search" id="meeting-search" value="${esc(ui.meetingSearch || '')}" placeholder="搜索汇报内容…" />`
                : ''
            }
          </div>
        </div>

        <div class="meeting-feed-wrap">
          <div id="slot-meeting-feed" class="meeting-feed">${renderMeetingFeedMarkup(snap, ui, compact)}</div>
          <button type="button" class="meeting-new-pill" id="btn-meeting-scroll-bottom" style="display:none;">↓ 回到最新</button>
        </div>

        <div id="slot-meeting-working" class="meeting-working-strip">${renderMeetingWorkingMarkup(snap, compact)}</div>

        <div class="meeting-mention-bar" id="meeting-mention-bar">
          <button type="button" class="mention-chip all-chip${hasAll ? ' active' : ''}" data-meeting-mention="all" title="点选或取消 @全员">@全员</button>
          ${seats
            .map((s) => {
              const isAct = !hasAll && mentionedSet.has(s.seat.id)
              const dotCol =
                s.liveStatus === 'working'
                  ? '#0ea5e9'
                  : s.liveStatus === 'replied'
                    ? '#229662'
                    : '#c6b8a6'
              return `
                <button type="button" class="mention-chip${isAct ? ' active' : ''}" data-meeting-mention="${esc(s.seat.id)}" title="点选或取消 @${esc(s.seat.name)}（${esc(s.seat.title)}）">
                  <span class="status-dot" style="background:${dotCol}"></span>
                  <span>@${esc(s.seat.name)}</span>
                </button>
              `
            })
            .join('')}
        </div>

        ${
          ui.meetingQuote
            ? `
          <div class="meeting-quote-banner">
            <span class="truncate"><strong>引用 ${esc(ui.meetingQuote.authorName)}</strong>：${esc(stripMarkdownForPreview(ui.meetingQuote.content, 140))}</span>
            <button type="button" class="chip-x" id="btn-meeting-clear-quote" title="取消引用">×</button>
          </div>
        `
            : ''
        }

        <div class="composer-box" data-composer-box="meeting">
          <div class="composer-suggest-anchor" id="suggest-anchor-meeting"></div>
          <div class="composer-attachments" id="att-tray-meeting">${renderComposerAttachmentsMarkup(ui.meetingAttachments)}</div>
          <input type="file" id="file-picker-meeting" multiple style="display:none" />
          <textarea
            class="composer-textarea"
            id="meeting-input"
            rows="2"
            placeholder="${compact ? '点上方 @员工 派活，支持 / 指令、粘贴或拖入文件/图片与语音…' : '在会议室点名派活：点上方 @员工 或输入 @全员 / @同事，支持引用文件、/standup、Ctrl+V 粘贴或拖入文件/图片与语音输入…'}"
          >${esc(ui.meetingDraft || '')}</textarea>
          ${renderSameProjectBusyHint(snap, mentionedIds)}
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="meeting" title="点名员工或引用项目文件 (@)">@</button>
              <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="meeting" title="技能与会议快捷指令 (/)">/</button>
              <button type="button" class="composer-icon-btn" data-attach-trigger="meeting" title="添加文件或图片（支持拖入 / Ctrl+V 粘贴）">${FILE_ATTACH_SVG}</button>
              <span class="composer-chip" title="当前项目工作区">📁 ${esc(activeProjName)}</span>
              <span class="composer-dispatch-options">
                <button
                  type="button"
                  class="composer-chip${ui.meetingNewSession ? ' active' : ''}"
                  id="btn-meeting-new"
                  title="开启后本次会议派活将新建干净对话"
                >${ui.meetingNewSession ? '✓ 新开会话' : '＋ 新会话'}</button>
                <span id="meeting-handoff-wrap">${renderHandoffToggleMarkup('btn-meeting-handoff', mentionedSeats, seats, ui.meetingHandoffOverride, compact)}</span>
              </span>
            </div>
            <div class="composer-tools-right">
              <span class="meeting-target-hint" id="meeting-target-hint" role="status">${mentionedIds.length > 0 ? `将发给 ${mentionedIds.length} 人` : '请点选 @员工'}</span>
              <span class="composer-voice-wrap" id="voice-wrap-meeting">${renderVoiceControlMarkup(ui.voice, 'meeting')}</span>
              <button type="button" class="composer-send-btn" id="btn-meeting-send" title="发送会议室指令（Enter）">↑</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `
}

export function renderCommandDock(snap, selected, ui, compact = false) {
  const sel = selected ?? null
  if (!sel) return renderMeetingDock(snap, ui, compact)
  const isHrSelected = Boolean(sel && (sel.seat.locked || sel.seat.roleId === 'hr'))
  const ruleCount = sel?.activeRuleCount || 0
  const skillCount = sel?.installedSkills?.length || 0
  const activeProjName = snap.activeScope.workspaceName
  const modelPillText = sel?.modelDisplayLabel || sel?.seat.model || sel?.seat.agent || '默认模型'
  const shortcuts = `<button type="button" class="icon-btn" id="btn-open-settings" title="员工配置">⚙</button>
    ${compact ? '' : '<button type="button" class="icon-btn" id="btn-dock-goto" title="前往原对话窗口">↗</button>'}`

  return `
    <div class="command-dock">
      ${renderUnifiedSeatPillRow(snap, sel)}

      <div id="slot-dock-live">${renderDockLiveFeedback(snap, sel, compact, ui)}</div>

      ${
        isHrSelected
          ? `
        <div class="composer-box" data-composer-box="hr">
          <div class="composer-suggest-anchor" id="suggest-anchor-hr"></div>
          <div class="composer-attachments" id="att-tray-hr">${renderComposerAttachmentsMarkup(ui.hrAttachments)}</div>
          <input type="file" id="file-picker-hr" multiple style="display:none" />
          <textarea
            class="composer-textarea"
            id="dock-hr-input"
            rows="2"
            placeholder="${esc(employeePlaceholder(sel))}"
          >${esc(ui.ruleDraft)}</textarea>
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="hr" title="引用项目文件或员工 (@)">@</button>
              <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="hr" title="快捷指令 (/)">/</button>
              <button type="button" class="composer-icon-btn" data-attach-trigger="hr" title="添加文件或图片（支持拖入 / Ctrl+V 粘贴）">${FILE_ATTACH_SVG}</button>
              <button type="button" class="composer-chip" id="btn-open-memory" title="查看或编辑安人事的长期记忆 MEMORY.md">🧠 记忆</button>
              <button type="button" class="composer-chip" id="btn-open-rules">搜 GitHub</button>
              <button
                type="button"
                class="composer-chip${ui.newSessionMode ? ' active' : ''}"
                id="btn-toggle-new-session"
                title="开启后下次对话将新建干净会话"
              >${ui.newSessionMode ? '✓ 新开会话' : '＋ 新会话'}</button>
            </div>
            <div class="composer-tools-right">
              <div class="composer-model-wrap">
                <button type="button" class="composer-model-btn" id="btn-composer-model" title="切换安人事使用的引擎、模型与思考强度">
                  <span>✦</span>
                  <span class="truncate">${esc(modelPillText)}</span>
                  <span style="opacity:0.55;font-size:10px;">▾</span>
                </button>
                ${ui.modelPopoverOpen ? renderComposerModelPopover(snap, sel.seat) : ''}
              </div>
              <span class="composer-voice-wrap" id="voice-wrap-hr">${renderVoiceControlMarkup(ui.voice, 'hr')}</span>
              ${shortcuts}
              <span class="composer-feedback" role="status"></span>
              <button type="button" class="composer-send-btn" id="btn-dock-hr-send" title="交给安人事自由执行（留在房间内）">↑</button>
            </div>
          </div>
        </div>
      `
          : `
        <div class="composer-box" data-composer-box="dock">
          <div class="composer-suggest-anchor" id="suggest-anchor-dock"></div>
          <div class="composer-attachments" id="att-tray-dock">${renderComposerAttachmentsMarkup(ui.dockAttachments)}</div>
          <input type="file" id="file-picker-dock" multiple style="display:none" />
          <textarea
            class="composer-textarea"
            id="dock-task-input"
            rows="2"
            placeholder="${esc(employeePlaceholder(sel))}"
          >${esc(ui.taskDraft)}</textarea>
          ${renderSameProjectBusyHint(snap, [sel.seat.id])}
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="dock" title="引用项目文件或同事 (@)">@</button>
              <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="dock" title="调用已装技能或快捷指令 (/)">/</button>
              <button type="button" class="composer-icon-btn" data-attach-trigger="dock" title="添加文件或图片（支持拖入 / Ctrl+V 粘贴）">${FILE_ATTACH_SVG}</button>
              <span class="composer-chip" title="本次派活所在项目工作区">📁 ${esc(activeProjName)}</span>
              <button type="button" class="composer-chip" id="btn-open-memory" title="查看或编辑该员工的长期记忆 MEMORY.md">🧠 记忆${sel?.memoryJournalCount ? ` (${sel.memoryJournalCount})` : ''}</button>
              ${
                !compact
                  ? `<button type="button" class="composer-chip" id="btn-open-rules" title="找安人事给 TA 装技能或定规则">✦ ${skillCount} 技能 · ${ruleCount} 规则</button>`
                  : '<button type="button" class="composer-chip" id="btn-open-rules">技能/规则</button>'
              }
              <span class="composer-dispatch-options">
                <button
                  type="button"
                  class="composer-chip${ui.newSessionMode ? ' active' : ''}"
                  id="btn-toggle-new-session"
                  title="开启后下次派活将新建干净对话，不续接旧上下文"
                >${ui.newSessionMode ? '✓ 新开会话' : '＋ 新会话'}</button>
                <span id="dock-handoff-wrap">${renderHandoffToggleMarkup('btn-dock-handoff', [sel], snap.liveSeats, ui.dockHandoffOverride, compact)}</span>
              </span>
            </div>
            <div class="composer-tools-right">
              <div class="composer-model-wrap">
                <button type="button" class="composer-model-btn" id="btn-composer-model" title="查看并切换该员工的模型与思考强度">
                  <span>✦</span>
                  <span class="truncate">${esc(modelPillText)}</span>
                  <span style="opacity:0.55;font-size:10px;">▾</span>
                </button>
                ${ui.modelPopoverOpen ? renderComposerModelPopover(snap, sel.seat) : ''}
              </div>
              <span class="composer-voice-wrap" id="voice-wrap-dock">${renderVoiceControlMarkup(ui.voice, 'dock')}</span>
              ${shortcuts}
              <span class="composer-feedback" role="status"></span>
              <button type="button" class="composer-send-btn" id="btn-send-task" title="发送（留在房间内，不跳转窗口）">↑</button>
            </div>
          </div>
        </div>
      `
      }
    </div>
  `
}

export function renderEmptyDeskMenu(snap, menu) {
  if (!menu) return ''
  const dept = snap.state.departments.find((d) => d.id === menu.departmentId)
  if (!dept) return ''
  const cap = Math.max(1, Math.min(6, Number(dept.capacity) || 2))
  const isLastSlot = cap <= 1
  return `
    <div
      class="desk-micro-menu"
      id="desk-micro-menu"
      data-office-ui="1"
      style="left:clamp(6px, ${Number(menu.x)}px, 100% - 170px);top:clamp(6px, ${Number(menu.y)}px, 100% - ${menu.showMoveList ? 310 : 158}px);"
    >
      <div class="desk-micro-title">${esc(dept.name)} · 工位 ${menu.slotIndex + 1}</div>
      <button type="button" class="desk-micro-btn" id="micro-hire">＋ 招人入座</button>
      ${
        snap.liveSeats.length > 0
          ? '<button type="button" class="desk-micro-btn" id="micro-toggle-move">⇄ 调人过来</button>'
          : ''
      }
      ${
        menu.showMoveList
          ? `
        <div class="desk-micro-sub">
          ${snap.liveSeats
            .filter((ls) => !ls.seat.locked)
            .map(
              (ls) =>
                `<button type="button" class="desk-micro-btn" data-micro-move-seat="${esc(ls.seat.id)}">· ${esc(ls.seat.name)}</button>`
            )
            .join('')}
        </div>
      `
          : ''
      }
      <button type="button" class="desk-micro-btn danger" id="micro-delete-slot">
        ${isLastSlot ? '× 删此隔间' : '× 删此工位'}
      </button>
    </div>
  `
}

export function renderMemoryModal(snap, ui) {
  const data = ui.memoryData
  const ls = snap.liveSeats.find((s) => s.seat.id === (data?.seatId || ui.selectedSeatId))
  if (!ls) return ''
  const project = ui.memoryTab === 'project'
  const journals = project ? [] : data?.journalFiles ?? []
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" style="max-width:680px;">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:30px;height:30px;font-size:13px;background:${esc(ls.seat.look.outfitColor || '#7cb5ec')}">${esc(ls.seat.name.slice(0, 1))}</span>
            <div>
              <div class="modal-title" style="display:flex;align-items:center;gap:7px;">
                <span>${esc(ls.seat.name)} · 长期记忆</span>
                ${
                  ls.isOfficialBot
                    ? '<span class="bot-badge">✓ 左侧官方 Bot 原生记忆</span>'
                    : '<span class="bot-badge pending">待转官方 Bot</span>'
                }
              </div>
              <div class="modal-sub">${esc(data?.homeDir || ls.seat.workspacePath || '')}</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            ${
              !ls.isOfficialBot
                ? '<button type="button" class="pill-btn mint" id="btn-memory-upgrade-bot">✦ 转为官方 Bot</button>'
                : ''
            }
            <button type="button" class="icon-btn" id="btn-close-modal">×</button>
          </div>
        </div>
        <div class="modal-body">
          ${
            ui.memoryLoading
              ? '<div class="empty-hint">正在读取本项目和员工通用记忆…</div>'
              : `
            <div class="memory-tabs">
              <button type="button" data-memory-tab="project" aria-pressed="${project}">📁 本项目专属记忆 (${esc(snap.activeScope.workspaceName)})</button>
              <button type="button" data-memory-tab="global" aria-pressed="${!project}">🌐 员工通用记忆 (MEMORY.md)</button>
            </div>
            <div class="field-group">
              <div class="memory-scope-note${project ? '' : ' shared'}">${project
                ? '仅在当前项目生效。其他项目的派活不会引用这份记忆。'
                : '跨项目共享，仅建议记录通用工作规范与个人偏好，切勿写入单一项目业务细节。'}</div>
              ${
                !project && (data?.suspectedGlobalLeakLines?.length ?? 0) > 0
                  ? `
                <div class="memory-leak-bar">
                  <span>检测到 ${data.suspectedGlobalLeakLines.length} 条疑似属于「${esc(snap.activeScope.workspaceName)}」的记录留在通用记忆中</span>
                  <button type="button" class="pill-btn mint" id="btn-move-memory-leaks">一键移入本项目记忆</button>
                </div>
              `
                  : ''
              }
              <div class="memory-file-path">${esc(project ? data?.projectMemoryPath || '' : (data?.homeDir || '') + '/MEMORY.md')}</div>
              <textarea
                class="textarea"
                id="memory-editor-ta"
                style="min-height:220px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;"
                placeholder="${project ? '记录本项目的架构决策和交付经验…' : '记录通用工作规范与个人偏好…'}"
              >${esc(project ? ui.memoryProjectDraft : ui.memoryDraft)}</textarea>
            </div>
            ${
              journals.length > 0
                ? `
              <div class="field-group">
                <div class="field-label">细分记忆日志（memory/ · 共 ${journals.length} 篇）</div>
                <div class="memory-journal-list">
                  ${journals
                    .map(
                      (j) => `
                    <div class="memory-journal-item">
                      <div class="memory-journal-name">📄 memory/${esc(j.name)}</div>
                      <div class="memory-journal-preview">${esc(stripMarkdownForPreview(j.preview) || '（空）')}</div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              </div>
            `
                : ''
            }
          `
          }
        </div>
        <div class="modal-foot" style="justify-content:space-between;">
          <span style="font-size:11.5px;color:var(--muted);">
            ${project ? '仅保存当前项目的记忆' : '将更新所有项目共享的员工记忆'}
          </span>
          <div style="display:flex;gap:7px;">
            <button type="button" class="pill-btn" id="btn-close-modal-foot">取消</button>
            <button type="button" class="pill-btn primary" id="btn-save-memory" ${!data || ui.memoryLoading ? 'disabled' : ''}>保存记忆</button>
          </div>
        </div>
      </div>
    </div>
  `
}

export function renderAnswerTabs(ls, ui) {
  const tasks = [...(ls?.activeSubtasks ?? [])]
  const id = ui.answerSubtaskId
  if (!tasks.length && !id) return ''
  const active = tasks.find((st) => st.dispatchId === id)
  const selected = active || (id && ui.answerSubtaskMeta)
  if (!active && selected) {
    const failed = ui.answerSubtaskState === 'failed'
    tasks.push({ ...selected, state: failed ? 'failed' : 'done', stateLabel: failed ? '已中止' : '已结束' })
  }
  const current = tasks.find((st) => st.dispatchId === id)
  return `<div class="modal-subtask-tabs">
    <button type="button" data-answer-tab="" aria-pressed="${!id}">💬 主对话</button>
    ${tasks.map((st) => `<button type="button" data-answer-tab="${esc(st.dispatchId)}"
      title="${esc(stripMarkdownForPreview(st.title))}" aria-pressed="${id === st.dispatchId}">${subtaskDot(st)}
      <span class="truncate">⚙ ${esc(st.agent ? st.agent + ' · ' : '')}${esc(stripMarkdownForPreview(st.title))}</span></button>`).join('')}
    </div>${current ? `<div class="modal-subtask-status">
      <strong>${esc(current.stateLabel)}</strong><span>${esc(stripMarkdownForPreview(current.title))}</span>
      ${current.agent ? `<span class="subtask-agent">${esc(current.agent)}</span>` : ''}
    </div>` : ''}`
}

export function renderAnswerThread(ls, ui) {
  const child = Boolean(ui.answerSubtaskId)
  const history = child ? ui.answerSubtaskTurns : ui.answerTurns
  if (child ? ui.answerSubtaskLoading : ui.answerLoading) {
    return '<div class="empty-hint">正在读取最新对话记录…</div>'
  }
  if (!Array.isArray(history) || !history.length) {
    const text = child ? ui.answerSubtaskText : ui.answerText || ls.lastOutputFull || ls.lastOutputPreview || ''
    return `<div class="md-content">${renderSafeMarkdown(text)}</div>`
  }
  return `<div class="chat-thread">${renderChatTurns(history)}</div>`
}

export function renderAnswerModal(snap, seatId, ui) {
  const ls = snap.liveSeats.find((s) => s.seat.id === seatId)
  if (!ls) return ''
  const nextSeat =
    !ls.seat.locked && ls.seat.roleId !== 'hr' && ls.seat.nextSeatId
      ? snap.liveSeats.find((s) => s.seat.id === ls.seat.nextSeatId) ?? null
      : null
  const activeProjName = snap.activeScope.workspaceName
  const child = Boolean(ui.answerSubtaskId)

  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" style="max-width:720px;">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:32px;height:32px;font-size:13px;background:${esc(ls.seat.look.outfitColor || '#7cb5ec')}">${esc(ls.seat.name.slice(0, 1))}</span>
            <div>
              <div class="modal-title">${esc(ls.seat.name)} · ${esc(ls.seat.title)}</div>
              <div class="modal-sub">${esc(ls.department.name)} · ${esc(activeProjName)} · ✦ ${esc(ls.modelDisplayLabel)}${ls.scopedSessionShortId ? ` · #${esc(ls.scopedSessionShortId)}` : ''}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="pill-btn" id="btn-answer-refresh">刷新</button>
            <button type="button" class="pill-btn primary" id="btn-answer-goto">↗ 前往详情</button>
            <button type="button" class="icon-btn" id="btn-close-modal">×</button>
          </div>
        </div>
        <div id="answer-tabs-slot">${renderAnswerTabs(ls, ui)}</div>
        <div class="modal-body" id="answer-modal-scroll">${renderAnswerThread(ls, ui)}</div>
        <div class="modal-composer-foot">
          <div class="composer-box" data-composer-box="followup" style="padding:8px 10px 7px;">
            <div class="composer-suggest-anchor" id="suggest-anchor-followup"></div>
            <div class="composer-attachments" id="att-tray-followup">${renderComposerAttachmentsMarkup(ui.followupAttachments)}</div>
            <input type="file" id="file-picker-followup" multiple style="display:none" />
            <textarea
              class="composer-textarea"
              id="answer-followup-input"
              rows="2"
              style="min-height:40px;"
              placeholder="${child ? '向负责员工发送追问或纠偏指令 → ' : '在局内继续追问'}「${esc(ls.seat.name)}」… 支持 @文件、/技能、粘贴或拖入文件/图片或语音输入"
            >${esc(ui.followupDraft)}</textarea>
            <div class="composer-toolbar">
              <div class="composer-tools-left">
                <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="followup" title="引用项目文件或同事 (@)">@</button>
                <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="followup" title="调用已装技能 (/)">/</button>
                <button type="button" class="composer-icon-btn" data-attach-trigger="followup" title="添加文件或图片（支持拖入 / Ctrl+V 粘贴）">${FILE_ATTACH_SVG}</button>
                <span class="composer-chip">✦ ${esc(ls.modelDisplayLabel)}</span>
                ${
                  nextSeat && !child
                    ? `<button type="button" class="pill-btn mint" id="btn-answer-handoff">交给 ${esc(nextSeat.seat.name)} →</button>`
                    : ''
                }
              </div>
              <div class="composer-tools-right">
                <span class="composer-voice-wrap" id="voice-wrap-followup">${renderVoiceControlMarkup(ui.voice, 'followup')}</span>
                <span class="composer-feedback" role="status"></span>
                <button type="button" class="composer-send-btn" id="btn-answer-followup" title="发送追问">↑</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `
}

export function renderInstalledSkillChip(seatId, slug, rmAttr, green = false) {
  return `<span class="skill-chip${green ? ' installed' : ''}">
    <button type="button" class="skill-chip-main" data-view-skill="${esc(slug)}" data-view-skill-seat="${esc(seatId)}" title="点击查看「${esc(slug)}」详情">${green ? '✓ ' : ''}${esc(slug)}</button>
    <button type="button" class="chip-x" title="卸载此技能" aria-label="卸载「${esc(slug)}」" ${rmAttr}="${esc(slug)}">×</button>
  </span>`
}

export function renderSkillDetailModal(snap, ui) {
  const detail = ui.skillDetailData
  const slug = ui.skillDetailSlug || detail?.slug
  const owner = detail?.seatName || snap.liveSeats.find((s) => s.seat.id === ui.skillDetailSeatId)?.seat.name
  const files = detail?.extraFiles ?? []
  let body
  if (ui.skillDetailLoading) {
    body = '<div class="empty-hint" role="status">正在读取技能详情…</div>'
  } else if (!detail?.ok) {
    body = `<div class="skill-detail-error" role="alert">${esc(detail?.error || '无法读取技能详情，请稍后重试')}</div>`
  } else {
    body = `
      ${detail.description ? `<div class="skill-description">${esc(detail.description)}</div>` : ''}
      <div class="skill-path">
        <code id="skill-md-path">${esc(detail.skillMdPath)}</code>
        <button type="button" class="pill-btn" id="btn-copy-skill-path">复制路径</button>
      </div>
      ${files.length ? `<div class="skill-chips"><span class="modal-sub">配套文件</span>
        ${files.map((file) => `<span class="skill-chip">${esc(file)}</span>`).join('')}
      </div>` : ''}
      <div class="md-content">${renderSafeMarkdown(detail.markdown)}</div>`
  }
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card skill-detail" role="dialog" aria-modal="true" aria-labelledby="skill-title">
        <div class="modal-head">
          <div class="modal-title-group">
            <div class="modal-title" id="skill-title">✦ ${esc(detail?.name || slug)}</div>
            <span class="skill-chip installed">${esc(slug)}</span>
            <span class="modal-sub">归属：${esc(owner || '未知员工')}</span>
          </div>
          <button type="button" class="icon-btn" id="btn-close-modal" aria-label="关闭技能详情">×</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-foot">
          ${detail?.ok ? '<button type="button" class="pill-btn danger-soft" id="btn-remove-skill">卸载此技能</button>' : ''}
          <button type="button" class="pill-btn" id="btn-close-skill">${ui.skillDetailReturnModal ? '返回' : '关闭'}</button>
        </div>
      </div>
    </div>`
}

export function renderRulesModal(snap, seatId, ui) {
  const businessSeats = snap.liveSeats.filter((s) => !s.seat.locked && s.seat.roleId !== 'hr')
  const target =
    businessSeats.find((s) => s.seat.id === (ui.stewardTargetId || seatId)) ?? businessSeats[0] ?? null
  if (!target) {
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-card" style="max-width:460px;">
          <div class="modal-head">
            <div class="modal-title-group">
              <span class="seat-avatar" style="width:28px;height:28px;background:#229662">安</span>
              <div class="modal-title">安人事 · 独立技能与规则官</div>
            </div>
            <button type="button" class="icon-btn" id="btn-close-modal">×</button>
          </div>
          <div class="modal-body">
            <div class="empty-hint">请先添加至少一位业务员工，再让安人事去 GitHub 给 TA 安装专业 Skills 或制定规则。</div>
          </div>
        </div>
      </div>
    `
  }
  const rules = target.seat.rules ?? []
  const ghSkills = ui.ghResults ?? []
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" style="max-width:620px;">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:30px;height:30px;font-size:13px;background:#229662">安</span>
            <div>
              <div class="modal-title">安人事 · 制度与全网技能官</div>
              <div class="modal-sub">定规则 · 去 GitHub 搜专业 Skills 并直接安装</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <select class="select" id="steward-modal-target" style="width:auto;padding:4px 8px;">
              ${businessSeats
                .map(
                  (s) =>
                    `<option value="${esc(s.seat.id)}" ${s.seat.id === target.seat.id ? 'selected' : ''}>目标：${esc(s.seat.name)}</option>`
                )
                .join('')}
            </select>
            <button type="button" class="icon-btn" id="btn-close-modal">×</button>
          </div>
        </div>
        <div class="modal-body">
          <div class="field-group">
            <div class="field-label">一句话委派安人事（支持淘 GitHub 技能或定岗位规则）</div>
            <textarea
              class="textarea"
              id="rule-instruction-input"
              placeholder="例如：去 GitHub 给「${esc(target.seat.name)}」找一个专业的 PRD 评审 / 竞品分析 skill 并安装；或加一条必须遵守的工作规则…"
            >${esc(ui.ruleDraft)}</textarea>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:7px;flex-wrap:wrap;">
              <div class="rule-scope-seg" title="选择规则生效范围">
                <button type="button" class="rule-scope-opt${(ui.ruleScopeDraft || 'project') === 'project' ? ' active' : ''}" data-rule-scope="project">📁 仅本项目 (${esc(snap.activeScope.workspaceName)})</button>
                <button type="button" class="rule-scope-opt${ui.ruleScopeDraft === 'global' ? ' active' : ''}" data-rule-scope="global">🌐 全公司通用</button>
              </div>
              <div style="display:flex;gap:7px;flex-wrap:wrap;">
                <button type="button" class="pill-btn" id="btn-install-rule">⚡ 存为规则</button>
                <button type="button" class="pill-btn primary" id="btn-steward-hunt">🌐 派安人事上网淘技能并安装 →</button>
              </div>
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">GitHub 专业 Skills 直搜（关键词或粘贴 GitHub 仓库链接）</div>
            <div style="display:flex;gap:6px;">
              <input
                class="input"
                id="modal-gh-query"
                value="${esc(ui.ghQuery)}"
                placeholder="输入 产品 / PRD / UI / React / 测试 或粘贴 https://github.com/..."
              />
              <button type="button" class="pill-btn primary" id="btn-modal-gh-search" ${ui.ghSearching ? 'disabled' : ''}>${ui.ghSearching ? '搜索中…' : '搜 GitHub'}</button>
            </div>
            ${ui.ghWarning ? `<div style="font-size:11.5px;color:var(--muted);">${esc(ui.ghWarning)}</div>` : ''}
            ${
              ghSkills.length > 0
                ? `
              <div class="gh-skill-list">
                ${ghSkills
                  .map((sk) => {
                    const installed = target.installedSkills.includes(sk.slug)
                    return `
                      <div class="gh-skill-card">
                        <div class="gh-skill-meta">
                          <div class="gh-skill-title">
                            <span>${esc(sk.name)}</span>
                            ${sk.repo ? `<span class="gh-badge">${esc(sk.repo)}</span>` : ''}
                            ${sk.stars ? `<span class="gh-stars">★ ${sk.stars}</span>` : ''}
                          </div>
                          <div class="gh-skill-desc">${esc(sk.description)}</div>
                        </div>
                        <button
                          type="button"
                          class="pill-btn${installed ? ' mint' : ' primary'}"
                          data-install-gh-skill="${esc(sk.slug)}"
                          data-gh-installed="${installed ? '1' : '0'}"
                          data-gh-raw="${esc(sk.rawUrl || '')}"
                          data-gh-repo="${esc(sk.repo || '')}"
                          data-gh-url="${esc(sk.repoUrl || '')}"
                          title="${installed ? '点击卸载此技能' : `安装给 ${esc(target.seat.name)}`}"
                        >${installed ? '✓ 已装 · 撤回' : `＋ 装给 ${esc(target.seat.name)}`}</button>
                      </div>
                    `
                  })
                  .join('')}
              </div>
            `
                : ''
            }
          </div>

          <div class="field-group">
            <div class="field-label">「${esc(target.seat.name)}」已装技能 (${target.installedSkills.length})</div>
            <div class="skill-chips">
              ${
                target.installedSkills.length === 0
                  ? '<span style="font-size:11.5px;color:var(--muted);">暂无技能 · 可在上方让安人事搜装或直接搜 GitHub</span>'
                  : target.installedSkills
                      .map((slug) => renderInstalledSkillChip(target.seat.id, slug, 'data-modal-rm-skill', true))
                      .join('')
              }
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">${esc(target.seat.name)} · 岗位规则（已启用 ${rules.filter((r) => r.enabled).length} / 共 ${rules.length}）</div>
            ${
              rules.length === 0
                ? '<div class="empty-hint" style="padding:10px 4px;">暂未配置规则</div>'
                : rules
                    .map((r) => {
                      const isProj = r.ruleScope === 'project'
                      return `
                <div class="rule-item${r.enabled ? '' : ' paused'}">
                  <div style="min-width:0;flex:1;">
                    <div class="rule-title">
                      <span class="rule-scope-tag ${isProj ? 'project' : 'global'}">${isProj ? '项目' : '通用'}</span>
                      <span>${esc(r.title)}</span>
                    </div>
                    <div class="rule-desc">${esc(r.content)}</div>
                  </div>
                  <div class="rule-actions">
                    <button
                      type="button"
                      class="icon-btn"
                      style="width:26px;height:26px;font-size:12px;"
                      data-move-rule-scope="${esc(r.id)}"
                      data-target-scope="${isProj ? 'global' : 'project'}"
                      title="${isProj ? '转为全公司通用规则' : `转为仅「${esc(snap.activeScope.workspaceName)}」项目规则`}"
                    >⇄</button>
                    <button
                      type="button"
                      class="rule-switch${r.enabled ? ' on' : ''}"
                      role="switch"
                      aria-checked="${r.enabled ? 'true' : 'false'}"
                      data-toggle-rule="${esc(r.id)}"
                      data-next-enabled="${r.enabled ? '0' : '1'}"
                      title="${r.enabled ? '当前已生效，点击停用' : '当前已停用，点击启用'}"
                    >
                      <span class="rule-switch-track"><span class="rule-switch-thumb"></span></span>
                      <span>${r.enabled ? '已启用' : '已停用'}</span>
                    </button>
                    <button type="button" class="icon-btn" style="width:26px;height:26px;" title="删除规则" data-remove-rule="${esc(r.id)}">×</button>
                  </div>
                </div>
              `
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
    </div>
  `
}

function renderDrawerHeader(active, hasSelection, title) {
  const tabs = [['team', '团队'], ['cubicles', '隔间']]
  if (hasSelection) tabs.push(['settings', '配置'])
  return `<div class="modal-head">
    <div class="seg-tabs" role="group" aria-label="管理">
      ${tabs.map(([id, label]) => `<button type="button" class="seg-tab${active === id ? ' active' : ''}"
        data-drawer-tab="${id}" aria-pressed="${active === id}">${label}</button>`).join('')}
    </div>
    <button type="button" class="icon-btn" id="btn-close-drawer" aria-label="关闭管理">×</button>
  </div>
  <div class="modal-title drawer-title">${esc(title)}</div>`
}

export function renderTeamOverview(snap, selected) {
  const seats = snap.liveSeats
  const working = seats.filter((s) => s.liveStatus === 'working').length
  const tasks = seats.reduce((sum, s) => sum + (s.activeSubtaskCount || 0), 0)
  const names = new Map(seats.map(({ seat }) => [seat.id, seat.name]))
  const rows = seats.map((ls) => {
    const { seat, liveStatus } = ls
    const next = names.get(seat.nextSeatId)
    const status = liveStatus === 'working'
      ? `工作中${ls.activeSubtaskCount ? ` · ${ls.activeSubtaskCount} 个子任务` : ''}`
      : liveStatus === 'replied' ? '已回复 · 点看' : ls.liveBubbleText || '待命'
    const color = liveStatus === 'working' ? 'var(--sky)' : liveStatus === 'replied' ? 'var(--green)'
      : liveStatus === 'approval' ? 'var(--amber)' : '#b5a898'
    return `<div class="team-member">
      <button type="button" class="team-overview-row" data-select-seat="${esc(seat.id)}" aria-pressed="${seat.id === selected?.seat.id}">
        <span class="seat-avatar" style="background:${departmentAccent(seat.look?.outfitColor)}">${esc(seat.name.slice(0, 1))}</span>
        <span class="team-overview-main">
          <strong>${esc(seat.name)}</strong> ${ls.isOfficialBot ? '<span class="bot-badge">BOT</span>' : ''}
          ${next ? `<span class="team-route-mini">→ ${esc(next)}</span>` : ''}
          <small>${esc(ls.department?.name)} · ${esc(seat.title)}</small>
          <small>${ls.installedSkills?.length || 0} 技能 · ${esc(ls.activeRuleCount || 0)} 规则</small>
        </span>
        <span class="team-overview-status"><span class="status-dot" style="background:${color}"></span>${esc(status)}</span>
      </button>
      <button type="button" class="icon-btn" data-drawer-config-seat="${esc(seat.id)}" title="配置 ${esc(seat.name)}">⚙</button>
    </div>`
  }).join('')
  return `<div class="team-overview-kpis">
    <div><strong>${seats.length}</strong><span>在岗员工</span></div>
    <div><strong>${working}</strong><span>工作中${tasks ? ` · ${esc(tasks)} 子任务` : ''}</span></div>
    <div><strong>${esc(snap.meetingUnreadCount || 0)}</strong><span>待处理汇报</span></div>
  </div>
  <div class="team-overview-list">${rows || '<div class="empty-hint">暂无员工</div>'}</div>`
}

export function renderTeamDrawer(snap, selected, ui = {}) {
  const bots = (snap.unassignedBots || []).map((b) =>
    `<button type="button" class="seat-pill-bot" data-assign-bot="${esc(b.id)}">＋ 拉入官方 Bot：${esc(b.name)}</button>`
  ).join('')
  return `<div class="drawer-backdrop" id="drawer-backdrop">
    <div class="drawer-panel">
      ${renderDrawerHeader('team', selected, '团队与工作状态')}
      <div class="drawer-body">
        ${renderOfficialBotSyncBar(snap, ui, true)}
        ${bots ? `<div class="skill-chips">${bots}</div>` : ''}
        <div id="slot-team-overview">${renderTeamOverview(snap, selected)}</div>
      </div>
      <div class="drawer-foot">
        <button type="button" class="pill-btn" id="btn-team-hire">去制度官招人 →</button>
        <button type="button" class="pill-btn" data-drawer-tab="cubicles">去隔间管理 →</button>
      </div>
    </div>
  </div>`
}

export function renderSettingsDrawer(snap, selected) {
  if (!selected) return ''
  const { seat, installedSkills = [] } = selected
  const isFixedHr = Boolean(seat.locked || seat.roleId === 'hr')
  const otherSeats = snap.liveSeats.filter(
    (s) => s.seat.id !== seat.id && !s.seat.locked && s.seat.roleId !== 'hr'
  )
  const businessDepts = snap.state.departments.filter((d) => !d.locked)
  const next = otherSeats.find((s) => s.seat.id === seat.nextSeatId)
  const bots = snap.unassignedBots ?? []
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel">
        ${renderDrawerHeader('settings', true, '员工配置与外观')}
        <div class="drawer-body">
          <div class="drawer-identity">
            <span class="seat-avatar" style="background:${departmentAccent(seat.look?.outfitColor)}">${esc(seat.name.slice(0, 1))}</span>
            <strong>${esc(seat.name)}</strong><span class="modal-sub">${esc(seat.title)}</span>
            ${selected.isOfficialBot
              ? `<span class="bot-badge" title="${esc(seat.botName || seat.name)}">✓ 官方 Bot</span>`
              : '<span class="bot-badge pending">待转 Bot</span>'}
            ${selected.scopedSessionShortId ? `<span class="session-tag" title="本项目独立会话：${esc(selected.scopedSessionId)}">#${esc(selected.scopedSessionShortId)}</span>` : ''}
          </div>
          ${selected.isOfficialBot ? '' : `
            <div class="handoff-row">
              <button type="button" class="pill-btn mint" id="drw-propose-bot">✦ 转为左侧官方 Bot</button>
              <select class="select" id="drw-bind-bot" ${bots.length ? '' : 'disabled'}>
                <option value="">绑定已有官方 Bot…</option>
                ${bots.map((bot) => `<option value="${esc(bot.id)}">${esc(bot.name)}</option>`).join('')}
              </select>
            </div>`}
          <div class="scope-readonly">🔒 跟随当前隔离项目：${esc(snap.activeScope.workspaceName)}</div>
          ${
            isFixedHr
              ? ''
              : `
          <div class="field-row">
            <div class="field-group">
              <div class="field-label">姓名</div>
              <input class="input" id="drw-name" value="${esc(seat.name)}" />
            </div>
            <div class="field-group">
              <div class="field-label">岗位</div>
              <input class="input" id="drw-title" value="${esc(seat.title)}" placeholder="自定义岗位" />
            </div>
          </div>
          `
          }

          ${renderAgentModelPickers(snap.agentCatalog, seat.agent, seat.model, seat.effort, 'drw')}

          ${
            isFixedHr
              ? ''
              : `
            <div class="field-group">
              <div class="field-label">隔间</div>
              <select class="select" id="drw-dept">
                ${businessDepts
                  .map((d) => {
                    const cap = Math.max(1, Math.min(6, Number(d.capacity) || 2))
                    const cnt = snap.state.seats.filter((s) => s.departmentId === d.id).length
                    const full = d.id !== seat.departmentId && cnt >= cap
                    return `<option value="${esc(d.id)}" ${d.id === seat.departmentId ? 'selected' : ''} ${full ? 'disabled' : ''}>${esc(d.name)} (${cnt}/${cap})</option>`
                  })
                  .join('')}
              </select>
            </div>

          <div class="field-group">
            <div class="field-label">完工流转</div>
            <div class="policy-seg">
              ${Object.entries(POLICY_META)
                .map(
                  ([key, meta]) =>
                    `<button type="button" class="policy-opt${seat.handoffPolicy === key ? ' active' : ''}" data-drw-policy="${key}">${meta.short}</button>`
                )
                .join('')}
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">下一棒</div>
            <div class="handoff-row">
              <select class="select" id="drw-next">
                <option value="">无</option>
                ${otherSeats
                  .map(
                    (o) =>
                      `<option value="${esc(o.seat.id)}" ${seat.nextSeatId === o.seat.id ? 'selected' : ''}>${esc(o.seat.name)} · ${esc(o.seat.title)}</option>`
                  )
                  .join('')}
              </select>
              ${next ? `<button type="button" class="pill-btn mint" id="drw-handoff-now">交给 ${esc(next.seat.name)} →</button>` : ''}
            </div>
          </div>

          <label class="field-group">
            <span class="field-label">岗位职责</span>
            <textarea class="textarea" id="drw-purpose" placeholder="岗位职责说明…">${esc(seat.soulPurpose)}</textarea>
          </label>
          `
          }

          <div class="field-group">
            <div class="drawer-skills">
              <span class="field-label">技能 (${installedSkills.length}) · 规则 (${esc(selected.activeRuleCount || 0)})</span>
              <button type="button" class="pill-btn" id="drw-add-skill">＋ 技能</button>
              <button type="button" class="pill-btn" id="drw-open-rules">＋ 规则</button>
            </div>
            <div class="skill-chips">
              ${installedSkills.map((slug) => renderInstalledSkillChip(seat.id, slug, 'data-drw-rm-skill')).join('') || '<span class="modal-sub">暂无技能</span>'}
            </div>
          </div>

          <div class="field-row">
            <div class="field-group">
              <div class="field-label">发型</div>
              <select class="select" id="drw-hair">
                ${HAIR_STYLES.map(
                  (h) => `<option value="${h.id}" ${seat.look.hairStyle === h.id ? 'selected' : ''}>${h.label}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field-group">
              <div class="field-label">配饰</div>
              <select class="select" id="drw-acc">
                ${ACCESSORIES.map(
                  (a) => `<option value="${a.id}" ${seat.look.accessory === a.id ? 'selected' : ''}>${a.label}</option>`
                ).join('')}
              </select>
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">色系</div>
            <div class="swatch-row">
              ${LOOK_SWATCHES.map(
                (sw, idx) =>
                  `<button type="button" class="swatch-dot${seat.look.outfitColor === sw.outfitColor ? ' active' : ''}" style="background:${sw.outfitColor}" data-drw-color="${idx}"></button>`
              ).join('')}
            </div>
          </div>
        </div>

        <div class="drawer-foot">
          <button type="button" class="pill-btn" id="drw-open-memory">🧠 记忆</button>
          <button type="button" class="pill-btn" id="drw-open-chat">↗ 原对话</button>
          ${isFixedHr ? '<button type="button" class="pill-btn" id="drw-goto-hr">去淘 GitHub 技能 →</button><span class="gh-badge">固定独立岗位</span>' : '<button type="button" class="pill-btn danger" id="drw-remove-seat">移出工位</button>'}
        </div>
      </div>
    </div>
  `
}

export function renderCubiclesDrawer(snap, ui) {
  const depts = [...snap.state.departments].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel">
        ${renderDrawerHeader('cubicles', ui.selectedSeatId, '隔间与活工位')}
        <div class="drawer-body">
          <div style="display:flex;gap:6px;">
            <input
              type="text"
              class="input"
              id="new-dept-name"
              value="${esc(ui.newDeptName)}"
              placeholder="新隔间名称…"
            />
            <button type="button" class="pill-btn primary" id="btn-add-dept">＋ 新增</button>
          </div>

          ${
            depts.length === 0
              ? '<div class="empty-hint">暂无隔间，点上方新增</div>'
              : depts
                  .map((dept) => {
                    const isLockedDept = Boolean(dept.locked)
                    const cap = isLockedDept ? 1 : Math.max(1, Math.min(6, Number(dept.capacity) || 2))
                    const seatsInDept = snap.liveSeats.filter((s) => s.seat.departmentId === dept.id)
                    const slots = Array.from({ length: cap }, (_, slotIndex) => ({
                      slotIndex,
                      occ: seatsInDept.find((s) => s.seat.seatIndex === slotIndex) ?? null
                    }))
                    const isHl = ui.focusDeptId === dept.id
                    return `
              <div class="cubicle-card${isHl ? ' highlight' : ''}">
                <div class="cubicle-head">
                  <span class="room-dot" style="background:${departmentAccent(dept.accent)}"></span>
                  ${
                    isLockedDept
                      ? `<strong style="font-size:13px;flex:1;">${esc(dept.name)}</strong><span class="gh-badge">固定独立岗位</span>`
                      : `
                    <input
                      type="text"
                      class="cubicle-name-input"
                      data-dept-rename="${esc(dept.id)}"
                      value="${esc(dept.name)}"
                    />
                    <div class="stepper" title="增减工位数">
                      <button type="button" data-dept-cap-delta="${esc(dept.id)}" data-delta="-1" ${cap <= Math.max(1, seatsInDept.length) ? 'disabled style="opacity:0.35"' : ''}>－</button>
                      <span>${cap}座</span>
                      <button type="button" data-dept-cap-delta="${esc(dept.id)}" data-delta="1" ${cap >= 6 ? 'disabled style="opacity:0.35"' : ''}>＋</button>
                    </div>
                    <button type="button" class="chip-x" title="删除整个隔间" data-dept-delete="${esc(dept.id)}">×</button>
                  `
                  }
                </div>

                <div class="desk-chip-list">
                  ${slots
                    .map(({ slotIndex, occ }) =>
                      occ
                        ? `
                      <div
                        class="desk-chip${ui.selectedSeatId === occ.seat.id ? ' selected' : ''}"
                        ${occ.seat.locked ? '' : `draggable="true" data-drag-seat="${esc(occ.seat.id)}" data-drop-dept="${esc(dept.id)}" data-drop-slot="${slotIndex}"`}
                      >
                        <button type="button" data-select-seat="${esc(occ.seat.id)}">
                          <span class="status-dot" style="background:${departmentAccent(occ.seat.look?.outfitColor)}"></span>
                          ${esc(occ.seat.name)}
                        </button>
                        ${
                          occ.seat.locked
                            ? ''
                            : `<button type="button" class="chip-x" title="移出工位" data-vacate-seat="${esc(occ.seat.id)}">×</button>`
                        }
                      </div>
                    `
                        : `
                      <div
                        class="desk-chip empty"
                        data-drop-dept="${esc(dept.id)}"
                        data-drop-slot="${slotIndex}"
                      >
                        <button type="button" data-hire-slot-dept="${esc(dept.id)}" style="font-size:11.5px;color:inherit;">＋ 空位</button>
                        <button
                          type="button"
                          class="chip-x"
                          title="${cap <= 1 ? '删此隔间' : '删此工位'}"
                          data-del-slot-dept="${esc(dept.id)}"
                          data-del-slot-idx="${slotIndex}"
                          data-del-slot-last="${cap <= 1 ? '1' : '0'}"
                        >×</button>
                      </div>
                    `
                    )
                    .join('')}
                </div>
              </div>
            `
                  })
                  .join('')
          }
        </div>
      </div>
    </div>
  `
}

export function renderWorkflowPage(snap, ui) {
  const seats = snap.liveSeats.filter((s) => !s.seat.locked && s.seat.roleId !== 'hr')
  const validChain = (ui.wfChainIds ?? []).filter((id) => seats.some((s) => s.seat.id === id))
  const pickSeatId = ui.wfPickId || seats[0]?.seat.id || ''

  return `
    <div class="page-grid">
      <div class="surface-card">
        <div class="card-title"><span>自建工作树</span></div>
        <div class="field-group">
          <div class="field-label">主题</div>
          <input class="input" id="wf-title" value="${esc(ui.wfTitle)}" placeholder="输入本次任务主题…" />
        </div>
        <div class="field-group">
          <div class="field-label">目标</div>
          <textarea class="textarea" id="wf-obj" placeholder="描述最终产出目标…">${esc(ui.wfObjective)}</textarea>
        </div>
        <div class="field-group">
          <div class="field-label" style="display:flex;justify-content:space-between;align-items:center;">
            <span>执行顺序（由你自行添加）</span>
            ${
              seats.some((s) => Boolean(s.seat.nextSeatId))
                ? '<button type="button" class="pill-btn" style="padding:2px 8px;font-size:11px;" id="btn-wf-fill-routes">按当前连线填充</button>'
                : ''
            }
          </div>
          ${
            seats.length === 0
              ? '<div class="empty-hint" style="padding:8px 0;">请先添加员工后再编排工作树</div>'
              : `
            <div style="display:flex;gap:6px;">
              <select class="select" id="wf-pick-seat">
                ${seats
                  .map(
                    (s) =>
                      `<option value="${esc(s.seat.id)}" ${s.seat.id === pickSeatId ? 'selected' : ''}>${esc(s.seat.name)} · ${esc(s.seat.title)}</option>`
                  )
                  .join('')}
              </select>
              <button type="button" class="pill-btn" id="btn-wf-add-node">＋ 加入链路</button>
            </div>
          `
          }
          ${
            validChain.length === 0
              ? '<div style="font-size:11.5px;color:var(--muted);padding:4px 2px;">尚未添加节点，请从上方选择员工逐个加入</div>'
              : `
            <div class="wf-chain" style="margin-top:4px;">
              ${validChain
                .map((id, idx) => {
                  const found = seats.find((s) => s.seat.id === id)
                  return `<span class="wf-node">${idx + 1}. ${esc(found?.seat.name || '')}<button type="button" class="chip-x" data-wf-rm-idx="${idx}">×</button></span>`
                })
                .join('<span style="color:var(--muted)">→</span>')}
            </div>
          `
          }
        </div>
        <button type="button" class="pill-btn primary" id="btn-wf-launch" ${validChain.length === 0 ? 'disabled' : ''}>启动流水线</button>
      </div>

      <div class="surface-card">
        <div class="card-title"><span>运行记录 (${snap.state.runs.length})</span></div>
        ${
          snap.state.runs.length === 0
            ? '<div class="empty-hint">暂无流水线</div>'
            : snap.state.runs
                .slice(0, 12)
                .map(
                  (run) => `
              <div class="cubicle-card">
                <div class="cubicle-head">
                  <strong>${esc(run.title)}</strong>
                  <span style="font-size:11px;color:var(--muted);">${run.status === 'completed' ? '已完成' : '进行中'}</span>
                </div>
                <div class="wf-chain">
                  ${run.steps
                    .map((st) => {
                      const cls =
                        st.status === 'completed'
                          ? ' done'
                          : st.status === 'awaiting_boss'
                            ? ' awaiting'
                            : st.status === 'in_progress'
                              ? ' active'
                              : ''
                      return `<button type="button" class="wf-node${cls}" data-wf-open-seat="${esc(st.seatId)}">${esc(st.employeeName)}</button>`
                    })
                    .join('<span style="color:var(--muted)">→</span>')}
                </div>
                ${run.steps
                  .filter((st) => st.status === 'in_progress' || st.status === 'awaiting_boss')
                  .map(
                    (st) => `
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      ${
                        st.status === 'awaiting_boss'
                          ? `<button type="button" class="pill-btn mint" data-wf-act="approve_and_handoff" data-run-id="${esc(run.id)}" data-step-id="${esc(st.id)}">批准放行</button>`
                          : `<button type="button" class="pill-btn" data-wf-act="complete" data-run-id="${esc(run.id)}" data-step-id="${esc(st.id)}">完成节点</button>`
                      }
                      <button type="button" class="pill-btn danger" data-wf-act="reject" data-run-id="${esc(run.id)}" data-step-id="${esc(st.id)}">打回</button>
                    </div>
                  `
                  )
                  .join('')}
              </div>
            `
                )
                .join('')
        }
      </div>
    </div>
  `
}

export function renderHrPage(snap, ui) {
  const seats = snap.liveSeats
  const businessSeats = seats.filter((s) => !s.seat.locked && s.seat.roleId !== 'hr')
  const targetSeat =
    businessSeats.find((s) => s.seat.id === ui.equipSeatId) ?? businessSeats[0] ?? null
  const targetRules = targetSeat?.seat.rules ?? []
  const ghSkills = ui.ghResults ?? []
  const businessDepts = snap.state.departments.filter((d) => !d.locked)

  return `
    <div class="page-grid">
      <div class="surface-card">
        <div class="steward-banner">
          <span class="seat-avatar" style="width:34px;height:34px;font-size:14px;background:#229662">安</span>
          <div>
            <div style="font-weight:700;font-size:14px;">安人事 · 全能人事总管 & 技能制度官</div>
            <div style="font-size:11.5px;color:var(--muted);">直接说需求即可：自动招聘员工并装载技能包、建部门、连工作流、找 GitHub 技能、制定岗位规则</div>
          </div>
        </div>
        <div id="slot-hr-live" style="display:flex;flex-direction:column;gap:7px;">${renderHrLiveFeedback(snap)}</div>
        <div class="field-group">
          <div class="field-label">直接向安人事下达指令（不限任务类型）</div>
          <textarea class="textarea" id="hr-rule-input" placeholder="例如：帮我招一个资深程序员放到研发部，把前后端与架构技能包都装好；或把产品和设计串联成自动交接工作流…">${esc(ui.ruleDraft)}</textarea>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:7px;flex-wrap:wrap;">
            ${
              targetSeat
                ? `
              <div class="rule-scope-seg" title="选择快速保存规则的生效范围">
                <button type="button" class="rule-scope-opt${(ui.ruleScopeDraft || 'project') === 'project' ? ' active' : ''}" data-rule-scope="project">📁 仅本项目 (${esc(snap.activeScope.workspaceName)})</button>
                <button type="button" class="rule-scope-opt${ui.ruleScopeDraft === 'global' ? ' active' : ''}" data-rule-scope="global">🌐 全公司通用</button>
              </div>
            `
                : '<span></span>'
            }
            <div style="display:flex;gap:7px;flex-wrap:wrap;">
              ${targetSeat ? `<button type="button" class="pill-btn" id="btn-hr-install-rule">⚡ 存为「${esc(targetSeat.seat.name)}」规则</button>` : ''}
              <button type="button" class="pill-btn primary" id="btn-hr-steward-hunt">✦ 交给安人事执行 →</button>
            </div>
          </div>
        </div>
        ${
          !targetSeat
            ? '<div class="empty-hint" style="padding:10px 4px;">提示：可直接用上方输入框让安人事帮你招人配技能，或在右侧手动添加员工。</div>'
            : `
          <div class="field-group">
            <div class="field-label">手动查看 / 装配员工技能与规则</div>
            <select class="select" id="hr-target-seat">
              ${businessSeats
                .map(
                  (s) =>
                    `<option value="${esc(s.seat.id)}" ${s.seat.id === targetSeat.seat.id ? 'selected' : ''}>${esc(s.seat.name)} · ${esc(s.seat.title)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="field-group">
            <div class="field-label">「${esc(targetSeat.seat.name)}」已安装的技能 (${targetSeat.installedSkills.length})</div>
            <div class="skill-chips">
              ${
                targetSeat.installedSkills.length === 0
                  ? '<span style="font-size:11.5px;color:var(--muted);">暂无技能 · 可在上方派安人事去 GitHub 淘，或直接搜索安装</span>'
                  : targetSeat.installedSkills
                      .map((slug) => renderInstalledSkillChip(targetSeat.seat.id, slug, 'data-hr-rm-skill', true))
                      .join('')
              }
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">GitHub 专业 Skills 直搜（安装给「${esc(targetSeat.seat.name)}」）</div>
            <div style="display:flex;gap:6px;">
              <input class="input" id="hr-gh-query" value="${esc(ui.ghQuery)}" placeholder="输入 产品 / UI / React / 视频 或粘贴 GitHub 链接…" />
              <button type="button" class="pill-btn primary" id="btn-hr-gh-search" ${ui.ghSearching ? 'disabled' : ''}>${ui.ghSearching ? '搜索中…' : '搜 GitHub'}</button>
            </div>
            ${ui.ghWarning ? `<div style="font-size:11.5px;color:var(--muted);">${esc(ui.ghWarning)}</div>` : ''}
            ${
              ghSkills.length > 0
                ? `
              <div class="gh-skill-list">
                ${ghSkills
                  .map((sk) => {
                    const installed = targetSeat.installedSkills.includes(sk.slug)
                    return `
                      <div class="gh-skill-card">
                        <div class="gh-skill-meta">
                          <div class="gh-skill-title">
                            <span>${esc(sk.name)}</span>
                            ${sk.repo ? `<span class="gh-badge">${esc(sk.repo)}</span>` : ''}
                            ${sk.stars ? `<span class="gh-stars">★ ${sk.stars}</span>` : ''}
                          </div>
                          <div class="gh-skill-desc">${esc(sk.description)}</div>
                        </div>
                        <button
                          type="button"
                          class="pill-btn${installed ? ' mint' : ' primary'}"
                          data-install-gh-skill="${esc(sk.slug)}"
                          data-gh-installed="${installed ? '1' : '0'}"
                          data-gh-raw="${esc(sk.rawUrl || '')}"
                          data-gh-repo="${esc(sk.repo || '')}"
                          data-gh-url="${esc(sk.repoUrl || '')}"
                          title="${installed ? '点击撤回卸载' : `安装给 ${esc(targetSeat.seat.name)}`}"
                        >${installed ? '✓ 已装 · 撤回' : '＋ 安装'}</button>
                      </div>
                    `
                  })
                  .join('')}
              </div>
            `
                : ''
            }
          </div>

          ${
            targetRules.length > 0
              ? `
            <div class="field-group">
              <div class="field-label">「${esc(targetSeat.seat.name)}」岗位规则（已启用 ${targetRules.filter((r) => r.enabled).length} / 共 ${targetRules.length}）</div>
              ${targetRules
                .map((r) => {
                  const isProj = r.ruleScope === 'project'
                  return `
                  <div class="rule-item${r.enabled ? '' : ' paused'}">
                    <div style="min-width:0;flex:1;">
                      <div class="rule-title">
                        <span class="rule-scope-tag ${isProj ? 'project' : 'global'}">${isProj ? '项目' : '通用'}</span>
                        <span>${esc(r.title)}</span>
                      </div>
                      <div class="rule-desc">${esc(r.content)}</div>
                    </div>
                    <div class="rule-actions">
                      <button
                        type="button"
                        class="icon-btn"
                        style="width:24px;height:24px;font-size:11.5px;"
                        data-hr-move-rule="${esc(r.id)}"
                        data-target-scope="${isProj ? 'global' : 'project'}"
                        title="${isProj ? '转为全公司通用规则' : `转为仅「${esc(snap.activeScope.workspaceName)}」项目规则`}"
                      >⇄</button>
                      <button
                        type="button"
                        class="rule-switch${r.enabled ? ' on' : ''}"
                        role="switch"
                        aria-checked="${r.enabled ? 'true' : 'false'}"
                        data-hr-toggle-rule="${esc(r.id)}"
                        data-next-enabled="${r.enabled ? '0' : '1'}"
                        title="${r.enabled ? '当前已生效，点击停用' : '当前已停用，点击启用'}"
                      >
                        <span class="rule-switch-track"><span class="rule-switch-thumb"></span></span>
                        <span>${r.enabled ? '已启用' : '已停用'}</span>
                      </button>
                      <button type="button" class="chip-x" title="删除规则" data-hr-rm-rule="${esc(r.id)}">×</button>
                    </div>
                  </div>
                `
                })
                .join('')}
            </div>
          `
              : ''
          }

          ${
            (ui.skillCatalog ?? []).length > 0
              ? `
            <div class="field-group">
              <div class="field-label">从本机已有技能复制给「${esc(targetSeat.seat.name)}」（再点可撤回）</div>
              <div class="skill-chips">
                ${(ui.skillCatalog ?? [])
                  .slice(0, 12)
                  .map((sk) => {
                    const has = targetSeat.installedSkills.includes(sk.slug)
                    return `
                      <button
                        type="button"
                        class="pill-btn${has ? ' mint' : ''}"
                        data-hr-toggle-skill="${esc(sk.slug)}"
                        data-skill-has="${has ? '1' : '0'}"
                        data-skill-source="${esc(sk.source)}"
                        data-skill-dir="${esc(sk.sourceDir || '')}"
                        title="${has ? '点击撤回卸载' : `复制安装给 ${esc(targetSeat.seat.name)}`}"
                      >${has ? '✓ ' : '＋ '}${esc(sk.name)}${has ? ' ×' : ''}</button>
                    `
                  })
                  .join('')}
              </div>
            </div>
          `
              : ''
          }
        `
        }
      </div>

      <div class="surface-card">
        <div class="card-title"><span>添加自定义员工</span></div>

        <div class="field-row">
          <div class="field-group">
            <div class="field-label">姓名</div>
            <input class="input" id="hire-name" value="${esc(ui.hireName)}" placeholder="输入姓名…" />
          </div>
          <div class="field-group">
            <div class="field-label">岗位名称</div>
            <input class="input" id="hire-title" value="${esc(ui.hireTitle)}" placeholder="自定义岗位…" />
          </div>
        </div>

        <div class="field-row">
          <div class="field-group">
            <div class="field-label">隔间</div>
            ${
              businessDepts.length > 0
                ? `
              <select class="select" id="hire-dept">
                ${businessDepts
                  .map((d) => {
                    const cap = Math.max(1, Math.min(6, Number(d.capacity) || 2))
                    const cnt = snap.state.seats.filter((s) => s.departmentId === d.id).length
                    return `<option value="${esc(d.id)}" ${d.id === ui.hireDeptId ? 'selected' : ''}>${esc(d.name)} (${cnt}/${cap})</option>`
                  })
                  .join('')}
              </select>
            `
                : `<input class="input" id="hire-new-dept-name" value="${esc(ui.hireNewDeptName)}" placeholder="输入新隔间名（将自动创建）…" />`
            }
          </div>
          <div class="field-group">
            <div class="field-label">交给下一棒</div>
            <select class="select" id="hire-next">
              <option value="">无</option>
              ${businessSeats
                .map(
                  (s) =>
                    `<option value="${esc(s.seat.id)}" ${ui.hireNextId === s.seat.id ? 'selected' : ''}>→ ${esc(s.seat.name)}（${esc(s.seat.title)}）</option>`
                )
                .join('')}
            </select>
          </div>
        </div>

        <div class="field-group">
          <div class="field-label">完工去向</div>
          <div class="policy-seg">
            ${Object.entries(POLICY_META)
              .map(
                ([key, meta]) =>
                  `<button type="button" class="policy-opt${ui.hirePolicy === key ? ' active' : ''}" data-hire-policy="${key}">${meta.short}</button>`
              )
              .join('')}
          </div>
        </div>

        ${renderAgentModelPickers(snap.agentCatalog, ui.hireAgent, ui.hireModel, ui.hireEffort, 'hire')}

        <div class="field-group">
          <div class="field-label">岗位职责</div>
          <textarea class="textarea" id="hire-purpose" style="min-height:56px;" placeholder="描述这个岗位具体做什么…">${esc(ui.hirePurpose)}</textarea>
        </div>

        <div class="field-group">
          <div class="field-label">形象</div>
          <div class="swatch-row">
            ${LOOK_SWATCHES.map(
              (sw, idx) =>
                `<button type="button" class="swatch-dot${ui.hireLookIdx === idx ? ' active' : ''}" style="background:${sw.outfitColor}" data-hire-look="${idx}"></button>`
            ).join('')}
          </div>
        </div>

        <button type="button" class="pill-btn primary" id="btn-hire-submit">入职上岗</button>
      </div>
    </div>
  `
}
