import { IsometricOfficeController } from './office-scene.js'
import {
  computeHandoffToggleState,
  esc,
  extractMentionedSeatIds,
  LOOK_SWATCHES,
  MEETING_DEFAULT_LIMIT,
  renderAnswerModal,
  renderAnswerTabs,
  renderAnswerThread,
  renderSeatWorking,
  meetingWorkingText,
  renderBottomWorkspace,
  renderCommandDock,
  renderComposerAttachmentsMarkup,
  renderCubiclesDrawer,
  employeePlaceholder,
  renderDockNotifications,
  renderEmployeeResult,
  renderEmptyDeskMenu,
  renderHandoffToggleMarkup,
  renderHrLiveFeedback,
  renderHrPage,
  renderMeetingFeedMarkup,
  renderMeetingWorkingMarkup,
  renderMemoryModal,
  renderProjectMenu,
  renderRulesModal,
  renderSettingsDrawer,
  renderSidebarQuickRouting,
  renderVoiceControlMarkup,
  renderWorkflowPage
} from './office-views.js'

const MODE = document.body.dataset.mode === 'sidebar' ? 'sidebar' : 'hall'
const rootEl = document.getElementById('app')

let snapshot = null
let boundScopeKey = null
let documentScopeHint = null
let lastCompanyRevision = 0
let sidebarFollowWorkspace = MODE === 'sidebar'
let scopeEpoch = 0
let focusSequence = 0
const staleScope = new DOMException('已切换隔离项目', 'AbortError')
window.addEventListener('unhandledrejection', (event) => {
  if (event.reason === staleScope) event.preventDefault()
})
let sceneCtrl = null
let dragSeatId = null
let lastStructureSig = ''
let lastMeetingFeedSig = ''
let lastDockSig = null

function dockSignatures(snap, selected) {
  const seat = selected?.seat
  const next = seat?.nextSeatId && snap.liveSeats.find((s) => s.seat.id === seat.nextSeatId)
  // Keep the full string so edits in the middle of a same-length reply are detected.
  return {
    reply: selected?.lastOutputFull || selected?.lastOutputPreview,
    head: JSON.stringify([snap.scopeKey, seat?.id, seat?.name, seat?.look?.outfitColor,
      selected?.liveStatus, seat?.hasUnreadReply, next?.seat.name, ui.resultCollapsed]),
    alerts: JSON.stringify(snap.liveSeats.flatMap((s) => {
      if (s.liveStatus === 'working') return [[s.seat.id, s.seat.name, s.liveBubbleText,
        s.liveActivityText, s.activeSubtaskCount, s.activeSubtasks]]
      if (s.liveStatus === 'replied' && s.seat.id !== seat?.id) {
        return [[s.seat.id, s.seat.name, s.lastOutputPreview || s.lastOutputFull]]
      }
      return []
    }))
  }
}
let pendingFullRender = false

function computeMeetingFeedSig(snap) {
  if (!snap) return ''
  return JSON.stringify({
    unread: snap.meetingUnreadCount || 0,
    feed: (snap.state.meetingFeed || []).map((m) => [
      m.id,
      m.createdAt,
      m.unread ? 1 : 0,
      m.decisionState || '',
      (m.content || '').length
    ])
  })
}

function computeStructureSig(snap) {
  if (!snap) return ''
  return JSON.stringify({
    name: snap.state.companyName,
    proj: snap.scopeKey, revision: snap.companyRevision,
    depts: snap.state.departments.map((d) => [d.id, d.name, d.capacity ?? 2, d.order, d.locked ? 1 : 0]),
    seats: snap.liveSeats.map((ls) => [
      ls.seat.id,
      ls.seat.name,
      ls.seat.title,
      ls.seat.departmentId,
      ls.seat.seatIndex,
      ls.seat.agent,
      ls.seat.model ?? '',
      ls.seat.effort ?? '',
      ls.busyInOtherScopes || [],
      ls.seat.handoffPolicy,
      ls.seat.nextSeatId ?? '',
      ls.seat.bindingKind,
      ls.seat.botName ?? '',
      ls.installedSkills.join(','),
      ls.activeRuleCount,
      (ls.seat.rules ?? []).length
    ]),
    runs: snap.state.runs.map((r) => [r.id, r.status, r.updatedAt]),
    bots: snap.unassignedBots.map((b) => b.id)
  })
}

