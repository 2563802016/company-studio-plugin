import { IsometricOfficeController } from './office-scene.js'
import {
  computeHandoffToggleState,
  esc,
  extractMentionedSeatIds,
  meetingMentions,
  LOOK_SWATCHES,
  MEETING_DEFAULT_LIMIT,
  renderAnswerModal,
  renderAnswerTabs,
  renderAnswerThread,
  renderSeatWorking,
  meetingWorkingText,
  employeeConversation,
  employeeForwardInput,
  employeeForwardKey,
  renderEmployeeQuote,
  stripMarkdownForPreview,
  renderEmployeeChatBody,
  renderEmployeeResultHead,
  renderCommandDock,
  renderComposerAttachmentsMarkup,
  isImageAttachment,
  renderCubiclesDrawer,
  employeePlaceholder,
  renderDockNotifications,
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
  renderSkillDetailModal,
  renderTeamDrawer,
  renderTeamOverview,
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
let lastMeetingWorking = ''
let lastTeamOverview = ''
const feedResize = new ResizeObserver(() => {
  if (ui.meetingPinnedBottom) scrollMeetingFeedToBottom(false)
})
const employeeChatResize = new ResizeObserver(([{ target }]) => {
  if (ui.employeeChatPinnedBottom) target.scrollTop = target.scrollHeight
})
// A narrow hall may wrap the topbar onto another line.
const topbarResize = new ResizeObserver(([entry]) => {
  const slot = document.getElementById('slot-toast')
  if (slot) slot.style.top = Math.max(56, entry.target.offsetTop + entry.target.offsetHeight + 4) + 'px'
})
let lastDockSig = null
let employeeNativeReqSeq = 0

function dockSignatures(snap, selected) {
  const seat = selected?.seat
  const { items, cache, native, count } = employeeConversation(snap, selected, ui)
  // Serialize full messages, including durationMs and decisionState, to catch edits of equal length.
  return {
    count,
    chat: JSON.stringify([snap.scopeKey, seat.id, seat.name, selected.scopedSessionId, selected.liveStatus,
      items, seat.nextSeatId, snap.liveSeats.map(({ seat }) => [seat.id, seat.name]),
      [...ui.expandedSeatChatIds], [...ui.employeeForwarding], native, cache?.loading, cache?.error]),
    head: JSON.stringify([seat.id, seat.name, seat.look?.outfitColor, selected.modelDisplayLabel,
      seat.model, seat.agent, selected.liveStatus, seat.hasUnreadReply, selected.scopedSessionId, native, cache?.loading]),
    quote: JSON.stringify(ui.employeeQuote),
    alerts: JSON.stringify(snap.liveSeats.flatMap((s) => {
      if (s.liveStatus === 'working') return [[s.seat.id, s.seat.name, s.liveBubbleText,
        s.stopRequested, s.stopRequestDelivered, s.liveActivityText, s.activeSubtaskCount, s.activeSubtasks]]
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
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed &&
    document.getElementById('employee-result-body')?.contains(selection.anchorNode)) return true
  if (
    ui.sendingTarget ||
    ui.meetingDraft.trim() || ui.taskDraft.trim() || ui.ruleDraft.trim() || ui.followupDraft.trim() ||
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
  stageExpanded: false,
  selectedSeatId: null,
  employeeQuote: null,
  employeeForwarding: new Set(),
  employeeChatPinnedBottom: true,
  employeeChatSavedScrollTop: 0,
  expandedSeatChatIds: new Set(),
  employeeChatMode: 'feed',
  employeePreferFeed: false,
  employeeNativeCache: new Map(),
  stoppingSeats: new Map(),
  banner: null,
  bannerError: false,
  sendingTarget: null,
  composerError: null,
  projectMenuOpen: false,
  modelPopoverOpen: false,
  newSessionMode: false,
  activeModal: null, // 'answer' | 'rules' | 'memory' | 'skill' | null
  skillDetailLoading: false,
  skillDetailData: null,
  skillDetailSeatId: null,
  skillDetailSlug: null,
  skillDetailReturnModal: null,
  skillDetailReturnScroll: 0,
  activeDrawer: null, // 'team' | 'settings' | 'cubicles' | null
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
  clearBannerTimer()
  closeSuggestMenu()
  stopVoiceTimer()
  void cancelVoiceRecording()
  employeeNativeReqSeq++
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

let bannerTimer = null
let bannerRemainingMs = 0
let bannerStartedAt = 0

function clearBannerTimer() {
  clearTimeout(bannerTimer)
  bannerTimer = null
  bannerRemainingMs = 0
  bannerStartedAt = 0
}

function resumeBannerTimer() {
  if (!ui.banner || bannerTimer !== null) return
  bannerStartedAt = performance.now()
  bannerTimer = setTimeout(() => {
    clearBannerTimer()
    ui.banner = null
    ui.bannerError = false
    renderToast()
  }, bannerRemainingMs)
}

function pauseBannerTimer() {
  if (bannerTimer === null) return
  clearTimeout(bannerTimer)
  bannerTimer = null
  bannerRemainingMs = Math.max(1200, bannerRemainingMs - (performance.now() - bannerStartedAt))
}

function setBanner(msg, isError = false) {
  clearBannerTimer()
  ui.banner = msg
  ui.bannerError = isError
  if (msg) {
    bannerRemainingMs = isError ? 6500 : 3200
    if (!document.getElementById('slot-toast')?.matches(':hover')) resumeBannerTimer()
  }
  renderToast()
}

function pickDefaultModelForAgent(catalog, agentId) {
  const ag = catalog.find((a) => a.id === agentId) ?? catalog[0]
  if (!ag || ag.models.length === 0) return { model: '', effort: '' }
  const mod = ag.models.find((m) => m.isDefault) ?? ag.models[0]
  return { model: mod.id, effort: mod.defaultEffort || mod.efforts?.[0]?.value || '' }
}

function selectSeat(seatId) {
  if (ui.selectedSeatId === seatId) return
  employeeNativeReqSeq++
  const key = `${boundScopeKey}:${ui.selectedSeatId}`
  if (ui.employeeNativeCache.get(key)?.loading) ui.employeeNativeCache.delete(key)
  ui.selectedSeatId = seatId
  ui.employeeQuote = null
  resetEmployeeChat()
  ui.dockHandoffOverride = null
  ui.meetingHandoffOverride = null
  if (seatId === null) {
    ui.meetingVisibleLimit = MEETING_DEFAULT_LIMIT
    ui.meetingPinnedBottom = true
  }
}

function resetEmployeeChat() {
  ui.employeeChatPinnedBottom = true
  ui.employeeChatSavedScrollTop = 0
  ui.employeeChatMode = 'feed'
  ui.employeePreferFeed = false
}

async function loadEmployeeNative(sel, force = false) {
  const sessionId = sel.scopedSessionId
  if (!sessionId) return
  const { id: seatId, lastReplyAt } = sel.seat
  const key = `${snapshot.scopeKey}:${seatId}`
  const cache = ui.employeeNativeCache.get(key)
  if (!force && cache?.sessionId === sessionId && cache.lastReplyAt === lastReplyAt) return
  if (!force && employeeConversation(snapshot, sel, ui).hasBoss) return
  const epoch = scopeEpoch
  const reqId = ++employeeNativeReqSeq
  const entry = { sessionId, lastReplyAt, loading: true, turns: [], text: '', error: '' }
  ui.employeeNativeCache.set(key, entry)
  let result
  try {
    result = await req('studio.readEmployeeOutput', { seatId })
  } catch (err) {
    result = { ok: false, text: err.message }
  }
  if (epoch !== scopeEpoch || ui.selectedSeatId !== seatId || reqId !== employeeNativeReqSeq) return
  const current = snapshot.liveSeats.find((s) => s.seat.id === seatId)
  if (current?.scopedSessionId !== sessionId || current.seat.lastReplyAt !== lastReplyAt) {
    ui.employeeNativeCache.delete(key)
    if (ui.tab === 'office' && current) refreshEmployeeDock(current)
    return
  }
  entry.loading = false
  entry.fetchedAt = Date.now()
  if (result?.ok) {
    entry.turns = result.turns || []
    entry.text = result.text || ''
  } else entry.error = result?.text || '读取原会话失败'
  if (ui.tab === 'office') refreshEmployeeDock(current)
}

function nearEmployeeBottom(body) {
  return body.scrollHeight - body.clientHeight - body.scrollTop < 48
}

function restoreEmployeeScroll(newMessages = false) {
  const body = document.getElementById('employee-result-body')
  const jump = document.getElementById('btn-employee-scroll-bottom')
  if (!body || !jump) return
  jump.hidden = ui.employeeChatPinnedBottom
  jump.textContent = newMessages ? '↓ 有新消息' : '↓ 回到最新'
  if (!ui.employeeChatPinnedBottom) {
    body.scrollTop = ui.employeeChatSavedScrollTop
    return
  }
  const pin = () => {
    if (body.isConnected && ui.employeeChatPinnedBottom) body.scrollTop = body.scrollHeight
  }
  pin()
  requestAnimationFrame(() => {
    pin()
    requestAnimationFrame(pin)
  })
}

async function copyEmployeeReply(content) {
  try {
    await navigator.clipboard.writeText(content)
  } catch {
    const field = document.createElement('textarea')
    const focused = document.activeElement
    field.value = content
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
    document.body.append(field)
    try {
      field.select()
      if (!document.execCommand('copy')) throw new Error('复制失败，请手动选择回复文本')
    } finally {
      field.remove()
      focused?.focus({ preventScroll: true })
    }
  }
  setBanner('已复制该条回复')
}

function setEmployeeQuote(sel, message) {
  ui.employeeQuote = message ? {
    seatId: sel.seat.id, messageId: message.id, authorName: sel.seat.name, content: message.content
  } : null
  refreshEmployeeDock(sel)
  const input = getComposerTextarea('dock') || getComposerTextarea('hr')
  input?.focus({ preventScroll: true })
}

async function handleEmployeeReply(control, sel) {
  const row = control.closest('.employee-chat-reply')
  if (!row || !sel || control.disabled) return
  const { items } = employeeConversation(snapshot, sel, ui)
  const data = control.dataset
  const id = data.seatChatCopy ?? data.seatChatQuote ?? data.seatChatRead ?? data.seatForwardNext ?? data.seatForwardSelect
  const message = id ? items.find((m) => m.id === id) : items[Number(row.dataset.seatChatIndex)]
  if (message?.kind !== 'employee_report' || (message.id || '') !== id) return
  const seatId = sel.seat.id
  try {
    if (data.seatChatCopy !== undefined) {
      await copyEmployeeReply(message.content)
    } else if (data.seatChatQuote !== undefined) {
      setEmployeeQuote(sel, message)
    } else if (data.seatChatRead && message.id) {
      control.disabled = true
      try {
        snapshot = await req('studio.meetingMarkRead', { messageId: message.id })
        applySurgicalLiveUpdate()
      } finally {
        control.disabled = false
      }
    } else {
      const toSeatId = data.seatForwardNext !== undefined ? sel.seat.nextSeatId : control.value
      if (control.tagName === 'SELECT') control.value = ''
      const pending = ui.employeeForwarding
      const key = employeeForwardKey(message, seatId)
      if (!toSeatId || toSeatId === seatId || pending.has(key)) return
      pending.add(key)
      refreshEmployeeDock(sel)
      try {
        const res = await req('studio.meetingForward', employeeForwardInput(message, seatId, toSeatId))
        snapshot = res.snapshot
        setBanner(res.outcome.detail || (res.outcome.delivered ? '已转交该条回复' : '转交失败'), !res.outcome.delivered)
      } finally {
        pending.delete(key)
        if (pending === ui.employeeForwarding) applySurgicalLiveUpdate()
      }
    }
  } catch (err) {
    if (err !== staleScope) setBanner(err.message || String(err), true)
  }
}

function bindEmployeeChat() {
  const body = document.getElementById('employee-result-body')
  if (!body) return
  employeeChatResize.observe(body)
  const jump = document.getElementById('btn-employee-scroll-bottom')
  body.onscroll = () => {
    ui.employeeChatSavedScrollTop = body.scrollTop
    ui.employeeChatPinnedBottom = nearEmployeeBottom(body)
    jump.hidden = ui.employeeChatPinnedBottom
    if (jump.hidden) jump.textContent = '↓ 回到最新'
  }
  jump.onclick = () => {
    ui.employeeChatPinnedBottom = true
    restoreEmployeeScroll()
  }
  const pane = body.closest('.employee-chat-pane')
  const currentSeat = () => snapshot.liveSeats.find((s) => s.seat.id === ui.selectedSeatId)
  document.getElementById('slot-employee-quote').onclick = (event) => {
    if (event.target.closest('#btn-employee-clear-quote')) setEmployeeQuote(currentSeat(), null)
  }
  pane.onchange = (event) => {
    const select = event.target.closest('[data-seat-forward-select]')
    if (select) void handleEmployeeReply(select, currentSeat())
  }
  pane.onclick = (event) => {
    const button = event.target.closest('button')
    if (!button) return
    const sel = currentSeat()
    if (button.closest('.employee-chat-actions')) return void handleEmployeeReply(button, sel)
    const id = button.dataset.seatChatExpand
    if (id) {
      if (ui.expandedSeatChatIds.has(id)) ui.expandedSeatChatIds.delete(id)
      else ui.expandedSeatChatIds.add(id)
    } else if (button.id === 'btn-seat-back-feed') {
      ui.employeeChatMode = 'feed'
      ui.employeePreferFeed = true
      ui.employeeChatPinnedBottom = true
    } else if (button.id === 'btn-seat-load-native' || button.id === 'btn-seat-refresh-native') {
      ui.employeeChatMode = 'native'
      ui.employeeChatPinnedBottom = true
      const { cache } = employeeConversation(snapshot, sel, ui)
      if (button.id === 'btn-seat-refresh-native' || !cache || cache.error || cache.lastReplyAt !== sel.seat.lastReplyAt) {
        void loadEmployeeNative(sel, true)
      }
    } else return
    refreshEmployeeDock(sel)
  }
}

function refreshEmployeeDock(selected, bindActions = true) {
  const dock = document.getElementById('slot-dock-live')
  if (!dock || !selected) return
  const compact = MODE === 'sidebar'
  const sig = dockSignatures(snapshot, selected)
  const chatChanged = sig.chat !== lastDockSig?.chat
  const alertsChanged = sig.alerts !== lastDockSig?.alerts
  const headChanged = sig.head !== lastDockSig?.head
  const quoteChanged = sig.quote !== lastDockSig?.quote
  if (!chatChanged && !alertsChanged && !headChanged && !quoteChanged) return

  const slot = dock.querySelector('#slot-employee-result')
  const body = slot.querySelector('#employee-result-body')
  if (chatChanged) {
    ui.employeeChatPinnedBottom ||= nearEmployeeBottom(body)
    ui.employeeChatSavedScrollTop = body.scrollTop
  }
  if (alertsChanged) dock.querySelector('#slot-dock-alerts').innerHTML = renderDockNotifications(snapshot, selected, compact)
  if (quoteChanged) dock.querySelector('#slot-employee-quote').innerHTML = renderEmployeeQuote(selected, ui)
  if (chatChanged) body.innerHTML = renderEmployeeChatBody(snapshot, selected, ui)
  if (headChanged || alertsChanged) {
    if (headChanged) slot.querySelector('.employee-chat-topbar').outerHTML = renderEmployeeResultHead(snapshot, selected, compact, ui)
    const input = document.getElementById('dock-task-input') || document.getElementById('dock-hr-input')
    if (input) input.placeholder = employeePlaceholder(selected)
  }
  if (chatChanged) restoreEmployeeScroll(sig.count > lastDockSig?.count)
  lastDockSig = sig
  if (bindActions) bindLiveStripActions(selected)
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
    if (ui.activeDrawer === 'settings') ui.activeDrawer = 'team'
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

// Keep full-size HTML captions readable when the stage shrinks. Only shift
// overlapping captions, leaving the 3D projection and hit targets untouched.
function separateOfficeLabels(overlay) {
  const width = overlay.clientWidth
  const height = overlay.clientHeight
  if (!width || !height) return
  const bubbles = [...overlay.querySelectorAll('.emp-bubble')]
  const labels = [...bubbles, ...overlay.querySelectorAll('.room-tag')]
  const occupied = bubbles.map((el) => ({
    left: el.offsetLeft - 10, right: el.offsetLeft + 10,
    top: el.offsetTop + 3, bottom: el.offsetTop + 23
  }))
  const bounds = overlay.getBoundingClientRect()
  for (const control of overlay.parentElement.querySelectorAll('.orbit-controls, .stage-top-left, .stage-top-right, .empty-pill')) {
    const { left, top, right, bottom } = control.getBoundingClientRect()
    occupied.push({ left: left - bounds.left, right: right - bounds.left, top: top - bounds.top, bottom: bottom - bounds.top })
  }
  const placements = []
  for (const el of labels) {
    const w = el.offsetWidth
    const h = el.offsetHeight
    const x = el.offsetLeft - w / 2
    const room = el.classList.contains('room-tag')
    const y = el.offsetTop - (room ? h / 2 : h)
    if (x + w < 0 || x > width || y + h < 0 || y > height) continue
    let best = Infinity
    let chosen
    const tops = [Math.max(3, Math.min(height - h - 3, y))]
    for (const box of occupied) tops.push(box.top - h - 3, box.bottom + 3)
    for (const top of tops) {
      if (top < 3 || top + h > height - 3 || (top - y) ** 2 >= best) continue
      const row = occupied.filter((box) => box.top < top + h + 3 && box.bottom > top - 3)
      const lefts = [x]
      for (const box of row) lefts.push(box.left - w - 3, box.right + 3)
      for (const left of lefts) {
        const distance = (room ? 3 : 1) * (left - x) ** 2 + (top - y) ** 2
        if (left < 3 || left + w > width - 3 || distance >= best) continue
        if (row.some((box) => box.left < left + w + 3 && box.right > left - 3)) continue
        best = distance
        chosen = { left, top, right: left + w, bottom: top + h }
      }
    }
    if (chosen) {
      occupied.push(chosen)
      placements.push([el, chosen.left - x, chosen.top - y])
    }
  }
  for (const [el, dx, dy] of placements) el.style.translate = `${dx}px ${dy}px`
}

const captionObserver = new MutationObserver(([change]) => separateOfficeLabels(change.target))

function destroyScene() {
  captionObserver.disconnect()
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

function mountOrUpdateScene() {
  const vp = document.getElementById('office-viewport')
  if (!vp || !snapshot) return
  if (!sceneCtrl || sceneCtrl.vp !== vp) {
    destroyScene()
    captionObserver.observe(vp.querySelector('.office-overlay'), { childList: true })
    sceneCtrl = new IsometricOfficeController(vp, {
      onSelectSeat: (seatId) => {
        selectSeat(seatId)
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
          ${ui.tab === 'hr' ? '<button type="button" class="pill-btn" data-tab="office">办公室</button>' : ''}
          <button type="button" class="pill-btn" id="btn-open-manage">管理</button>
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
        <button type="button" class="pill-btn" id="btn-open-manage">☰ 管理</button>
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
            <div class="stage-top-left" id="slot-stage-chip" data-office-ui="1"></div>
            <div class="stage-top-right" id="slot-stage-actions" data-office-ui="1"></div>
            <div id="slot-desk-menu"></div>
            <div class="orbit-controls" data-office-ui="1">
              ${compact ? '' : '<button type="button" class="orbit-btn" id="btn-stage-expand" title="展开 2.5D 办公室">⤢</button>'}
              <button type="button" class="orbit-btn" id="btn-rot-l" title="左转">↺</button>
              <button type="button" class="orbit-btn" id="btn-rot-r" title="右转">↻</button>
              <button type="button" class="orbit-btn" id="btn-zoom-in" title="放大">＋</button>
              <button type="button" class="orbit-btn" id="btn-zoom-out" title="缩小">－</button>
            </div>
          </div>
        </div>
      </div>
      <div id="slot-main-content"></div>
      <div id="slot-overlays"></div>
    </div>
  `
  topbarResize.disconnect()
  topbarResize.observe(document.getElementById('slot-topbar'))
  document.getElementById('btn-rot-l').onclick = () => sceneCtrl?.rotate(-0.24)
  const expand = document.getElementById('btn-stage-expand')
  if (expand) expand.onclick = () => {
    ui.stageExpanded = !ui.stageExpanded
    syncOfficeLayout()
  }
  document.getElementById('btn-rot-r').onclick = () => sceneCtrl?.rotate(0.24)
  const zi = document.getElementById('btn-zoom-in')
  const zo = document.getElementById('btn-zoom-out')
  if (zi) zi.onclick = () => sceneCtrl?.zoom(0.16)
  if (zo) zo.onclick = () => sceneCtrl?.zoom(-0.16)
}

// Capture before a parent reply strip handles the same click as "view progress".
rootEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-goto-seat]')
  if (!button) return
  event.stopPropagation()
  try {
    const res = await req('studio.openEmployeeChat', { seatId: button.dataset.gotoSeat })
    setBanner(res.message, !res.opened)
  } catch (err) {
    if (err !== staleScope) setBanner(`打开原对话失败：${err.message || err}`, true)
  }
}, { capture: true })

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
    const stoppingText = dispatchId ? '停止中…' : '请求中…'
    if (btn.disabled && pending.get(seatId) === dispatchId) btn.textContent = stoppingText
    btn.onclick = async (event) => {
      event.stopPropagation()
      if (pending.has(seatId)) return
      pending.set(seatId, dispatchId)
      btn.disabled = true
      btn.textContent = stoppingText
      try {
        const res = dispatchId
          ? await req('studio.stopSubtask', { seatId, dispatchId })
          : await req('studio.stopEmployeeWork', { seatId })
        snapshot = res.snapshot
        setBanner(res.message, !res.ok || res.requiresManualStop)
      } catch (err) {
        if (pending !== ui.stoppingSeats) return
        setBanner(`停止请求失败：${err.message || err}`, true)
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
  rootEl.querySelectorAll('#drw-handoff-now').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation()
      const res = await req('studio.handoffOutput', {
        fromSeatId: selected.seat.id,
        summary: selected.lastOutputFull || selected.lastOutputPreview || '请接手继续推进'
      })
      snapshot = res.snapshot
      setBanner(res.outcome.detail, !res.outcome.delivered)
      renderDynamic()
    }
  })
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
  if (ui.tab === 'office' && sceneCtrl) {
    sceneCtrl.update(snap.state.departments, snap.liveSeats, ui.selectedSeatId, snap.activeHandoffs || [])
  }

  // 3. Update dock live working / reply strip ONLY (never touches inputs/selects!)
  if (selected && ui.tab === 'office') {
    void loadEmployeeNative(selected)
    refreshEmployeeDock(selected, false)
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
    const markup = renderMeetingWorkingMarkup(snap, compact)
    if (markup !== lastMeetingWorking) {
      lastMeetingWorking = markup
      meetingWorking.innerHTML = markup
      if (ui.meetingPinnedBottom) scrollMeetingFeedToBottom(false)
    }
  }
  const overview = document.getElementById('slot-team-overview')
  if (overview) {
    const markup = renderTeamOverview(snap, selected)
    if (markup !== lastTeamOverview) {
      lastTeamOverview = markup
      overview.innerHTML = markup
    }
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

function renderToast() {
  const slot = document.getElementById('slot-toast')
  if (!slot || !snapshot) return
  const cliErr = !snapshot.cliAvailable && snapshot.cliWarning
    ? `<div class="toast-bar error"><span>${esc(snapshot.cliWarning)}</span><button type="button" class="pill-btn" id="btn-retry-cli">重试</button></div>`
    : ''
  const msgBar = ui.banner
    ? `<div class="toast-bar${ui.bannerError ? ' error' : ''}" role="status"><span>${esc(ui.banner)}</span><button type="button" class="chip-x" id="btn-dismiss-toast" aria-label="关闭提示">×</button></div>`
    : ''
  const markup = cliErr + msgBar
  if (slot.toastMarkup === markup) return
  slot.toastMarkup = markup
  slot.innerHTML = markup
  slot.onmouseenter = pauseBannerTimer
  slot.onmouseleave = resumeBannerTimer
  const retry = document.getElementById('btn-retry-cli')
  if (retry) retry.onclick = () => void doFullRefresh()
  const dismiss = document.getElementById('btn-dismiss-toast')
  if (dismiss) dismiss.onclick = () => setBanner(null)
}

function syncOfficeLayout() {
  const shell = document.getElementById('studio-shell')
  shell.classList.toggle('office-locked', ui.tab === 'office' && !ui.stageExpanded)
  shell.classList.toggle('stage-expanded', ui.stageExpanded)
  const expand = document.getElementById('btn-stage-expand')
  if (expand) {
    expand.title = ui.stageExpanded ? '收紧 2.5D 办公室' : '展开 2.5D 办公室'
    expand.textContent = ui.stageExpanded ? '⤡' : '⤢'
    expand.setAttribute('aria-expanded', String(ui.stageExpanded))
  }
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
  renderToast()

  // 3. Stage visibility & update (NEVER destroy WebGL canvas!)
  const stageSlot = document.getElementById('slot-office-stage')
  const showOffice = ui.tab === 'office'
  syncOfficeLayout()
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
    mountOrUpdateScene()
  }

  // 4. Main content below stage
  const mainSlot = document.getElementById('slot-main-content')
  feedResize.disconnect()
  employeeChatResize.disconnect()
  if (mainSlot) {
    if (showOffice) {
      const previousSeat = mainSlot.querySelector('.seat-pill.selected')?.dataset.selectSeat
      if (selected) void loadEmployeeNative(selected)
      const rowLeft = mainSlot.querySelector('.seat-pill-row')?.scrollLeft || 0
      mainSlot.innerHTML = renderCommandDock(snap, selected, ui, compact)
      const row = mainSlot.querySelector('.seat-pill-row')
      row.scrollLeft = rowLeft
      if (previousSeat !== selected?.seat.id) {
        const pill = row.querySelector('.selected')
        if (pill) row.scrollLeft += pill.getBoundingClientRect().left - row.getBoundingClientRect().left -
          (row.clientWidth - pill.offsetWidth) / 2
      }
      if (selected) {
        bindEmployeeChat()
        restoreEmployeeScroll()
      }
      if (!selected) {
        lastMeetingWorking = renderMeetingWorkingMarkup(snap, compact)
        feedResize.observe(document.getElementById('slot-meeting-feed'))
      }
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
    const previousDrawer = overlaySlot.querySelector('[data-drawer-tab][aria-pressed="true"]')?.dataset.drawerTab
    const drawerTop = overlaySlot.querySelector('.drawer-body')?.scrollTop || 0
    let html = ''
    if (ui.activeModal === 'answer' && ui.answerSeatId) {
      html = renderAnswerModal(snap, ui.answerSeatId, ui)
    } else if (ui.activeModal === 'rules' && selected) {
      html = renderRulesModal(snap, selected.seat.id, ui)
    } else if (ui.activeModal === 'skill') {
      html = renderSkillDetailModal(snap, ui)
    } else if (ui.activeModal === 'memory' && selected) {
      html = renderMemoryModal(snap, ui)
    } else if (ui.activeDrawer === 'team') {
      html = renderTeamDrawer(snap, selected, ui)
      lastTeamOverview = renderTeamOverview(snap, selected)
    } else if (ui.activeDrawer === 'settings' && selected) {
      html = renderSettingsDrawer(snap, selected)
    } else if (ui.activeDrawer === 'cubicles') {
      html = renderCubiclesDrawer(snap, ui)
    }
    overlaySlot.innerHTML = html
    const drawer = overlaySlot.querySelector('.drawer-body')
    if (drawer && previousDrawer === ui.activeDrawer) drawer.scrollTop = drawerTop
    else if (drawer) drawer.querySelector('.cubicle-card.highlight')?.scrollIntoView({ block: 'nearest' })
    if (drawer && !previousDrawer) drawer.parentElement.classList.add('opening')
  }

  bindAllEvents(selected)
}

function openHrPage(fieldId) {
  ui.activeDrawer = null
  ui.emptyDeskMenu = null
  ui.tab = 'hr'
  renderDynamic()
  document.getElementById(fieldId)?.focus()
}

function bindCubicleInteractiveControls() {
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
      openHrPage('hire-name')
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
  syncComposerFeedback('meeting', seatIds.length > 0 ? `将发给 ${seatIds.length} 人` : '请点选 @员工')
}

function toggleMeetingMentionToken(id) {
  const ta = document.getElementById('meeting-input')
  if (!ta) return
  const seats = snapshot.liveSeats.map((ls) => ls.seat)
  const name = id === 'all' ? '全员' : seats.find((s) => s.id === id)?.name
  if (!name) return
  let nextVal = ta.value
  const ranges = [...meetingMentions(nextVal, seats)].filter((m) => m.id === id)
  if (ranges.length) {
    for (const { start, end } of ranges.reverse()) {
      nextVal = nextVal.slice(0, start) + nextVal.slice(end)
    }
    nextVal = nextVal.trimStart()
  } else {
    const prefix = nextVal && !/\s$/.test(nextVal) ? ' ' : ''
    nextVal = `${nextVal}${prefix}@${name} `
  }
  ta.value = nextVal
  setComposerDraft('meeting', nextVal)
  autoResizeTextarea(ta, 46)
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
    btn.onclick = () => toggleMeetingMentionToken(btn.dataset.meetingMention)
  })

  const clearQuote = document.getElementById('btn-meeting-clear-quote')
  if (clearQuote) {
    clearQuote.onclick = () => {
      ui.meetingQuote = null
      renderDynamic()
    }
  }

  const ta = document.getElementById('meeting-input')
  if (ta) bindRichComposer('meeting', ta, null)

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

  const manage = document.getElementById('btn-open-manage')
  manage.onclick = () => {
    ui.focusDeptId = null
    ui.activeDrawer = 'team'
    ui.activeModal = null
    ui.emptyDeskMenu = null
    ui.projectMenuOpen = false
    renderDynamic()
  }
  rootEl.querySelectorAll('[data-drawer-tab]').forEach((btn) => {
    btn.onclick = () => {
      if (ui.activeDrawer === btn.dataset.drawerTab) return
      ui.focusDeptId = null
      ui.activeDrawer = btn.dataset.drawerTab
      renderDynamic()
    }
  })
  const hire = document.getElementById('btn-team-hire')
  if (hire) hire.onclick = () => openHrPage('hire-name')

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

  // Direct dock delegation to fixed HR (安人事 — 全能人事总管，无限制自由对话与执行)
  const dockHrInput = document.getElementById('dock-hr-input')
  if (dockHrInput) bindRichComposer('hr', dockHrInput, selected?.seat.id)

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
      openHrPage('hire-name')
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
  const showSeat = (id, drawer = null) => {
    selectSeat(id)
    ui.tab = 'office'
    ui.activeDrawer = drawer
    ui.emptyDeskMenu = null
    renderDynamic()
  }
  rootEl.querySelectorAll('.seat-pill[data-select-seat], .desk-chip [data-select-seat]').forEach((btn) => {
    btn.onclick = () => showSeat(btn.dataset.selectSeat)
  })
  // The team list can refresh in place while the drawer stays open.
  const overview = document.getElementById('slot-team-overview')
  if (overview) overview.onclick = (event) => {
    const config = event.target.closest('[data-drawer-config-seat]')
    const row = event.target.closest('[data-select-seat]')
    if (config) showSeat(config.dataset.drawerConfigSeat, 'settings')
    else if (row) showSeat(row.dataset.selectSeat)
  }

  const dockInput = document.getElementById('dock-task-input')
  if (dockInput) bindRichComposer('dock', dockInput, selected?.seat.id)

  rootEl.querySelectorAll('#btn-open-memory, #drw-open-memory').forEach((btn) => {
    btn.onclick = () => void openMemoryModalFor(selected.seat.id)
  })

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

  rootEl.querySelectorAll('#btn-open-rules, #drw-open-rules').forEach((btn) => {
    btn.onclick = () => {
      ui.stewardTargetId = selected.seat.id
      ui.activeModal = 'rules'
      ui.activeDrawer = null
      ui.emptyDeskMenu = null
      renderDynamic()
    }
  })

  rootEl.querySelectorAll('#btn-dock-goto, #drw-open-chat').forEach((btn) => {
    btn.onclick = async () => {
      const res = await req('studio.openEmployeeChat', { seatId: selected.seat.id })
      setBanner(res.message, !res.opened)
      renderDynamic()
    }
  })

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
      if (e.target === modalBg) closeActiveModal()
    }
  }
  const closeModalBtn = document.getElementById('btn-close-modal')
  if (closeModalBtn) closeModalBtn.onclick = closeActiveModal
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
  bindAnswerModalEvents()
  bindMemoryModalEvents(selected)
  bindRulesModalEvents(selected)
  bindInstalledSkillViewButtons()
  bindSettingsDrawerEvents(selected)
  bindWorkflowEvents()
  bindHrPageEvents()
}

let skillDetailRequest = 0

function closeActiveModal() {
  const isSkill = ui.activeModal === 'skill'
  ui.activeModal = isSkill ? ui.skillDetailReturnModal : null
  if (isSkill) {
    ++skillDetailRequest
    ui.skillDetailLoading = false
    ui.skillDetailData = null
    ui.skillDetailSlug = ui.skillDetailSeatId = ui.skillDetailReturnModal = null
  }
  renderDynamic()
  if (isSkill) {
    const previous = rootEl.querySelector('.modal-body, .drawer-body')
    if (previous) previous.scrollTop = ui.skillDetailReturnScroll
  }
}

async function openSkillDetailModal(seatId, slug) {
  const request = ++skillDetailRequest
  ui.skillDetailReturnModal = ui.activeModal === 'rules' ? 'rules' : null
  ui.skillDetailReturnScroll = rootEl.querySelector('.modal-body, .drawer-body')?.scrollTop || 0
  ui.skillDetailSeatId = seatId
  ui.skillDetailSlug = slug
  ui.skillDetailLoading = true
  ui.skillDetailData = null
  ui.activeModal = 'skill'
  renderDynamic()
  let detail
  try {
    detail = await req('studio.readInstalledSkill', { seatId, slug })
  } catch (err) {
    if (err === staleScope) return
    detail = { ok: false, error: `读取技能失败：${err.message || err}` }
  }
  if (request !== skillDetailRequest || ui.activeModal !== 'skill') return
  ui.skillDetailData = detail
  ui.skillDetailLoading = false
  renderDynamic()
}

async function copySkillPath() {
  const path = document.getElementById('skill-md-path')
  if (!path) return
  try {
    await navigator.clipboard.writeText(path.textContent)
    if (path.isConnected) setBanner('已复制技能路径')
  } catch {
    if (!path.isConnected) return
    const selection = window.getSelection()
    selection?.selectAllChildren(path)
    setBanner(selection ? '路径已选中，请手动复制' : '请手动复制技能路径')
  }
}

async function uninstallSkill(btn, seatId, slug, request = null) {
  btn.disabled = true
  try {
    const res = await req('studio.removeSkill', { seatId, slug })
    snapshot = res.snapshot
    setBanner(res.removed ? `已卸载技能「${slug}」` : `未能卸载技能「${slug}」`, !res.removed)
    if (request !== null && (request !== skillDetailRequest || ui.activeModal !== 'skill')) return
    if (request !== null && res.removed) closeActiveModal()
    else renderDynamic()
  } catch (err) {
    if (err !== staleScope) setBanner(`卸载失败：${err.message || err}`, true)
  } finally {
    btn.disabled = false
  }
}

function bindInstalledSkillViewButtons() {
  rootEl.querySelectorAll('[data-view-skill]').forEach((btn) => {
    const { viewSkillSeat: seatId, viewSkill: slug } = btn.dataset
    btn.onclick = () => openSkillDetailModal(seatId, slug)
    const remove = btn.parentElement.querySelector('[data-hr-rm-skill], [data-modal-rm-skill], [data-drw-rm-skill]')
    if (remove) remove.onclick = () => uninstallSkill(remove, seatId, slug)
  })
  if (ui.activeModal !== 'skill') return
  document.getElementById('btn-close-skill').onclick = closeActiveModal
  const copy = document.getElementById('btn-copy-skill-path')
  if (copy) copy.onclick = copySkillPath
  const remove = document.getElementById('btn-remove-skill')
  if (remove) remove.onclick = () => uninstallSkill(remove, ui.skillDetailSeatId, ui.skillDetailSlug, skillDetailRequest)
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
  if (fInput) bindRichComposer('followup', fInput, seatId)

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

function syncComposerFeedback(target, meetingHint = '') {
  const box = rootEl.querySelector(`[data-composer-box="${target}"]`)
  if (!box) return
  const busy = ui.sendingTarget === target
  const error = ui.composerError?.target === target ? ui.composerError : null
  const button = box.querySelector('.composer-send-btn')
  button.disabled = busy
  button.setAttribute('aria-busy', String(busy))
  button.innerHTML = busy ? '<span class="spin-ring" aria-hidden="true"></span>' : '↑'
  const status = box.querySelector('.composer-feedback, .meeting-target-hint')
  status.classList.toggle('is-error', Boolean(error))
  status.classList.toggle('is-sending', busy)
  status.textContent = busy ? '发送中…' : error?.message || meetingHint
  if (target === 'meeting') {
    document.getElementById('meeting-mention-bar')?.classList.toggle('needs-target', Boolean(error?.missingTarget))
  }
}

function composerError(target, message, missingTarget = false) {
  ui.composerError = { target, message, missingTarget }
  setBanner(message, true)
  syncComposerFeedback(target)
}

// Both Enter and the arrow button use the same transaction. Only a confirmed
// delivery may consume the submitted draft, attachments and one-shot options.
async function sendComposer(target, seatId) {
  if (ui.sendingTarget) {
    if (ui.sendingTarget !== target) composerError(target, '上一条消息正在发送，请稍后再试')
    return
  }
  const draft = getComposerTextarea(target)?.value ?? getComposerDraft(target)
  setComposerDraft(target, draft)
  closeSuggestMenu()
  const files = getComposerAttachments(target)
  if (files.some((file) => file.uploading || !file.absPath)) {
    return composerError(target, '附件正在保存中，请稍后再发送')
  }
  const prompt = draft.trim()
  if (!prompt && !files.length) return composerError(target, '请输入要发送的内容')

  const filePrompt = files.some((file) => !isImageAttachment(file)) ? '请查看附带的文件并按要求处理' : ''
  let method = 'studio.dispatchTask'
  let input
  if (target === 'meeting') {
    const { hasAll, seatIds } = extractMentionedSeatIds(prompt, snapshot.liveSeats)
    if (!seatIds.length) return composerError(target, '请先点选上方 @员工', true)
    const targets = snapshot.liveSeats.filter((ls) => seatIds.includes(ls.seat.id))
    const handoff = computeHandoffToggleState(targets, snapshot.liveSeats, ui.meetingHandoffOverride)
    method = 'studio.meetingSend'
    input = {
      prompt, targetSeatIds: seatIds, broadcastAll: hasAll,
      ...(handoff.hasWorkflowLink ? { autoHandoff: handoff.enabled } : {}),
      quoteMessageId: ui.meetingQuote?.id || null, newSession: ui.meetingNewSession
    }
  } else if (target === 'hr') {
    method = 'studio.delegateToSteward'
    input = {
      instruction: prompt || filePrompt || '请查看我附带的图片并按要求处理人事与技能安排',
      mode: 'general', newSession: ui.newSessionMode
    }
  } else if (target === 'dock') {
    const selected = snapshot.liveSeats.find((ls) => ls.seat.id === seatId)
    if (!selected) return composerError(target, '未找到该员工，请刷新后重试')
    const handoff = computeHandoffToggleState([selected], snapshot.liveSeats, ui.dockHandoffOverride)
    input = {
      seatId, prompt: prompt || filePrompt || '请查看我附带的图片并按岗位职责分析处理',
      ...(handoff.hasWorkflowLink ? { autoHandoff: handoff.enabled } : {}),
      newSession: ui.newSessionMode, focusWindow: false
    }
  } else {
    input = { seatId, prompt: prompt || filePrompt || '请查看我附带的图片并继续分析处理', focusWindow: false }
  }
  const quote = (target === 'dock' || target === 'hr') && ui.employeeQuote?.seatId === seatId
    ? ui.employeeQuote : null
  if (quote) {
    const field = target === 'hr' ? 'instruction' : 'prompt'
    const author = quote.authorName.replace(/\s+/g, ' ')
    input[field] = `引用 ${author}：${stripMarkdownForPreview(quote.content, 260)}\n\n${input[field]}`
  }
  if (files.length) input.attachments = stripAttachmentPreviews(files)

  const epoch = scopeEpoch
  ui.composerError = null
  ui.sendingTarget = target
  setBanner(null)
  syncComposerFeedback(target)
  try {
    const res = await req(method, input)
    const outcome = res.outcome ?? res
    if (res.snapshot) snapshot = res.snapshot
    if (!outcome.delivered || res.failedSeatIds?.length) {
      return composerError(target, outcome.detail || res.message || '发送失败，请稍后重试')
    }

    // Preserve edits and new uploads made while the request was in flight.
    const current = getComposerTextarea(target)?.value ?? getComposerDraft(target)
    setComposerDraft(target, current === draft ? '' : current)
    setComposerAttachments(target, getComposerAttachments(target).filter((file) => !files.includes(file)))
    if (target === 'meeting') {
      ui.meetingHandoffOverride = null
      ui.meetingHandoffTargetKey = ''
      if (ui.meetingQuote?.id === input.quoteMessageId) ui.meetingQuote = null
      ui.meetingNewSession = false
      ui.meetingPinnedBottom = true
    } else if (target === 'followup') {
      if (ui.activeModal === 'answer' && ui.answerSeatId === seatId &&
          !ui.followupDraft && !ui.followupAttachments.length) ui.activeModal = null
    } else {
      if (quote && ui.employeeQuote === quote) ui.employeeQuote = null
      if (ui.selectedSeatId === seatId) resetEmployeeChat()
      if (target === 'dock') ui.dockHandoffOverride = null
      ui.newSessionMode = false
    }
    setBanner(res.message || outcome.detail || '已发送')
  } catch (err) {
    if (epoch !== scopeEpoch || err === staleScope) return
    composerError(target, `发送失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    if (epoch === scopeEpoch) {
      ui.sendingTarget = null
      if (ui.composerError?.target === target) syncComposerFeedback(target)
      else {
        renderDynamic()
        if (target === 'meeting') scrollMeetingFeedToBottom(false)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Orca-Native Composer Features: @ Mentions, / Slash Skills, File Attachments & Voice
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
  if (ui.composerError?.target === targetKey) {
    if (ui.banner === ui.composerError.message) {
      setBanner(null)
    }
    ui.composerError = null
    if (targetKey !== 'meeting') syncComposerFeedback(targetKey)
  }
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
  return list.map(({ id, absPath, relPath, name, mimeType, kind, size }) => ({
    id,
    kind,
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
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

async function ingestComposerFiles(targetKey, files, seatId) {
  const epoch = scopeEpoch
  const batch = []
  const errors = new Set()
  if (files.length > 10) errors.add('一次最多添加 10 个文件，仅处理前 10 个')
  for (const file of Array.from(files).slice(0, 10)) {
    if (!file.size) errors.add('无法添加文件夹或空文件，请选择有内容的文件')
    else if (file.size > 16 * 1024 * 1024) errors.add('单个文件不能超过 16 MB')
    else {
      const item = { name: file.name || '附件', mimeType: file.type, size: file.size, uploading: true }
      batch.push({ file, item })
    }
  }
  if (errors.size) setBanner([...errors].join('。'), true)
  if (!batch.length) return

  // Reserve the whole batch before reading so Send cannot race a partial upload.
  setComposerAttachments(targetKey, [...getComposerAttachments(targetKey), ...batch.map(({ item }) => item)])
  renderAttachmentTrayInPlace(targetKey)
  for (const { file, item } of batch) {
    if (epoch !== scopeEpoch) return
    if (!getComposerAttachments(targetKey).includes(item)) continue
    try {
      const dataBase64 = await readFileAsDataUrl(file)
      if (epoch !== scopeEpoch) return
      if (!getComposerAttachments(targetKey).includes(item)) continue
      if (isImageAttachment(item)) {
        item.previewUrl = dataBase64
        renderAttachmentTrayInPlace(targetKey)
      }
      // Leave room for the envelope under Orca's 64 KiB message limit, and
      // pace requests so the other composer controls can still reach the worker.
      const chunk = 56 * 1024
      const payload = dataBase64.length > chunk ? dataBase64.slice(dataBase64.indexOf(',') + 1) : dataBase64
      let uploadId
      let offset = 0
      while (payload.length - offset > chunk && getComposerAttachments(targetKey).includes(item)) {
        const result = await req('studio.stageAttachmentChunk', {
          ...(uploadId && { uploadId }), offset, dataBase64: payload.slice(offset, offset + chunk)
        })
        uploadId = result.uploadId
        offset += chunk
        await new Promise((resolve) => setTimeout(resolve, 110))
        if (epoch !== scopeEpoch) return
      }
      if (!getComposerAttachments(targetKey).includes(item)) continue
      const saved = await req('studio.saveAttachment', {
        seatId, ...(uploadId && { uploadId }), size: item.size,
        dataBase64: payload.slice(offset), mimeType: item.mimeType, fileName: item.name
      })
      Object.assign(item, saved, { uploading: false })
      if (!isImageAttachment(item)) {
        delete item.previewUrl
        delete item.dataBase64
      }
    } catch (err) {
      if (epoch !== scopeEpoch) return
      setComposerAttachments(targetKey, getComposerAttachments(targetKey).filter((att) => att !== item))
      const detail = err?.message || String(err)
      const reason = /too_large/i.test(`${err?.code} ${detail}`) ? '文件超过插件传输上限，请选择更小的文件'
        : err?.code === 'rate_limited' ? '插件请求过于频繁，请稍后重新添加' : detail
      setBanner(`保存「${item.name}」失败：${reason}`, true)
    }
    renderAttachmentTrayInPlace(targetKey)
  }
}

function transferFiles(data) {
  const files = new Map()
  const add = (file) => {
    if (file) files.set(JSON.stringify([file.name, file.size, file.type, file.lastModified]), file)
  }
  for (const file of data.files || []) add(file)
  for (const item of data.items || []) {
    if (item.kind === 'file') add(item.getAsFile())
  }
  return [...files.values()]
}

function copiesOnlyFiles(text, files) {
  if (!text.trim()) return true
  const names = files.map((file) => file.name).sort()
  const labels = text.trim().split(/\r\n?|\n/, names.length + 1).map((line) => {
    let label = line.trim().replace(/^"(.*)"$/, '$1')
    if (label.startsWith('file://')) {
      try { label = decodeURIComponent(label.replace(/^file:\/\/[^/]*/, '')) } catch { return line }
    }
    return /^(?:[\\/]|[a-z]:[\\/])/i.test(label) ? label.split(/[\\/]/).pop() : label
  }).sort()
  return labels.length === names.length && labels.every((label, idx) => label === names[idx])
}

function isFileDrag(e) {
  return e.dataTransfer?.files?.length || Array.from(e.dataTransfer?.types || []).includes('Files')
}

// A missed file drop must never navigate the plugin iframe.
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    if (type === 'drop') document.querySelectorAll('.composer-box.drag-active').forEach((box) => box.classList.remove('drag-active'))
  })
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
      openHrPage('hr-gh-query')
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

function bindRichComposer(targetKey, textarea, seatId) {
  const onSubmit = () => void sendComposer(targetKey, seatId)
  const sendButton = textarea.closest('.composer-box').querySelector('.composer-send-btn')
  sendButton.onmousedown = (e) => e.preventDefault()
  sendButton.onclick = onSubmit
  if (targetKey === 'meeting') syncMeetingMentionUiInPlace()
  else syncComposerFeedback(targetKey)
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

  textarea.onpaste = (e) => {
    if (!e.clipboardData) return
    const files = transferFiles(e.clipboardData)
    if (!files.length) return
    if (copiesOnlyFiles(e.clipboardData.getData('text/plain'), files)) e.preventDefault()
    void ingestComposerFiles(targetKey, files, seatId)
  }

  const box = textarea.closest('.composer-box')
  box.ondragover = (e) => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    box.classList.add('drag-active')
  }
  box.ondragleave = (e) => {
    if (!box.contains(e.relatedTarget)) box.classList.remove('drag-active')
  }
  box.ondrop = (e) => {
    box.classList.remove('drag-active')
    if (!isFileDrag(e)) return
    e.preventDefault()
    const files = e.dataTransfer.files?.length ? e.dataTransfer.files : transferFiles(e.dataTransfer)
    if (!files.length) return setBanner('无法读取拖入的文件，请选择单个文件或使用附件按钮', true)
    void ingestComposerFiles(targetKey, files, seatId)
  }

  // Toolbar '@' & '/' trigger buttons
  rootEl.querySelectorAll(`[data-trigger-target="${targetKey}"]`).forEach((btn) => {
    btn.onmousedown = (e) => e.preventDefault()
    btn.onclick = () => insertTriggerChar(targetKey, btn.dataset.triggerChar, seatId)
  })

  // File attach button + hidden file picker
  const filePicker = document.getElementById(`file-picker-${targetKey}`)
  rootEl.querySelectorAll(`[data-attach-trigger="${targetKey}"]`).forEach((btn) => {
    btn.onclick = () => filePicker?.click()
  })
  if (filePicker) {
    filePicker.onchange = () => {
      if (filePicker.files?.length) {
        void ingestComposerFiles(targetKey, filePicker.files, seatId)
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
  if (ui.activeModal || ui.activeDrawer !== 'settings' || !selected) return
  const seatId = selected.seat.id

  for (const [id, key] of [['drw-name', 'name'], ['drw-title', 'title'], ['drw-purpose', 'soulPurpose']]) {
    const field = document.getElementById(id)
    if (!field) continue
    field.onblur = async () => {
      const value = field.value.trim()
      if ((!value && key !== 'soulPurpose') || value === selected.seat[key]) return
      snapshot = await req('studio.updateSeat', { seatId, patch: { [key]: value } })
      if (key === 'soulPurpose') {
        setBanner('已保存岗位职责')
      }
      if (!isUserInteractingWithForm()) renderDynamic()
    }
    if (key !== 'soulPurpose') field.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) field.blur()
    }
  }

  const propose = document.getElementById('drw-propose-bot')
  if (propose) {
    propose.onclick = async () => {
      propose.disabled = true
      propose.textContent = '正在发起提议…'
      const res = await req('studio.proposeOfficialBots', { seatIds: [seatId], openProposerChat: true })
      snapshot = res.snapshot
      setBanner(res.message, !res.delivered)
      renderDynamic()
    }
  }

  const bindBot = document.getElementById('drw-bind-bot')
  if (bindBot) {
    bindBot.onchange = async () => {
      const botId = bindBot.value
      if (!botId) return
      const res = await req('studio.bindSeatToOfficialBot', { seatId, botId })
      snapshot = res.snapshot
      syncDefaults(snapshot)
      setBanner(res.message)
      renderDynamic()
    }
  }

  rootEl.querySelectorAll('#drw-add-skill, #drw-goto-hr').forEach((btn) => {
    btn.onclick = () => {
      if (!selected.seat.locked && selected.seat.roleId !== 'hr') ui.equipSeatId = seatId
      openHrPage('hr-gh-query')
    }
  })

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
  if (ui.tab !== 'hr') return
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
  if (ui.selectedSeatId || ui.tab !== 'office') return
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
