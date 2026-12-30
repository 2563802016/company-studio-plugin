export const POLICY_META = {
  report_to_boss: { short: '汇报老板' },
  auto_handoff: { short: '直交下一人' },
  cc_and_handoff: { short: '抄送直交' }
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

export const ROLE_PRESETS = [
  {
    roleId: 'pm',
    name: '林产品',
    title: '产品经理',
    policy: 'report_to_boss',
    skills: ['prd-authoring', 'codebase-business-audit'],
    lookIdx: 0,
    purpose: '负责产品需求与代码业务梳理，产出结构化 PRD 与验收清单。'
  },
  {
    roleId: 'ui',
    name: '苏视觉',
    title: 'UI 设计师',
    policy: 'auto_handoff',
    skills: ['ui-design-system', 'interactive-prototype'],
    lookIdx: 1,
    purpose: '负责视觉风格、界面组件规范与交互原型。'
  },
  {
    roleId: 'dev',
    name: '陈架构',
    title: '全栈开发',
    policy: 'auto_handoff',
    skills: ['fullstack-architecture', 'code-review-rigor', 'codebase-business-audit'],
    lookIdx: 2,
    purpose: '负责高质量代码实现、架构设计与构建验证。'
  },
  {
    roleId: 'qa',
    name: '周质量',
    title: '测试验收',
    policy: 'report_to_boss',
    skills: ['qa-acceptance-plan', 'code-review-rigor'],
    lookIdx: 5,
    purpose: '负责验收测试、边界排查与上线质量把关。'
  },
  {
    roleId: 'video',
    name: '陆剪辑',
    title: '视频剪辑',
    policy: 'report_to_boss',
    skills: ['short-video-script', 'ffmpeg-video-editing'],
    lookIdx: 3,
    purpose: '负责短视频分镜脚本、成片剪辑与多平台发布。'
  },
  {
    roleId: 'growth',
    name: '小橙运营',
    title: '增长运营',
    policy: 'cc_and_handoff',
    skills: ['growth-content-ops', 'short-video-script'],
    lookIdx: 6,
    purpose: '负责选题策划、多平台分发文案与转化复盘。'
  },
  {
    roleId: 'hr',
    name: '安人事',
    title: '人事专家',
    policy: 'report_to_boss',
    skills: ['hr-skill-hunter'],
    lookIdx: 4,
    purpose: '负责为员工制定岗位规则、搜寻并安装专属 Skills。'
  },
  {
    roleId: 'custom',
    name: '',
    title: '',
    policy: 'report_to_boss',
    skills: [],
    lookIdx: 7,
    purpose: ''
  }
]

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Safe, lightweight Markdown renderer (always escapes raw HTML first) */
export function renderSafeMarkdown(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return '<div class="empty-hint">暂无内容</div>'

  const blocks = []
  const escaped = esc(text)
  const fenced = escaped.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const idx = blocks.length
    blocks.push(`<pre><code>${code.trimEnd()}</code></pre>`)
    return `\u0000BLOCK_${idx}\u0000`
  })

  const lines = fenced.split(/\r?\n/)
  const out = []
  let inList = false

  const closeList = () => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }

  const inline = (line) =>
    line
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      closeList()
      continue
    }
    const blockMatch = line.match(/^\u0000BLOCK_(\d+)\u0000$/)
    if (blockMatch) {
      closeList()
      out.push(blocks[Number(blockMatch[1])])
      continue
    }
    const hMatch = line.match(/^#{1,3}\s+(.+)$/)
    if (hMatch) {
      closeList()
      out.push(`<h3>${inline(hMatch[1])}</h3>`)
      continue
    }
    const liMatch = line.match(/^(?:[-*•]|\d+\.)\s+(.+)$/)
    if (liMatch) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push(`<li>${inline(liMatch[1])}</li>`)
      continue
    }
    closeList()
    out.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  return out.join('')
}