function isUserInteractingWithForm() {
  if (
    ui.suggest.open ||
    ui.voice.status !== 'idle' ||
    ui.dockAttachments.length > 0 ||
    ui.hrAttachments.length > 0 ||
    ui.followupAttachments.length > 0 ||
    ui.meetingAttachments.length > 0 ||
    Boolean(ui.meetingQuote)
  ) {
    return true
  }
  const el = document.activeElement
  if (!el || el === document.body) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

const createUiState = () => ({
  tab: 'office',
  selectedSeatId: null,
  resultCollapsed: false,
  stoppingSeats: new Map(),
  banner: null,
  bannerError: false,
  projectMenuOpen: false,
  modelPopoverOpen: false,
  newSessionMode: false,
  addingDeptInline: false,
  editingPurpose: false,
  activeModal: null, // 'answer' | 'rules' | 'memory' | null
  activeDrawer: null, // 'settings' | 'cubicles' | null
  focusDeptId: null,
  emptyDeskMenu: null, // { departmentId, slotIndex, x, y, showMoveList }
  proposingBots: false,
  memoryLoading: false,
  memoryData: null,
  memoryTab: 'project',
  memoryProjectDraft: '',
  memoryDraft: '',
  taskDraft: '',
  dockHandoffOverride: null,
  followupDraft: '',
  dockAttachments: [],
  hrAttachments: [],
  followupAttachments: [],
  meetingDraft: '',
  meetingHandoffOverride: null,
  meetingHandoffTargetKey: '',
  meetingFilter: 'all',
  meetingEmployeeFilter: '',
  meetingSearch: '',
  meetingQuote: null,
  meetingNewSession: false,
  meetingAttachments: [],
  expandedFeedIds: new Set(),
  meetingVisibleLimit: MEETING_DEFAULT_LIMIT,
  meetingPinnedBottom: true,
  meetingSavedScrollTop: 0,
  voice: {
    status: 'idle', // 'idle' | 'recording' | 'transcribing'
    targetKey: null,
    recordingId: null,
    startedAt: 0,
    elapsedSec: 0,
    timerId: null
  },
  suggest: {
    open: false,
    targetKey: null,
    trigger: '@',
    startIdx: 0,
    endIdx: 0,
    items: [],
    activeIdx: 0,
    loading: false,
    reqSeq: 0,
    debounceId: null
  },
  answerSeatId: null,
  answerLoading: false,
  answerText: '',
  answerTurns: [],
  answerSubtaskId: null,
  answerSubtaskMeta: null,
  answerSubtaskLoading: false,
  answerSubtaskState: null,
  answerSubtaskText: '',
  answerSubtaskTurns: [],
  ruleDraft: '',
  ruleScopeDraft: 'project',
  confirmResetSessions: false,
  stewardTargetId: '',
  ghQuery: '',
  ghSearching: false,
  ghWarning: null,
  ghResults: [],
  newDeptName: '',
  hireNewDeptName: '',
  wfTitle: '',
  wfObjective: '',
  wfPickId: '',
  wfChainIds: [],
  equipSeatId: '',
  skillCatalog: [],
  hireDeptId: 'growth',
  hireName: '',
  hireTitle: '',
  hireAgent: 'antigravity',
  hireModel: '',
  hireEffort: '',
  hirePolicy: 'report_to_boss',
  hireNextId: '',
  hireLookIdx: 7,
  hirePurpose: ''
})
const ui = createUiState()

const DEPT_PALETTES = [
  { accent: '#5b8cc9', rugTint: '#ebf2fa' },
  { accent: '#c9785b', rugTint: '#faeee8' },
  { accent: '#66a87d', rugTint: '#eaf6ee' },
  { accent: '#a175c9', rugTint: '#f3ecfa' },
  { accent: '#d6993e', rugTint: '#faf3e4' }
]

async function req(name, input = {}) {
  const epoch = scopeEpoch
  const args = { scopeKey: boundScopeKey, ...input }
  const result = await window.orca.plugin.request(name, args)
  const snap = result?.snapshot || (result?.state && result?.liveSeats ? result : null)
  if (epoch !== scopeEpoch || (snap && boundScopeKey && snap.scopeKey !== boundScopeKey)) {
    if (name === 'studio.voiceStart' && result.ok) {
      void req('studio.voiceStop', { scopeKey: args.scopeKey, recordingId: result.recordingId, cancel: true }).catch(() => {})
    }
    throw staleScope
  }
  if (snap) lastCompanyRevision = Math.max(lastCompanyRevision, snap.companyRevision)
  return result
}

async function switchLocalScope(scopeKey) {
  if (!scopeKey || scopeKey === boundScopeKey || MODE !== 'sidebar') return
  closeSuggestMenu()
  stopVoiceTimer()
  void cancelVoiceRecording()
  Object.assign(ui, createUiState())
  dragSeatId = null
  destroyScene()
  snapshot = null
  boundScopeKey = scopeKey
  const epoch = ++scopeEpoch
  rootEl.textContent = '正在加载独立工作区…'
  try {
    snapshot = await req('studio.snapshot')
    syncDefaults(snapshot)
    renderDynamic()
    void loadSkills()
  } catch {
    if (epoch !== scopeEpoch) return
    boundScopeKey = null
    rootEl.textContent = '加载工作区失败，请重新打开侧边栏。'
  }
}

async function followFocus(workspaceId) {
  if (!sidebarFollowWorkspace) return
  const seq = ++focusSequence
  const meta = await req('studio.resolveScope', { scopeKey: null, followFocusedWorkspace: true })
  if (!sidebarFollowWorkspace || seq !== focusSequence || !meta.workspaceId) return
  if (workspaceId && workspaceId !== meta.workspaceId) return
  await switchLocalScope(meta.scopeKey)
}

async function refreshCurrentScopeQuietly() {
  const snap = await req('studio.snapshot')
  if (snap.scopeKey !== boundScopeKey) return
  snapshot = snap
  syncDefaults(snap)
  if (isUserInteractingWithForm() || ui.activeModal || ui.activeDrawer) {
    pendingFullRender = true
    applySurgicalLiveUpdate()
  } else renderDynamic()
}

function setBanner(msg, isError = false) {
  ui.banner = msg
  ui.bannerError = isError
}

function pickDefaultModelForAgent(catalog, agentId) {
  const ag = catalog.find((a) => a.id === agentId) ?? catalog[0]
  if (!ag || ag.models.length === 0) return { model: '', effort: '' }
  const mod = ag.models.find((m) => m.isDefault) ?? ag.models[0]
  return { model: mod.id, effort: mod.defaultEffort || mod.efforts?.[0]?.value || '' }
}

function selectSeat(seatId) {
  if (ui.selectedSeatId === seatId) return
  ui.selectedSeatId = seatId
  ui.resultCollapsed = false
  ui.dockHandoffOverride = null
  ui.meetingHandoffOverride = null
  if (seatId === null) {
    ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
    ui.meetingPinnedBottom = true
  }
}

function scrollMeetingFeedToBottom(smooth = false) {
  const feedEl = document.getElementById('slot-meeting-feed')
  if (!feedEl) return
  ui.meetingPinnedBottom = true
  const pill = document.getElementById('btn-meeting-scroll-bottom')
  if (pill) {
    pill.style.display = 'none'
    pill.textContent = '↓ 回到最新'
  }
  const snapNow = () => {
    const el = document.getElementById('slot-meeting-feed')
    if (!el || !ui.meetingPinnedBottom) return
    if (smooth) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    else el.scrollTop = el.scrollHeight
    ui.meetingSavedScrollTop = el.scrollTop
  }
  snapNow()
  requestAnimationFrame(() => {
    snapNow()
    requestAnimationFrame(snapNow)
  })
}

function syncDefaults(snap) {
  const defAgent =
    snap.agentCatalog.find((a) => a.isDefault)?.id ?? snap.agentCatalog[0]?.id ?? 'antigravity'
  if (!snap.agentCatalog.some((a) => a.id === ui.hireAgent) || !ui.hireModel) {
    ui.hireAgent = snap.agentCatalog.some((a) => a.id === ui.hireAgent) ? ui.hireAgent : defAgent
    const d = pickDefaultModelForAgent(snap.agentCatalog, ui.hireAgent)
    ui.hireModel = d.model
    ui.hireEffort = d.effort
  }
  if (ui.selectedSeatId && !snap.liveSeats.some((s) => s.seat.id === ui.selectedSeatId)) {
    selectSeat(null)
  }
  if (!ui.equipSeatId && snap.liveSeats.length > 0) {
    ui.equipSeatId = snap.liveSeats[0].seat.id
  }
  const businessDepts = snap.state.departments.filter((d) => !d.locked)
  if (
    businessDepts.length > 0 &&
    !businessDepts.some((d) => d.id === ui.hireDeptId)
  ) {
    ui.hireDeptId = businessDepts[0].id
  } else if (businessDepts.length === 0) {
    ui.hireDeptId = ''
  }
  const businessSeats = snap.liveSeats.filter((s) => !s.seat.locked && s.seat.roleId !== 'hr')
  if (!ui.equipSeatId || !businessSeats.some((s) => s.seat.id === ui.equipSeatId)) {
    ui.equipSeatId = businessSeats[0]?.seat.id ?? ''
  }
  if (!ui.stewardTargetId || !businessSeats.some((s) => s.seat.id === ui.stewardTargetId)) {
    ui.stewardTargetId = businessSeats[0]?.seat.id ?? ''
  }
}

async function loadSkills() {
  try {
    const res = await req('studio.searchSkills', { query: '' })
    ui.skillCatalog = res.skills ?? []
  } catch {
    ui.skillCatalog = []
  }
}

function destroyScene() {
  if (sceneCtrl) {
    sceneCtrl.dispose()
    sceneCtrl = null
  }
}

async function openMemoryModalFor(seatId) {
  selectSeat(seatId)
  ui.activeModal = 'memory'
  ui.activeDrawer = null
  ui.emptyDeskMenu = null
  ui.projectMenuOpen = false
  ui.memoryLoading = true
  ui.memoryData = null
  ui.memoryTab = 'project'
  ui.memoryProjectDraft = ''
  ui.memoryDraft = ''
  const epoch = scopeEpoch
  renderDynamic()
  try {
    const data = await req('studio.readEmployeeMemory', { seatId })
    if (ui.selectedSeatId !== seatId || ui.activeModal !== 'memory') return
    ui.memoryData = data
    ui.memoryProjectDraft = data?.projectMemoryMd || ''
    ui.memoryDraft = data?.memoryMd || ''
  } catch (err) {
    if (epoch === scopeEpoch) setBanner(`读取记忆失败：${err instanceof Error ? err.message : String(err)}`, true)
  } finally {
    if (epoch !== scopeEpoch || ui.selectedSeatId !== seatId) return
    ui.memoryLoading = false
    renderDynamic()
  }
}

let answerRequest = 0
async function openAnswerModalFor(seatId, subtaskDispatchId = null) {
  const request = ++answerRequest
  const epoch = scopeEpoch
  const current = () => request === answerRequest && epoch === scopeEpoch &&
    ui.activeModal === 'answer' && ui.answerSeatId === seatId && ui.answerSubtaskId === subtaskDispatchId
  const live = snapshot?.liveSeats.find((s) => s.seat.id === seatId)
  const previous = ui.answerSeatId === seatId && ui.answerSubtaskId === subtaskDispatchId ? ui.answerSubtaskMeta : null
  ui.answerSubtaskId = subtaskDispatchId
  ui.answerSubtaskMeta = subtaskDispatchId
    ? live?.activeSubtasks?.find((st) => st.dispatchId === subtaskDispatchId) || previous : null
  ui.answerSubtaskLoading = Boolean(subtaskDispatchId)
  ui.answerSubtaskState = null
  ui.answerSubtaskText = ''
  ui.answerSubtaskTurns = []
  selectSeat(seatId)
  ui.answerSeatId = seatId
  ui.activeModal = 'answer'
  ui.activeDrawer = null
  ui.emptyDeskMenu = null
  ui.projectMenuOpen = false
  ui.answerLoading = !subtaskDispatchId
  ui.answerText = ''
  ui.answerTurns = []
  renderDynamic()

  try {
    if (subtaskDispatchId) {
      const out = await req('studio.readSubtaskOutput', { seatId, dispatchId: subtaskDispatchId }).catch(() => null)
      if (!current()) return
      ui.answerSubtaskState = out?.state ?? null
      ui.answerSubtaskText = out?.text || '暂时无法读取子任务进度，请稍后刷新。'
      ui.answerSubtaskTurns = Array.isArray(out?.turns) ? out.turns : []
      if (out?.ok) {
        ui.answerSubtaskMeta = { ...ui.answerSubtaskMeta, dispatchId: subtaskDispatchId,
          title: out.title || ui.answerSubtaskMeta?.title, agent: out.agent || ui.answerSubtaskMeta?.agent }
      }
      return
    }
    const [outRes, nextSnap] = await Promise.all([
      req('studio.readEmployeeOutput', { seatId }).catch(() => null),
      req('studio.markReplyRead', { seatId }).catch(() => null)
    ])
    if (!current()) return
    if (nextSnap) snapshot = nextSnap
    const ls = snapshot?.liveSeats.find((s) => s.seat.id === seatId)
    ui.answerText =
      outRes?.ok && outRes.text ? outRes.text : ls?.lastOutputFull || ls?.lastOutputPreview || ''
    ui.answerTurns = Array.isArray(outRes?.turns) ? outRes.turns : []
  } finally {
    if (!current()) return
    ui.answerLoading = false
    ui.answerSubtaskLoading = false
    applySurgicalLiveUpdate()
    const scrollEl = document.getElementById('answer-modal-scroll')
    const selected = snapshot?.liveSeats.find((s) => s.seat.id === seatId)
    if (scrollEl && selected) {
      scrollEl.innerHTML = renderAnswerThread(selected, ui)
      scrollEl.scrollTop = scrollEl.scrollHeight
    }
  }
}

function mountOrUpdateScene(compact) {
  const vp = document.getElementById('office-viewport')
  if (!vp || !snapshot) return
  if (!sceneCtrl || sceneCtrl.vp !== vp) {
    destroyScene()
    sceneCtrl = new IsometricOfficeController(vp, {
      onSelectSeat: (seatId) => {
        selectSeat(seatId)
        ui.editingPurpose = false
        ui.emptyDeskMenu = null
        ui.projectMenuOpen = false
        renderDynamic()
      },
      onClickDepartment: (deptId) => {
        ui.emptyDeskMenu = null
        ui.projectMenuOpen = false
        ui.focusDeptId = deptId
        ui.activeDrawer = 'cubicles'
        renderDynamic()
      },
      onClickEmptySlot: (departmentId, slotIndex, x, y) => {
        ui.projectMenuOpen = false
        ui.emptyDeskMenu = { departmentId, slotIndex, x, y, showMoveList: false }
        renderDynamic()
      }
    })
  }
  sceneCtrl.update(snapshot.state.departments, snapshot.liveSeats, ui.selectedSeatId, snapshot.activeHandoffs || [])
  if (compact && sceneCtrl.camState.targetZoom === 1) {
    sceneCtrl.camState.targetZoom = 0.86
  }
}

function getActiveProjectLabel(snap) {
  return snap.activeScope.workspaceName
}

function getStageStatusText(snap) {
  const total = snap.liveSeats.length
  const busy = snap.liveSeats.filter((s) => s.liveStatus === 'working').length
  const replied = snap.liveSeats.filter((s) => s.liveStatus === 'replied').length
  const approval = snap.liveSeats.filter((s) => s.liveStatus === 'approval').length
  const parts = [`${total} 在岗`]
  if (busy > 0) parts.push(`${busy} 处理中`)
  const tasks = snap.liveSeats.reduce((n, ls) => n + (ls.activeSubtaskCount || 0), 0)
  if (tasks) parts.push(`${tasks} 个子任务`)
  if (replied > 0) parts.push(`${replied} 已回复`)
  if (approval > 0) parts.push(`${approval} 待审批`)
  return parts.join(' · ')
}

function renderOtherScopesBadgeHtml(snap) {
  const others = (snap?.scopes || []).filter((s) => s.scopeKey !== snap.scopeKey && !s.pathMissing)
  const otherUnread = others.reduce((sum, s) => sum + (s.unreadCount || 0), 0)
  const otherWorking = others.reduce((sum, s) => sum + (s.workingCount || 0), 0)
  if (otherUnread > 0) {
    return `<span class="scope-other-badge unread" title="其他隔离项目共有 ${otherUnread} 条待处理汇报">他项 ${otherUnread}</span>`
  }
  if (otherWorking > 0) {
    return `<span class="scope-other-badge working" title="其他隔离项目共有 ${otherWorking} 位员工正在忙碌">他项 ${otherWorking}忙</span>`
  }
  return ''
}

function renderTopBar(snap) {
  const projLabel = getActiveProjectLabel(snap)
  const otherBadge = renderOtherScopesBadgeHtml(snap)
  if (MODE === 'sidebar') {
    return `
      <div class="topbar">
        <div class="topbar-left">
          <div class="project-wrap">
            <button type="button" class="project-pill scope-lock-badge" title="项目隔离锁定：${esc(snap.activeScope.workspacePath)}" id="btn-project-switcher">
              <span aria-hidden="true">🔒</span>
              <span class="truncate" style="max-width:110px;">${esc(projLabel)}</span>
              <span id="scope-other-badge-wrap">${otherBadge}</span>
              <span class="project-caret">▾</span>
            </button>
            ${ui.projectMenuOpen ? renderProjectMenu(snap, MODE, sidebarFollowWorkspace, ui.confirmResetSessions) : ''}
          </div>
        </div>
        <div class="topbar-right">
          <button type="button" class="pill-btn" id="btn-open-cubicles">隔间</button>
          <button type="button" class="pill-btn primary" id="btn-open-hall">大厅</button>
          <button type="button" class="icon-btn" id="btn-refresh" title="刷新">↻</button>
        </div>
      </div>
    `
  }

  return `
    <div class="topbar">
      <div class="topbar-left">
        <div class="brand-mark">AI</div>
        <div class="brand-name">${esc(snap.state.companyName)}</div>
        <div class="divider-v"></div>
        <div class="project-wrap">
          <button type="button" class="project-pill scope-lock-badge" title="项目隔离锁定：${esc(snap.activeScope.workspacePath)}" id="btn-project-switcher">
            <span aria-hidden="true">🔒</span>
            <span>${esc(projLabel)}</span>
            <span id="scope-other-badge-wrap">${otherBadge}</span>
            <span class="project-caret">▾</span>
          </button>
          ${ui.projectMenuOpen ? renderProjectMenu(snap, MODE, sidebarFollowWorkspace, ui.confirmResetSessions) : ''}
        </div>
      </div>

      <div class="seg-tabs">
        <button type="button" class="seg-tab${ui.tab === 'office' ? ' active' : ''}" data-tab="office">办公室</button>
        <button type="button" class="seg-tab${ui.tab === 'workflow' ? ' active' : ''}" data-tab="workflow">工作树</button>
        <button type="button" class="seg-tab${ui.tab === 'hr' ? ' active' : ''}" data-tab="hr">制度官</button>
      </div>

      <div class="topbar-right">
        <button type="button" class="pill-btn" id="btn-open-cubicles">隔间</button>
        <button type="button" class="icon-btn" id="btn-refresh" title="刷新">↻</button>
      </div>
    </div>
  `
}

function ensureShell() {
  const existing = document.getElementById('studio-shell')
  if (existing) return
  destroyScene()
  const compact = MODE === 'sidebar'
  rootEl.innerHTML = `
    <div class="studio-shell${compact ? ' sidebar-mode' : ''}" id="studio-shell">
      <div id="slot-topbar"></div>
      <div id="slot-toast"></div>
      <div id="slot-office-stage">
        <div class="stage-card">
          <div class="office-viewport" id="office-viewport">
            <canvas></canvas>
            <div class="office-overlay"></div>
            <div class="stage-top-left" id="slot-stage-chip"></div>
            <div class="stage-top-right" id="slot-stage-actions"></div>
            <div id="slot-desk-menu"></div>
            <div class="orbit-controls">
              <button type="button" class="orbit-btn" id="btn-rot-l" title="左转">↺</button>
              <button type="button" class="orbit-btn" id="btn-rot-r" title="右转">↻</button>
              ${
                !compact
                  ? '<button type="button" class="orbit-btn" id="btn-zoom-in" title="放大">＋</button><button type="button" class="orbit-btn" id="btn-zoom-out" title="缩小">－</button>'
                  : ''
              }
            </div>
          </div>
        </div>
      </div>
      <div id="slot-main-content"></div>
      <div id="slot-overlays"></div>
    </div>
  `
  document.getElementById('btn-rot-l').onclick = () => sceneCtrl?.rotate(-0.24)
  document.getElementById('btn-rot-r').onclick = () => sceneCtrl?.rotate(0.24)
  const zi = document.getElementById('btn-zoom-in')
  const zo = document.getElementById('btn-zoom-out')
  if (zi) zi.onclick = () => sceneCtrl?.zoom(0.16)
  if (zo) zo.onclick = () => sceneCtrl?.zoom(-0.16)
}

function bindLiveStripActions(selected) {
  rootEl.querySelectorAll('.working-subtask-row').forEach((row) => {
    row.onkeydown = (event) => {
      if (event.target !== row || !['Enter', ' '].includes(event.key)) return
      event.preventDefault()
      row.click()
    }
  })
  rootEl.querySelectorAll('[data-stop-seat]').forEach((btn) => {
    const seatId = btn.dataset.stopSeat
    const dispatchId = btn.dataset.stopSubtask
    const pending = ui.stoppingSeats
    btn.disabled = pending.has(seatId)
    if (btn.disabled && pending.get(seatId) === dispatchId) btn.textContent = '终止中…'
    btn.onclick = async (event) => {
      event.stopPropagation()
      if (pending.has(seatId)) return
      pending.set(seatId, dispatchId)
      btn.disabled = true
      btn.textContent = '终止中…'
      try {
        const res = dispatchId
          ? await req('studio.stopSubtask', { seatId, dispatchId })
          : await req('studio.stopEmployeeWork', { seatId })
        snapshot = res.snapshot
        setBanner(res.message, !res.ok)
      } catch (err) {
        if (pending !== ui.stoppingSeats) return
        setBanner(`终止失败：${err.message || err}`, true)
      } finally {
        pending.delete(seatId)
      }
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-watch-seat]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation()
      void openAnswerModalFor(btn.dataset.watchSeat, btn.dataset.watchSubtask || null)
    }
  })
  rootEl.querySelectorAll('[data-goto-seat]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation()
      const res = await req('studio.openEmployeeChat', { seatId: btn.dataset.gotoSeat })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  })
  const toggle = document.getElementById('btn-toggle-result')
  if (toggle && selected) {
    toggle.onclick = () => {
      ui.resultCollapsed = !ui.resultCollapsed
      document.getElementById('employee-result-body').hidden = ui.resultCollapsed
      toggle.textContent = ui.resultCollapsed ? '展开 ▾' : '收起 ▴'
      toggle.setAttribute('aria-expanded', String(!ui.resultCollapsed))
      lastDockSig = dockSignatures(snapshot, selected)
    }
  }
  const markRead = document.getElementById('btn-result-read')
  if (markRead && selected) {
    markRead.onclick = async () => {
      markRead.disabled = true
      try {
        snapshot = await req('studio.markReplyRead', { seatId: selected.seat.id })
        applySurgicalLiveUpdate()
      } catch (err) {
        if (err === staleScope) return
        setBanner(`标记已读失败：${err.message || err}`, true)
        renderDynamic()
      }
    }
  }
  const quickHandoff = document.getElementById('btn-quick-handoff')
  if (quickHandoff && selected) {
    quickHandoff.onclick = async (e) => {
      e.stopPropagation()
      const res = await req('studio.handoffOutput', {
        fromSeatId: selected.seat.id,
        summary: selected.lastOutputFull || selected.lastOutputPreview || '请接手继续推进'
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  }
}

/** Surgical live update: refreshes ONLY status chips, working cards, pill dots, and 2.5D scene without EVER destroying form inputs or dropdowns! */
function applySurgicalLiveUpdate() {
  if (!snapshot) return
  const compact = MODE === 'sidebar'
  const snap = snapshot
  const selected = snap.liveSeats.find((s) => s.seat.id === ui.selectedSeatId) ?? null

  // 1. Update top-left stage status chip & cross-project numeric badge in place
  const otherBadgeWrap = document.getElementById('scope-other-badge-wrap')
  if (otherBadgeWrap) otherBadgeWrap.innerHTML = renderOtherScopesBadgeHtml(snap)
  const chipSlot = document.getElementById('slot-stage-chip')
  if (chipSlot) {
    const hasBusy = snap.liveSeats.some((s) => s.liveStatus === 'working')
    chipSlot.innerHTML = `<div class="stage-chip${hasBusy ? ' busy' : ''}"><span class="stage-chip-dot"></span><span>${esc(getStageStatusText(snap))}</span></div>`
  }

  // 2. Update 2.5D scene (fast path skips 3D rebuild when only status text changed)
  if ((compact || ui.tab === 'office') && sceneCtrl) {
    sceneCtrl.update(snap.state.departments, snap.liveSeats, ui.selectedSeatId, snap.activeHandoffs || [])
  }

  // 3. Update dock live working / reply strip ONLY (never touches inputs/selects!)
  const dockLive = document.getElementById('slot-dock-live')
  if (dockLive && selected) {
    const sig = dockSignatures(snap, selected)
    if (sig.alerts !== lastDockSig?.alerts) {
      dockLive.querySelector('#slot-dock-alerts').innerHTML = renderDockNotifications(snap, selected, compact)
    }
    if (sig.head !== lastDockSig?.head || sig.reply !== lastDockSig?.reply) {
      const result = dockLive.querySelector('#slot-employee-result')
      const body = result.querySelector('.employee-result-body')
      const scrollTop = body?.scrollTop || 0
      result.innerHTML = renderEmployeeResult(snap, selected, compact, ui.resultCollapsed)
      if (body && sig.reply === lastDockSig?.reply) result.querySelector('.employee-result-body').scrollTop = scrollTop
      const input = document.getElementById('dock-task-input') || document.getElementById('dock-hr-input')
      if (input) input.placeholder = employeePlaceholder(selected)
    }
    lastDockSig = sig
  }

  // 4. Update Steward tab live working / reply strip ONLY (never touches form fields!)
  const hrLive = document.getElementById('slot-hr-live')
  if (hrLive) {
    hrLive.innerHTML = renderHrLiveFeedback(snap)
  }

  // 4.5. Update Meeting Hall live working strip, feed (preserving scroll), and unread badges in place
  const badgeEl = document.getElementById('meeting-pill-badge')
  if (badgeEl) {
    const unread = snap.meetingUnreadCount || 0
    badgeEl.textContent = String(unread)
    badgeEl.style.display = unread > 0 ? '' : 'none'
  }
  const kpiUnreadEl = document.getElementById('meeting-kpi-unread')
  const kpiWorking = document.getElementById('meeting-kpi-working')
  if (kpiWorking) kpiWorking.textContent = meetingWorkingText(snap.liveSeats)
  if (kpiUnreadEl) {
    const unread = snap.meetingUnreadCount || 0
    kpiUnreadEl.textContent = `${unread} 待处理`
    kpiUnreadEl.classList.toggle('kpi-unread', unread > 0)
  }
  const meetingWorking = document.getElementById('slot-meeting-working')
  if (meetingWorking) {
    meetingWorking.innerHTML = renderMeetingWorkingMarkup(snap, compact)
  }
  const meetingFeedEl = document.getElementById('slot-meeting-feed')
  const nextFeedSig = computeMeetingFeedSig(snap)
  if (meetingFeedEl && nextFeedSig !== lastMeetingFeedSig) {
    const prevCount = meetingFeedEl.querySelectorAll('[data-meeting-message]').length
    const wasNearBottom =
      ui.meetingPinnedBottom ||
      meetingFeedEl.scrollHeight - meetingFeedEl.scrollTop - meetingFeedEl.clientHeight < 48
    const savedScrollTop = meetingFeedEl.scrollTop
    meetingFeedEl.innerHTML = renderMeetingFeedMarkup(snap, ui, compact)
    lastMeetingFeedSig = nextFeedSig
    bindMeetingFeedCardEvents()
    const nextCount = meetingFeedEl.querySelectorAll('[data-meeting-message]').length
    if (wasNearBottom) {
      scrollMeetingFeedToBottom(false)
    } else {
      meetingFeedEl.scrollTop = savedScrollTop
      ui.meetingSavedScrollTop = savedScrollTop
      const newPill = document.getElementById('btn-meeting-scroll-bottom')
      if (newPill) {
        newPill.textContent = nextCount > prevCount ? '↓ 有新汇报' : '↓ 回到最新'
        newPill.style.display = ''
      }
    }
  }

  // 5. Patch employee pill working/replied dots in place
  const byId = new Map(snap.liveSeats.map((ls) => [ls.seat.id, ls]))
  rootEl.querySelectorAll('.seat-pill[data-select-seat]').forEach((btn) => {
    const ls = byId.get(btn.dataset.selectSeat)
    if (!ls) return
    btn.classList.toggle('working', ls.liveStatus === 'working')
    btn.classList.toggle('replied', ls.liveStatus === 'replied')
    const ind = btn.querySelector('.seat-live-indicator')
    if (ind) {
      const isHr = Boolean(ls.seat.locked || ls.seat.roleId === 'hr')
      const dotCol =
        ls.liveStatus === 'replied'
          ? '#229662'
          : ls.liveStatus === 'approval'
            ? '#d98824'
            : isHr
              ? '#229662'
              : '#b5a898'
      ind.innerHTML =
        ls.liveStatus === 'working'
          ? renderSeatWorking(ls)
          : `<span class="status-dot" style="background:${dotCol}"></span>`
    }
  })

  const tabs = document.getElementById('answer-tabs-slot')
  if (tabs && ui.activeModal === 'answer') {
    const offset = tabs.firstElementChild?.scrollLeft || 0
    tabs.innerHTML = renderAnswerTabs(byId.get(ui.answerSeatId), ui)
    if (tabs.firstElementChild) tabs.firstElementChild.scrollLeft = offset
  }
  bindLiveStripActions(selected)
}

function renderDynamic() {
  if (!snapshot) return
  pendingFullRender = false
  lastStructureSig = computeStructureSig(snapshot)
  lastMeetingFeedSig = computeMeetingFeedSig(snapshot)
  ensureShell()

  const compact = MODE === 'sidebar'
  const snap = snapshot
  const selected = snap.liveSeats.find((s) => s.seat.id === ui.selectedSeatId) ?? null

  // 1. Topbar
  const topSlot = document.getElementById('slot-topbar')
  if (topSlot) topSlot.innerHTML = renderTopBar(snap)

  // 2. Toast / CLI warning
  const toastSlot = document.getElementById('slot-toast')
  if (toastSlot) {
    const cliErr =
      !snap.cliAvailable && snap.cliWarning
        ? `<div class="toast-bar error"><span>${esc(snap.cliWarning)}</span><button type="button" class="pill-btn" id="btn-retry-cli">重试</button></div>`
        : ''
    const msgBar = ui.banner
      ? `<div class="toast-bar${ui.bannerError ? ' error' : ''}"><span>${esc(ui.banner)}</span><button type="button" class="chip-x" id="btn-dismiss-toast">×</button></div>`
      : ''
    toastSlot.innerHTML = cliErr + msgBar
  }

  // 3. Stage visibility & update (NEVER destroy WebGL canvas!)
  const stageSlot = document.getElementById('slot-office-stage')
  const showOffice = compact || ui.tab === 'office'
  if (stageSlot) {
    stageSlot.style.display = showOffice ? '' : 'none'
  }
  if (showOffice) {
    const chipSlot = document.getElementById('slot-stage-chip')
    if (chipSlot) {
      const hasBusy = snap.liveSeats.some((s) => s.liveStatus === 'working')
      chipSlot.innerHTML = `<div class="stage-chip${hasBusy ? ' busy' : ''}"><span class="stage-chip-dot"></span><span>${esc(getStageStatusText(snap))}</span></div>`
    }
    const actSlot = document.getElementById('slot-stage-actions')
    if (actSlot) {
      const hasActiveHandoffs = (snap.activeHandoffs || []).length > 0
      actSlot.innerHTML =
        !compact && hasActiveHandoffs
          ? `<button type="button" class="orbit-btn" id="btn-demo-handoff" title="演示当前交接光效">✦</button>`
          : ''
    }
    const menuSlot = document.getElementById('slot-desk-menu')
    if (menuSlot) {
      menuSlot.innerHTML = renderEmptyDeskMenu(snap, ui.emptyDeskMenu)
    }
    mountOrUpdateScene(compact)
  }

  // 4. Main content below stage
  const mainSlot = document.getElementById('slot-main-content')
  if (mainSlot) {
    if (showOffice) {
      mainSlot.innerHTML = compact
        ? `${renderCommandDock(snap, selected, ui, true)}<div style="height:8px"></div>${renderSidebarQuickRouting(snap, selected)}`
        : `<div style="display:flex;flex-direction:column;gap:12px;">${renderCommandDock(snap, selected, ui, false)}${renderBottomWorkspace(snap, selected, ui)}</div>`
    } else if (ui.tab === 'workflow') {
      mainSlot.innerHTML = renderWorkflowPage(snap, ui)
    } else {
      mainSlot.innerHTML = renderHrPage(snap, ui)
    }
  }

  lastDockSig = showOffice && selected ? dockSignatures(snap, selected) : null

  // 5. Overlays (Modals & Drawers)
  const overlaySlot = document.getElementById('slot-overlays')
  if (overlaySlot) {
    let html = ''
    if (ui.activeModal === 'answer' && ui.answerSeatId) {
      html = renderAnswerModal(snap, ui.answerSeatId, ui)
    } else if (ui.activeModal === 'rules' && selected) {
      html = renderRulesModal(snap, selected.seat.id, ui)
    } else if (ui.activeModal === 'memory' && selected) {
      html = renderMemoryModal(snap, ui)
    } else if (ui.activeDrawer === 'settings' && selected) {
      html = renderSettingsDrawer(snap, selected)
    } else if (ui.activeDrawer === 'cubicles') {
      html = renderCubiclesDrawer(snap, ui)
    }
    overlaySlot.innerHTML = html
  }

  bindAllEvents(selected)
}

function bindCubicleInteractiveControls() {
  // Inline add dept button inside bottom workspace
  const toggleInline = document.getElementById('btn-toggle-inline-dept')
  if (toggleInline) {
    toggleInline.onclick = () => {
      ui.addingDeptInline = !ui.addingDeptInline
      renderDynamic()
    }
  }
  const inlineNewInp = document.getElementById('inline-new-dept')
  if (inlineNewInp) {
    inlineNewInp.oninput = () => (ui.newDeptName = inlineNewInp.value)
    inlineNewInp.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) document.getElementById('btn-inline-add-dept')?.click()
    }
  }
  const inlineAddBtn = document.getElementById('btn-inline-add-dept')
  if (inlineAddBtn) {
    inlineAddBtn.onclick = async () => {
      const name = ui.newDeptName.trim()
      if (!name) return
      const pal = DEPT_PALETTES[snapshot.state.departments.length % DEPT_PALETTES.length]
      ui.newDeptName = ''
      ui.addingDeptInline = false
      snapshot = await req('studio.addDepartment', { name, accent: pal.accent, rugTint: pal.rugTint })
      syncDefaults(snapshot)
      renderDynamic()
    }
  }

  // Drawer add dept
  const newInput = document.getElementById('new-dept-name')
  if (newInput) {
    newInput.oninput = () => (ui.newDeptName = newInput.value)
    newInput.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) document.getElementById('btn-add-dept')?.click()
    }
  }
  const addBtn = document.getElementById('btn-add-dept')
  if (addBtn) {
    addBtn.onclick = async () => {
      const name = ui.newDeptName.trim()
      if (!name) return
      const pal = DEPT_PALETTES[snapshot.state.departments.length % DEPT_PALETTES.length]
      ui.newDeptName = ''
      snapshot = await req('studio.addDepartment', { name, accent: pal.accent, rugTint: pal.rugTint })
      syncDefaults(snapshot)
      renderDynamic()
    }
  }

  // Shared rename / stepper / delete room / vacate / delete empty slot / drag-drop
  rootEl.querySelectorAll('[data-dept-rename]').forEach((inp) => {
    const commit = async () => {
      const name = inp.value.trim()
      if (!name) return
      snapshot = await req('studio.updateDepartment', {
        departmentId: inp.dataset.deptRename,
        name
      })
      renderDynamic()
    }
    inp.onblur = () => void commit()
    inp.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) inp.blur()
    }
  })

  rootEl.querySelectorAll('[data-dept-cap-delta]').forEach((btn) => {
    btn.onclick = async () => {
      const deptId = btn.dataset.deptCapDelta
      const delta = Number(btn.dataset.delta)
      const dept = snapshot.state.departments.find((d) => d.id === deptId)
      if (!dept) return
      const nextCap = Math.max(1, Math.min(6, (Number(dept.capacity) || 2) + delta))
      snapshot = await req('studio.updateDepartment', { departmentId: deptId, capacity: nextCap })
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-dept-delete]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.deleteDepartment', {
        departmentId: btn.dataset.deptDelete,
        mode: 'evacuate'
      })
      syncDefaults(snapshot)
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-vacate-seat]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation()
      snapshot = await req('studio.removeSeat', { seatId: btn.dataset.vacateSeat })
      syncDefaults(snapshot)
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-del-slot-dept]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation()
      snapshot = await req('studio.removeDeskSlot', {
        departmentId: btn.dataset.delSlotDept,
        slotIndex: Number(btn.dataset.delSlotIdx),
        deleteIfLast: btn.dataset.delSlotLast === '1'
      })
      syncDefaults(snapshot)
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-hire-slot-dept]').forEach((btn) => {
    btn.onclick = () => {
      ui.hireDeptId = btn.dataset.hireSlotDept
      ui.activeDrawer = null
      if (MODE === 'sidebar') {
        void req('studio.openHall')
        return
      }
      ui.tab = 'hr'
      renderDynamic()
    }
  })

  // HTML5 Drag & Drop for moving / swapping seats across desks & cubicles
  rootEl.querySelectorAll('[data-drag-seat]').forEach((el) => {
    el.ondragstart = (e) => {
      dragSeatId = el.dataset.dragSeat
      e.dataTransfer?.setData('text/plain', dragSeatId)
    }
    el.ondragend = () => {
      dragSeatId = null
    }
  })

  rootEl.querySelectorAll('[data-drop-dept]').forEach((el) => {
    el.ondragover = (e) => {
      if (!dragSeatId) return
      e.preventDefault()
      el.classList.add('drag-over')
    }
    el.ondragleave = () => el.classList.remove('drag-over')
    el.ondrop = async (e) => {
      e.preventDefault()
      el.classList.remove('drag-over')
      const sid = dragSeatId || e.dataTransfer?.getData('text/plain')
      dragSeatId = null
      if (!sid) return
      snapshot = await req('studio.moveSeat', {
        seatId: sid,
        targetDepartmentId: el.dataset.dropDept,
        targetSlotIndex: Number(el.dataset.dropSlot)
      })
      renderDynamic()
    }
  })
}

function bindBottomEmployeeConsoleEvents(selected) {
  if (!selected) return
  const seatId = selected.seat.id

  const titleInp = document.getElementById('con-title')
  if (titleInp) {
    const saveTitle = async () => {
      const title = titleInp.value.trim()
      if (!title || title === selected.seat.title) return
      snapshot = await req('studio.updateSeat', { seatId, patch: { title } })
      renderDynamic()
    }
    titleInp.onblur = () => void saveTitle()
    titleInp.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) titleInp.blur()
    }
  }

  const togPurp = document.getElementById('con-toggle-purpose')
  if (togPurp) {
    togPurp.onclick = () => {
      ui.editingPurpose = !ui.editingPurpose
      renderDynamic()
    }
  }
  const purpTa = document.getElementById('con-purpose')
  if (purpTa) {
    purpTa.onblur = async () => {
      const soulPurpose = purpTa.value.trim()
      if (soulPurpose === selected.seat.soulPurpose) return
      snapshot = await req('studio.updateSeat', { seatId, patch: { soulPurpose } })
      setBanner('已保存岗位职责')
      renderDynamic()
    }
  }

  rootEl.querySelectorAll('[data-con-policy]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { handoffPolicy: btn.dataset.conPolicy }
      })
      renderDynamic()
    }
  })

  const nextSel = document.getElementById('con-next')
  if (nextSel) {
    nextSel.onchange = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { nextSeatId: nextSel.value || null }
      })
      renderDynamic()
    }
  }

  const handoffNow = document.getElementById('con-handoff-now')
  if (handoffNow) {
    handoffNow.onclick = async () => {
      const res = await req('studio.handoffOutput', {
        fromSeatId: seatId,
        summary: selected.lastOutputFull || selected.lastOutputPreview || '请接手当前任务继续推进'
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  }


  const agSel = document.getElementById('con-agent')
  const modSel = document.getElementById('con-model')
  const effSel = document.getElementById('con-effort')
  const saveModel = async (agent, model, effort) => {
    const res = await req('studio.setEmployeeModel', {
      seatId,
      agent,
      model: model || null,
      effort: effort || null
    })
    snapshot = res.snapshot
    setBanner(res.message)
    renderDynamic()
  }
  if (agSel) {
    agSel.onchange = () => {
      const d = pickDefaultModelForAgent(snapshot.agentCatalog, agSel.value)
      void saveModel(agSel.value, d.model, d.effort)
    }
  }
  if (modSel) {
    modSel.onchange = () => {
      const ag = snapshot.agentCatalog.find((a) => a.id === (agSel?.value || selected.seat.agent))
      const mod = ag?.models.find((m) => m.id === modSel.value)
      const eff = mod?.defaultEffort || mod?.efforts?.[0]?.value || ''
      void saveModel(agSel?.value || selected.seat.agent, modSel.value, eff)
    }
  }
  if (effSel) {
    effSel.onchange = () =>
      void saveModel(
        agSel?.value || selected.seat.agent,
        modSel?.value || selected.seat.model,
        effSel.value
      )
  }

  const conMem = document.getElementById('con-open-memory')
  if (conMem) conMem.onclick = () => void openMemoryModalFor(seatId)

  const conPropose = document.getElementById('con-propose-bot')
  if (conPropose) {
    conPropose.onclick = async () => {
      conPropose.disabled = true
      conPropose.textContent = '正在发起提议…'
      const res = await req('studio.proposeOfficialBots', { seatIds: [seatId], openProposerChat: true })
      snapshot = res.snapshot
      setBanner(res.message, !res.delivered)
      renderDynamic()
    }
  }

  const conBind = document.getElementById('con-bind-bot')
  if (conBind) {
    conBind.onchange = async () => {
      const botId = conBind.value
      if (!botId) return
      const res = await req('studio.bindSeatToOfficialBot', { seatId, botId })
      snapshot = res.snapshot
      syncDefaults(snapshot)
      setBanner(res.message)
      renderDynamic()
    }
  }

  const conRules = document.getElementById('con-open-rules')
  if (conRules) {
    conRules.onclick = () => {
      ui.stewardTargetId = seatId
      ui.activeModal = 'rules'
      ui.activeDrawer = null
      renderDynamic()
    }
  }
  const conHr = document.getElementById('con-goto-hr')
  if (conHr) {
    conHr.onclick = () => {
      ui.equipSeatId = seatId
      ui.tab = 'hr'
      renderDynamic()
    }
  }
  const conSet = document.getElementById('con-open-settings')
  if (conSet) {
    conSet.onclick = () => {
      ui.activeDrawer = 'settings'
      ui.activeModal = null
      renderDynamic()
    }
  }
  const conRm = document.getElementById('con-remove-seat')
  if (conRm) {
    conRm.onclick = async () => {
      snapshot = await req('studio.removeSeat', { seatId })
      syncDefaults(snapshot)
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-con-rm-skill]').forEach((btn) => {
    btn.onclick = async () => {
      const res = await req('studio.removeSkill', { seatId, slug: btn.dataset.conRmSkill })
      snapshot = res.snapshot
      renderDynamic()
    }
  })
}

function syncHandoffToggleInPlace(composer, targets) {
  const wrap = document.getElementById(`${composer}-handoff-wrap`)
  if (!wrap) return
  const id = `btn-${composer}-handoff`
  const key = composer === 'meeting' ? 'meetingHandoffOverride' : 'dockHandoffOverride'
  wrap.innerHTML = renderHandoffToggleMarkup(id, targets, snapshot.liveSeats, ui[key], MODE === 'sidebar')
  const button = document.getElementById(id)
  button.onmousedown = (e) => e.preventDefault()
  button.onclick = (e) => {
    e.stopPropagation()
    const state = computeHandoffToggleState(targets, snapshot.liveSeats, ui[key])
    if (!state.hasWorkflowLink) return
    ui[key] = !state.enabled
    syncHandoffToggleInPlace(composer, targets)
    if (e.detail === 0) document.getElementById(id)?.focus()
  }
}

function syncMeetingMentionUiInPlace() {
  if (!snapshot) return
  const { hasAll, seatIds } = extractMentionedSeatIds(ui.meetingDraft, snapshot.liveSeats)
  const set = new Set(seatIds)
  const targetKey = seatIds.slice().sort().join(',')
  if (targetKey !== ui.meetingHandoffTargetKey) {
    ui.meetingHandoffOverride = null
    ui.meetingHandoffTargetKey = targetKey
  }
  syncHandoffToggleInPlace('meeting', snapshot.liveSeats.filter((ls) => set.has(ls.seat.id)))
  rootEl.querySelectorAll('[data-meeting-mention]').forEach((btn) => {
    const id = btn.dataset.meetingMention
    btn.classList.toggle('active', id === 'all' ? hasAll : !hasAll && set.has(id))
  })
  const hintEl = document.getElementById('meeting-target-hint')
  if (hintEl) {
    hintEl.textContent = seatIds.length > 0 ? `将发给 ${seatIds.length} 人` : '请点选 @员工'
  }
}

function toggleMeetingMentionToken(token) {
  const ta = document.getElementById('meeting-input')
  if (!ta) return
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\s)${escaped}(?=\\s|$|[，。！？,!?])`, 'g')
  let nextVal = ta.value
  if (re.test(nextVal)) {
    nextVal = nextVal
      .replace(new RegExp(`(?:^|\\s)${escaped}(?=\\s|$|[，。！？,!?])`, 'g'), ' ')
      .replace(/\s{2,}/g, ' ')
      .trimStart()
  } else {
    const prefix = nextVal && !/\s$/.test(nextVal) ? ' ' : ''
    nextVal = `${nextVal}${prefix}${token} `
  }
  ta.value = nextVal
  ui.meetingDraft = nextVal
  autoResizeTextarea(ta, 46)
  syncMeetingMentionUiInPlace()
  ta.focus()
}

function bindMeetingFeedCardEvents() {
  const feedEl = document.getElementById('slot-meeting-feed')
  if (!feedEl || !snapshot) return
  const compact = MODE === 'sidebar'

  const loadHistBtn = document.getElementById('btn-meeting-load-history')
  if (loadHistBtn) {
    loadHistBtn.onclick = () => {
      const prevHeight = feedEl.scrollHeight
      const prevTop = feedEl.scrollTop
      ui.meetingPinnedBottom = false
      ui.meetingVisibleLimit =
        Math.max(MEETING_DEFAULT_LIMIT, Number(ui.meetingVisibleLimit) || MEETING_DEFAULT_LIMIT) +
        MEETING_DEFAULT_LIMIT
      feedEl.innerHTML = renderMeetingFeedMarkup(snapshot, ui, compact)
      const nextTop = Math.max(0, prevTop + (feedEl.scrollHeight - prevHeight))
      feedEl.scrollTop = nextTop
      ui.meetingSavedScrollTop = nextTop
      bindMeetingFeedCardEvents()
      const pill = document.getElementById('btn-meeting-scroll-bottom')
      if (pill) {
        pill.textContent = '↓ 回到最新'
        pill.style.display = ''
      }
    }
  }

  const loadAllBtn = document.getElementById('btn-meeting-load-all')
  if (loadAllBtn) {
    loadAllBtn.onclick = () => {
      const prevHeight = feedEl.scrollHeight
      const prevTop = feedEl.scrollTop
      ui.meetingPinnedBottom = false
      ui.meetingVisibleLimit = Math.max(
        MEETING_DEFAULT_LIMIT,
        (snapshot.state.meetingFeed || []).length
      )
      feedEl.innerHTML = renderMeetingFeedMarkup(snapshot, ui, compact)
      const nextTop = Math.max(0, prevTop + (feedEl.scrollHeight - prevHeight))
      feedEl.scrollTop = nextTop
      ui.meetingSavedScrollTop = nextTop
      bindMeetingFeedCardEvents()
      const pill = document.getElementById('btn-meeting-scroll-bottom')
      if (pill) {
        pill.textContent = '↓ 回到最新'
        pill.style.display = ''
      }
    }
  }

  const collapseHistBtn = document.getElementById('btn-meeting-collapse-history')
  if (collapseHistBtn) {
    collapseHistBtn.onclick = () => {
      ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
      feedEl.innerHTML = renderMeetingFeedMarkup(snapshot, ui, compact)
      bindMeetingFeedCardEvents()
      scrollMeetingFeedToBottom(false)
    }
  }

  feedEl.querySelectorAll('[data-meeting-expand]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.meetingExpand
      if (ui.expandedFeedIds.has(id)) ui.expandedFeedIds.delete(id)
      else ui.expandedFeedIds.add(id)
      const savedTop = feedEl.scrollTop
      feedEl.innerHTML = renderMeetingFeedMarkup(snapshot, ui, compact)
      feedEl.scrollTop = savedTop
      bindMeetingFeedCardEvents()
    }
  })

  const quoteAndPrefill = (msgId, suffix = '') => {
    const msg = (snapshot.state.meetingFeed || []).find((m) => m.id === msgId)
    if (!msg) return
    ui.meetingQuote = msg
    const authorMention = msg.authorName ? `@${msg.authorName}` : ''
    if (authorMention && !ui.meetingDraft.includes(authorMention)) {
      ui.meetingDraft = `${authorMention} ${suffix}${ui.meetingDraft ? ' ' + ui.meetingDraft : ''}`
    } else if (suffix && !ui.meetingDraft.includes(suffix)) {
      ui.meetingDraft = `${ui.meetingDraft}${ui.meetingDraft && !/\s$/.test(ui.meetingDraft) ? ' ' : ''}${suffix}`
    }
    renderDynamic()
    const ta = document.getElementById('meeting-input')
    if (ta) {
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
    }
  }

  feedEl.querySelectorAll('[data-meeting-reply-msg]').forEach((btn) => {
    btn.onclick = () => quoteAndPrefill(btn.dataset.meetingReplyMsg)
  })

  feedEl.querySelectorAll('[data-meeting-reject-msg]').forEach((btn) => {
    btn.onclick = () => quoteAndPrefill(btn.dataset.meetingRejectMsg, '请按以下意见修改并重新交付：')
  })

  feedEl.querySelectorAll('[data-meeting-read]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.meetingMarkRead', { messageId: btn.dataset.meetingRead })
      renderDynamic()
    }
  })

  feedEl.querySelectorAll('[data-meeting-open]').forEach((btn) => {
    btn.onclick = () => void openAnswerModalFor(btn.dataset.meetingOpen)
  })

  feedEl.querySelectorAll('[data-meeting-forward-next]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true
      const res = await req('studio.meetingForward', {
        messageId: btn.dataset.meetingForwardNext,
        fromSeatId: btn.dataset.fromSeat,
        toSeatId: btn.dataset.toSeat
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  })

  feedEl.querySelectorAll('[data-meeting-forward-select]').forEach((sel) => {
    sel.onchange = async () => {
      const toSeatId = sel.value
      if (!toSeatId) return
      sel.disabled = true
      const res = await req('studio.meetingForward', {
        messageId: sel.dataset.meetingForwardSelect,
        fromSeatId: sel.dataset.fromSeat,
        toSeatId
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  })

  feedEl.querySelectorAll('[data-goto-seat]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation()
      const res = await req('studio.openEmployeeChat', { seatId: btn.dataset.gotoSeat })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  })
}

function bindMeetingEvents() {
  const home = document.querySelector('[data-meeting-home]')
  if (home) {
    home.onclick = () => {
      selectSeat(null)
      ui.activeModal = null
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  }

  const compact = MODE === 'sidebar'
  const feedEl = document.getElementById('slot-meeting-feed')
  if (feedEl) {
    if (ui.meetingPinnedBottom) {
      scrollMeetingFeedToBottom(false)
    } else {
      feedEl.scrollTop = ui.meetingSavedScrollTop
      const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 44
      const newPill = document.getElementById('btn-meeting-scroll-bottom')
      if (newPill) newPill.style.display = nearBottom ? 'none' : ''
    }
    feedEl.onscroll = () => {
      const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 44
      ui.meetingPinnedBottom = nearBottom
      ui.meetingSavedScrollTop = feedEl.scrollTop
      const newPill = document.getElementById('btn-meeting-scroll-bottom')
      if (newPill) {
        if (nearBottom) {
          newPill.style.display = 'none'
          newPill.textContent = '↓ 回到最新'
        } else if (feedEl.scrollHeight - feedEl.clientHeight > 80) {
          newPill.style.display = ''
        }
      }
    }
  }

  const scrollBottomBtn = document.getElementById('btn-meeting-scroll-bottom')
  if (scrollBottomBtn && feedEl) {
    scrollBottomBtn.onclick = () => scrollMeetingFeedToBottom(true)
  }

  bindMeetingFeedCardEvents()

  rootEl.querySelectorAll('[data-meeting-filter]').forEach((btn) => {
    btn.onclick = () => {
      ui.meetingFilter = btn.dataset.meetingFilter || 'all'
      ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
      ui.meetingPinnedBottom = true
      renderDynamic()
    }
  })

  const emp = document.getElementById('meeting-employee-filter')
  if (emp) {
    emp.onchange = () => {
      ui.meetingEmployeeFilter = emp.value
      ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
      ui.meetingPinnedBottom = true
      renderDynamic()
    }
  }

  const search = document.getElementById('meeting-search')
  if (search) {
    search.oninput = () => {
      ui.meetingSearch = search.value
      ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
      ui.meetingPinnedBottom = true
      if (feedEl && snapshot) {
        feedEl.innerHTML = renderMeetingFeedMarkup(snapshot, ui, compact)
        bindMeetingFeedCardEvents()
        scrollMeetingFeedToBottom(false)
      }
    }
  }

  rootEl.querySelectorAll('[data-meeting-mention]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.meetingMention
      if (id === 'all') {
        toggleMeetingMentionToken('@全员')
        return
      }
      const name = snapshot.liveSeats.find((s) => s.seat.id === id)?.seat.name
      if (name) toggleMeetingMentionToken(`@${name}`)
    }
  })

  const clearQuote = document.getElementById('btn-meeting-clear-quote')
  if (clearQuote) {
    clearQuote.onclick = () => {
      ui.meetingQuote = null
      renderDynamic()
    }
  }

  const send = async () => {
    const readyAtts = ui.meetingAttachments.filter((a) => !a.uploading && a.absPath)
    if (ui.meetingAttachments.some((a) => a.uploading)) {
      setBanner('图片正在保存中，请稍候一秒再发送')
      renderDynamic()
      return
    }
    const prompt = ui.meetingDraft.trim()
    if (!prompt && readyAtts.length === 0) return
    const { hasAll, seatIds } = extractMentionedSeatIds(prompt, snapshot.liveSeats)
    if (seatIds.length === 0) {
      setBanner('请先点选上方 @员工 或输入 @全员 / @同事 指定执行人', true)
      renderDynamic()
      return
    }
    closeSuggestMenu()
    const payloadAtts = stripAttachmentPreviews(readyAtts)
    const quoteId = ui.meetingQuote?.id || null
    const useNew = ui.meetingNewSession
    const targets = snapshot.liveSeats.filter((ls) => seatIds.includes(ls.seat.id))
    const handoff = computeHandoffToggleState(targets, snapshot.liveSeats, ui.meetingHandoffOverride)
    ui.meetingHandoffOverride = null
    ui.meetingHandoffTargetKey = ''
    ui.meetingDraft = ''
    ui.meetingAttachments = []
    ui.meetingQuote = null
    ui.meetingNewSession = false
    setBanner(`已派发给 ${seatIds.length} 位员工，回复将自动汇入会议室…`)
    renderDynamic()
    const res = await req('studio.meetingSend', {
      prompt,
      targetSeatIds: seatIds,
      broadcastAll: hasAll,
      ...(handoff.hasWorkflowLink ? { autoHandoff: handoff.enabled } : {}),
      quoteMessageId: quoteId,
      newSession: useNew,
      ...(payloadAtts.length > 0 ? { attachments: payloadAtts } : {})
    })
    snapshot = res.snapshot
    setBanner(res.detail, !res.delivered)
    ui.meetingPinnedBottom = true
    renderDynamic()
    scrollMeetingFeedToBottom(false)
  }

  const ta = document.getElementById('meeting-input')
  if (ta) {
    bindRichComposer('meeting', ta, null, () => void send())
    syncMeetingMentionUiInPlace()
  }

  const sendBtn = document.getElementById('btn-meeting-send')
  if (sendBtn) sendBtn.onclick = () => void send()

  const newBtn = document.getElementById('btn-meeting-new')
  if (newBtn) {
    newBtn.onclick = () => {
      ui.meetingNewSession = !ui.meetingNewSession
      renderDynamic()
    }
  }

  const readAll = document.getElementById('btn-meeting-readall')
  if (readAll) {
    readAll.onclick = async () => {
      snapshot = await req('studio.meetingMarkRead', { all: true })
      setBanner('已将会议室全部汇报标为已读')
      renderDynamic()
    }
  }

  const sync = document.getElementById('btn-meeting-sync')
  if (sync) {
    sync.onclick = async () => {
      sync.disabled = true
      try {
        const res = await req('studio.meetingSyncReports')
        snapshot = res.snapshot
        ui.meetingPinnedBottom = true
        setBanner(res.addedCount > 0 ? `已同步 ${res.addedCount} 条新汇报到会议室` : '会议室已是最新状态')
      } finally {
        renderDynamic()
      }
    }
  }

  const stand = document.getElementById('btn-meeting-standup')
  if (stand) {
    stand.onclick = () => {
      ui.meetingDraft = '@全员 请用三句话同步当前工作进度、产出文件路径与卡点。'
      renderDynamic()
      const inp = document.getElementById('meeting-input')
      if (inp) {
        inp.focus()
        inp.setSelectionRange(inp.value.length, inp.value.length)
      }
    }
  }
}

function bindAllEvents(selected) {
  bindMeetingEvents()
  // Topbar
  const projBtn = document.getElementById('btn-project-switcher')
  if (projBtn) {
    projBtn.onclick = (e) => {
      e.stopPropagation()
      ui.projectMenuOpen = !ui.projectMenuOpen
      if (!ui.projectMenuOpen) ui.confirmResetSessions = false
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-pick-project]').forEach((btn) => {
    btn.onclick = async () => {
      ui.projectMenuOpen = false
      ui.confirmResetSessions = false
      const key = btn.dataset.pickProject
      if (MODE === 'hall') {
        const picked = snapshot.scopes.find((s) => s.scopeKey === key)
        if (picked && key !== boundScopeKey) {
          const res = await req('studio.openHall', { scopeKey: key, projectId: picked.projectId, workspaceId: picked.workspaceId })
          setBanner(res.opened ? `已在新标签页打开「${picked.workspaceName}」的独立大厅（当前标签页保持隔离锁定）` : res.message, !res.opened)
        }
      } else {
        sidebarFollowWorkspace = !key
        ++focusSequence
        if (sidebarFollowWorkspace) await followFocus()
        else await switchLocalScope(key)
      }
      renderDynamic()
    }
  })

  const resetSessBtn = document.getElementById('btn-reset-scope-sessions')
  if (resetSessBtn) {
    resetSessBtn.onclick = async (e) => {
      e.stopPropagation()
      if (!ui.confirmResetSessions) {
        ui.confirmResetSessions = true
        renderDynamic()
        return
      }
      ui.confirmResetSessions = false
      ui.projectMenuOpen = false
      resetSessBtn.disabled = true
      const res = await req('studio.resetScopeSessions')
      snapshot = res.snapshot
      setBanner(res.message)
      renderDynamic()
    }
  }

  const pruneScopesBtn = document.getElementById('btn-prune-missing-scopes')
  if (pruneScopesBtn) {
    pruneScopesBtn.onclick = async (e) => {
      e.stopPropagation()
      ui.projectMenuOpen = false
      ui.confirmResetSessions = false
      const res = await req('studio.pruneMissingScopes')
      snapshot = res.snapshot
      setBanner(res.message)
      renderDynamic()
    }
  }

  rootEl.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      ui.tab = btn.dataset.tab
      ui.emptyDeskMenu = null
      ui.projectMenuOpen = false
      if (ui.tab === 'office' && !ui.selectedSeatId) {
        ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
        ui.meetingPinnedBottom = true
      }
      renderDynamic()
    }
  })

  const cubBtn = document.getElementById('btn-open-cubicles')
  if (cubBtn) {
    cubBtn.onclick = () => {
      ui.focusDeptId = null
      ui.activeDrawer = ui.activeDrawer === 'cubicles' ? null : 'cubicles'
      ui.activeModal = null
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  }

  const refBtn = document.getElementById('btn-refresh')
  if (refBtn) refBtn.onclick = () => void doFullRefresh()

  const openHallBtn = document.getElementById('btn-open-hall')
  if (openHallBtn) {
    openHallBtn.onclick = async () => {
      const res = await req('studio.openHall')
      if (!res.opened) setBanner(res.message, true)
      renderDynamic()
    }
  }

  const demoBtn = document.getElementById('btn-demo-handoff')
  if (demoBtn) demoBtn.onclick = () => sceneCtrl?.triggerHandoffDemo()

  const retryCli = document.getElementById('btn-retry-cli')
  if (retryCli) retryCli.onclick = () => void doFullRefresh()

  const dismissToast = document.getElementById('btn-dismiss-toast')
  if (dismissToast) {
    dismissToast.onclick = () => {
      ui.banner = null
      renderDynamic()
    }
  }

  // Add business employee / room shortcuts
  const openAddEmployee = () => {
    if (MODE === 'sidebar') {
      void req('studio.openHall')
      return
    }
    ui.tab = 'hr'
    renderDynamic()
  }
  ;['btn-empty-hire', 'btn-empty-hire-right'].forEach((id) => {
    const btn = document.getElementById(id)
    if (btn) btn.onclick = openAddEmployee
  })

  // Direct dock delegation to fixed HR (安人事 — 全能人事总管，无限制自由对话与执行)
  const dockHrInput = document.getElementById('dock-hr-input')
  const sendDockHr = async () => {
    const readyAtts = ui.hrAttachments.filter((a) => !a.uploading && a.absPath)
    if (ui.hrAttachments.some((a) => a.uploading)) {
      setBanner('图片正在保存中，请稍候一秒再发送')
      renderDynamic()
      return
    }
    const instruction =
      ui.ruleDraft.trim() ||
      (readyAtts.length > 0 ? '请查看我附带的图片并按要求处理人事与技能安排' : '')
    if (!instruction) return
    closeSuggestMenu()
    const payloadAtts = stripAttachmentPreviews(readyAtts)
    const useNewSession = ui.newSessionMode
    ui.ruleDraft = ''
    ui.hrAttachments = []
    ui.newSessionMode = false
    setBanner('已交给安人事处理，后台执行后将自动同步到办公室…')
    renderDynamic()
    const res = await req('studio.delegateToSteward', {
      instruction,
      mode: 'general',
      newSession: useNewSession,
      ...(payloadAtts.length > 0 ? { attachments: payloadAtts } : {})
    })
    snapshot = res.snapshot
    setBanner(res.message, !res.outcome?.delivered)
    renderDynamic()
  }
  if (dockHrInput) {
    bindRichComposer('hr', dockHrInput, selected?.seat.id, () => void sendDockHr())
  }
  const dockHrSend = document.getElementById('btn-dock-hr-send')
  if (dockHrSend) dockHrSend.onclick = () => void sendDockHr()

  // Orca-style inline Model & Effort Popover inside Composer
  const modelPopBtn = document.getElementById('btn-composer-model')
  if (modelPopBtn) {
    modelPopBtn.onclick = (e) => {
      e.stopPropagation()
      ui.modelPopoverOpen = !ui.modelPopoverOpen
      renderDynamic()
    }
  }
  const closeModelPop = document.getElementById('btn-close-model-pop')
  if (closeModelPop) {
    closeModelPop.onclick = () => {
      ui.modelPopoverOpen = false
      renderDynamic()
    }
  }
  if (ui.modelPopoverOpen && selected) {
    const sid = selected.seat.id
    const pAg = document.getElementById('pop-agent')
    const pMod = document.getElementById('pop-model')
    const pEff = document.getElementById('pop-effort')
    const savePopModel = async (agent, model, effort) => {
      const res = await req('studio.setEmployeeModel', {
        seatId: sid,
        agent,
        model: model || null,
        effort: effort || null
      })
      snapshot = res.snapshot
      setBanner(res.message)
      renderDynamic()
    }
    if (pAg) {
      pAg.onchange = () => {
        const d = pickDefaultModelForAgent(snapshot.agentCatalog, pAg.value)
        void savePopModel(pAg.value, d.model, d.effort)
      }
    }
    if (pMod) {
      pMod.onchange = () => {
        const ag = snapshot.agentCatalog.find((a) => a.id === (pAg?.value || selected.seat.agent))
        const mod = ag?.models.find((m) => m.id === pMod.value)
        const eff = mod?.defaultEffort || mod?.efforts?.[0]?.value || ''
        void savePopModel(pAg?.value || selected.seat.agent, pMod.value, eff)
      }
    }
    if (pEff) {
      pEff.onchange = () =>
        void savePopModel(
          pAg?.value || selected.seat.agent,
          pMod?.value || selected.seat.model,
          pEff.value
        )
    }
  }

  const toggleNewSess = document.getElementById('btn-toggle-new-session')
  if (selected) syncHandoffToggleInPlace('dock', [selected])
  if (toggleNewSess) {
    toggleNewSess.onclick = () => {
      ui.newSessionMode = !ui.newSessionMode
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-assign-bot]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.assignBot', { botId: btn.dataset.assignBot })
      syncDefaults(snapshot)
      renderDynamic()
    }
  })

  // Empty Desk Micro-Menu
  const microHire = document.getElementById('micro-hire')
  if (microHire && ui.emptyDeskMenu) {
    microHire.onclick = () => {
      ui.hireDeptId = ui.emptyDeskMenu.departmentId
      ui.emptyDeskMenu = null
      if (MODE === 'sidebar') {
        void req('studio.openHall')
        return
      }
      ui.tab = 'hr'
      renderDynamic()
    }
  }
  const microToggleMove = document.getElementById('micro-toggle-move')
  if (microToggleMove && ui.emptyDeskMenu) {
    microToggleMove.onclick = () => {
      ui.emptyDeskMenu = { ...ui.emptyDeskMenu, showMoveList: !ui.emptyDeskMenu.showMoveList }
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-micro-move-seat]').forEach((btn) => {
    btn.onclick = async () => {
      if (!ui.emptyDeskMenu) return
      const { departmentId, slotIndex } = ui.emptyDeskMenu
      ui.emptyDeskMenu = null
      snapshot = await req('studio.moveSeat', {
        seatId: btn.dataset.microMoveSeat,
        targetDepartmentId: departmentId,
        targetSlotIndex: slotIndex
      })
      renderDynamic()
    }
  })
  const microDel = document.getElementById('micro-delete-slot')
  if (microDel && ui.emptyDeskMenu) {
    microDel.onclick = async () => {
      const { departmentId, slotIndex } = ui.emptyDeskMenu
      ui.emptyDeskMenu = null
      snapshot = await req('studio.removeDeskSlot', {
        departmentId,
        slotIndex,
        deleteIfLast: true
      })
      syncDefaults(snapshot)
      renderDynamic()
    }
  }

  bindLiveStripActions(selected)

  // Command Dock
  rootEl.querySelectorAll('[data-select-seat]').forEach((btn) => {
    btn.onclick = () => {
      const sid = btn.dataset.selectSeat
      selectSeat(sid)
      ui.editingPurpose = false
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  })

  const dockInput = document.getElementById('dock-task-input')
  if (dockInput) {
    bindRichComposer('dock', dockInput, selected?.seat.id, () => void dispatchFromDock(selected))
  }
  const sendBtn = document.getElementById('btn-send-task')
  if (sendBtn) sendBtn.onclick = () => void dispatchFromDock(selected)

  const openMemoryBtn = document.getElementById('btn-open-memory')
  if (openMemoryBtn && selected) {
    openMemoryBtn.onclick = () => void openMemoryModalFor(selected.seat.id)
  }

  const proposeAllBtn = document.getElementById('btn-propose-all-bots')
  if (proposeAllBtn) {
    proposeAllBtn.onclick = async () => {
      ui.proposingBots = true
      renderDynamic()
      try {
        const res = await req('studio.proposeOfficialBots', { openProposerChat: true })
        snapshot = res.snapshot
        setBanner(res.message, !res.delivered)
      } catch (err) {
        setBanner(`提议转为官方 Bot 失败：${err instanceof Error ? err.message : String(err)}`, true)
      } finally {
        ui.proposingBots = false
        renderDynamic()
      }
    }
  }

  const syncBotsBtn = document.getElementById('btn-sync-official-bots')
  if (syncBotsBtn) {
    syncBotsBtn.onclick = async () => {
      syncBotsBtn.disabled = true
      try {
        const res = await req('studio.syncOfficialBots')
        snapshot = res.snapshot
        syncDefaults(snapshot)
        setBanner(res.message)
      } finally {
        renderDynamic()
      }
    }
  }

  const openRulesBtn = document.getElementById('btn-open-rules')
  if (openRulesBtn && selected) {
    openRulesBtn.onclick = () => {
      ui.stewardTargetId = selected.seat.id
      ui.activeModal = 'rules'
      ui.activeDrawer = null
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  }

  const dockGoto = document.getElementById('btn-dock-goto')
  if (dockGoto && selected) {
    dockGoto.onclick = async () => {
      const res = await req('studio.openEmployeeChat', { seatId: selected.seat.id })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  }

  const openSettingsBtn = document.getElementById('btn-open-settings')
  if (openSettingsBtn && selected) {
    openSettingsBtn.onclick = () => {
      ui.activeDrawer = 'settings'
      ui.activeModal = null
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  }

  // Modal & Drawer close
  const modalBg = document.getElementById('modal-backdrop')
  if (modalBg) {
    modalBg.onclick = (e) => {
      if (e.target === modalBg) {
        ui.activeModal = null
        renderDynamic()
      }
    }
  }
  const closeModalBtn = document.getElementById('btn-close-modal')
  if (closeModalBtn) {
    closeModalBtn.onclick = () => {
      ui.activeModal = null
      renderDynamic()
    }
  }
  const drawerBg = document.getElementById('drawer-backdrop')
  if (drawerBg) {
    drawerBg.onclick = (e) => {
      if (e.target === drawerBg) {
        ui.activeDrawer = null
        renderDynamic()
      }
    }
  }
  const closeDrawerBtn = document.getElementById('btn-close-drawer')
  if (closeDrawerBtn) {
    closeDrawerBtn.onclick = () => {
      ui.activeDrawer = null
      renderDynamic()
    }
  }

  bindCubicleInteractiveControls()
  bindBottomEmployeeConsoleEvents(selected)
  bindAnswerModalEvents()
  bindMemoryModalEvents(selected)
  bindRulesModalEvents(selected)
  bindSettingsDrawerEvents(selected)
  bindWorkflowEvents()
  bindHrPageEvents()
}

async function dispatchFromDock(selected) {
  if (!selected) return
  const readyAtts = ui.dockAttachments.filter((a) => !a.uploading && a.absPath)
  if (ui.dockAttachments.some((a) => a.uploading)) {
    setBanner('图片正在保存中，请稍候一秒再发送')
    renderDynamic()
    return
  }
  const text = ui.taskDraft.trim() || (readyAtts.length > 0 ? '请查看我附带的图片并按岗位职责分析处理' : '')
  if (!text) return
  closeSuggestMenu()
  const useNewSession = ui.newSessionMode
  const payloadAtts = stripAttachmentPreviews(readyAtts)
  const handoff = computeHandoffToggleState([selected], snapshot.liveSeats, ui.dockHandoffOverride)
  ui.dockHandoffOverride = null
  ui.taskDraft = ''
  ui.dockAttachments = []
  ui.newSessionMode = false
  setBanner(`已派给 ${selected.seat.name}，留在房间内等待回复…`)
  renderDynamic()
  const res = await req('studio.dispatchTask', {
    seatId: selected.seat.id,
    prompt: text,
    ...(handoff.hasWorkflowLink ? { autoHandoff: handoff.enabled } : {}),
    newSession: useNewSession,
    focusWindow: false,
    ...(payloadAtts.length > 0 ? { attachments: payloadAtts } : {})
  })
  snapshot = res.snapshot
  setBanner(res.outcome.detail, !res.outcome.delivered)
  renderDynamic()
}

function bindMemoryModalEvents(selected) {
  if (ui.activeModal !== 'memory' || !selected) return
  const seatId = ui.memoryData?.seatId || selected.seat.id
  const ta = document.getElementById('memory-editor-ta')
  const field = ui.memoryTab === 'project' ? 'memoryProjectDraft' : 'memoryDraft'
  if (ta) ta.oninput = () => (ui[field] = ta.value)
  rootEl.querySelectorAll('[data-memory-tab]').forEach((btn) => {
    btn.onclick = () => {
      ui.memoryTab = btn.dataset.memoryTab
      renderDynamic()
    }
  })
  const cancelFoot = document.getElementById('btn-close-modal-foot')
  if (cancelFoot) {
    cancelFoot.onclick = () => {
      ui.activeModal = null
      renderDynamic()
    }
  }
  const saveBtn = document.getElementById('btn-save-memory')
  if (saveBtn) {
    saveBtn.onclick = async () => {
      saveBtn.disabled = true
      const res = await req('studio.saveEmployeeMemory', { seatId, target: ui.memoryTab, memoryMd: ui[field] })
      snapshot = res.snapshot
      ui.activeModal = null
      setBanner(res.message)
      renderDynamic()
    }
  }
  const moveLeaksBtn = document.getElementById('btn-move-memory-leaks')
  if (moveLeaksBtn) {
    moveLeaksBtn.onclick = async () => {
      moveLeaksBtn.disabled = true
      const res = await req('studio.moveMemoryLeaksToProject', { seatId })
      snapshot = res.snapshot
      ui.memoryData = res.memory
      ui.memoryProjectDraft = res.memory?.projectMemoryMd || ''
      ui.memoryDraft = res.memory?.memoryMd || ''
      setBanner(res.message)
      renderDynamic()
    }
  }
  const upBtn = document.getElementById('btn-memory-upgrade-bot')
  if (upBtn) {
    upBtn.onclick = async () => {
      upBtn.disabled = true
      const res = await req('studio.proposeOfficialBots', { seatIds: [seatId], openProposerChat: true })
      snapshot = res.snapshot
      ui.activeModal = null
      setBanner(res.message, !res.delivered)
      renderDynamic()
    }
  }
}

function bindAnswerModalEvents() {
  if (ui.activeModal !== 'answer' || !ui.answerSeatId) return
  const seatId = ui.answerSeatId
  const refBtn = document.getElementById('btn-answer-refresh')
  if (refBtn) refBtn.onclick = () => void openAnswerModalFor(seatId, ui.answerSubtaskId)
  const tabs = document.getElementById('answer-tabs-slot')
  if (tabs) {
    tabs.onclick = (e) => {
      const btn = e.target.closest('[data-answer-tab]')
      if (btn) void openAnswerModalFor(seatId, btn.dataset.answerTab || null)
    }
    tabs.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  const gotoBtn = document.getElementById('btn-answer-goto')
  if (gotoBtn) {
    gotoBtn.onclick = async () => {
      const res = await req('studio.openEmployeeChat', { seatId })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  }

  const fInput = document.getElementById('answer-followup-input')
  if (fInput) {
    bindRichComposer('followup', fInput, seatId, () => void sendFollowup(seatId))
  }
  const fBtn = document.getElementById('btn-answer-followup')
  if (fBtn) fBtn.onclick = () => void sendFollowup(seatId)

  const hoBtn = document.getElementById('btn-answer-handoff')
  if (hoBtn) {
    hoBtn.onclick = async () => {
      const res = await req('studio.handoffOutput', {
        fromSeatId: seatId,
        summary: ui.answerText || '请接手继续推进'
      })
      snapshot = res.snapshot
      ui.activeModal = null
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  }
}

async function sendFollowup(seatId) {
  const readyAtts = ui.followupAttachments.filter((a) => !a.uploading && a.absPath)
  if (ui.followupAttachments.some((a) => a.uploading)) {
    setBanner('图片正在保存中，请稍候一秒再发送')
    renderDynamic()
    return
  }
  const prompt =
    ui.followupDraft.trim() || (readyAtts.length > 0 ? '请查看我附带的图片并继续分析处理' : '')
  if (!prompt) return
  closeSuggestMenu()
  const payloadAtts = stripAttachmentPreviews(readyAtts)
  ui.followupDraft = ''
  ui.followupAttachments = []
  ui.activeModal = null
  setBanner('已发送局内追问…')
  renderDynamic()
  const res = await req('studio.dispatchTask', {
    seatId,
    prompt,
    focusWindow: false,
    ...(payloadAtts.length > 0 ? { attachments: payloadAtts } : {})
  })
  snapshot = res.snapshot
  setBanner(res.outcome.detail, !res.outcome.delivered)
  renderDynamic()
}

// ---------------------------------------------------------------------------
// Orca-Native Composer Features: @ Mentions, / Slash Skills, Image Paste & Voice
// ---------------------------------------------------------------------------

function getComposerTextarea(targetKey) {
  if (targetKey === 'dock') return document.getElementById('dock-task-input')
  if (targetKey === 'hr') return document.getElementById('dock-hr-input')
  if (targetKey === 'followup') return document.getElementById('answer-followup-input')
  if (targetKey === 'meeting') return document.getElementById('meeting-input')
  return null
}

function getComposerDraft(targetKey) {
  if (targetKey === 'dock') return ui.taskDraft
  if (targetKey === 'hr') return ui.ruleDraft
  if (targetKey === 'meeting') return ui.meetingDraft
  return ui.followupDraft
}

function setComposerDraft(targetKey, value) {
  if (targetKey === 'dock') ui.taskDraft = value
  else if (targetKey === 'hr') ui.ruleDraft = value
  else if (targetKey === 'meeting') {
    ui.meetingDraft = value
    syncMeetingMentionUiInPlace()
  } else ui.followupDraft = value
}

function getComposerAttachments(targetKey) {
  if (targetKey === 'dock') return ui.dockAttachments
  if (targetKey === 'hr') return ui.hrAttachments
  if (targetKey === 'meeting') return ui.meetingAttachments
  return ui.followupAttachments
}

function setComposerAttachments(targetKey, nextList) {
  if (targetKey === 'dock') ui.dockAttachments = nextList
  else if (targetKey === 'hr') ui.hrAttachments = nextList
  else if (targetKey === 'meeting') ui.meetingAttachments = nextList
  else ui.followupAttachments = nextList
}

function stripAttachmentPreviews(list) {
  return list.map(({ id, absPath, relPath, name, mimeType, size }) => ({
    id,
    absPath,
    relPath: relPath ?? null,
    name,
    mimeType,
    size
  }))
}

function autoResizeTextarea(ta, minH = 44) {
  if (!ta) return
  ta.style.height = 'auto'
  ta.style.height = Math.min(150, Math.max(minH, ta.scrollHeight)) + 'px'
}

function renderAttachmentTrayInPlace(targetKey) {
  const tray = document.getElementById(`att-tray-${targetKey}`)
  if (!tray) return
  tray.innerHTML = renderComposerAttachmentsMarkup(getComposerAttachments(targetKey))
  tray.querySelectorAll('[data-rm-att-idx]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation()
      const idx = Number(btn.dataset.rmAttIdx)
      const list = getComposerAttachments(targetKey).filter((_, i) => i !== idx)
      setComposerAttachments(targetKey, list)
      renderAttachmentTrayInPlace(targetKey)
    }
  })
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

async function ingestImageFiles(targetKey, files, seatId) {
  const epoch = scopeEpoch
  const imageFiles = Array.from(files || []).filter(
    (f) => f && (String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''))
  )
  if (imageFiles.length === 0) return

  for (const file of imageFiles) {
    const tempId = `tmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    let previewUrl = ''
    try {
      previewUrl = await readFileAsDataUrl(file)
      if (epoch !== scopeEpoch) return
    } catch {
      continue
    }
    const name = file.name || `粘贴截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`
    const mimeType = file.type || 'image/png'
    setComposerAttachments(targetKey, [
      ...getComposerAttachments(targetKey),
      { id: tempId, name, mimeType, size: file.size || 0, previewUrl, uploading: true, absPath: '' }
    ])
    renderAttachmentTrayInPlace(targetKey)

    try {
      const saved = await req('studio.saveAttachment', {
        seatId,
        dataBase64: previewUrl,
        mimeType,
        fileName: name
      })
      setComposerAttachments(
        targetKey,
        getComposerAttachments(targetKey).map((item) =>
          item.id === tempId ? { ...saved, previewUrl, uploading: false } : item
        )
      )
      renderAttachmentTrayInPlace(targetKey)
    } catch (err) {
      if (epoch !== scopeEpoch) return
      setComposerAttachments(
        targetKey,
        getComposerAttachments(targetKey).filter((item) => item.id !== tempId)
      )
      renderAttachmentTrayInPlace(targetKey)
      setBanner(`图片保存失败：${err instanceof Error ? err.message : String(err)}`, true)
      renderDynamic()
    }
  }
}