function getModelPickerOptions(catalog, selectedAgent, selectedModel, selectedEffort) {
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
    selectedModel,
    selectedEffort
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
              : `<option value="">默认</option>`
          }
        </select>
      </div>
      <div class="field-group">
        <div class="field-label">思考</div>
        <select class="select" id="${prefix}-effort" ${efforts.length === 0 ? 'disabled' : ''}>
          ${
            efforts.length > 0
              ? efforts
                  .map(
                    (e) =>
                      `<option value="${esc(e.value)}" ${e.value === (selectedEffort || activeModel?.defaultEffort) ? 'selected' : ''}>${esc(e.label)}</option>`
                  )
                  .join('')
              : `<option value="">标准</option>`
          }
        </select>
      </div>
    </div>
  `
}

export function renderProjectMenu(snap) {
  const activeId = snap.state.activeProjectId || null
  const items = [
    { id: '', name: '跟随当前工作区', path: snap.activeWorkspaceName || '' },
    ...snap.projects
  ]
  return `
    <div class="project-menu" id="project-menu">
      ${items
        .map((p) => {
          const isActive = (p.id || null) === activeId
          return `
            <button type="button" class="project-menu-item${isActive ? ' active' : ''}" data-pick-project="${esc(p.id)}">
              <span>${esc(p.name)}</span>
              ${p.path ? `<span class="project-menu-path">${esc(p.path)}</span>` : ''}
            </button>
          `
        })
        .join('')}
    </div>
  `
}

export function renderWorkingStrip(liveSeats, compact = false) {
  const working = liveSeats.filter((s) => s.liveStatus === 'working')
  if (working.length === 0) return ''
  return working
    .map(
      (ls) => `
      <div class="working-card">
        <div class="working-card-main">
          <span class="spin-ring"></span>
          <div class="truncate">
            <strong>${esc(ls.seat.name)} 工作中</strong>
            <span style="opacity:0.82;"> · ${esc(ls.liveActivityText || ls.liveBubbleText)}</span>
          </div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;">
          <button type="button" class="pill-btn" style="padding:3px 9px;font-size:11px;" data-watch-seat="${esc(ls.seat.id)}">看进度</button>
          ${
            !compact
              ? `<button type="button" class="pill-btn" style="padding:3px 9px;font-size:11px;" data-goto-seat="${esc(ls.seat.id)}">↗ 详情</button>`
              : ''
          }
        </div>
        <div class="working-bar"></div>
      </div>
    `
    )
    .join('')
}

export function renderDockLiveFeedback(snap, selected, compact = false) {
  const seats = snap.liveSeats
  const sel = selected ?? seats[0] ?? null
  const isHrSelected = Boolean(sel && (sel.seat.locked || sel.seat.roleId === 'hr'))
  const nextSeat =
    sel && !isHrSelected && sel.seat.nextSeatId
      ? seats.find((s) => s.seat.id === sel.seat.nextSeatId) ?? null
      : null
  const hasReply = Boolean(sel && (sel.lastOutputPreview || sel.lastOutputFull))

  return `
    ${renderWorkingStrip(seats, compact)}
    ${seats
      .filter(
        (ls) =>
          ls.liveStatus === 'replied' &&
          ls.seat.id !== sel?.seat.id &&
          (ls.lastOutputPreview || ls.lastOutputFull)
      )
      .map(
        (ls) => `
      <div class="reply-strip" data-watch-seat="${esc(ls.seat.id)}">
        <div class="reply-strip-text">
          <strong>${esc(ls.seat.name)} 已完成</strong>：${esc(ls.lastOutputPreview)}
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
    ${
      hasReply && sel.liveStatus !== 'working'
        ? `
      <div class="reply-strip" id="btn-open-answer-strip">
        <div class="reply-strip-text">
          <strong>${esc(sel.seat.name)} ${sel.liveStatus === 'replied' ? '已完成' : '最近回复'}</strong>：${esc(sel.lastOutputPreview)}
        </div>
        <div class="reply-strip-actions">
          <button type="button" class="pill-btn mint" id="btn-open-answer">查看结果</button>
          ${
            !compact
              ? `<button type="button" class="pill-btn" data-goto-seat="${esc(sel.seat.id)}">↗ 详情</button>`
              : ''
          }
          ${
            nextSeat && !compact
              ? `<button type="button" class="pill-btn" id="btn-quick-handoff">交给 ${esc(nextSeat.seat.name)} →</button>`
              : ''
          }
        </div>
      </div>
    `
        : ''
    }
  `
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
        <div class="reply-strip-text"><strong>安人事汇报</strong>：${esc(hrSeat.lastOutputPreview)}</div>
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

export function renderComposerAttachmentsMarkup(attachments, targetKey) {
  if (!attachments || attachments.length === 0) return ''
  return attachments
    .map(
      (att, idx) => `
      <div class="att-thumb${att.uploading ? ' uploading' : ''}" title="${esc(att.name || '图片附件')}">
        <img src="${esc(att.previewUrl)}" alt="${esc(att.name || 'image')}" />
        <span class="att-thumb-badge">${att.uploading ? '保存中…' : esc(att.name || '图片')}</span>
        <button type="button" class="att-remove" data-rm-att-target="${esc(targetKey)}" data-rm-att-idx="${idx}" title="移除图片">×</button>
      </div>
    `
    )
    .join('')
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

const IMAGE_ATTACH_SVG = `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect width="18" height="18" x="3" y="3" rx="3" ry="3"></rect>
    <circle cx="9" cy="9" r="2"></circle>
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path>
  </svg>
`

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
              : `请先在左侧 Bots 点「＋」建首个官方 Bot（如安人事），即可一键同步全员`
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

export function renderCommandDock(snap, selected, ui, compact = false) {
  const seats = snap.liveSeats
  const sel = selected ?? seats[0]
  const isHrSelected = Boolean(sel && (sel.seat.locked || sel.seat.roleId === 'hr'))
  const ruleCount = sel?.activeRuleCount || 0
  const skillCount = sel?.installedSkills?.length || 0
  const activeProjName =
    snap.projects.find((p) => p.id === (sel?.seat.projectId || snap.state.activeProjectId))?.name ||
    snap.activeWorkspaceName ||
    '当前项目'
  const modelPillText = sel?.modelDisplayLabel || sel?.seat.model || sel?.seat.agent || '默认模型'

  return `
    <div class="command-dock">
      <div class="seat-pill-row">
        ${seats
          .map((ls) => {
            const isSel = sel && ls.seat.id === sel.seat.id
            const isHr = Boolean(ls.seat.locked || ls.seat.roleId === 'hr')
            const dotCol =
              ls.liveStatus === 'replied'
                ? '#229662'
                : ls.liveStatus === 'working'
                  ? '#0ea5e9'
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
                <span class="seat-live-indicator">
                  ${
                    ls.liveStatus === 'working'
                      ? '<span class="spin-ring" style="width:10px;height:10px;border-width:1.6px;"></span>'
                      : `<span class="status-dot" style="background:${dotCol}"></span>`
                  }
                </span>
              </button>
            `
          })
          .join('')}
        <button type="button" class="seat-pill-bot" id="btn-empty-hire">＋ 添加员工</button>
        ${
          !compact
            ? snap.unassignedBots
                .map(
                  (b) =>
                    `<button type="button" class="seat-pill-bot" data-assign-bot="${esc(b.id)}" title="拉入左侧官方 Bot 到 2.5D 办公室">＋ Bot:${esc(b.name)}</button>`
                )
                .join('')
            : ''
        }
      </div>

      ${renderOfficialBotSyncBar(snap, ui, compact)}

      <div id="slot-dock-live" style="display:flex;flex-direction:column;gap:7px;">${renderDockLiveFeedback(snap, sel, compact)}</div>

      ${
        isHrSelected
          ? `
        <div class="composer-box" data-composer-box="hr">
          <div class="composer-suggest-anchor" id="suggest-anchor-hr"></div>
          <div class="composer-attachments" id="att-tray-hr">${renderComposerAttachmentsMarkup(ui.hrAttachments, 'hr')}</div>
          <input type="file" id="file-picker-hr" accept="image/*" multiple style="display:none" />
          <textarea
            class="composer-textarea"
            id="dock-hr-input"
            rows="2"
            placeholder="直接告诉安人事你想做什么：招程序员并配齐技能包、建部门、连工作流、找 GitHub 技能、制定规则… 支持 @ / 粘贴图片与语音"
          >${esc(ui.ruleDraft)}</textarea>
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="hr" title="引用项目文件或员工 (@)">@</button>
              <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="hr" title="快捷指令 (/)">/</button>
              <button type="button" class="composer-icon-btn" data-attach-trigger="hr" title="添加或粘贴图片 (Ctrl+V)">${IMAGE_ATTACH_SVG}</button>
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
              ${
                !compact
                  ? `<button type="button" class="icon-btn" style="width:28px;height:28px;" id="btn-dock-goto" title="前往安人事对话详情">↗</button>`
                  : ''
              }
              <button type="button" class="composer-send-btn" id="btn-dock-hr-send" title="交给安人事自由执行（留在房间内）">↑</button>
            </div>
          </div>
        </div>
      `
          : `
        <div class="composer-box" data-composer-box="dock">
          <div class="composer-suggest-anchor" id="suggest-anchor-dock"></div>
          <div class="composer-attachments" id="att-tray-dock">${renderComposerAttachmentsMarkup(ui.dockAttachments, 'dock')}</div>
          <input type="file" id="file-picker-dock" accept="image/*" multiple style="display:none" />
          <textarea
            class="composer-textarea"
            id="dock-task-input"
            rows="2"
            placeholder="给「${esc(sel.seat.name)} · ${esc(sel.seat.title)}」派活… 输入 @ 引用文件、/ 唤起技能、Ctrl+V 粘贴图片或语音输入"
          >${esc(ui.taskDraft)}</textarea>
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="dock" title="引用项目文件或同事 (@)">@</button>
              <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="dock" title="调用已装技能或快捷指令 (/)">/</button>
              <button type="button" class="composer-icon-btn" data-attach-trigger="dock" title="添加图片或直接 Ctrl+V 粘贴截图">${IMAGE_ATTACH_SVG}</button>
              <span class="composer-chip" title="本次派活所在项目工作区">📁 ${esc(activeProjName)}</span>
              <button type="button" class="composer-chip" id="btn-open-memory" title="查看或编辑该员工的长期记忆 MEMORY.md">🧠 记忆${sel?.memoryJournalCount ? ` (${sel.memoryJournalCount})` : ''}</button>
              ${
                !compact
                  ? `<button type="button" class="composer-chip" id="btn-open-rules" title="找安人事给 ta 装技能或定规则">✨ ${skillCount} 技能 · ${ruleCount} 规则</button>`
                  : `<button type="button" class="composer-chip" id="btn-open-rules">技能/规则</button>`
              }
              <button
                type="button"
                class="composer-chip${ui.newSessionMode ? ' active' : ''}"
                id="btn-toggle-new-session"
                title="开启后下次派活将新建干净对话，不续接旧上下文"
              >${ui.newSessionMode ? '✓ 新开会话' : '＋ 新会话'}</button>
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
              ${
                compact
                  ? `<button type="button" class="icon-btn" style="width:28px;height:28px;" id="btn-open-settings" title="更多设置">⚙</button>`
                  : `<button type="button" class="icon-btn" style="width:28px;height:28px;" id="btn-dock-goto" title="前往原对话窗口">↗</button>`
              }
              <button type="button" class="composer-send-btn" id="btn-send-task" title="发送（留在房间内，不跳转窗口）">↑</button>
            </div>
          </div>
        </div>
      `
      }
    </div>
  `
}

/** Minimalist, zero-clutter bottom dual console: Left = Living Cubicles & Desks, Right = Employee Routing/Project/Role/Model */
export function renderBottomWorkspace(snap, selected, ui) {
  const depts = [...snap.state.departments].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const sel = selected ?? snap.liveSeats[0] ?? null
  const otherSeats = sel
    ? snap.liveSeats.filter(
        (s) => s.seat.id !== sel.seat.id && !s.seat.locked && s.seat.roleId !== 'hr'
      )
    : []
  const nextSeat =
    sel?.seat.nextSeatId ? snap.liveSeats.find((s) => s.seat.id === sel.seat.nextSeatId) ?? null : null
  const globalProjName =
    snap.projects.find((p) => p.id === snap.state.activeProjectId)?.name ||
    snap.activeWorkspaceName ||
    '顶部项目'

  const leftCubiclesHtml = `
    <div class="surface-card" style="padding:13px 14px;gap:10px;">
      <div class="card-title">
        <span>隔间与活工位</span>
        <div style="display:flex;gap:6px;align-items:center;">
          <button type="button" class="pill-btn" id="btn-toggle-inline-dept">＋ 隔间</button>
        </div>
      </div>

      ${
        ui.addingDeptInline
          ? `
        <div class="inline-add-row">
          <input class="input" id="inline-new-dept" value="${esc(ui.newDeptName)}" placeholder="输入隔间名…" />
          <button type="button" class="pill-btn primary" id="btn-inline-add-dept">创建</button>
        </div>
      `
          : ''
      }

      ${
        depts.length === 0
          ? '<div class="empty-hint">暂无隔间，点右上角新增</div>'
          : `
        <div class="cubicle-grid">
          ${depts
            .map((dept) => {
              const isLockedDept = Boolean(dept.locked)
              const cap = isLockedDept ? 1 : Math.max(1, Math.min(6, Number(dept.capacity) || 2))
              const seatsInDept = snap.liveSeats.filter((s) => s.seat.departmentId === dept.id)
              const slots = Array.from({ length: cap }, (_, slotIndex) => ({
                slotIndex,
                occ: seatsInDept.find((s) => s.seat.seatIndex === slotIndex) ?? null
              }))
              return `
                <div class="cubicle-card${sel?.seat.departmentId === dept.id ? ' highlight' : ''}">
                  <div class="cubicle-head">
                    <span class="room-dot" style="background:${esc(dept.accent || '#8a7b6b')}"></span>
                    ${
                      isLockedDept
                        ? `<strong style="font-size:13px;flex:1;">${esc(dept.name)}</strong><span class="gh-badge">固定</span>`
                        : `
                      <input
                        type="text"
                        class="cubicle-name-input"
                        data-dept-rename="${esc(dept.id)}"
                        value="${esc(dept.name)}"
                      />
                      <div class="stepper" title="增减工位">
                        <button type="button" data-dept-cap-delta="${esc(dept.id)}" data-delta="-1" ${cap <= Math.max(1, seatsInDept.length) ? 'disabled style="opacity:0.32"' : ''}>－</button>
                        <span>${cap}</span>
                        <button type="button" data-dept-cap-delta="${esc(dept.id)}" data-delta="1" ${cap >= 6 ? 'disabled style="opacity:0.32"' : ''}>＋</button>
                      </div>
                      <button type="button" class="chip-x" title="删除隔间" data-dept-delete="${esc(dept.id)}">×</button>
                    `
                    }
                  </div>

                  <div class="desk-chip-list">
                    ${slots
                      .map(({ slotIndex, occ }) =>
                        occ
                          ? `
                        <div
                          class="desk-chip${sel?.seat.id === occ.seat.id ? ' selected-chip' : ''}"
                          ${occ.seat.locked ? '' : `draggable="true" data-drag-seat="${esc(occ.seat.id)}" data-drop-dept="${esc(dept.id)}" data-drop-slot="${slotIndex}"`}
                          data-select-seat="${esc(occ.seat.id)}"
                          style="${sel?.seat.id === occ.seat.id ? 'background:var(--espresso);color:var(--cream);border-color:var(--espresso);' : ''}${occ.seat.locked ? 'cursor:pointer;' : ''}"
                          title="${occ.seat.locked ? '固定人事岗位' : '点击选中 · 拖动换座'}"
                        >
                          <span class="status-dot" style="background:${esc(occ.seat.look.outfitColor || '#7cb5ec')}"></span>
                          <span>${esc(occ.seat.name)}</span>
                          ${
                            occ.seat.locked
                              ? ''
                              : `<button type="button" class="chip-x" style="${sel?.seat.id === occ.seat.id ? 'color:rgba(255,252,247,0.75);' : ''}" title="移出工位" data-vacate-seat="${esc(occ.seat.id)}">×</button>`
                          }
                        </div>
                      `
                          : `
                        <div
                          class="desk-chip empty"
                          data-drop-dept="${esc(dept.id)}"
                          data-drop-slot="${slotIndex}"
                        >
                          <button type="button" data-hire-slot-dept="${esc(dept.id)}" style="font-size:11.5px;color:inherit;">＋</button>
                          <button
                            type="button"
                            class="chip-x"
                            title="${cap <= 1 ? '删隔间' : '删工位'}"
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
            .join('')}
        </div>
      `
      }
    </div>
  `

  if (!sel) {
    return `<div class="bottom-workspace">${leftCubiclesHtml}<div class="surface-card"><div class="empty-hint">先在左侧新建隔间，再点击「＋ 添加员工」创建你的自定义岗位</div></div></div>`
  }

  const { seat, installedSkills } = sel
  const isFixedHr = Boolean(seat.locked || seat.roleId === 'hr')
  const { agents, activeAgent, models, activeModel, efforts } = getModelPickerOptions(
    snap.agentCatalog,
    seat.agent,
    seat.model,
    seat.effort
  )

  const rightConsoleHtml = isFixedHr
    ? `
    <div class="surface-card" style="padding:13px 14px;gap:11px;">
      <div class="emp-console-head">
        <div class="emp-console-id">
          <span class="seat-avatar" style="width:28px;height:28px;font-size:12.5px;background:#229662">安</span>
          <strong style="font-size:14px;">${esc(seat.name)}</strong>
          ${
            sel.isOfficialBot
              ? `<span class="bot-badge">✓ 左侧官方 Bot · ${esc(seat.botName || seat.name)}</span>`
              : `<span class="bot-badge pending">待转官方 Bot</span>`
          }
        </div>
        <div style="display:flex;gap:5px;align-items:center;">
          <button type="button" class="pill-btn" id="con-open-memory">🧠 记忆</button>
          <button type="button" class="pill-btn" id="con-open-settings">外观</button>
        </div>
      </div>

      <div style="font-size:12px;color:var(--muted);">
        ${
          sel.isOfficialBot
            ? '已接入 Orca 官方 Bot！现在你吩咐她招人时，她可直接发起官方 Create bot 卡片并自动配齐技能包与记忆。'
            : '全能人事总管：转为左侧官方 Bot 后，你吩咐她招人即可直接弹出 Orca 官方 Create bot 卡片并同步全套记忆与 MCP。'
        }
      </div>

      ${
        !sel.isOfficialBot
          ? `
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="pill-btn mint" id="con-propose-bot">✦ 转为左侧官方 Bot</button>
          ${
            (snap.unassignedBots ?? []).length > 0
              ? `
            <select class="select" id="con-bind-bot" style="width:auto;max-width:190px;padding:4px 8px;font-size:11.5px;">
              <option value="">或绑定已有官方 Bot…</option>
              ${snap.unassignedBots
                .map((b) => `<option value="${esc(b.id)}">绑定「${esc(b.name)}」</option>`)
                .join('')}
            </select>
          `
              : ''
          }
        </div>
      `
          : ''
      }

      <div class="compact-grid-4" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <div class="field-group">
          <div class="field-label">引擎</div>
          <select class="select" id="con-agent">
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
          <select class="select" id="con-model">
            ${
              models.length > 0
                ? models
                    .map(
                      (m) =>
                        `<option value="${esc(m.id)}" ${m.id === activeModel?.id ? 'selected' : ''}>${esc(m.label)}</option>`
                    )
                    .join('')
                : `<option value="">默认</option>`
            }
          </select>
        </div>
        <div class="field-group">
          <div class="field-label">思考</div>
          <select class="select" id="con-effort" ${efforts.length === 0 ? 'disabled' : ''}>
            ${
              efforts.length > 0
                ? efforts
                    .map(
                      (e) =>
                        `<option value="${esc(e.value)}" ${e.value === (seat.effort || activeModel?.defaultEffort) ? 'selected' : ''}>${esc(e.label)}</option>`
                    )
                    .join('')
                : `<option value="">标准</option>`
            }
          </select>
        </div>
      </div>

      <div style="display:flex;gap:7px;flex-wrap:wrap;">
        <button type="button" class="pill-btn primary" id="con-goto-hr">去给员工装 GitHub 技能 →</button>
        <button type="button" class="pill-btn" id="btn-empty-hire-right">＋ 添加业务员工</button>
      </div>
    </div>
  `
    : `
    <div class="surface-card" style="padding:13px 14px;gap:11px;">
      <div class="emp-console-head">
        <div class="emp-console-id">
          <span class="seat-avatar" style="width:28px;height:28px;font-size:12.5px;background:${esc(seat.look.outfitColor || '#7cb5ec')}">${esc(seat.name.slice(0, 1))}</span>
          <strong style="font-size:14px;">${esc(seat.name)}</strong>
          <input
            type="text"
            class="inline-title-input"
            id="con-title"
            value="${esc(seat.title)}"
            placeholder="自定义岗位"
            title="点击修改岗位名称"
          />
          ${
            sel.isOfficialBot
              ? `<span class="bot-badge" title="已接入左侧 Orca 官方 Bot（含原生长期记忆）">✓ 官方 Bot</span>`
              : `<span class="bot-badge pending">待转 Bot</span>`
          }
        </div>
        <div style="display:flex;gap:5px;align-items:center;">
          <button type="button" class="pill-btn" id="con-open-memory" title="查看或编辑长期记忆 MEMORY.md">🧠 记忆</button>
          <button type="button" class="pill-btn" id="con-toggle-purpose">职责</button>
          <button type="button" class="pill-btn" id="con-open-settings" title="更多设置">外观</button>
          <button type="button" class="pill-btn danger" id="con-remove-seat">移除</button>
        </div>
      </div>

      ${
        !sel.isOfficialBot
          ? `
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="pill-btn mint" id="con-propose-bot">✦ 转为左侧官方 Bot（迁移技能+启用原生记忆）</button>
          ${
            (snap.unassignedBots ?? []).length > 0
              ? `
            <select class="select" id="con-bind-bot" style="width:auto;max-width:190px;padding:4px 8px;font-size:11.5px;">
              <option value="">或绑定已有官方 Bot…</option>
              ${snap.unassignedBots
                .map((b) => `<option value="${esc(b.id)}">绑定「${esc(b.name)}」</option>`)
                .join('')}
            </select>
          `
              : ''
          }
        </div>
      `
          : ''
      }

      ${
        ui.editingPurpose
          ? `
        <div class="field-group">
          <textarea class="textarea" id="con-purpose" style="min-height:54px;" placeholder="岗位职责说明…">${esc(seat.soulPurpose)}</textarea>
        </div>
      `
          : ''
      }

      <div class="field-group">
        <div class="field-label">完工流转</div>
        <div class="policy-seg">
          ${Object.entries(POLICY_META)
            .map(
              ([key, meta]) =>
                `<button type="button" class="policy-opt${seat.handoffPolicy === key ? ' active' : ''}" data-con-policy="${key}">${meta.short}</button>`
            )
            .join('')}
        </div>
        <div class="handoff-row" style="margin-top:4px;">
          <select class="select" id="con-next" title="完成后交给哪位员工">
            <option value="">完成后不自动交接</option>
            ${otherSeats
              .map(
                (o) =>
                  `<option value="${esc(o.seat.id)}" ${seat.nextSeatId === o.seat.id ? 'selected' : ''}>→ ${esc(o.seat.name)}（${esc(o.seat.title)}）</option>`
              )
              .join('')}
          </select>
          ${
            nextSeat
              ? `<button type="button" class="pill-btn mint" id="con-handoff-now">交给 ${esc(nextSeat.seat.name)} →</button>`
              : ''
          }
        </div>
      </div>

      <div class="compact-grid-4">
        <div class="field-group">
          <div class="field-label">项目</div>
          <select class="select" id="con-project">
            <option value="" ${!seat.projectId ? 'selected' : ''}>跟随(${esc(globalProjName)})</option>
            ${snap.projects
              .map(
                (p) =>
                  `<option value="${esc(p.id)}" ${seat.projectId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="field-group">
          <div class="field-label">引擎</div>
          <select class="select" id="con-agent">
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
          <select class="select" id="con-model">
            ${
              models.length > 0
                ? models
                    .map(
                      (m) =>
                        `<option value="${esc(m.id)}" ${m.id === activeModel?.id ? 'selected' : ''}>${esc(m.label)}</option>`
                    )
                    .join('')
                : `<option value="">默认</option>`
            }
          </select>
        </div>
        <div class="field-group">
          <div class="field-label">思考</div>
          <select class="select" id="con-effort" ${efforts.length === 0 ? 'disabled' : ''}>
            ${
              efforts.length > 0
                ? efforts
                    .map(
                      (e) =>
                        `<option value="${esc(e.value)}" ${e.value === (seat.effort || activeModel?.defaultEffort) ? 'selected' : ''}>${esc(e.label)}</option>`
                    )
                    .join('')
                : `<option value="">标准</option>`
            }
          </select>
        </div>
      </div>

      <div class="field-group">
        <div class="field-label" style="display:flex;justify-content:space-between;align-items:center;">
          <span>技能 (${installedSkills.length}) · 规则 (${sel.activeRuleCount || 0})</span>
          <div style="display:flex;gap:5px;">
            <button type="button" class="pill-btn" style="padding:2px 8px;font-size:11px;" id="con-open-rules">＋ 规则</button>
            <button type="button" class="pill-btn" style="padding:2px 8px;font-size:11px;" id="con-goto-hr">＋ 技能</button>
          </div>
        </div>
        <div class="skill-chips">
          ${
            installedSkills.length === 0
              ? '<span style="font-size:11.5px;color:var(--muted);">暂无技能</span>'
              : installedSkills
                  .map(
                    (slug) =>
                      `<span class="skill-chip">${esc(slug)}<button type="button" class="chip-x" data-con-rm-skill="${esc(slug)}">×</button></span>`
                  )
                  .join('')
          }
        </div>
      </div>
    </div>
  `

  return `<div class="bottom-workspace">${leftCubiclesHtml}${rightConsoleHtml}</div>`
}

/** Compact routing strip for the 420px Sidebar so handoff is visible there too */
export function renderSidebarQuickRouting(snap, selected) {
  if (!selected || selected.seat.locked || selected.seat.roleId === 'hr') return ''
  const { seat } = selected
  const otherSeats = snap.liveSeats.filter(
    (s) => s.seat.id !== seat.id && !s.seat.locked && s.seat.roleId !== 'hr'
  )
  const nextSeat = seat.nextSeatId
    ? snap.liveSeats.find((s) => s.seat.id === seat.nextSeatId) ?? null
    : null

  return `
    <div class="sidebar-console">
      <div class="policy-seg">
        ${Object.entries(POLICY_META)
          .map(
            ([key, meta]) =>
              `<button type="button" class="policy-opt${seat.handoffPolicy === key ? ' active' : ''}" data-con-policy="${key}">${meta.short}</button>`
          )
          .join('')}
      </div>
      <div class="handoff-row">
        <select class="select" id="con-next">
          <option value="">下一棒：无</option>
          ${otherSeats
            .map(
              (o) =>
                `<option value="${esc(o.seat.id)}" ${seat.nextSeatId === o.seat.id ? 'selected' : ''}>→ ${esc(o.seat.name)}</option>`
            )
            .join('')}
        </select>
        ${
          nextSeat
            ? `<button type="button" class="pill-btn mint" id="con-handoff-now">交接 →</button>`
            : ''
        }
      </div>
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
      style="left:${Math.max(12, Math.min(menu.x, 760))}px;top:${Math.max(12, menu.y)}px;"
    >
      <div class="desk-micro-title">${esc(dept.name)} · 工位 ${menu.slotIndex + 1}</div>
      <button type="button" class="desk-micro-btn" id="micro-hire">＋ 招人入座</button>
      ${
        snap.liveSeats.length > 0
          ? `<button type="button" class="desk-micro-btn" id="micro-toggle-move">⇄ 调人过来</button>`
          : ''
      }
      ${
        menu.showMoveList
          ? `
        <div class="desk-micro-sub">
          ${snap.liveSeats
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
  const journals = data?.journalFiles ?? []
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" style="max-width:680px;">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:30px;height:30px;font-size:13px;background:${esc(ls.seat.look.outfitColor || '#7cb5ec')}">${esc(ls.seat.name.slice(0, 1))}</span>
            <div>
              <div class="modal-title" style="display:flex;align-items:center;gap:7px;">
                <span>${esc(ls.seat.name)} · 长期记忆 (MEMORY.md)</span>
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
              ? '<div class="empty-hint">正在读取 MEMORY.md 与记忆日志…</div>'
              : `
            <div class="field-group">
              <div class="field-label">长期记忆主档案（MEMORY.md · 跨会话自动保留）</div>
              <textarea
                class="textarea"
                id="memory-editor-ta"
                style="min-height:220px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;"
                placeholder="记录老板偏好、项目关键架构决策、历史经验…"
              >${esc(ui.memoryDraft)}</textarea>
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
                      <div class="memory-journal-preview">${esc(j.preview || '（空）')}</div>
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
            ${ls.isOfficialBot ? '官方 Bot 每次对话都会自动读取并更新此记忆档案' : '转为左侧官方 Bot 后将由 Orca 原生记忆系统自动维护与更新'}
          </span>
          <div style="display:flex;gap:7px;">
            <button type="button" class="pill-btn" id="btn-close-modal-foot">取消</button>
            <button type="button" class="pill-btn primary" id="btn-save-memory">保存记忆</button>
          </div>
        </div>
      </div>
    </div>
  `
}

export function renderAnswerModal(snap, seatId, ui) {
  const ls = snap.liveSeats.find((s) => s.seat.id === seatId)
  if (!ls) return ''
  const nextSeat =
    !ls.seat.locked && ls.seat.roleId !== 'hr' && ls.seat.nextSeatId
      ? snap.liveSeats.find((s) => s.seat.id === ls.seat.nextSeatId) ?? null
      : null
  const activeProjName =
    snap.projects.find((p) => p.id === (ls.seat.projectId || snap.state.activeProjectId))?.name ||
    snap.activeWorkspaceName ||
    '当前工作区'
  const turns = Array.isArray(ui.answerTurns) && ui.answerTurns.length > 0 ? ui.answerTurns : null
  const bodyText = ui.answerLoading
    ? ''
    : ui.answerText || ls.lastOutputFull || ls.lastOutputPreview || ''

  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" style="max-width:720px;">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:32px;height:32px;font-size:13px;background:${esc(ls.seat.look.outfitColor || '#7cb5ec')}">${esc(ls.seat.name.slice(0, 1))}</span>
            <div>
              <div class="modal-title">${esc(ls.seat.name)} · ${esc(ls.seat.title)}</div>
              <div class="modal-sub">${esc(ls.department.name)} · ${esc(activeProjName)} · ✦ ${esc(ls.modelDisplayLabel)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="pill-btn" id="btn-answer-refresh">刷新</button>
            <button type="button" class="pill-btn primary" id="btn-answer-goto">↗ 前往详情</button>
            <button type="button" class="icon-btn" id="btn-close-modal">×</button>
          </div>
        </div>
        <div class="modal-body" id="answer-modal-scroll">
          ${
            ui.answerLoading
              ? '<div class="empty-hint">正在读取最新对话记录…</div>'
              : turns
                ? `
              <div class="chat-thread">
                ${turns
                  .map((t) => {
                    if (t.role === 'user') {
                      return `<div class="chat-bubble-user">${esc(t.text)}</div>`
                    }
                    if (t.role === 'tool') {
                      return `<div class="chat-tool-pill">⚙ 执行工具：${esc(t.text)}</div>`
                    }
                    return `<div class="chat-bubble-assistant"><div class="md-content">${renderSafeMarkdown(t.text)}</div></div>`
                  })
                  .join('')}
              </div>
            `
                : `<div class="md-content">${renderSafeMarkdown(bodyText)}</div>`
          }
        </div>
        <div class="modal-composer-foot">
          <div class="composer-box" data-composer-box="followup" style="padding:8px 10px 7px;">
            <div class="composer-suggest-anchor" id="suggest-anchor-followup"></div>
            <div class="composer-attachments" id="att-tray-followup">${renderComposerAttachmentsMarkup(ui.followupAttachments, 'followup')}</div>
            <input type="file" id="file-picker-followup" accept="image/*" multiple style="display:none" />
            <textarea
              class="composer-textarea"
              id="answer-followup-input"
              rows="2"
              style="min-height:40px;"
              placeholder="在局内继续追问 ${esc(ls.seat.name)}… 支持 @文件、/技能、粘贴图片或语音输入"
            >${esc(ui.followupDraft)}</textarea>
            <div class="composer-toolbar">
              <div class="composer-tools-left">
                <button type="button" class="composer-icon-btn" data-trigger-char="@" data-trigger-target="followup" title="引用项目文件或同事 (@)">@</button>
                <button type="button" class="composer-icon-btn" data-trigger-char="/" data-trigger-target="followup" title="调用已装技能 (/)">/</button>
                <button type="button" class="composer-icon-btn" data-attach-trigger="followup" title="添加或粘贴图片 (Ctrl+V)">${IMAGE_ATTACH_SVG}</button>
                <span class="composer-chip">✦ ${esc(ls.modelDisplayLabel)}</span>
                ${
                  nextSeat
                    ? `<button type="button" class="pill-btn mint" id="btn-answer-handoff">交给 ${esc(nextSeat.seat.name)} →</button>`
                    : ''
                }
              </div>
              <div class="composer-tools-right">
                <span class="composer-voice-wrap" id="voice-wrap-followup">${renderVoiceControlMarkup(ui.voice, 'followup')}</span>
                <button type="button" class="composer-send-btn" id="btn-answer-followup" title="发送追问">↑</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `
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
            <div class="empty-hint">请先添加至少一位业务员工，再让安人事去 GitHub 帮 ta 安装专业 Skills 或制定规则。</div>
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
            <div class="field-label">一句话委派安人事（支持找 GitHub 技能或定岗位规则）</div>
            <textarea
              class="textarea"
              id="rule-instruction-input"
              placeholder="例如：去 GitHub 给「${esc(target.seat.name)}」找一个专业 PRD 评审 / 竞品分析 skill 并安装；或加一条必须遵守的工作规则…"
            >${esc(ui.ruleDraft)}</textarea>
            <div style="display:flex;justify-content:flex-end;gap:7px;flex-wrap:wrap;">
              <button type="button" class="pill-btn" id="btn-install-rule">⚡ 存为规则</button>
              <button type="button" class="pill-btn primary" id="btn-steward-hunt">🌐 派安人事上网淘技能并安装 →</button>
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
                      .map(
                        (slug) =>
                          `<span class="skill-chip" style="background:rgba(34,150,98,0.12);color:#166534;">✓ ${esc(slug)}<button type="button" class="chip-x" title="卸载此技能" data-modal-rm-skill="${esc(slug)}">×</button></span>`
                      )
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
                    .map(
                      (r) => `
                <div class="rule-item${r.enabled ? '' : ' paused'}">
                  <div style="min-width:0;flex:1;">
                    <div class="rule-title">${esc(r.title)}</div>
                    <div class="rule-desc">${esc(r.content)}</div>
                  </div>
                  <div class="rule-actions">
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
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    </div>
  `
}

export function renderSettingsDrawer(snap, selected) {
  if (!selected) return ''
  const { seat } = selected
  const isFixedHr = Boolean(seat.locked || seat.roleId === 'hr')
  const otherSeats = snap.liveSeats.filter(
    (s) => s.seat.id !== seat.id && !s.seat.locked && s.seat.roleId !== 'hr'
  )
  const businessDepts = snap.state.departments.filter((d) => !d.locked)
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel">
        <div class="modal-head">
          <div class="modal-title-group">
            <span class="seat-avatar" style="width:28px;height:28px;background:${esc(seat.look.outfitColor || '#7cb5ec')}">${esc(seat.name.slice(0, 1))}</span>
            <div>
              <div class="modal-title">${esc(seat.name)}</div>
              <div class="modal-sub">${esc(seat.title)}</div>
            </div>
          </div>
          <button type="button" class="icon-btn" id="btn-close-drawer">×</button>
        </div>

        <div class="drawer-body">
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
          <div class="field-row">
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
              <div class="field-label">项目</div>
              <select class="select" id="drw-project">
                <option value="" ${!seat.projectId ? 'selected' : ''}>跟随顶部</option>
                ${snap.projects
                  .map(
                    (p) =>
                      `<option value="${esc(p.id)}" ${seat.projectId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>

          <div class="field-group">
            <div class="field-label">去向</div>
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
            <select class="select" id="drw-next">
              <option value="">无</option>
              ${otherSeats
                .map(
                  (o) =>
                    `<option value="${esc(o.seat.id)}" ${seat.nextSeatId === o.seat.id ? 'selected' : ''}>${esc(o.seat.name)} · ${esc(o.seat.title)}</option>`
                )
                .join('')}
            </select>
          </div>
          `
          }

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
          <button type="button" class="pill-btn" id="drw-open-chat">↗ 原对话</button>
          ${isFixedHr ? '<span class="gh-badge">固定独立岗位</span>' : '<button type="button" class="pill-btn danger" id="drw-remove-seat">移出工位</button>'}
        </div>
      </div>
    </div>
  `
}

export function renderCubiclesDrawer(snap, ui) {
  const depts = [...snap.state.departments].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel" style="width:390px;">
        <div class="modal-head">
          <div class="modal-title">隔间与活工位</div>
          <button type="button" class="icon-btn" id="btn-close-drawer">×</button>
        </div>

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
                  <span class="room-dot" style="background:${esc(dept.accent || '#8a7b6b')}"></span>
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
                      <span>${cap}位</span>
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
                        class="desk-chip"
                        ${occ.seat.locked ? '' : `draggable="true" data-drag-seat="${esc(occ.seat.id)}" data-drop-dept="${esc(dept.id)}" data-drop-slot="${slotIndex}"`}
                      >
                        <span class="status-dot" style="background:${esc(occ.seat.look.outfitColor || '#7cb5ec')}"></span>
                        <span>${esc(occ.seat.name)}</span>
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
                ? `<button type="button" class="pill-btn" style="padding:2px 8px;font-size:11px;" id="btn-wf-fill-routes">按当前连线填入</button>`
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
          <div style="display:flex;justify-content:flex-end;gap:7px;flex-wrap:wrap;">
            ${targetSeat ? `<button type="button" class="pill-btn" id="btn-hr-install-rule">⚡ 存为「${esc(targetSeat.seat.name)}」规则</button>` : ''}
            <button type="button" class="pill-btn primary" id="btn-hr-steward-hunt">✦ 交给安人事执行 →</button>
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
                  ? `<span style="font-size:11.5px;color:var(--muted);">暂无技能 · 可在上方派安人事去 GitHub 淘，或直接搜索安装</span>`
                  : targetSeat.installedSkills
                      .map(
                        (slug) =>
                          `<span class="skill-chip" style="background:rgba(34,150,98,0.12);color:#166534;">✓ ${esc(slug)}<button type="button" class="chip-x" title="卸载此技能" data-hr-rm-skill="${esc(slug)}">×</button></span>`
                      )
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
                .map(
                  (r) => `
                  <div class="rule-item${r.enabled ? '' : ' paused'}">
                    <div style="min-width:0;flex:1;">
                      <div class="rule-title">${esc(r.title)}</div>
                      <div class="rule-desc">${esc(r.content)}</div>
                    </div>
                    <div class="rule-actions">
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
                )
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