function formatMentionToken(filePath) {
  if (!/[\s@"']/.test(filePath)) return `@${filePath}`
  return `@"${filePath.replace(/"/g, '\\"')}"`
}

function closeSuggestMenu() {
  if (ui.suggest.debounceId) {
    clearTimeout(ui.suggest.debounceId)
    ui.suggest.debounceId = null
  }
  const prevTarget = ui.suggest.targetKey
  ui.suggest.open = false
  ui.suggest.items = []
  ui.suggest.loading = false
  if (prevTarget) {
    const anchor = document.getElementById(`suggest-anchor-${prevTarget}`)
    if (anchor) anchor.innerHTML = ''
  }
}

function detectSuggestTrigger(ta) {
  const pos = ta.selectionStart ?? ta.value.length
  const before = ta.value.slice(0, pos)
  const match = before.match(/(?:^|[\s([{"'，。、；：！？])([@/])([^\s@/"']*)$/)
  if (!match) return null
  const trigger = match[1]
  const query = match[2] || ''
  const startIdx = pos - query.length - 1
  return { trigger, query, startIdx, endIdx: pos }
}

function buildSlashItems(seatId, query, targetKey = 'dock') {
  const q = query.trim().toLowerCase()
  const items = []
  const seen = new Set()

  // 0. Meeting-specific quick commands first in Meeting Hall
  if (targetKey === 'meeting') {
    const meetingCmds = [
      { slug: 'standup', meta: '一键填入全员站会同步模板 (@全员)', action: 'meeting_standup' },
      { slug: 'readall', meta: '将会议室全部汇报标记为已读', action: 'meeting_readall' },
      { slug: 'new', meta: '切换本次会议指令为新开干净会话', action: 'meeting_new_session' }
    ]
    for (const cmd of meetingCmds) {
      if (!q || cmd.slug.includes(q) || cmd.meta.toLowerCase().includes(q)) {
        items.push({
          group: '会议室快捷指令',
          kind: 'command',
          icon: '🏛',
          label: `/${cmd.slug}`,
          meta: cmd.meta,
          action: cmd.action
        })
      }
    }
    // Skills of currently @-mentioned employees in the meeting input
    const { seatIds } = extractMentionedSeatIds(ui.meetingDraft, snapshot?.liveSeats ?? [])
    for (const sid of seatIds) {
      const mSeat = snapshot?.liveSeats.find((s) => s.seat.id === sid)
      for (const slug of mSeat?.installedSkills ?? []) {
        if (seen.has(slug.toLowerCase())) continue
        seen.add(slug.toLowerCase())
        const cat = (ui.skillCatalog ?? []).find((c) => c.slug.toLowerCase() === slug.toLowerCase())
        if (!q || slug.toLowerCase().includes(q) || (cat?.name || '').toLowerCase().includes(q)) {
          items.push({
            group: `${mSeat.seat.name} 已装技能`,
            kind: 'skill',
            icon: '✦',
            label: `/${slug}`,
            meta: cat?.name && cat.name !== slug ? cat.name : '读取 SKILL.md 执行',
            insertText: `/${slug} `
          })
        }
      }
    }
  }

  const ls = snapshot?.liveSeats.find((s) => s.seat.id === seatId) ?? null
  // 1. Employee's installed skills
  for (const slug of ls?.installedSkills ?? []) {
    if (seen.has(slug.toLowerCase())) continue
    seen.add(slug.toLowerCase())
    const cat = (ui.skillCatalog ?? []).find((c) => c.slug.toLowerCase() === slug.toLowerCase())
    if (!q || slug.toLowerCase().includes(q) || (cat?.name || '').toLowerCase().includes(q)) {
      items.push({
        group: `${ls?.seat.name || '员工'} 已装技能`,
        kind: 'skill',
        icon: '✦',
        label: `/${slug}`,
        meta: cat?.name && cat.name !== slug ? cat.name : '读取 SKILL.md 执行',
        insertText: `/${slug} `
      })
    }
  }

  // 2. Host local skills (optional reference)
  for (const sk of ui.skillCatalog ?? []) {
    if (seen.has(sk.slug.toLowerCase())) continue
    seen.add(sk.slug.toLowerCase())
    if (
      !q ||
      sk.slug.toLowerCase().includes(q) ||
      sk.name.toLowerCase().includes(q) ||
      (sk.description || '').toLowerCase().includes(q)
    ) {
      items.push({
        group: '本机可用技能',
        kind: 'skill',
        icon: '◈',
        label: `/${sk.slug}`,
        meta: sk.name,
        insertText: `/${sk.slug} `
      })
    }
  }

  // 3. Studio quick slash commands (single-seat mode)
  if (targetKey !== 'meeting') {
    const cmds = [
      { slug: 'new', meta: '切换新开干净会话（不续接旧上下文）', action: 'new_session' },
      { slug: 'handoff', meta: '立刻将当前产出交接给下一棒同事', action: 'handoff' },
      { slug: 'skills', meta: '打开安人事 · 技能与岗位规则弹窗', action: 'open_rules' },
      { slug: 'github', meta: '前往制度官去 GitHub 淘专业 Skills', action: 'open_hr' }
    ]
    for (const cmd of cmds) {
      if (!q || cmd.slug.includes(q) || cmd.meta.toLowerCase().includes(q)) {
        items.push({
          group: '工作室快捷指令',
          kind: 'command',
          icon: '⚡',
          label: `/${cmd.slug}`,
          meta: cmd.meta,
          action: cmd.action
        })
      }
    }
  }
  return items.slice(0, 18)
}

function buildColleagueMentionItems(query, includeBroadcastAll = false) {
  const q = query.trim().toLowerCase()
  const list = []
  if (
    includeBroadcastAll &&
    (!q || '全员'.includes(q) || 'all'.includes(q))
  ) {
    list.push({
      group: '点名员工',
      kind: 'seat',
      icon: '全',
      iconColor: '#b9822c',
      label: '@全员',
      meta: '同步发给全部业务员工（不含人事官）',
      insertText: '@全员 '
    })
  }
  for (const ls of snapshot?.liveSeats ?? []) {
    if (
      q &&
      !ls.seat.name.toLowerCase().includes(q) &&
      !ls.seat.title.toLowerCase().includes(q) &&
      !ls.department.name.toLowerCase().includes(q)
    ) {
      continue
    }
    list.push({
      group: includeBroadcastAll ? '点名员工' : '公司同事',
      kind: 'seat',
      icon: ls.seat.name.slice(0, 1),
      iconColor: ls.seat.look.outfitColor || '#7cb5ec',
      label: `@${ls.seat.name}`,
      meta: `${ls.isOfficialBot ? 'BOT · ' : ''}${ls.department.name} · ${ls.seat.title}`,
      insertText: `@${ls.seat.name} `
    })
  }
  return list.slice(0, 10)
}

function renderSuggestPopover() {
  const targetKey = ui.suggest.targetKey
  if (!targetKey) return
  const anchor = document.getElementById(`suggest-anchor-${targetKey}`)
  if (!anchor) return
  if (!ui.suggest.open) {
    anchor.innerHTML = ''
    return
  }

  const items = ui.suggest.items
  if (ui.suggest.activeIdx >= items.length) ui.suggest.activeIdx = 0

  let html = '<div class="composer-suggest-popover">'
  html += '<div class="suggest-list">'
  if (items.length === 0) {
    html += `<div class="suggest-empty">${ui.suggest.loading ? '正在检索项目文件…' : ui.suggest.trigger === '@' ? '未匹配到文件或同事' : '未匹配到技能或指令'}</div>`
  } else {
    let lastGroup = ''
    items.forEach((it, idx) => {
      if (it.group !== lastGroup) {
        lastGroup = it.group
        html += `<div class="suggest-heading">${esc(it.group)}</div>`
      }
      const isAct = idx === ui.suggest.activeIdx
      const iconStyle = it.iconColor
        ? `background:${esc(it.iconColor)};color:#fff;border-color:transparent;font-weight:700;`
        : ''
      html += `
        <button type="button" class="suggest-item${isAct ? ' active' : ''}" data-suggest-idx="${idx}">
          <span class="suggest-item-left">
            <span class="suggest-icon" style="${iconStyle}">${esc(it.icon)}</span>
            <span class="suggest-label">${esc(it.label)}</span>
          </span>
          <span class="suggest-meta">${esc(it.meta || '')}</span>
        </button>
      `
    })
  }
  html += '</div>'
  html += `<div class="suggest-foot"><span>${ui.suggest.trigger === '@' ? '@ 引用文件与同事' : '/ 技能与快捷指令'}</span><span>↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span></div>`
  html += '</div>'

  anchor.innerHTML = html
  anchor.querySelectorAll('[data-suggest-idx]').forEach((btn) => {
    btn.onmousedown = (e) => {
      e.preventDefault()
      const idx = Number(btn.dataset.suggestIdx)
      const picked = ui.suggest.items[idx]
      if (picked) void acceptSuggestItem(picked)
    }
  })
  const activeEl = anchor.querySelector('.suggest-item.active')
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' })
}

async function acceptSuggestItem(item) {
  const targetKey = ui.suggest.targetKey
  const ta = getComposerTextarea(targetKey)
  const { startIdx, endIdx } = ui.suggest
  closeSuggestMenu()
  if (!ta) return

  const before = ta.value.slice(0, startIdx)
  const after = ta.value.slice(endIdx)

  if (item.kind === 'command') {
    const nextVal = (before + after).replace(/\s{2,}/g, ' ')
    ta.value = nextVal
    setComposerDraft(targetKey, nextVal)
    autoResizeTextarea(ta)
    const selected = snapshot?.liveSeats.find((s) => s.seat.id === ui.selectedSeatId) ?? null
    if (item.action === 'new_session') {
      ui.newSessionMode = !ui.newSessionMode
      renderDynamic()
    } else if (item.action === 'meeting_new_session') {
      ui.meetingNewSession = !ui.meetingNewSession
      renderDynamic()
    } else if (item.action === 'meeting_standup') {
      ui.meetingDraft = '@全员 请用三句话同步当前工作进度、产出文件路径与卡点。'
      renderDynamic()
      const inp = document.getElementById('meeting-input')
      if (inp) {
        inp.focus()
        inp.setSelectionRange(inp.value.length, inp.value.length)
      }
    } else if (item.action === 'meeting_readall') {
      snapshot = await req('studio.meetingMarkRead', { all: true })
      setBanner('已将会议室全部汇报标为已读')
      renderDynamic()
    } else if (item.action === 'open_rules' && selected) {
      ui.stewardTargetId = selected.seat.id
      ui.activeModal = 'rules'
      renderDynamic()
    } else if (item.action === 'open_hr') {
      ui.tab = 'hr'
      renderDynamic()
    } else if (item.action === 'handoff' && selected) {
      const res = await req('studio.handoffOutput', {
        fromSeatId: selected.seat.id,
        summary: selected.lastOutputFull || selected.lastOutputPreview || '请接手继续推进'
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
    return
  }

  const inserted = item.insertText || ''
  const nextVal = before + inserted + after
  ta.value = nextVal
  setComposerDraft(targetKey, nextVal)
  const nextCaret = before.length + inserted.length
  ta.focus()
  ta.setSelectionRange(nextCaret, nextCaret)
  autoResizeTextarea(ta)
}

function updateSuggestFromTextarea(targetKey, ta, seatId) {
  const hit = detectSuggestTrigger(ta)
  if (!hit) {
    if (ui.suggest.open && ui.suggest.targetKey === targetKey) closeSuggestMenu()
    return
  }
  ui.suggest.open = true
  ui.suggest.targetKey = targetKey
  ui.suggest.trigger = hit.trigger
  ui.suggest.startIdx = hit.startIdx
  ui.suggest.endIdx = hit.endIdx
  ui.suggest.activeIdx = 0

  if (hit.trigger === '/') {
    ui.suggest.loading = false
    ui.suggest.items = buildSlashItems(seatId, hit.query, targetKey)
    renderSuggestPopover()
    return
  }

  // '@' trigger: in Meeting Hall put @全员 + employees FIRST, then workspace files!
  const isMeeting = targetKey === 'meeting'
  const colleagues = buildColleagueMentionItems(hit.query, isMeeting)
  ui.suggest.loading = true
  ui.suggest.items = colleagues
  renderSuggestPopover()

  if (ui.suggest.debounceId) clearTimeout(ui.suggest.debounceId)
  const reqSeq = ++ui.suggest.reqSeq
  ui.suggest.debounceId = setTimeout(async () => {
    try {
      const res = await req('studio.searchWorkspaceFiles', { seatId, query: hit.query })
      if (!ui.suggest.open || ui.suggest.reqSeq !== reqSeq || ui.suggest.targetKey !== targetKey) return
      const fileItems = (res.files ?? []).map((f) => ({
        group: '项目文件',
        kind: 'file',
        icon: f.isDir ? '📁' : '📄',
        label: f.name,
        meta: f.path !== f.name ? f.path : '',
        insertText: `${formatMentionToken(f.path)} `
      }))
      ui.suggest.loading = false
      ui.suggest.items = isMeeting ? [...colleagues, ...fileItems] : [...fileItems, ...colleagues]
      ui.suggest.activeIdx = 0
      renderSuggestPopover()
    } catch {
      if (ui.suggest.reqSeq === reqSeq) {
        ui.suggest.loading = false
        renderSuggestPopover()
      }
    }
  }, 70)
}

function insertTriggerChar(targetKey, ch, seatId) {
  const ta = getComposerTextarea(targetKey)
  if (!ta) return
  ta.focus()
  const start = ta.selectionStart ?? ta.value.length
  const end = ta.selectionEnd ?? ta.value.length
  const prevChar = start > 0 ? ta.value[start - 1] : ''
  const prefix = prevChar && !/\s/.test(prevChar) ? ' ' : ''
  const nextVal = ta.value.slice(0, start) + prefix + ch + ta.value.slice(end)
  ta.value = nextVal
  setComposerDraft(targetKey, nextVal)
  const caret = start + prefix.length + ch.length
  ta.setSelectionRange(caret, caret)
  autoResizeTextarea(ta)
  updateSuggestFromTextarea(targetKey, ta, seatId)
}

function renderVoiceSlotInPlace(targetKey) {
  const wrap = document.getElementById(`voice-wrap-${targetKey}`)
  if (!wrap) return
  wrap.innerHTML = renderVoiceControlMarkup(ui.voice, targetKey)
  const tog = wrap.querySelector('[data-voice-toggle]')
  if (tog) tog.onclick = () => void toggleVoiceFor(targetKey)
  const can = wrap.querySelector('[data-voice-cancel]')
  if (can) can.onclick = (e) => {
    e.stopPropagation()
    void cancelVoiceRecording()
  }
}

function stopVoiceTimer() {
  if (ui.voice.timerId) {
    clearInterval(ui.voice.timerId)
    ui.voice.timerId = null
  }
}

async function cancelVoiceRecording() {
  if (ui.voice.status !== 'recording') return
  const targetKey = ui.voice.targetKey
  stopVoiceTimer()
  ui.voice.status = 'idle'
  ui.voice.targetKey = null
  ui.voice.recordingId = null
  ui.voice.elapsedSec = 0
  if (targetKey) renderVoiceSlotInPlace(targetKey)
  await req('studio.voiceStop', { cancel: true }).catch(() => {})
}

async function toggleVoiceFor(targetKey) {
  if (ui.voice.status === 'transcribing') return

  if (ui.voice.status === 'recording') {
    const activeTarget = ui.voice.targetKey || targetKey
    stopVoiceTimer()
    ui.voice.status = 'transcribing'
    renderVoiceSlotInPlace(activeTarget)
    try {
      const res = await req('studio.voiceStop', { recordingId: ui.voice.recordingId, cancel: false })
      ui.voice.status = 'idle'
      ui.voice.targetKey = null
      ui.voice.recordingId = null
      ui.voice.elapsedSec = 0
      renderVoiceSlotInPlace(activeTarget)

      if (res?.text && res.text.trim()) {
        const ta = getComposerTextarea(activeTarget)
        const spoken = res.text.trim()
        if (ta) {
          const start = ta.selectionStart ?? ta.value.length
          const end = ta.selectionEnd ?? ta.value.length
          const prev = ta.value.slice(0, start)
          const next = ta.value.slice(end)
          const sep = prev && !/[\s\n]$/.test(prev) && /^[a-zA-Z0-9]/.test(spoken) ? ' ' : ''
          const merged = prev + sep + spoken + next
          ta.value = merged
          setComposerDraft(activeTarget, merged)
          const caret = prev.length + sep.length + spoken.length
          ta.focus()
          ta.setSelectionRange(caret, caret)
          autoResizeTextarea(ta)
        } else {
          const cur = getComposerDraft(activeTarget)
          setComposerDraft(activeTarget, cur ? `${cur} ${spoken}` : spoken)
        }
      } else if (res?.error) {
        setBanner(res.error, !res.ok)
        renderDynamic()
      }
    } catch (err) {
      ui.voice.status = 'idle'
      ui.voice.targetKey = null
      ui.voice.recordingId = null
      ui.voice.elapsedSec = 0
      renderVoiceSlotInPlace(activeTarget)
      setBanner(`语音转写出错：${err instanceof Error ? err.message : String(err)}`, true)
      renderDynamic()
    }
    return
  }

  // Start recording
  try {
    const res = await req('studio.voiceStart', {})
    if (!res?.ok) {
      setBanner(res?.error || '未能启动麦克风录音', true)
      renderDynamic()
      return
    }
    ui.voice.status = 'recording'
    ui.voice.targetKey = targetKey
    ui.voice.recordingId = res.recordingId || null
    ui.voice.startedAt = Date.now()
    ui.voice.elapsedSec = 0
    stopVoiceTimer()
    ui.voice.timerId = setInterval(() => {
      if (ui.voice.status !== 'recording') {
        stopVoiceTimer()
        return
      }
      ui.voice.elapsedSec = Math.floor((Date.now() - ui.voice.startedAt) / 1000)
      renderVoiceSlotInPlace(targetKey)
    }, 1000)
    renderVoiceSlotInPlace(targetKey)
  } catch (err) {
    setBanner(`启动语音输入失败：${err instanceof Error ? err.message : String(err)}`, true)
    renderDynamic()
  }
}

function bindRichComposer(targetKey, textarea, seatId, onSubmit) {
  autoResizeTextarea(textarea, targetKey === 'followup' ? 40 : 46)

  textarea.oninput = () => {
    setComposerDraft(targetKey, textarea.value)
    autoResizeTextarea(textarea, targetKey === 'followup' ? 40 : 46)
    updateSuggestFromTextarea(targetKey, textarea, seatId)
  }

  textarea.onkeydown = (e) => {
    if (ui.suggest.open && ui.suggest.targetKey === targetKey) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (ui.suggest.items.length > 0) {
          ui.suggest.activeIdx = (ui.suggest.activeIdx + 1) % ui.suggest.items.length
          renderSuggestPopover()
        }
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (ui.suggest.items.length > 0) {
          ui.suggest.activeIdx =
            (ui.suggest.activeIdx - 1 + ui.suggest.items.length) % ui.suggest.items.length
          renderSuggestPopover()
        }
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
        if (ui.suggest.items.length > 0) {
          e.preventDefault()
          void acceptSuggestItem(ui.suggest.items[ui.suggest.activeIdx] ?? ui.suggest.items[0])
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeSuggestMenu()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      onSubmit()
    }
  }

  // Clipboard image paste (Ctrl+V screenshot / copied image)
  textarea.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    const pastedImages = []
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) pastedImages.push(f)
      }
    }
    if (pastedImages.length > 0) {
      const hasPlainText = Boolean(e.clipboardData?.getData('text/plain'))
      if (!hasPlainText) e.preventDefault()
      void ingestImageFiles(targetKey, pastedImages, seatId)
    }
  })

  // Drag & Drop images onto composer box
  const box = rootEl.querySelector(`[data-composer-box="${targetKey}"]`)
  if (box) {
    box.ondragover = (e) => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
        box.classList.add('drag-active')
      }
    }
    box.ondragleave = (e) => {
      if (!box.contains(e.relatedTarget)) box.classList.remove('drag-active')
    }
    box.ondrop = (e) => {
      box.classList.remove('drag-active')
      if (e.dataTransfer?.files?.length) {
        const hasImages = Array.from(e.dataTransfer.files).some(
          (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || '')
        )
        if (hasImages) {
          e.preventDefault()
          void ingestImageFiles(targetKey, e.dataTransfer.files, seatId)
        }
      }
    }
  }

  // Toolbar '@' & '/' trigger buttons
  rootEl.querySelectorAll(`[data-trigger-target="${targetKey}"]`).forEach((btn) => {
    btn.onmousedown = (e) => e.preventDefault()
    btn.onclick = () => insertTriggerChar(targetKey, btn.dataset.triggerChar, seatId)
  })

  // Image attach button + hidden file picker
  const filePicker = document.getElementById(`file-picker-${targetKey}`)
  rootEl.querySelectorAll(`[data-attach-trigger="${targetKey}"]`).forEach((btn) => {
    btn.onclick = () => filePicker?.click()
  })
  if (filePicker) {
    filePicker.onchange = () => {
      if (filePicker.files?.length) {
        void ingestImageFiles(targetKey, filePicker.files, seatId)
        filePicker.value = ''
      }
    }
  }

  // Render initial tray remove handlers + voice button handlers
  renderAttachmentTrayInPlace(targetKey)
  renderVoiceSlotInPlace(targetKey)

  // Restore suggest popover if it was open for this target
  if (ui.suggest.open && ui.suggest.targetKey === targetKey) {
    renderSuggestPopover()
  }
}

async function runGithubSkillSearch(query) {
  const q = query.trim()
  if (!q) return
  ui.ghQuery = q
  ui.ghSearching = true
  ui.ghWarning = null
  renderDynamic()
  try {
    const res = await req('studio.searchGithubSkills', { query: q })
    ui.ghResults = res.skills ?? []
    ui.ghWarning = res.warning ?? null
  } catch (err) {
    ui.ghResults = []
    ui.ghWarning = err instanceof Error ? err.message : String(err)
  } finally {
    ui.ghSearching = false
    renderDynamic()
  }
}

function bindGithubSkillInstallButtons(targetSeatId) {
  rootEl.querySelectorAll('[data-install-gh-skill]').forEach((btn) => {
    btn.onclick = async () => {
      if (!targetSeatId) return
      const slug = btn.dataset.installGhSkill
      if (btn.dataset.ghInstalled === '1') {
        btn.disabled = true
        const res = await req('studio.removeSkill', { seatId: targetSeatId, slug })
        snapshot = res.snapshot
        setBanner(`已卸载技能「${slug}」`)
        renderDynamic()
        return
      }
      btn.disabled = true
      btn.textContent = '安装中…'
      const res = await req('studio.installSkills', {
        seatId: targetSeatId,
        skills: [
          {
            slug,
            source: 'github',
            rawUrl: btn.dataset.ghRaw,
            repo: btn.dataset.ghRepo,
            repoUrl: btn.dataset.ghUrl
          }
        ]
      })
      snapshot = res.snapshot
      setBanner(
        res.installed.length > 0
          ? `安人事已从 GitHub 安装技能「${res.installed[0]}」`
          : '下载安装该 GitHub 技能失败，请稍后重试',
        res.installed.length === 0
      )
      renderDynamic()
    }
  })
}

function bindRulesModalEvents(selected) {
  if (ui.activeModal !== 'rules' || !selected) return
  const seatId = ui.stewardTargetId || selected.seat.id

  const targetSel = document.getElementById('steward-modal-target')
  if (targetSel) {
    targetSel.onchange = () => {
      ui.stewardTargetId = targetSel.value
      renderDynamic()
    }
  }

  const ta = document.getElementById('rule-instruction-input')
  if (ta) ta.oninput = () => (ui.ruleDraft = ta.value)

  rootEl.querySelectorAll('[data-rule-scope]').forEach((btn) => {
    btn.onclick = () => {
      ui.ruleScopeDraft = btn.dataset.ruleScope === 'global' ? 'global' : 'project'
      renderDynamic()
    }
  })

  const addBtn = document.getElementById('btn-install-rule')
  if (addBtn) {
    addBtn.onclick = async () => {
      const instruction = ui.ruleDraft.trim()
      if (!instruction) return
      addBtn.disabled = true
      const res = await req('studio.delegateToSteward', {
        targetSeatId: seatId,
        instruction,
        mode: 'quick_rule',
        ruleScope: ui.ruleScopeDraft || 'project'
      })
      snapshot = res.snapshot
      ui.ruleDraft = ''
      setBanner(res.message)
      renderDynamic()
    }
  }

  const huntBtn = document.getElementById('btn-steward-hunt')
  if (huntBtn) {
    huntBtn.onclick = async () => {
      const instruction = ui.ruleDraft.trim()
      if (!instruction) return
      huntBtn.disabled = true
      huntBtn.textContent = '正在交给安人事…'
      const res = await req('studio.delegateToSteward', {
        targetSeatId: seatId || null,
        instruction,
        mode: 'general'
      })
      snapshot = res.snapshot
      ui.ruleDraft = ''
      setBanner(res.message, !res.outcome?.delivered)
      renderDynamic()
    }
  }

  const ghIn = document.getElementById('modal-gh-query')
  if (ghIn) {
    ghIn.oninput = () => (ui.ghQuery = ghIn.value)
    ghIn.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) void runGithubSkillSearch(ghIn.value)
    }
  }
  const ghBtn = document.getElementById('btn-modal-gh-search')
  if (ghBtn) ghBtn.onclick = () => void runGithubSkillSearch(ui.ghQuery)
  bindGithubSkillInstallButtons(seatId)

  rootEl.querySelectorAll('[data-modal-rm-skill]').forEach((btn) => {
    btn.onclick = async () => {
      const slug = btn.dataset.modalRmSkill
      const res = await req('studio.removeSkill', { seatId, slug })
      snapshot = res.snapshot
      setBanner(`已卸载技能「${slug}」`)
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-move-rule-scope]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.moveRuleScope', {
        seatId,
        ruleId: btn.dataset.moveRuleScope,
        targetScope: btn.dataset.targetScope === 'project' ? 'project' : 'global'
      })
      setBanner(btn.dataset.targetScope === 'project' ? '已转为仅本项目规则' : '已转为全公司通用规则')
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-toggle-rule]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.toggleRule', {
        seatId,
        ruleId: btn.dataset.toggleRule,
        enabled: btn.dataset.nextEnabled === '1'
      })
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-remove-rule]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.removeRule', { seatId, ruleId: btn.dataset.removeRule })
      renderDynamic()
    }
  })
}

function bindSettingsDrawerEvents(selected) {
  if (ui.activeDrawer !== 'settings' || !selected) return
  const seatId = selected.seat.id

  const nInp = document.getElementById('drw-name')
  if (nInp) {
    nInp.onblur = async () => {
      const name = nInp.value.trim()
      if (!name || name === selected.seat.name) return
      snapshot = await req('studio.updateSeat', { seatId, patch: { name } })
      renderDynamic()
    }
  }
  const tInp = document.getElementById('drw-title')
  if (tInp) {
    tInp.onblur = async () => {
      const title = tInp.value.trim()
      if (!title || title === selected.seat.title) return
      snapshot = await req('studio.updateSeat', { seatId, patch: { title } })
      renderDynamic()
    }
  }

  const agSel = document.getElementById('drw-agent')
  const modSel = document.getElementById('drw-model')
  const effSel = document.getElementById('drw-effort')
  const saveModel = async (agent, model, effort) => {
    const res = await req('studio.setEmployeeModel', {
      seatId,
      agent,
      model: model || null,
      effort: effort || null
    })
    snapshot = res.snapshot
    setBanner(res.message)
    renderDynamic()
  }
  if (agSel) {
    agSel.onchange = () => {
      const d = pickDefaultModelForAgent(snapshot.agentCatalog, agSel.value)
      void saveModel(agSel.value, d.model, d.effort)
    }
  }
  if (modSel) {
    modSel.onchange = () => {
      const ag = snapshot.agentCatalog.find((a) => a.id === (agSel?.value || selected.seat.agent))
      const mod = ag?.models.find((m) => m.id === modSel.value)
      const eff = mod?.defaultEffort || mod?.efforts?.[0]?.value || ''
      void saveModel(agSel?.value || selected.seat.agent, modSel.value, eff)
    }
  }
  if (effSel) {
    effSel.onchange = () =>
      void saveModel(
        agSel?.value || selected.seat.agent,
        modSel?.value || selected.seat.model,
        effSel.value
      )
  }

  const deptSel = document.getElementById('drw-dept')
  if (deptSel) {
    deptSel.onchange = async () => {
      const res = await req('studio.moveDepartment', { seatId, targetDepartmentId: deptSel.value })
      snapshot = res.snapshot
      if (!res.moved) setBanner(res.message, true)
      renderDynamic()
    }
  }


  rootEl.querySelectorAll('[data-drw-policy]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { handoffPolicy: btn.dataset.drwPolicy }
      })
      renderDynamic()
    }
  })

  const nextSel = document.getElementById('drw-next')
  if (nextSel) {
    nextSel.onchange = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { nextSeatId: nextSel.value || null }
      })
      renderDynamic()
    }
  }

  const hairSel = document.getElementById('drw-hair')
  const accSel = document.getElementById('drw-acc')
  if (hairSel) {
    hairSel.onchange = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { look: { ...selected.seat.look, hairStyle: hairSel.value } }
      })
      renderDynamic()
    }
  }
  if (accSel) {
    accSel.onchange = async () => {
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: { look: { ...selected.seat.look, accessory: accSel.value } }
      })
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-drw-color]').forEach((btn) => {
    btn.onclick = async () => {
      const sw = LOOK_SWATCHES[Number(btn.dataset.drwColor)]
      if (!sw) return
      snapshot = await req('studio.updateSeat', {
        seatId,
        patch: {
          look: {
            ...selected.seat.look,
            outfitColor: sw.outfitColor,
            chairColor: sw.chairColor
          }
        }
      })
      renderDynamic()
    }
  })

  const openChat = document.getElementById('drw-open-chat')
  if (openChat) {
    openChat.onclick = async () => {
      const res = await req('studio.openEmployeeChat', { seatId })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  }

  const rmSeat = document.getElementById('drw-remove-seat')
  if (rmSeat) {
    rmSeat.onclick = async () => {
      snapshot = await req('studio.removeSeat', { seatId })
      ui.activeDrawer = null
      syncDefaults(snapshot)
      renderDynamic()
    }
  }
}

function bindWorkflowEvents() {
  if (MODE === 'sidebar' || ui.tab !== 'workflow') return
  const tIn = document.getElementById('wf-title')
  const oIn = document.getElementById('wf-obj')
  const pSel = document.getElementById('wf-pick-seat')
  if (tIn) tIn.oninput = () => (ui.wfTitle = tIn.value)
  if (oIn) oIn.oninput = () => (ui.wfObjective = oIn.value)
  if (pSel) pSel.onchange = () => (ui.wfPickId = pSel.value)

  const addNodeBtn = document.getElementById('btn-wf-add-node')
  if (addNodeBtn) {
    addNodeBtn.onclick = () => {
      const sid = pSel?.value || ui.wfPickId || snapshot.liveSeats[0]?.seat.id
      if (!sid) return
      ui.wfChainIds = [...(ui.wfChainIds ?? []), sid]
      renderDynamic()
    }
  }

  const fillRoutesBtn = document.getElementById('btn-wf-fill-routes')
  if (fillRoutesBtn) {
    fillRoutesBtn.onclick = () => {
      const seats = snapshot.liveSeats
      const incoming = new Set(seats.map((s) => s.seat.nextSeatId).filter(Boolean))
      const start =
        seats.find((s) => s.seat.nextSeatId && !incoming.has(s.seat.id)) ??
        seats.find((s) => s.seat.nextSeatId) ??
        seats[0]
      const chain = []
      const seen = new Set()
      let cur = start?.seat.id || null
      while (cur && !seen.has(cur) && chain.length < 12) {
        seen.add(cur)
        chain.push(cur)
        cur = seats.find((s) => s.seat.id === cur)?.seat.nextSeatId || null
      }
      ui.wfChainIds = chain
      renderDynamic()
    }
  }

  rootEl.querySelectorAll('[data-wf-rm-idx]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.wfRmIdx)
      ui.wfChainIds = (ui.wfChainIds ?? []).filter((_, i) => i !== idx)
      renderDynamic()
    }
  })

  const launch = document.getElementById('btn-wf-launch')
  if (launch) {
    launch.onclick = async () => {
      const title = ui.wfTitle.trim()
      const objective = ui.wfObjective.trim()
      const seatIds = (ui.wfChainIds ?? []).filter((id) =>
        snapshot.liveSeats.some((s) => s.seat.id === id)
      )
      if (!title || !objective || seatIds.length === 0) {
        setBanner('请填写主题、目标并至少加入一位流水线员工', true)
        renderDynamic()
        return
      }
      launch.disabled = true
      const res = await req('studio.createRun', { title, objective, seatIds })
      snapshot = res.snapshot
      ui.wfTitle = ''
      ui.wfObjective = ''
      ui.wfChainIds = []
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  }
  rootEl.querySelectorAll('[data-wf-open-seat]').forEach((btn) => {
    btn.onclick = () => void openAnswerModalFor(btn.dataset.wfOpenSeat)
  })
  rootEl.querySelectorAll('[data-wf-act]').forEach((btn) => {
    btn.onclick = async () => {
      const res = await req('studio.advanceStep', {
        runId: btn.dataset.runId,
        stepId: btn.dataset.stepId,
        action: btn.dataset.wfAct
      })
      snapshot = res.snapshot
      setBanner(res.message)
      renderDynamic()
    }
  })
}

function bindHrPageEvents() {
  if (MODE === 'sidebar' || ui.tab !== 'hr') return
  const targetSel = document.getElementById('hr-target-seat')
  if (targetSel) {
    targetSel.onchange = () => {
      ui.equipSeatId = targetSel.value
      renderDynamic()
    }
  }
  const ruleTa = document.getElementById('hr-rule-input')
  if (ruleTa) ruleTa.oninput = () => (ui.ruleDraft = ruleTa.value)
  const getHrTargetId = () => {
    const selVal = document.getElementById('hr-target-seat')?.value
    if (selVal) return selVal
    const biz = snapshot.liveSeats.filter((s) => !s.seat.locked && s.seat.roleId !== 'hr')
    if (ui.equipSeatId && biz.some((s) => s.seat.id === ui.equipSeatId)) return ui.equipSeatId
    return biz[0]?.seat.id || ''
  }

  rootEl.querySelectorAll('[data-rule-scope]').forEach((btn) => {
    btn.onclick = () => {
      ui.ruleScopeDraft = btn.dataset.ruleScope === 'global' ? 'global' : 'project'
      renderDynamic()
    }
  })

  const ruleBtn = document.getElementById('btn-hr-install-rule')
  if (ruleBtn) {
    ruleBtn.onclick = async () => {
      const targetSeatId = getHrTargetId()
      const instruction = ui.ruleDraft.trim()
      if (!targetSeatId || !instruction) return
      ruleBtn.disabled = true
      const res = await req('studio.delegateToSteward', {
        targetSeatId,
        instruction,
        mode: 'quick_rule',
        ruleScope: ui.ruleScopeDraft || 'project'
      })
      snapshot = res.snapshot
      ui.ruleDraft = ''
      setBanner(res.message)
      renderDynamic()
    }
  }
  const hrHuntBtn = document.getElementById('btn-hr-steward-hunt')
  if (hrHuntBtn) {
    hrHuntBtn.onclick = async () => {
      const targetSeatId = getHrTargetId() || null
      const instruction = ui.ruleDraft.trim()
      if (!instruction) return
      hrHuntBtn.disabled = true
      hrHuntBtn.textContent = '正在交给安人事…'
      const res = await req('studio.delegateToSteward', {
        targetSeatId,
        instruction,
        mode: 'general'
      })
      snapshot = res.snapshot
      ui.ruleDraft = ''
      setBanner(res.message, !res.outcome?.delivered)
      renderDynamic()
    }
  }
  const hrGhIn = document.getElementById('hr-gh-query')
  if (hrGhIn) {
    hrGhIn.oninput = () => (ui.ghQuery = hrGhIn.value)
    hrGhIn.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) void runGithubSkillSearch(hrGhIn.value)
    }
  }
  const hrGhBtn = document.getElementById('btn-hr-gh-search')
  if (hrGhBtn) hrGhBtn.onclick = () => void runGithubSkillSearch(ui.ghQuery)
  const curTargetId = getHrTargetId()
  bindGithubSkillInstallButtons(curTargetId)
  rootEl.querySelectorAll('[data-hr-move-rule]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.moveRuleScope', {
        seatId: curTargetId,
        ruleId: btn.dataset.hrMoveRule,
        targetScope: btn.dataset.targetScope === 'project' ? 'project' : 'global'
      })
      setBanner(btn.dataset.targetScope === 'project' ? '已转为仅本项目规则' : '已转为全公司通用规则')
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-hr-toggle-rule]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.toggleRule', {
        seatId: curTargetId,
        ruleId: btn.dataset.hrToggleRule,
        enabled: btn.dataset.nextEnabled === '1'
      })
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-hr-rm-rule]').forEach((btn) => {
    btn.onclick = async () => {
      snapshot = await req('studio.removeRule', {
        seatId: curTargetId,
        ruleId: btn.dataset.hrRmRule
      })
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('[data-hr-rm-skill]').forEach((btn) => {
    btn.onclick = async () => {
      if (!curTargetId) return
      const slug = btn.dataset.hrRmSkill
      const res = await req('studio.removeSkill', { seatId: curTargetId, slug })
      snapshot = res.snapshot
      setBanner(`已撤回卸载技能「${slug}」`)
      renderDynamic()
    }
  })
  rootEl.querySelectorAll('[data-hr-toggle-skill]').forEach((btn) => {
    btn.onclick = async () => {
      if (!curTargetId) return
      const slug = btn.dataset.hrToggleSkill
      if (btn.dataset.skillHas === '1') {
        const res = await req('studio.removeSkill', { seatId: curTargetId, slug })
        snapshot = res.snapshot
        setBanner(`已撤回卸载技能「${slug}」`)
        renderDynamic()
        return
      }
      const res = await req('studio.installSkills', {
        seatId: curTargetId,
        skills: [
          {
            slug,
            source: btn.dataset.skillSource,
            ...(btn.dataset.skillDir ? { sourceDir: btn.dataset.skillDir } : {})
          }
        ]
      })
      snapshot = res.snapshot
      setBanner(`已装配技能「${slug}」`)
      renderDynamic()
    }
  })

  // Hire employee form (supports custom role!)
  const hName = document.getElementById('hire-name')
  const hTitle = document.getElementById('hire-title')
  const hDept = document.getElementById('hire-dept')
  const hNewDept = document.getElementById('hire-new-dept-name')
  const hNext = document.getElementById('hire-next')
  const hPurp = document.getElementById('hire-purpose')
  const hAgent = document.getElementById('hire-agent')
  const hModel = document.getElementById('hire-model')
  const hEffort = document.getElementById('hire-effort')
  if (hName) hName.oninput = () => (ui.hireName = hName.value)
  if (hTitle) hTitle.oninput = () => (ui.hireTitle = hTitle.value)
  if (hDept) hDept.onchange = () => (ui.hireDeptId = hDept.value)
  if (hNewDept) hNewDept.oninput = () => (ui.hireNewDeptName = hNewDept.value)
  if (hNext) hNext.onchange = () => (ui.hireNextId = hNext.value)
  if (hPurp) hPurp.oninput = () => (ui.hirePurpose = hPurp.value)
  rootEl.querySelectorAll('[data-hire-policy]').forEach((btn) => {
    btn.onclick = () => {
      ui.hirePolicy = btn.dataset.hirePolicy
      renderDynamic()
    }
  })
  if (hAgent) {
    hAgent.onchange = () => {
      ui.hireAgent = hAgent.value
      const d = pickDefaultModelForAgent(snapshot.agentCatalog, hAgent.value)
      ui.hireModel = d.model
      ui.hireEffort = d.effort
      renderDynamic()
    }
  }
  if (hModel) {
    hModel.onchange = () => {
      ui.hireModel = hModel.value
      const ag = snapshot.agentCatalog.find((a) => a.id === ui.hireAgent)
      const mod = ag?.models.find((m) => m.id === hModel.value)
      ui.hireEffort = mod?.defaultEffort || mod?.efforts?.[0]?.value || ''
      renderDynamic()
    }
  }
  if (hEffort) hEffort.onchange = () => (ui.hireEffort = hEffort.value)

  rootEl.querySelectorAll('[data-hire-look]').forEach((btn) => {
    btn.onclick = () => {
      ui.hireLookIdx = Number(btn.dataset.hireLook)
      renderDynamic()
    }
  })

  const hireBtn = document.getElementById('btn-hire-submit')
  if (hireBtn) {
    hireBtn.onclick = async () => {
      const name = ui.hireName.trim()
      if (!name) {
        setBanner('请先填写员工姓名', true)
        renderDynamic()
        return
      }
      hireBtn.disabled = true
      try {
        let deptId = ui.hireDeptId
        const businessDepts = snapshot.state.departments.filter((d) => !d.locked)
        if (businessDepts.length === 0 || !businessDepts.some((d) => d.id === deptId)) {
          const newDeptLabel = ui.hireNewDeptName.trim() || '一号隔间'
          const pal = DEPT_PALETTES[snapshot.state.departments.length % DEPT_PALETTES.length]
          snapshot = await req('studio.addDepartment', {
            name: newDeptLabel,
            accent: pal.accent,
            rugTint: pal.rugTint
          })
          const created = snapshot.state.departments.filter((d) => !d.locked)
          deptId = created[created.length - 1].id
          ui.hireDeptId = deptId
          ui.hireNewDeptName = ''
        }
        const res = await req('studio.hireEmployee', {
          name,
          title: ui.hireTitle.trim() || name,
          roleId: 'custom',
          departmentId: deptId,
          agent: ui.hireAgent,
          model: ui.hireModel || null,
          effort: ui.hireEffort || null,

          handoffPolicy: ui.hirePolicy,
          nextSeatId: ui.hireNextId || null,
          soulPurpose: ui.hirePurpose.trim() || `你是${ui.hireTitle.trim() || name}`,
          look: { ...LOOK_SWATCHES[ui.hireLookIdx % LOOK_SWATCHES.length] },
          skills: []
        })
        snapshot = res.snapshot
        syncDefaults(snapshot)
        selectSeat(res.seatId)
        ui.hireName = ''
        ui.hireTitle = ''
        ui.hirePurpose = ''
        ui.hireNextId = ''
        ui.tab = 'office'
        setBanner(res.message)
        renderDynamic()
      } catch (err) {
        setBanner(err instanceof Error ? err.message : String(err), true)
        renderDynamic()
      }
    }
  }
}

async function doFullRefresh() {
  try {
    snapshot = await req('studio.snapshot', { refreshCli: true })
    syncDefaults(snapshot)
    renderDynamic()
  } catch (err) {
    setBanner(`刷新失败：${err instanceof Error ? err.message : String(err)}`, true)
    renderDynamic()
  }
}

document.addEventListener('click', (e) => {
  if (ui.suggest.open && !e.target.closest('.composer-box')) {
    closeSuggestMenu()
  }
  if (ui.projectMenuOpen && !e.target.closest('.project-wrap')) {
    ui.projectMenuOpen = false
    ui.confirmResetSessions = false
    renderDynamic()
  }
  if (ui.modelPopoverOpen && !e.target.closest('.composer-model-wrap')) {
    ui.modelPopoverOpen = false
    renderDynamic()
  }
  if (ui.emptyDeskMenu && !e.target.closest('#desk-micro-menu') && !e.target.closest('.empty-pill')) {
    ui.emptyDeskMenu = null
    renderDynamic()
  }
})

document.addEventListener('focusout', () => {
  if (!pendingFullRender) return
  setTimeout(() => {
    if (pendingFullRender && !isUserInteractingWithForm()) {
      renderDynamic()
    }
  }, 120)
})

function handleReturnToStudioView() {
  if (ui.selectedSeatId || (MODE !== 'sidebar' && ui.tab !== 'office')) return
  // If user is not actively browsing expanded older history, snap straight to the newest message!
  if (ui.meetingVisibleLimit <= MEETING_DEFAULT_LIMIT || ui.meetingPinnedBottom) {
    scrollMeetingFeedToBottom(false)
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) handleReturnToStudioView()
})

window.addEventListener('focus', () => {
  handleReturnToStudioView()
})

async function boot() {
  window.orca.plugin.on('studio.updated', (nextSnap) => {
    if (!boundScopeKey || !nextSnap?.scopeKey || !snapshot) return
    if (nextSnap.scopeKey !== boundScopeKey) {
      // Keep pure numeric cross-project radar counts fresh without touching this tab's content!
      if (Array.isArray(nextSnap.scopes)) {
        const byKey = new Map((snapshot.scopes || []).map((s) => [s.scopeKey, s]))
        for (const sc of nextSnap.scopes) {
          if (sc.scopeKey !== boundScopeKey) byKey.set(sc.scopeKey, sc)
        }
        snapshot.scopes = [...byKey.values()]
        const badgeWrap = document.getElementById('scope-other-badge-wrap')
        if (badgeWrap) badgeWrap.innerHTML = renderOtherScopesBadgeHtml(snapshot)
      }
      if (nextSnap.companyRevision > lastCompanyRevision) {
        lastCompanyRevision = nextSnap.companyRevision
        void refreshCurrentScopeQuietly()
      }
      return
    }
    if (nextSnap.companyRevision < lastCompanyRevision || nextSnap.state.updatedAt < snapshot.state.updatedAt) return
    lastCompanyRevision = nextSnap.companyRevision
    snapshot = nextSnap
    syncDefaults(snapshot)
    const nextSig = computeStructureSig(snapshot)
    if (nextSig !== lastStructureSig) {
      if (
        isUserInteractingWithForm() ||
        ui.activeModal ||
        ui.activeDrawer ||
        ui.projectMenuOpen ||
        ui.modelPopoverOpen
      ) {
        pendingFullRender = true
        applySurgicalLiveUpdate()
      } else {
        renderDynamic()
      }
    } else {
      // Only live status / progress / reply changed: update surgically, NEVER wipe inputs or selects!
      applySurgicalLiveUpdate()
    }
  })

  try {
    if (MODE === 'hall') {
      const doc = await window.orca.document.get()
      if (doc.content?.kind !== 'text') throw new Error('无法读取大厅项目锚点')
      documentScopeHint = JSON.parse(doc.content.text.replace(/^\uFEFF/, ''))
      if (documentScopeHint?.schema !== 'company-studio/v1' && !documentScopeHint?.scopeKey && !documentScopeHint?.workspacePath && !documentScopeHint?.workspace &&
          !documentScopeHint?.workspaceName && !documentScopeHint?.workspaceId && !documentScopeHint?.projectId) {
        throw new Error('大厅文件缺少项目锚点，请从对应工作区重新打开大厅')
      }
    }
    snapshot = await req('studio.snapshot', { refreshCli: false, scopeHint: documentScopeHint, followFocusedWorkspace: sidebarFollowWorkspace })
    boundScopeKey = snapshot.scopeKey
    lastCompanyRevision = snapshot.companyRevision
    if (MODE === 'sidebar') {
      window.orca.on('workspace.changed', ({ context }) => {
        if (context?.workspaceId) void followFocus(context.workspaceId)
      })
    }
    syncDefaults(snapshot)
    renderDynamic()
    void loadSkills()
  } catch (err) {
    rootEl.innerHTML = `<div class="studio-shell"><div class="toast-bar error">加载失败：${esc(err instanceof Error ? err.message : String(err))}</div></div>`
  }

  if (MODE === 'hall' && window.orca?.document?.session) {
    void window.orca.document.session().catch(() => {})
  }
}

void boot()
