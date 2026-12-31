import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type {
  ActiveHandoffLink,
  CompanyState,
  ProjectScopeMeta,
  ProjectScopeState,
  ScopeInput,
  ScopedSeatRuntime,
  ComposerAttachment,
  Department,
  DispatchOutcome,
  EmployeeRule,
  EmployeeSeat,
  HandoffPolicy,
  InstalledAgentCatalog,
  InstalledSkillDetail,
  LiveSeatStatus,
  LiveSeatView,
  SubtaskWorkerView,
  MeetingMessage,
  OfficialBotInfo,
  ProjectSummary,
  StudioSnapshot,
  WorkflowRun,
  WorkflowStep
} from './protocol'
import {
  attachmentOnlyPrompt,
  attachmentPromptLines,
  MAX_ATTACHMENT_BYTES,
  saveComposerAttachment,
  searchWorkspaceFiles,
  StudioVoiceManager
} from './composer-tools'
import {
  buildHrGeneralPrompt,
  projectFence,
  type ProjectPromptContext,
  processHrActionInbox,
  writeHrRosterSnapshot
} from './hr-actions'
import {
  dispatchToOfficialBotScoped,
  dispatchToOfficialBotHomeChat,
  fetchAgentCatalog,
  extractWorktreePath,
  fetchBotWorkList,
  fetchOrchestrationWorkers,
  readWorkerSubtaskOutput,
  type BotWorkItemSummary,
  type OrchestrationWorkerRow,
  fetchOfficialBotChatBySessionId,
  fetchOfficialBots,
  fetchRunningAgentSessions,
  fetchWorktreePs,
  launchStudioChatViaCli,
  normalizeSessionUuid,
  openOfficialBotChat,
  readAgentSessionOutput,
  resolveOrcaExecutable,
  sendToExistingSession,
  stopOrchestrationWorker,
  setCliLogger,
  setOfficialBotModel,
  toOrcaSessionHandle,
  type LiveAgentSessionRow,
  type WorktreePsEntry
} from './orca-cli-bridge'
import {
  assertLocalPath,
  buildProjectMemorySlug,
  detectProjectMemoryLeakLines,
  ensureProjectMemoryFile,
  moveProjectMemoryLeaks,
  readProjectMemoryForHome,
  removeProjectRuleFile,
  saveProjectMemoryForHome,
  writeProjectRuleFile,
  ensureEmployeeHomeFiles,
  employeeRuleSlug,
  installSkillsToHome,
  listInstalledSkillsForHome,
  migrateEmployeeHomeToOfficialBot,
  readDiskRulesForHome,
  readInstalledSkillForHome,
  readMemoryFilesForHome,
  removeEmployeeRuleFile,
  removeSkillFromHome,
  resolveLegacyStudioHomeDir,
  resolveOfficialBotHomeDirById,
  resolveSeatHomeDir,
  saveMemoryMdForHome,
  searchCompanySkills,
  searchOnlineGitHubSkills,
  writeEmployeeRuleFile
} from './skill-hunter'
import { findRoleTemplate, LOOK_PRESETS } from './templates'

const STATE_STORAGE_KEY = 'company_state_v1'
const HALL_FILE_REL = '.orca/company-hall.company-studio.json'
let activeWorkingPollStop: (() => void) | null = null
let activeVoiceManager: StudioVoiceManager | null = null

const FIXED_HR_DEPT_ID = 'fixed_hr_room'
const FIXED_HR_SEAT_ID = 'fixed_hr_seat'

// Keep mention boundaries and name precedence in sync with ui/office-views.js.
export function extractMeetingMentionTargets(text: string,
  seats: readonly Pick<EmployeeSeat, 'id' | 'name' | 'locked' | 'roleId'>[], broadcastAll = false) {
  const matched = new Set<string>()
  let hasAll = broadcastAll
  const names = seats.map(({ id, name }) => ({ id, name: name.toLowerCase() }))
    .filter((s) => s.name).sort((a, b) => b.name.length - a.name.length)
  // Require a boundary before @ and never split an ASCII identifier after a name.
  for (const match of text.matchAll(/(?:^|(?![_@])[\s\p{P}])@([^\s@，。！？,!?：:、；;()（）\[\]【】]+)/gu)) {
    const token = match[1].toLowerCase()
    const fits = (name: string) => token.startsWith(name) && !/^\w/.test(token.slice(name.length))
    const all = ['全员', 'all'].find(fits)
    const seat = all ? undefined : names.find((s) => fits(s.name))
    if (all) hasAll = true
    if (seat) matched.add(seat.id)
  }
  if (hasAll) {
    for (const seat of seats) if (!seat.locked && seat.roleId !== 'hr') matched.add(seat.id)
  }
  return { hasAll, seatIds: [...matched] }
}

// Keep worker and standalone panel previews identical, including legacy flattened replies.
export function stripMarkdownForPreview(raw: string | null | undefined, maxLen = 260) {
  const text = String(raw ?? '')
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[ \t]*\r?$|(?![\s\S]))/gm,
      (_, marker, code: string) => code.length > 100 ? ' [代码片段] ' : code)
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

function isSilentBotReply(text: string | null | undefined): boolean {
  const t = String(text ?? '').trim()
  return !t || /^NO_REPLY$/i.test(t)
}

function meetingBossId(prefix = 'meeting_boss') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

function appendMeetingMessage(state: CompanyState, msg: MeetingMessage): CompanyState {
  if (msg.kind === 'employee_report' && isSilentBotReply(msg.content)) return state
  const feed = Array.isArray(state.meetingFeed) ? [...state.meetingFeed] : []
  const recent = feed.slice(-40)
  const trimmed = msg.content.trim()
  if (
    (msg.dedupKey && recent.some((item) => item.dedupKey === msg.dedupKey)) ||
    (msg.kind === 'employee_report' &&
      trimmed &&
      recent.some(
        (item) =>
          item.kind === 'employee_report' &&
          item.seatId === msg.seatId &&
          item.content.trim() === trimmed
      ))
  ) {
    return state
  }
  feed.push(JSON.parse(JSON.stringify(msg)) as MeetingMessage)
  return { ...state, meetingFeed: feed.slice(-240) }
}

function meetingUnreadCount(state: CompanyState): number {
  return (state.meetingFeed ?? []).filter((m) => m.unread).length
}

function createFixedHrDepartment(): Department {
  return {
    id: FIXED_HR_DEPT_ID,
    name: '人事中心',
    accent: '#229662',
    rugTint: '#e5f5ec',
    order: 0,
    capacity: 1,
    locked: true
  }
}

function createFixedHrSeat(): EmployeeSeat {
  return {
    id: FIXED_HR_SEAT_ID,
    bindingKind: 'studio-agent',
    name: '安人事',
    title: '人事 · 技能与规则官',
    roleId: 'hr',
    locked: true,
    departmentId: FIXED_HR_DEPT_ID,
    seatIndex: 0,
    agent: 'antigravity',
    model: null,
    effort: null,
    projectId: null,
    handoffPolicy: 'report_to_boss',
    nextSeatId: null,
    soulPurpose:
      '你是公司的全能人事总管与组织制度官，不参与具体业务开发流水线；老板让你做什么人事/组织工作（招人并自动建部门配齐 GitHub 技能包、调岗改模型、连工作流、搜技能、定规则或提供团队建议），你都直接落实执行。',
    look: {
      outfitColor: '#6ec49e',
      chairColor: '#5eb58f',
      hairColor: '#4f3a2c',
      hairStyle: 'bun',
      accessory: 'none'
    },
    rules: []
  }
}

function ensureFixedHrPresence(state: CompanyState): CompanyState {
  const hasFixedDept = state.departments.some((d) => d.id === FIXED_HR_DEPT_ID || d.locked)
  const departments = hasFixedDept
    ? state.departments.map((d) =>
        d.id === FIXED_HR_DEPT_ID || d.locked ? { ...d, capacity: 1, locked: true } : d
      )
    : [createFixedHrDepartment(), ...state.departments.map((d, idx) => ({ ...d, order: idx + 1 }))]

  const fixedDept = departments.find((d) => d.id === FIXED_HR_DEPT_ID || d.locked)!
  const hasHrSeat = state.seats.some(
    (s) => s.id === FIXED_HR_SEAT_ID || s.locked || s.roleId === 'hr'
  )
  const seats = hasHrSeat
    ? state.seats.map((s) =>
        s.id === FIXED_HR_SEAT_ID || s.locked || s.roleId === 'hr'
          ? { ...s, locked: true, roleId: 'hr', departmentId: fixedDept.id, seatIndex: 0 }
          : s
      )
    : [{ ...createFixedHrSeat(), departmentId: fixedDept.id }, ...state.seats]

  return { ...state, departments, seats }
}

function createDefaultState(companyName = 'AI 工作室'): CompanyState {
  return ensureFixedHrPresence({
    version: 1,
    companyName,
    activeProjectId: null,
    departments: [],
    seats: [],
    runs: [],
    updatedAt: Date.now()
  })
}

function clampCapacity(val: unknown): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return 2
  return Math.max(1, Math.min(6, Math.floor(n)))
}

function findFirstOpenSlot(
  departments: readonly Department[],
  seats: readonly EmployeeSeat[],
  preferredDeptId?: string
): { departmentId: string; seatIndex: number } | null {
  const ordered = preferredDeptId
    ? [
        ...departments.filter((d) => d.id === preferredDeptId),
        ...departments.filter((d) => d.id !== preferredDeptId)
      ]
    : [...departments]

  for (const dept of ordered) {
    if (dept.locked) continue
    const capacity = clampCapacity(dept.capacity)
    for (let idx = 0; idx < capacity; idx += 1) {
      if (!seats.some((s) => s.departmentId === dept.id && s.seatIndex === idx)) {
        return { departmentId: dept.id, seatIndex: idx }
      }
    }
  }
  return null
}

function policyLabel(policy: HandoffPolicy): string {
  if (policy === 'report_to_boss') return '先向老板汇报并等待老板审批'
  if (policy === 'auto_handoff') return '完成后直交下一棒'
  return '抄送老板并直交下一棒'
}

function resolveModelSelection(
  catalog: readonly InstalledAgentCatalog[],
  agentId: string,
  requestedModel?: string | null,
  requestedEffort?: string | null
): { agent: string; model: string | null; effort: string | null } {
  const agentEntry = catalog.find((a) => a.id === agentId) ?? catalog[0]
  if (!agentEntry || agentEntry.models.length === 0) {
    return {
      agent: agentEntry?.id || agentId || 'antigravity',
      model: requestedModel?.trim() || null,
      effort: requestedEffort?.trim() || null
    }
  }
  const modelEntry =
    (requestedModel ? agentEntry.models.find((m) => m.id === requestedModel) : undefined) ??
    agentEntry.models.find((m) => m.isDefault) ??
    agentEntry.models[0]

  const validEffort =
    requestedEffort && modelEntry.efforts.some((e) => e.value === requestedEffort)
      ? requestedEffort
      : modelEntry.defaultEffort &&
          modelEntry.efforts.some((e) => e.value === modelEntry.defaultEffort)
        ? modelEntry.defaultEffort
        : (modelEntry.efforts[0]?.value ?? null)

  return {
    agent: agentEntry.id,
    model: modelEntry.id,
    effort: validEffort
  }
}

function formatModelDisplay(
  catalog: readonly InstalledAgentCatalog[],
  seat: EmployeeSeat
): string {
  const ag = catalog.find((a) => a.id === seat.agent)
  const mod = seat.model ? ag?.models.find((m) => m.id === seat.model) : undefined
  const modelText = mod?.label || seat.model || ag?.name || seat.agent
  if (seat.effort) {
    const ef = mod?.efforts.find((e) => e.value === seat.effort)
    return `${modelText} · ${ef?.label || seat.effort}`
  }
  return modelText
}

function handoffInstruction(override: boolean | null | undefined, next: EmployeeSeat | null): string {
  if (override === false) {
    return '⚠️ 本次任务老板已临时关闭自动交接：完成后只直接向老板汇报结果，严禁主动发消息或交接给下一棒同事。'
  }
  return override && next
    ? `本次任务完成后由工作室自动交接给下一棒同事「${next.name}」，请在回复中写清交接要点，无需另行发消息。`
    : ''
}

const REPLY_HANDOFF_RE =
  /^\s*\[\[HANDOFF\s*[:：]\s*@?([^\]|｜\r\n]+?)(?:\s*[|｜]\s*([^\]\r\n]*?))?\s*\]\]\s*$/gim

export function extractReplyHandoffs(
  rawReply: string,
  seats: readonly Pick<EmployeeSeat, 'id' | 'name' | 'title'>[],
  fromSeatId: string
): { cleanText: string; handoffs: { targetSeatId: string; note: string }[] } {
  const handoffs: { targetSeatId: string; note: string }[] = []
  const seen = new Set<string>()
  const norm = (s: string) => s.trim().toLowerCase()
  const cleaned = String(rawReply || '')
    .replace(REPLY_HANDOFF_RE, (full, rawTarget: string, rawNote?: string) => {
      const targetKey = norm(rawTarget || '')
      if (!targetKey || targetKey === '同事姓名') return full
      const matched =
        seats.find((s) => s.id !== fromSeatId && norm(s.name) === targetKey) ??
        seats.find((s) => s.id !== fromSeatId && norm(s.title) === targetKey)
      if (!matched) return full
      if (!seen.has(matched.id)) {
        seen.add(matched.id)
        handoffs.push({ targetSeatId: matched.id, note: String(rawNote || '').trim() })
      }
      return ''
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { cleanText: cleaned || String(rawReply || '').trim(), handoffs }
}

function attachmentSummary({ name, absPath, kind }: ComposerAttachment) {
  return { name, absPath, kind }
}

export function buildDispatchPrompt(input: ProjectPromptContext & {
  seat: EmployeeSeat
  departmentName: string
  homeDir: string
  nextSeat: EmployeeSeat | null
  colleagues?: readonly Pick<EmployeeSeat, 'id' | 'name' | 'title'>[]
  autoHandoffOverride?: boolean | null
  taskTitle: string
  prompt: string
  upstreamSummary?: string
  bossFeedback?: string
  attachments?: readonly ComposerAttachment[]
  installedSkills?: readonly string[]
  workspaceRoot?: string | null
}): string {
  const enabledRules = (input.seat.rules ?? []).filter((r) => r.enabled)
  const projectRules = enabledRules.filter((r) => r.ruleScope === 'project')
  const globalRules = enabledRules.filter((r) => r.ruleScope !== 'project')
  const reportOnly = input.autoHandoffOverride === false
  const policy = reportOnly
    ? '本次任务完成后仅直接向老板汇报（已临时关闭自动交接）'
    : input.autoHandoffOverride && input.nextSeat
      ? '本次任务完成后自动交接给下一棒'
      : policyLabel(input.seat.handoffPolicy)
  const projectPrefix = input.scopeMeta?.workspaceName || '工作室'
  const colleagueNames = (input.colleagues ?? [])
    .filter((c) => c.id !== input.seat.id)
    .map((c) => c.name)
  const lines = [
    `[${projectPrefix}] ${input.taskTitle}`,
    `【AI 公司工作室派活】${input.taskTitle}`,
    `岗位：${input.departmentName} · ${input.seat.title}（${input.seat.name}）`,
    ...projectFence(input),
    `专属目录：${input.homeDir}`,
    ...(input.workspaceRoot ? [`项目根目录：${input.workspaceRoot}`] : []),
    `完工策略：${policy}`,
    reportOnly
      ? '下一棒：本次仅向老板汇报'
      : input.nextSeat
        ? `默认下一棒同事：${input.nextSeat.name}（${input.nextSeat.title}）`
        : '默认下一棒：直接向老板汇报（老板若临时指定找其他同事对接或交接，以老板指令为准）',
    '',
    '## 岗位职责',
    input.seat.soulPurpose
  ]
  if (projectRules.length > 0) {
    lines.push(
      '',
      `## 本项目专属规则（仅适用于 ${projectPrefix}）`,
      ...projectRules.map((r, idx) => `${idx + 1}. 【${r.title}】${r.content.trim()}`)
    )
  }
  if (globalRules.length > 0) {
    lines.push(
      '',
      '## 必须严格遵守的岗位规则（全公司通用，由安人事安装）',
      ...globalRules.map((r, idx) => `${idx + 1}. 【${r.title}】${r.content.trim()}`)
    )
  }

  // Detect explicit /skill-slug commands matching installed skills
  const invokedSlugs: string[] = []
  const installedSet = new Set((input.installedSkills ?? []).map((s) => s.toLowerCase()))
  const slashMatches = input.prompt.match(/(?:^|\s)\/([a-zA-Z0-9._-]+)/g) ?? []
  for (const m of slashMatches) {
    const slug = m.trim().slice(1)
    if (installedSet.has(slug.toLowerCase()) && !invokedSlugs.includes(slug)) {
      invokedSlugs.push(slug)
    }
  }
  if (invokedSlugs.length > 0) {
    lines.push(
      '',
      '## 老板指定的专业技能（请先阅读对应 SKILL.md 再执行）',
      ...invokedSlugs.map(
        (slug) => `- \`/${slug}\` → 请先读取 \`${path.join(input.homeDir, 'skills', slug, 'SKILL.md')}\``
      )
    )
  }

  lines.push('', '## 本次任务要求', input.prompt)

  lines.push(...attachmentPromptLines(input.attachments))

  if (input.upstreamSummary) lines.push('', '## 上游交付摘要', input.upstreamSummary)
  if (input.bossFeedback) lines.push('', '## 老板修改意见', input.bossFeedback)
  lines.push(
    '',
    '## 交付规范',
    '1. 严格按岗位职责与上述岗位规则执行，涉及代码请基于当前项目真实文件分析或实现；若包含 @文件路径 或附件请务必读取查看。',
    reportOnly
      ? '2. 完成后向老板分点总结核心产出与关键文件路径。'
      : '2. 完成后用清晰的分点总结核心产出、关键文件路径与下一棒建议。',
    ...(!reportOnly && colleagueNames.length > 0
      ? [
          `3. **当前项目内自由对接同事**：只要在当前项目内需要找任意同事对接协作，或老板命令你把产出/整改清单/任务交接给某位同事（可对接同事：${colleagueNames.join('、')}），不受默认下一棒配置限制，**直接执行、绝不要拒绝或让老板自己点转发**！只需在回复最末尾另起一行写 \`[[HANDOFF:同事姓名|给对方的一句话说明]]\`（可写多行对接多人），工作室会立刻自动派发到对方在当前项目的专属会话并亮起交接连线，同时严格隔离在当前项目内绝不串台。`
        ]
      : [])
  )
  const instruction = handoffInstruction(input.autoHandoffOverride, input.nextSeat)
  if (instruction) lines.push(instruction)
  return lines.join('\n')
}

function mergeSeatRulesWithDisk(
  stored: readonly EmployeeRule[] = [],
  disk: readonly EmployeeRule[] = []
): { merged: EmployeeRule[]; changed: boolean } {
  const bySlug = new Map<string, EmployeeRule>()
  for (const r of stored) bySlug.set(r.slug, r)
  let changed = false
  for (const d of disk) {
    if (!bySlug.has(d.slug)) {
      bySlug.set(d.slug, d)
      changed = true
    }
  }
  return { merged: [...bySlug.values()], changed }
}

function buildWorkflowSteps(
  state: CompanyState,
  startSeatId?: string,
  explicitSeatIds?: readonly string[]
): WorkflowStep[] {
  const deptById = new Map(state.departments.map((d) => [d.id, d]))
  const seatById = new Map(state.seats.map((s) => [s.id, s]))
  const orderedIds: string[] = []

  if (Array.isArray(explicitSeatIds) && explicitSeatIds.length > 0) {
    for (const id of explicitSeatIds) {
      if (seatById.has(id) && orderedIds.length < 16) orderedIds.push(id)
    }
  } else if (startSeatId) {
    const visited = new Set<string>()
    let cursor: string | null = startSeatId
    while (cursor && !visited.has(cursor) && orderedIds.length < 12) {
      visited.add(cursor)
      const seat = seatById.get(cursor)
      if (!seat) break
      orderedIds.push(seat.id)
      cursor = seat.nextSeatId
    }
  }

  return orderedIds.map((id, idx) => {
    const seat = seatById.get(id)!
    const dept = deptById.get(seat.departmentId)
    return {
      id: `step_${idx + 1}_${seat.id}`,
      seatId: seat.id,
      employeeName: seat.name,
      departmentName: dept?.name ?? '未分配隔间',
      title: seat.title,
      policyAtStart: seat.handoffPolicy,
      status: idx === 0 ? 'in_progress' : 'pending',
      ...(idx === 0 ? { startedAt: Date.now() } : {})
    }
  })
}

export function normalizePathKey(p: string): string {
  return path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export const makeWorkspaceScopeKey = (p: string) => 'ws:' + normalizePathKey(p)
const runtimeKey = (scopeKey: string, seatId: string) => `${scopeKey}::${seatId}`
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const defaultMeta: ProjectScopeMeta = {
  scopeKey: 'default', projectId: null, workspaceId: null, workspaceName: '默认工作区', workspacePath: ''
}
type Company = CompanyState & { version: 2; scopes: Record<string, ProjectScopeState>; companyRevision: number }
type ScopeTarget = { scopeKey?: string | null; workspaceId?: string | null; projectId?: string | null }

export function isBotHomePath(p: string): boolean {
  return Boolean(p && /(?:^|\/)\.orca\/bots(?:\/|$)/.test(normalizePathKey(p)))
}

function profile(seat: EmployeeSeat): EmployeeSeat {
  const { activeSessionId, lastReplyText, lastReplyAt, lastAutoHandoffAt, hasUnreadReply,
    pendingAutoHandoffOverride, projectId, workspaceId, ...shared } = seat
  shared.rules = (shared.rules ?? [])
    .filter((r) => r.ruleScope !== 'project')
    .map((r) => ({ ...r, ruleScope: 'global' as const }))
  if (seat.bindingKind === 'orca-bot') {
    shared.botHomePath ??= shared.workspacePath ?? null
    shared.botFolderWorkspaceId ??= workspaceId?.startsWith('folder:') ? workspaceId : null
    delete shared.workspacePath
  }
  return shared
}

function runtimeOf(seat: Partial<EmployeeSeat>, previous?: ScopedSeatRuntime): ScopedSeatRuntime {
  const silent = isSilentBotReply(seat.lastReplyText)
  return {
    ...previous,
    sessionId: seat.activeSessionId ?? null,
    lastReplyText: silent ? null : seat.lastReplyText!,
    lastReplyAt: silent ? null : seat.lastReplyAt ?? null,
    hasUnreadReply: !silent && Boolean(seat.hasUnreadReply),
    lastAutoHandoffAt: seat.lastAutoHandoffAt ?? null,
    pendingAutoHandoffOverride: seat.pendingAutoHandoffOverride ?? null
  }
}

function emptyScope(meta: ProjectScopeMeta): ProjectScopeState {
  return { meta, meetingFeed: [], runs: [], seatRuntime: {}, seatRules: {}, updatedAt: Date.now() }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  await activateStudio(orca, { launchStudioChatViaCli, sendToExistingSession, fetchRunningAgentSessions,
    fetchWorktreePs, fetchOfficialBots, fetchAgentCatalog, readAgentSessionOutput, fetchOfficialBotChatBySessionId })
}

export async function activateStudio(orca: OrcaWorkerApi, sessions: {
  launchStudioChatViaCli: typeof launchStudioChatViaCli
  sendToExistingSession: typeof sendToExistingSession
  fetchRunningAgentSessions: typeof fetchRunningAgentSessions
  fetchWorktreePs?: typeof fetchWorktreePs
  fetchOfficialBots?: typeof fetchOfficialBots
  fetchAgentCatalog?: typeof fetchAgentCatalog
  dispatchToOfficialBotScoped?: typeof dispatchToOfficialBotScoped
  openOfficialBotChat?: typeof openOfficialBotChat
  fetchOfficialBotChatBySessionId?: typeof fetchOfficialBotChatBySessionId
  readAgentSessionOutput?: typeof readAgentSessionOutput
  fetchOrchestrationWorkers?: typeof fetchOrchestrationWorkers
  stopOrchestrationWorker?: typeof stopOrchestrationWorker
  fetchBotWorkList?: typeof fetchBotWorkList
  readWorkerSubtaskOutput?: typeof readWorkerSubtaskOutput
}) {
  setCliLogger((msg) => orca.log(msg))
  const voiceManager = new StudioVoiceManager()
  activeVoiceManager = voiceManager

  let company!: Company
  const sessionOwnerIndex = new Map<string, { scopeKey: string; seatId: string }>()
  // Scope operations may overlap. Company edits wait for earlier operations across all projects.
  const tails = new Map<string, Promise<void>>()
  let sharedTail = Promise.resolve()
  let storageTail = Promise.resolve()
  function schedule<T>(key: string | null, work: () => Promise<T>): Promise<T> {
    const pending = key ? [sharedTail, tails.get(key)] : [sharedTail, ...tails.values()]
    const job = Promise.all(pending).then(work)
    const tail = job.then(() => {}, () => {})
    if (key) tails.set(key, tail)
    else sharedTail = tail
    return job
  }

  function persist() {
    const snapshot = clean(company)
    const write = storageTail.then(() => orca.storage.set(STATE_STORAGE_KEY, snapshot as unknown as JsonValue))
    storageTail = write.then(() => {}, () => {})
    return write
  }
  let cachedWorktrees: WorktreePsEntry[] = []
  let cachedBots: OfficialBotInfo[] = []
  let cachedCatalog: InstalledAgentCatalog[] = []
  let cachedSessions: LiveAgentSessionRow[] = []
  let cachedWorkers: OrchestrationWorkerRow[] = []
  let cachedBotWorkByBot = new Map<string, BotWorkItemSummary[]>()
  let knownScopes = new Map<string, ProjectScopeMeta>()
  const subtaskActivityByDispatch = new Map<string, string>()
  type SeenSubtask = SubtaskWorkerView & { seatId: string }
  const seenSubtasksByScope = new Map<string, Map<string, SeenSubtask>>()
  const lastSubtaskSig = new Map<string, string>()
  const awaitingParentUntil = new Map<string, number>()
  let subtaskTail = Promise.resolve()
  // Shared by all projects, manual refreshes and modal reads on this host.
  function serialSubtaskCli<T>(work: () => Promise<T>) {
    const job = subtaskTail.then(work)
    subtaskTail = job.then(() => {}, () => {})
    return job
  }
  const readSubtask = (st: SubtaskWorkerView) => serialSubtaskCli(() =>
    (sessions.readWorkerSubtaskOutput ?? readWorkerSubtaskOutput)(st.dispatchId, st.sessionId))
  let workerListAvailable = true
  const unavailableBots = new Set<string>()
  let pollGraceUntil = 0
  let cliWarning: string | null = null
  let lastMetadataFetchAt = 0
  let metadataWarning: string | null = null
  let inflightMetadata: Promise<void> | null = null
  let lastCliFetchAt = 0
  let inflightCliRefresh: Promise<void> | null = null
  let workingPollTimer: ReturnType<typeof setInterval> | null = null
  let pollInFlight = false
  const recentlyDispatchedBots = new Map<string, number>()
  const previousSessionState = new Map<string, string>()
  const optimisticWorkingUntil = new Map<string, number>()
  const activeTaskNoteBySeat = new Map<string, string>()
  const lastBroadcastSig = new Map<string, string>()
  // A freshly opened editor can paint the last complete projection for this exact key immediately.
  // Only shared settings and the matching scope may supply its first frame.
  const recentSnapshots = new Map<string, StudioSnapshot>()

  function canUseSessionForScope(sessionId: string, scopeKey: string, seatId: string) {
    const uuid = normalizeSessionUuid(sessionId)
    if (!uuid || uuid === 'home') return false
    const owner = sessionOwnerIndex.get(uuid)
    if (!owner || (owner.scopeKey === scopeKey && owner.seatId === seatId)) return true
    orca.log(`项目隔离拒绝跨作用域复用会话：${scopeKey} / ${seatId}`)
    return false
  }

  function rebuildSessionOwnerIndex(state: Company) {
    sessionOwnerIndex.clear()
    const entries = Object.entries(state.scopes).flatMap(([scopeKey, scope]) =>
      Object.entries(scope.seatRuntime).map(([seatId, rt]) => ({ scopeKey, seatId, rt,
        created: rt.sessionCreatedAt ?? rt.lastDispatchedAt ?? Infinity })))
    let repaired = false
    for (const { scopeKey, seatId, rt } of entries.sort((a, b) => a.created - b.created)) {
      if (!rt.sessionId) continue
      if (!canUseSessionForScope(rt.sessionId, scopeKey, seatId)) {
        state.scopes[scopeKey].seatRuntime[seatId] = runtimeOf({})
        repaired = true
        continue
      }
      sessionOwnerIndex.set(normalizeSessionUuid(rt.sessionId)!, { scopeKey, seatId })
    }
    return repaired
  }

  function clearScopedSession(scopeKey: string, seatId: string): boolean {
    const scope = company.scopes[scopeKey]
    const rt = scope?.seatRuntime[seatId]
    const key = runtimeKey(scopeKey, seatId)
    optimisticWorkingUntil.delete(key)
    activeTaskNoteBySeat.delete(key)
    if (!rt) return false
    const hadSession = Boolean(rt.sessionId)
    const uuid = normalizeSessionUuid(rt.sessionId)
    if (uuid) {
      const owner = sessionOwnerIndex.get(uuid)
      if (owner && owner.scopeKey === scopeKey && owner.seatId === seatId) {
        sessionOwnerIndex.delete(uuid)
      }
      previousSessionState.delete(uuid)
      awaitingParentUntil.delete(uuid)
    }
    rt.sessionId = null
    rt.sessionCreatedAt = null
    rt.pendingAutoHandoffOverride = null
    rt.stopRequested = false
    rt.activeHandoffFromSeatId = null
    return hadSession
  }

  function findSessionForScopedSeat(scopeKey: string, seatId: string, rt?: ScopedSeatRuntime) {
    if (!rt?.sessionId || !canUseSessionForScope(rt.sessionId, scopeKey, seatId)) return undefined
    const uuid = normalizeSessionUuid(rt.sessionId)
    return cachedSessions.find((s) => normalizeSessionUuid(s.orcaSessionId) === uuid)
  }

  const stopWorkingPoll = () => {
    if (workingPollTimer) clearInterval(workingPollTimer)
    workingPollTimer = null
    activeWorkingPollStop = null
  }

  const syncHrActionsIfAny = async (
    scopeKey: string, legacy = false
  ): Promise<boolean> => {
    const state = projectState(scopeKey)
    const hrSeat = state.seats.find((s) => s.locked || s.roleId === 'hr')
    if (!hrSeat) return false
    const { employeesRoot } = await readSettings()
    const root = resolveSeatHomeDir(hrSeat, employeesRoot)
    const hrHomeDir = legacy ? root : hrProjectHome(root, scopeKey)
    const res = await processHrActionInbox({
      hrHomeDir,
      state,
      catalog: cachedCatalog,
      employeesRoot,
      log: (msg) => orca.log(msg)
    })
    if (res.changed) {
      const hrMsgState =
        res.summaryLines && res.summaryLines.length > 0
          ? appendMeetingMessage(
              { ...res.state, meetingFeed: state.meetingFeed },
              {
                id: `meeting_hr_${Date.now().toString(36)}`,
                kind: 'system',
                createdAt: Date.now(),
                seatId: hrSeat.id,
                authorName: hrSeat.name,
                authorTitle: hrSeat.title,
                authorColor: hrSeat.look?.outfitColor,
                departmentName: '人事中心',
                isOfficialBot: hrSeat.bindingKind === 'orca-bot',
                content: `🎉 安人事已自动同步组织变更：\n${res.summaryLines.map((l) => `- ${l}`).join('\n')}`,
                dedupKey: `hr:${res.summaryLines.join('|').slice(0, 120)}`,
                unread: false,
                decisionState: 'acknowledged'
              }
            )
          : { ...res.state, meetingFeed: state.meetingFeed }
      await saveState(scopeKey, hrMsgState, true)
      return true
    }
    return false
  }

  function hrProjectHome(root: string, scopeKey: string) {
    return path.join(root, 'hr-projects', buildProjectMemorySlug(scopeKey))
  }

  const autoLinkOfficialBots = async (
    scopeKey: string, state: CompanyState
  ): Promise<{ state: CompanyState; linked: string[] }> => {
    if (cachedBots.length === 0) {
      return { state, linked: [] }
    }
    const { employeesRoot } = await readSettings()
    const usedBotIds = new Set(
      state.seats
        .filter((s) => s.bindingKind === 'orca-bot' && s.botId)
        .map((s) => s.botId!)
    )
    const norm = (s: string) => s.trim().toLowerCase()
    let changed = false
    const linked: string[] = []
    const nextSeats: EmployeeSeat[] = []

    for (const seat of state.seats) {
      // Keep existing official bot's real homePath / workspaceId fresh AND self-heal legacy skill migration!
      if (seat.bindingKind === 'orca-bot' && seat.botId) {
        const liveBot = cachedBots.find(
          (b) => b.id === seat.botId
        )
        const realBotHome = liveBot?.homePath ?? seat.botHomePath ?? await resolveOfficialBotHomeDirById(seat.botId)
        const nextWsId = liveBot?.workspaceId ?? seat.botFolderWorkspaceId
        let seatChanged = false
        let updated: EmployeeSeat = seat

        if (
          (liveBot && (liveBot.id !== seat.botId || liveBot.name !== seat.botName)) ||
          realBotHome !== seat.botHomePath ||
          nextWsId !== seat.botFolderWorkspaceId
        ) {
          updated = {
            ...updated,
            botId: liveBot?.id ?? seat.botId,
            botName: liveBot?.name ?? seat.botName,
            botHomePath: realBotHome,
            botFolderWorkspaceId: nextWsId
          }
          seatChanged = true
        }

        // One-time retroactive migration (v2: symlink-safe): copy legacy studio skills/rules into realBotHome
        if (realBotHome && updated.migratedLegacyToBot !== 2) {
          const legacyHome = resolveLegacyStudioHomeDir(updated, employeesRoot)
          await migrateEmployeeHomeToOfficialBot(legacyHome, realBotHome, updated).catch(() => {})
          // Also check stray ~/.orca/bots/<name> if an earlier run guessed the folder by name
          const guessedBotHome = path.join(os.homedir(), '.orca', 'bots', updated.botName || updated.name)
          if (path.resolve(guessedBotHome).toLowerCase() !== path.resolve(realBotHome).toLowerCase()) {
            await migrateEmployeeHomeToOfficialBot(guessedBotHome, realBotHome, updated).catch(() => {})
          }
          updated = { ...updated, migratedLegacyToBot: 2 }
          seatChanged = true
        }

        if (seatChanged) changed = true
        nextSeats.push(updated)
        continue
      }

      // Auto-promote studio-agent seat when a matching official Bot exists in Orca's left Bots list!
      const match = cachedBots.find(
        (b) => !usedBotIds.has(b.id) && norm(b.name) === norm(seat.name)
      )
      if (!match) {
        nextSeats.push(seat)
        continue
      }

      const realBotHome = match.homePath ?? (await resolveOfficialBotHomeDirById(match.id))
      if (!realBotHome) {
        // Wait until Orca finishes writing ~/.orca/bots/<folder>/bot.json so we migrate to the exact real folder!
        nextSeats.push(seat)
        continue
      }

      usedBotIds.add(match.id)
      const oldHome = resolveSeatHomeDir(seat, employeesRoot)
      const promotedSeat: EmployeeSeat = {
        ...seat,
        bindingKind: 'orca-bot',
        botId: match.id,
        botName: match.name,
        botHomePath: realBotHome,
        botFolderWorkspaceId: match.workspaceId ?? null,
        activeSessionId: null,
        migratedLegacyToBot: 2
      }
      await migrateEmployeeHomeToOfficialBot(oldHome, realBotHome, promotedSeat).catch(() => {})
      if (seat.model || seat.agent) {
        void setOfficialBotModel({
          botNameOrId: match.name,
          agent: seat.agent,
          model: seat.model,
          effort: seat.effort
        }).catch(() => {})
      }
      linked.push(match.name)
      changed = true
      nextSeats.push(promotedSeat)
    }

    if (!changed) return { state, linked }
    const saved = await saveState(scopeKey, { ...state, seats: nextSeats })
    return { state: saved, linked }
  }

  async function syncCompany(scopeKey: string) {
    const changed = new Set<string>()
    // Unscoped V1 actions are consumed once in their original scope. V2 writes to separate inboxes.
    const legacyKey = company.lastHrDispatchScopeKey || Object.keys(company.scopes)[0] || scopeKey
    if (company.scopes[legacyKey] && await syncHrActionsIfAny(legacyKey, true)) changed.add(legacyKey)
    for (const key of Object.keys(company.scopes)) {
      if (await syncHrActionsIfAny(key)) changed.add(key)
    }
    const linked = await autoLinkOfficialBots(scopeKey, projectState(scopeKey))
    await hydrateSeatsWithRealModels(scopeKey, linked.state)
    return changed
  }

  let sampleOffset = 0
  function pickSamples(keys: string[]) {
    const noted = new Set([...cachedBotWorkByBot.values()].flatMap((items) =>
      items.filter((item) => item.progressNote?.trim()).map((item) => item.dispatchId)))
    const ids = keys.flatMap((key) => [...resolveActiveSubtasksForScope(key).values()].flat()
      .map((t) => t.dispatchId).filter((id) => !noted.has(id)))
    const start = sampleOffset % (ids.length || 1)
    sampleOffset = start + 4
    return new Set([...ids.slice(start), ...ids.slice(0, start)].slice(0, 4))
  }

  async function pollScope(scopeKey: string, manual = false, samples = pickSamples([scopeKey])) {
    const scope = company.scopes[scopeKey]
    const subtasksBySeat = resolveActiveSubtasksForScope(scopeKey)
    const state = projectState(scopeKey)
    let stateWithFeed = state
    let anyBusy = subtasksBySeat.size > 0
    let addedCount = 0
    let changed = false
    const autoHandoffQueue: {
      scopeKey: string
      fromSeat: EmployeeSeat
      targetSeatId: string
      note: string
      summary: string
      explicit: boolean
    }[] = []
    for (const seat of state.seats) {
      const seatSubtasks = subtasksBySeat.get(seat.id) ?? []
      for (const st of seatSubtasks) {
        if (!samples.delete(st.dispatchId)) continue
        const output = await readSubtask(st).catch(() => null)
        if (!output?.ok) continue
        const latest = output.turns.filter((t) => t.role !== 'user').at(-1)?.text || output.text
        const note = stripMarkdownForPreview(latest, 110)
        if (note && note !== subtaskActivityByDispatch.get(st.dispatchId)) {
          subtaskActivityByDispatch.set(st.dispatchId, note)
          st.activityText = note
          changed = true
        }
      }
      const rt = scope.seatRuntime[seat.id]
      const id = rt?.sessionId
      if (!id || !canUseSessionForScope(id, scopeKey, seat.id)) continue
      const uuid = normalizeSessionUuid(id)!
      if (seatSubtasks.length) awaitingParentUntil.set(uuid, Date.now() + 90000)
      if ((awaitingParentUntil.get(uuid) ?? 0) > Date.now()) anyBusy = true
      else awaitingParentUntil.delete(uuid)
      if (!workerListAvailable || (seat.botName && unavailableBots.has(seat.botName))) {
        anyBusy = true
        continue
      }
      const key = runtimeKey(scopeKey, seat.id)
      const session = findSessionForScopedSeat(scopeKey, seat.id, rt)
      const prev = previousSessionState.get(uuid)
      if (session) previousSessionState.set(uuid, session.state)
      if (prev !== session?.state && session) changed = true
      if (session?.state === 'working') {
        anyBusy = true
        const live = await sessions.readAgentSessionOutput?.(id)
        const note = live?.ok && stripMarkdownForPreview(live.text, 110)
        if (note && note !== activeTaskNoteBySeat.get(key)) {
          activeTaskNoteBySeat.set(key, note)
          changed = true
        }
        continue
      }
      if (session && session.state !== 'done') {
        if (optimisticWorkingUntil.delete(key)) changed = true
        continue
      }
      let replyText = ''
      const last = rt.lastReplyText?.trim() || ''
      const since = Math.max(rt.lastReplyAt ?? 0, rt.lastDispatchedAt ?? 0)
      if (session && (!session.updatedAt || session.updatedAt >= since) &&
          (prev === 'working' || session.lastAssistantMessage?.trim() !== last)) {
        const output = await sessions.readAgentSessionOutput?.(id)
        if (output?.state === 'working') { anyBusy = true; continue }
        const assistant = output?.turns.filter((turn) => turn.role === 'assistant').at(-1)?.text
        replyText = (assistant || session.lastAssistantMessage || '').trim()
      }
      if (!replyText && seat.bindingKind === 'orca-bot' && seat.botName &&
          (manual || !session || optimisticWorkingUntil.has(key) || (!seatSubtasks.length && awaitingParentUntil.has(uuid))) &&
          sessions.fetchOfficialBotChatBySessionId) {
        const chat = await sessions.fetchOfficialBotChatBySessionId(seat.botName, id)
        if (chat && !chat.home && normalizeSessionUuid(chat.id) === uuid && chat.lastActivityAt >= since) {
          replyText = chat.lastSaid?.trim() || ''
        }
      }
      const parsedHandoff = extractReplyHandoffs(replyText, state.seats, seat.id)
      const finalReplyText = parsedHandoff.cleanText
      if ((replyText && replyText !== last && finalReplyText !== last) || (optimisticWorkingUntil.get(key) ?? Infinity) < Date.now()) {
        if (optimisticWorkingUntil.delete(key)) changed = true
        activeTaskNoteBySeat.delete(key)
      }
      if (isSilentBotReply(finalReplyText) || finalReplyText === last || replyText === last || !canUseSessionForScope(id, scopeKey, seat.id)) continue
      const now = Date.now()
      const elapsed = rt.lastDispatchedAt && now > rt.lastDispatchedAt ? now - rt.lastDispatchedAt : 0
      seat.lastReplyText = finalReplyText
      seat.hasUnreadReply = true
      seat.lastReplyAt = now
      changed = true
      const dept = state.departments.find((d) => d.id === seat.departmentId)
      stateWithFeed = appendMeetingMessage(stateWithFeed, {
        id: `meeting_reply_${seat.id}_${now}`,
        kind: 'employee_report',
        createdAt: now,
        seatId: seat.id,
        authorName: seat.name,
        authorTitle: seat.title,
        authorColor: seat.look?.outfitColor,
        departmentName: dept?.name,
        isOfficialBot: seat.bindingKind === 'orca-bot',
        modelLabel: formatModelDisplay(cachedCatalog, seat),
        content: finalReplyText,
        durationMs: elapsed >= 1000 && elapsed < 24 * 60 * 60 * 1000 ? elapsed : null,
        dedupKey: `reply:${seat.id}:${finalReplyText.slice(0, 120)}`,
        unread: true,
        decisionState: 'pending'
      })
      addedCount++
      if (seatSubtasks.length || resolveActiveSubtasksForScope(scopeKey).has(seat.id)) continue
      awaitingParentUntil.delete(uuid)
      // A queued stop may generate both a final result and a later acknowledgement.
      // Neither may hand off work. Only a fresh dispatch re-enables this seat in this project.
      if (rt.stopRequested) continue
      const queuedTargetIds = new Set<string>()
      if (seat.pendingAutoHandoffOverride !== false) {
        for (const reqHandoff of parsedHandoff.handoffs) {
          if (queuedTargetIds.has(reqHandoff.targetSeatId)) continue
          queuedTargetIds.add(reqHandoff.targetSeatId)
          autoHandoffQueue.push({
            scopeKey,
            fromSeat: { ...seat },
            targetSeatId: reqHandoff.targetSeatId,
            note: reqHandoff.note,
            summary: finalReplyText,
            explicit: true
          })
        }
      }
      const defaultHandoff =
        (seat.handoffPolicy === 'auto_handoff' || seat.handoffPolicy === 'cc_and_handoff') &&
        (seat.lastAutoHandoffAt ?? 0) < now - 5000
      const shouldHandoff = seat.pendingAutoHandoffOverride ?? defaultHandoff
      seat.pendingAutoHandoffOverride = null
      if (shouldHandoff && seat.nextSeatId && !queuedTargetIds.has(seat.nextSeatId)) {
        seat.lastAutoHandoffAt = now
        autoHandoffQueue.push({
          scopeKey,
          fromSeat: { ...seat },
          targetSeatId: seat.nextSeatId,
          note: '',
          summary: finalReplyText,
          explicit: false
        })
      }
    }
    if (addedCount) await saveState(scopeKey, stateWithFeed)
    for (const item of autoHandoffQueue) {
      if (!item.fromSeat.activeSessionId || !canUseSessionForScope(item.fromSeat.activeSessionId, item.scopeKey, item.fromSeat.id)) continue
      const saved = projectState(item.scopeKey)
      const nextTarget = saved.seats.find((s) => s.id === item.targetSeatId)
      if (!nextTarget) continue
      const promptBody = item.note
        ? `请承接「${item.fromSeat.name}」的对接交接继续推进：\n交接说明：${item.note}\n\n上游完整内容：\n${item.summary.slice(0, 3000)}`
        : `请承接 ${item.fromSeat.name} 的产出继续推进：\n${item.summary.slice(0, 3000)}`
      const labelPrefix = item.explicit ? '同事对接' : '自动交接'
      const outcome = await dispatchSeat(
        saved, item.scopeKey,
        nextTarget,
        promptBody,
        `${labelPrefix}：${item.fromSeat.name} → ${nextTarget.name}`,
        { upstreamSummary: item.summary.slice(0, 3000), focusWindow: false, handoffFromSeatId: item.fromSeat.id }
      )
      if (!outcome.delivered) continue
      anyBusy = true
      const handoffAt = Date.now()
      // dispatchSeat saved the recipient's session and its own per-dispatch override.
      stateWithFeed = appendMeetingMessage(projectState(item.scopeKey), {
        id: `meeting_handoff_${item.fromSeat.id}_${nextTarget.id}_${handoffAt}`,
        kind: 'handoff',
        createdAt: handoffAt,
        seatId: item.fromSeat.id,
        authorName: item.explicit ? item.fromSeat.name : '老板指挥台',
        targetSeatIds: [nextTarget.id],
        targetNames: [nextTarget.name],
        content: `${labelPrefix}：${item.fromSeat.name} → ${nextTarget.name}${item.note ? `（${item.note}）` : ''}`,
        dedupKey: `handoff:${item.fromSeat.id}:${nextTarget.id}:${handoffAt}`,
        unread: false,
        decisionState: 'forwarded'
      })
      await saveState(item.scopeKey, stateWithFeed)
    }
    const sig = JSON.stringify([...subtasksBySeat])
    if (sig !== (lastSubtaskSig.get(scopeKey) ?? '[]')) changed = true
    if (subtasksBySeat.size) lastSubtaskSig.set(scopeKey, sig)
    else lastSubtaskSig.delete(scopeKey)
    return { changed, anyBusy, addedCount }
  }

  const pollWorkingSeats = async () => {
    if (pollInFlight) return
    pollInFlight = true
    try {
      await refreshCliData('live')
      const keys = Object.keys(company.scopes).filter((key) => usable(company.scopes[key].meta))
      if (!keys.length) return
      const revision = company.companyRevision
      const changedScopeKeys = await schedule(null, () => syncCompany(keys[0]))
      const samples = pickSamples(keys)
      let anyBusy = false
      await Promise.all(keys.map((key) => schedule(key, async () => {
        const scope = company.scopes[key]
        if (!resolveActiveSubtasksForScope(key).size && !lastSubtaskSig.has(key) &&
            !Object.entries(scope.seatRuntime).some(([id, rt]) => rt.sessionId || optimisticWorkingUntil.has(runtimeKey(key, id)))) return
        const result = await pollScope(key, false, samples)
        if (result.anyBusy) anyBusy = true
        if (result.changed) changedScopeKeys.add(key)
      }).catch((error) => orca.log(`项目轮询失败 ${key}: ${String(error)}`))))
      if (!changedScopeKeys.size && revision !== company.companyRevision) changedScopeKeys.add(keys[0])
      for (const key of changedScopeKeys) await schedule(key, () => broadcastUpdate(false, key))
      if (!anyBusy && Date.now() > pollGraceUntil && !keys.some((key) => resolveActiveSubtasksForScope(key).size)) stopWorkingPoll()
    } finally {
      pollInFlight = false
    }
  }

  const ensureWorkingPoll = (graceMs = 0) => {
    if (graceMs > 0) {
      pollGraceUntil = Math.max(pollGraceUntil, Date.now() + graceMs)
    }
    if (!workingPollTimer) {
      workingPollTimer = setInterval(() => {
        void pollWorkingSeats().catch((error) => orca.log(String(error)))
      }, 3000)
      activeWorkingPollStop = stopWorkingPoll
    }
  }

  async function readSettings(): Promise<{ companyName: string; employeesRoot: string }> {
    try {
      const res = await orca.settings.get()
      const settings = (res ?? {}) as Record<string, JsonValue>
      return {
        companyName:
          typeof settings.companyName === 'string' && settings.companyName.trim()
            ? settings.companyName.trim()
            : 'AI 智造公司',
        employeesRoot: typeof settings.employeesRoot === 'string' ? settings.employeesRoot : ''
      }
    } catch {
      return { companyName: 'AI 智造公司', employeesRoot: '' }
    }
  }

  async function loadState() {
    const raw = await orca.storage.get(STATE_STORAGE_KEY)
    const data = raw == null ? createDefaultState((await readSettings()).companyName) : raw as unknown as CompanyState
    if (!Array.isArray(data.departments) || !Array.isArray(data.seats)) {
      throw new Error('公司存档格式异常，已停止写入以保护原数据')
    }
    const state = ensureFixedHrPresence({
      ...data,
      departments: data.departments.map((d, i) => ({ ...d, order: d.order ?? i, capacity: clampCapacity(d.capacity) })),
      seats: data.seats.map((s) => ({ ...s, rules: s.rules ?? [] }))
    })
    const migrate = state.version !== 2 || !state.scopes
    company = {
      ...state, version: 2, companyRevision: migrate ? 1 : state.companyRevision ?? 1,
      scopes: migrate ? {} : state.scopes!, seats: state.seats.map(profile), runs: []
    }
    delete company.meetingFeed
    if (migrate) {
      const meta = await resolveScopeMeta({}, true)
      const scope = emptyScope(meta)
      scope.runs = state.runs ?? []
      let history = state
      if (!state.meetingFeed?.length) {
        history = state.seats
          .filter((s) => !isSilentBotReply(s.lastReplyText))
          .sort((a, b) => (a.lastReplyAt ?? 0) - (b.lastReplyAt ?? 0))
          .reduce((acc, seat) => {
            const dept = state.departments.find((d) => d.id === seat.departmentId)
            const txt = (seat.lastReplyText || '').trim()
            return appendMeetingMessage(acc, {
              id: `meeting_backfill_${seat.id}`,
              kind: 'employee_report',
              createdAt: seat.lastReplyAt ?? Date.now(),
              seatId: seat.id,
              authorName: seat.name,
              authorTitle: seat.title,
              authorColor: seat.look?.outfitColor,
              departmentName: dept?.name,
              isOfficialBot: seat.bindingKind === 'orca-bot',
              modelLabel: formatModelDisplay(cachedCatalog, seat),
              content: txt,
              dedupKey: `reply:${seat.id}:${txt.slice(0, 120)}`,
              unread: Boolean(seat.hasUnreadReply),
              decisionState: seat.hasUnreadReply ? 'pending' : 'acknowledged'
            })
          }, state)
      }
      scope.meetingFeed = (history.meetingFeed ?? []).filter((m) => !isSilentBotReply(m.content))
        .map((m) => ({ ...m, scopeKey: meta.scopeKey }))
      for (const seat of state.seats) {
        const runtime = runtimeOf(seat)
        if (seat.bindingKind === 'orca-bot') runtime.sessionId = null
        scope.seatRuntime[seat.id] = runtime
      }
      company.scopes[meta.scopeKey] = scope
    }
    const repaired = rebuildSessionOwnerIndex(company)
    if (migrate || repaired) await persist()
  }

  // Only this projection leaves the worker. No other project's runs, replies or handles are included.
  function projectState(scopeKey: string): CompanyState {
    const scope = company.scopes[scopeKey]
    const scopedRulesBySeat = scope.seatRules ?? {}
    return clean({
      version: company.version, companyName: company.companyName, companyRevision: company.companyRevision,
      departments: company.departments, activeProjectId: scope.meta.projectId,
      meetingFeed: scope.meetingFeed, runs: scope.runs, updatedAt: scope.updatedAt,
      seats: company.seats.map((seat) => {
        const rt = scope.seatRuntime[seat.id] ?? runtimeOf(seat)
        const globalRules = (seat.rules ?? []).map((r) => ({ ...r, ruleScope: 'global' as const }))
        const projectRules = (scopedRulesBySeat[seat.id] ?? []).map((r) => ({ ...r, ruleScope: 'project' as const }))
        return { ...seat, rules: [...projectRules, ...globalRules],
          activeSessionId: rt.sessionId, lastReplyText: rt.lastReplyText,
          lastReplyAt: rt.lastReplyAt, hasUnreadReply: rt.hasUnreadReply,
          pendingAutoHandoffOverride: rt.pendingAutoHandoffOverride, lastAutoHandoffAt: rt.lastAutoHandoffAt }
      })
    })
  }

  async function saveState(scopeKey: string, next: CompanyState, forceShared = false) {
    const scope = company.scopes[scopeKey]
    scope.seatRules ??= {}
    const seats = next.seats.map(profile)
    const sharedChanged = forceShared || company.companyName !== next.companyName ||
      JSON.stringify(company.departments) !== JSON.stringify(next.departments) ||
      JSON.stringify(company.seats) !== JSON.stringify(seats)
    if (sharedChanged) {
      const prior = new Map(company.seats.map((s) => [s.id, s]))
      const byId = new Map(seats.map((s) => [s.id, s]))
      for (const other of Object.values(company.scopes)) {
        for (const id of Object.keys(other.seatRuntime)) {
          const current = byId.get(id)
          const old = prior.get(id)
          if (!current || current.bindingKind !== old?.bindingKind || current.botId !== old?.botId) {
            const key = runtimeKey(other.meta.scopeKey, id)
            optimisticWorkingUntil.delete(key)
            activeTaskNoteBySeat.delete(key)
            const rt = other.seatRuntime[id]
            if (!current) {
              delete other.seatRuntime[id]
              if (other.seatRules) delete other.seatRules[id]
            } else {
              rt.sessionId = null
              rt.stopRequested = false
              rt.pendingAutoHandoffOverride = null
            }
          }
        }
      }
      company.companyName = next.companyName
      company.departments = next.departments
      company.seats = seats
      company.companyRevision++
    }
    const activeBySeat = resolveActiveSubtasksForScope(scopeKey)
    for (const seat of next.seats) {
      const previous = scope.seatRuntime[seat.id]
      // Session handles can only be changed by recordDelivery or explicit reset/model-switch, never by a profile edit.
      const rt = runtimeOf(seat, previous)
      rt.sessionId = previous?.sessionId ?? null
      rt.activeHandoffFromSeatId =
        rt.hasUnreadReply || working(scopeKey, seat.id, activeBySeat) ? (previous?.activeHandoffFromSeatId ?? null) : null
      scope.seatRuntime[seat.id] = rt
      const projectRules = (seat.rules ?? [])
        .filter((r) => r.ruleScope === 'project')
        .map((r) => ({ ...r, ruleScope: 'project' as const }))
      if (projectRules.length > 0) scope.seatRules[seat.id] = projectRules
      else delete scope.seatRules[seat.id]
    }
    scope.meetingFeed = (next.meetingFeed ?? []).map((m) => ({ ...m, scopeKey }))
    scope.runs = next.runs
    scope.updatedAt = company.updatedAt = Date.now()
    await persist()
    return projectState(scopeKey)
  }

  const activeBotItem = (item: BotWorkItemSummary) => item.state === 'working' || item.state === 'unverifiable'

  async function refreshSubtasks(workers: OrchestrationWorkerRow[]) {
    const items = new Map<string, BotWorkItemSummary[]>()
    const failed = new Set<string>()
    const byDispatch = new Map(workers.map((w) => [w.dispatchId, w]))
    const needAll = workers.some((w) => w.active)
    const now = Date.now()
    for (const [name, until] of recentlyDispatchedBots) {
      if (until <= now) recentlyDispatchedBots.delete(name)
    }
    const names = new Set(company.seats.filter((s) => s.bindingKind === 'orca-bot' && s.botName).map((s) => s.botName!))
    for (const name of names) {
      const previous = cachedBotWorkByBot.get(name) ?? []
      // Confirm work omitted from the bounded worker list, but never re-query settled dispatches.
      if (!needAll && !recentlyDispatchedBots.has(name) &&
          !previous.some((i) => activeBotItem(i) && !byDispatch.has(i.dispatchId))) continue
      try {
        items.set(name, await serialSubtaskCli(() => (sessions.fetchBotWorkList ?? fetchBotWorkList)(name)))
      } catch {
        failed.add(name)
        items.set(name, previous)
      }
    }
    cachedWorkers = workers
    cachedBotWorkByBot = items
    unavailableBots.clear()
    for (const name of failed) unavailableBots.add(name)
    const active = new Set(workers.filter((w) => w.active).map((w) => w.dispatchId))
    for (const rows of items.values()) {
      for (const item of rows) if (activeBotItem(item) && !byDispatch.has(item.dispatchId)) active.add(item.dispatchId)
    }
    for (const id of subtaskActivityByDispatch.keys()) if (!active.has(id)) subtaskActivityByDispatch.delete(id)
  }

  async function refreshMetadata(force: boolean) {
    if (inflightMetadata) return inflightMetadata
    if (!force && lastMetadataFetchAt && Date.now() - lastMetadataFetchAt < 60000) return
    inflightMetadata = (async () => {
      const worktrees = await sessions.fetchWorktreePs?.() ?? []
      // Limit simultaneous CLI processes on Windows.
      const botsRes = await sessions.fetchOfficialBots?.(worktrees) ?? { bots: [], warning: null }
      const catRes = await sessions.fetchAgentCatalog?.() ?? { catalog: [], warning: null }
      cachedWorktrees = worktrees
      if (botsRes.bots.length > 0 || !botsRes.warning) {
        cachedBots = botsRes.bots
      }
      if (catRes.catalog.some((a) => a.models.length > 0)) {
        cachedCatalog = catRes.catalog
      } else if (cachedCatalog.length === 0 && catRes.catalog.length > 0) {
        cachedCatalog = catRes.catalog
      }
      metadataWarning = catRes.warning || botsRes.warning || null
      lastMetadataFetchAt = Date.now()
    })().finally(() => {
      inflightMetadata = null
    })
    return inflightMetadata
  }

  async function refreshCliData(mode: 'live' | 'full' | boolean = false): Promise<void> {
    await refreshMetadata(mode === 'full')
    if (inflightCliRefresh) return inflightCliRefresh
    if (!mode && lastCliFetchAt && Date.now() - lastCliFetchAt < 15000) return
    inflightCliRefresh = (async () => {
      const runningSessions = await sessions.fetchRunningAgentSessions()
      try {
        const workers = await serialSubtaskCli(sessions.fetchOrchestrationWorkers ?? fetchOrchestrationWorkers)
        if (company) await refreshSubtasks(workers)
        else cachedWorkers = workers
        workerListAvailable = true
      } catch {
        // An unavailable CLI is not evidence that previously running children have settled.
        workerListAvailable = false
      }
      cachedSessions = runningSessions
      cliWarning = metadataWarning ||
        (!workerListAvailable || unavailableBots.size ? '子任务状态暂时不可用，等待重新同步' : null)
      lastCliFetchAt = Date.now()
    })().finally(() => {
      inflightCliRefresh = null
    })
    return inflightCliRefresh
  }

  async function hydrateSeatsWithRealModels(scopeKey: string, state: CompanyState): Promise<void> {
    if (!cachedCatalog.some((a) => a.models.length > 0) || state.seats.length === 0) return
    let changed = false
    const nextSeats = state.seats.map((seat) => {
      if (seat.model) {
        return seat
      }
      const picked = resolveModelSelection(cachedCatalog, seat.agent, null, seat.effort)
      if (picked.model) {
        changed = true
        return { ...seat, agent: picked.agent, model: picked.model, effort: picked.effort }
      }
      return seat
    })
    if (changed) await saveState(scopeKey, { ...state, seats: nextSeats })
  }

  async function updateStatusBar(
    liveSeats: readonly LiveSeatView[],
    scopes: readonly import('./protocol').ScopeSummary[] = []
  ): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const totalBusy = scopes.reduce((sum, s) => sum + (s.workingCount || 0), 0) ||
      liveSeats.filter((s) => s.liveStatus === 'working').length
    const totalUnread = scopes.reduce((sum, s) => sum + (s.unreadCount || 0), 0)
    const approval = liveSeats.filter((s) => s.liveStatus === 'approval').length
    let text = '公司大厅'
    let tone: 'accent' | 'warning' | 'success' = 'accent'
    if (approval > 0) {
      text = `公司大厅 · ${approval} 待审批`
      tone = 'warning'
    } else if (totalBusy > 0 && totalUnread > 0) {
      text = `公司大厅 · ${totalBusy} 忙碌 · ${totalUnread} 待处理`
      tone = 'success'
    } else if (totalBusy > 0) {
      text = `公司大厅 · ${totalBusy} 忙碌`
      tone = 'success'
    } else if (totalUnread > 0) {
      text = `公司大厅 · ${totalUnread} 待处理`
      tone = 'success'
    } else if (liveSeats.length > 0) {
      text = `公司大厅 (${liveSeats.length})`
    }
    const taskCount = liveSeats.reduce((total, s) => total + (s.activeSubtaskCount || 0), 0)
    if (taskCount) text += ` · ${taskCount} 个子任务`
    const activeLines = scopes
      .filter((s) => s.workingCount > 0 || s.unreadCount > 0)
      .map((s) => {
        const parts: string[] = []
        if (s.workingCount > 0) parts.push(`${s.workingCount} 忙`)
        if (s.unreadCount > 0) parts.push(`${s.unreadCount} 待处理`)
        return `${s.workspaceName}: ${parts.join(' · ')}`
      })
    const tooltip = activeLines.length > 0
      ? `打开 2.5D 公司大厅 (${activeLines.join(' | ')})`
      : '打开 2.5D 公司大厅'
    await orca.host
      .call('statusBar.update', { id: 'company-hall-btn', text, tone, tooltip: tooltip.slice(0, 250) })
      .catch(() => {})
  }

  function resolveActiveSubtasksForScope(scopeKey: string) {
    const result = new Map<string, SubtaskWorkerView[]>()
    const scope = company.scopes[scopeKey]
    if (!scope || !usable(scope.meta) || (!cachedWorkers.some((w) => w.active) && !cachedBotWorkByBot.size)) return result
    const scopePath = scope.meta.workspacePath && normalizePathKey(scope.meta.workspacePath)
    const scopeName = (scope.meta.workspaceName || '').trim().toLowerCase()
    const others = new Map(knownScopes)
    for (const { meta } of Object.values(company.scopes)) others.set(meta.scopeKey, meta)
    others.delete(scopeKey)
    const otherPaths = [...others.values()].flatMap((m) => m.workspacePath ? [normalizePathKey(m.workspacePath)] : [])
    const otherNames = [...others.values()].map((m) => (m.workspaceName || '').trim().toLowerCase()).filter(Boolean)
    const uniqueName = scopeName && !otherNames.includes(scopeName)
    function sourceTitleMatchesScope(title?: string | null) {
      const clean = (title || '').trim().toLowerCase().replace(/^\[([^\]]+)\]/, '$1')
      if (!clean) return 'unknown'
      if (clean === 'home') return 'home'
      const matches = (name: string) => clean === name || [' ', ':', '：'].some((c) => clean.startsWith(name + c))
      if (scopeName && matches(scopeName) && !otherNames.some((n) => n.length > scopeName.length && matches(n))) return 'match'
      return otherNames.some(matches) ? 'other' : 'unknown'
    }
    function workerMatchesScope(w?: OrchestrationWorkerRow, item?: BotWorkItemSummary, direct = false) {
      const title = sourceTitleMatchesScope(item?.source?.title)
      if (title === 'other' || (title === 'home' && !direct)) return false
      const name = item?.workspace?.trim().toLowerCase()
      const raw = extractWorktreePath(w?.worktreeId, cachedWorktrees)
      if (!raw) return Boolean(uniqueName && name === scopeName && title !== 'home')
      if (isBotHomeWorkspace({ path: raw, id: w?.worktreeId })) return Boolean(uniqueName && title === 'match')
      const wp = normalizePathKey(raw)
      const contains = (p: string) => wp === p || wp.startsWith(p + '/')
      // Nested projects belong to the most specific known root.
      if (scopePath && contains(scopePath)) return !otherPaths.some((p) => p.length >= scopePath.length && contains(p))
      if (otherPaths.some(contains)) return false
      return Boolean(uniqueName && name === scopeName && title === 'match')
    }

    const workers = new Map(cachedWorkers.map((w) => [w.dispatchId, w]))
    const endpoints = new Map(cachedSessions.map((s) => [normalizeSessionUuid(s.orcaSessionId), s]))
    const seen = seenSubtasksByScope.get(scopeKey) ?? new Map<string, SeenSubtask>()
    const ownedRunIds = new Map<string, string>()
    const assigned = new Set<string>()
    const botDispatches = new Set<string>()
    function coordinator(w?: OrchestrationWorkerRow) {
      const raw = String(w?.coordinatedFrom || '')
      const id = normalizeSessionUuid(raw.match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i)?.[0] ||
        raw.replace(/^structured:/, ''))
      if (!id) return null
      const owner = sessionOwnerIndex.get(id)
      if (owner) {
        if (owner.scopeKey !== scopeKey || normalizeSessionUuid(scope.seatRuntime[owner.seatId]?.sessionId) !== id ||
            !canUseSessionForScope(id, scopeKey, owner.seatId)) return false
        return owner.seatId
      }
      const source = sourceTitleMatchesScope(endpoints.get(id)?.title)
      if (id === 'home' || source === 'home' || source === 'other') return false
      return null
    }
    function add(seatId: string, w?: OrchestrationWorkerRow, item?: BotWorkItemSummary) {
      const dispatchId = w?.dispatchId || item!.dispatchId
      if (assigned.has(dispatchId)) return
      assigned.add(dispatchId)
      if (w?.runId) ownedRunIds.set(w.runId, seatId)
      const session = w?.sessionUuid ? endpoints.get(normalizeSessionUuid(w.sessionUuid)) : undefined
      const waiting = item?.idle || session?.state === 'waiting' || session?.state === 'blocked'
      const st: SubtaskWorkerView = {
        dispatchId, taskId: w?.taskId ?? null, runId: w?.runId ?? null, sessionId: w?.sessionUuid ?? null,
        title: item?.title || session?.title || w?.taskId || '协助子任务',
        agent: item?.agent || session?.agent || w?.agent || null,
        state: waiting ? 'waiting' : 'working',
        stateLabel: waiting ? '等待确认' : item?.waitsOnBackground ? '后台任务运行中' : '运行中',
        workspacePath: extractWorktreePath(w?.worktreeId, cachedWorktrees),
        workspaceName: item?.workspace || scope.meta.workspaceName,
        startedAt: item?.startedAt ?? w?.createdAt ?? null,
        activityText: stripMarkdownForPreview(item?.progressNote?.trim() || subtaskActivityByDispatch.get(dispatchId) ||
          session?.lastAssistantMessage, 110) || null
      }
      const rows = result.get(seatId) ?? []
      rows.push(st)
      result.set(seatId, rows)
      seen.delete(dispatchId)
      seen.set(dispatchId, { ...st, seatId })
      if (seen.size > 40) seen.delete(seen.keys().next().value!)
    }
    // Never let a rejected Bot item re-enter through a weaker coordinator or run match.
    for (const seat of company.seats) {
      if (seat.bindingKind !== 'orca-bot' || !seat.botName) continue
      for (const item of cachedBotWorkByBot.get(seat.botName) ?? []) {
        if (!item.dispatchId) continue
        botDispatches.add(item.dispatchId)
        const w = workers.get(item.dispatchId)
        const owner = coordinator(w)
        if (owner === false || (owner && owner !== seat.id) || !workerMatchesScope(w, item, owner === seat.id)) {
          seen.delete(item.dispatchId)
          continue
        }
        if (!(w ? w.active : activeBotItem(item))) continue
        add(seat.id, w, item)
      }
    }
    const remaining = cachedWorkers.filter((w) => {
      if (botDispatches.has(w.dispatchId)) return false
      if (!workerMatchesScope(w) || coordinator(w) === false) {
        if (w.active) seen.delete(w.dispatchId)
        return false
      }
      return w.active
    })
    for (const w of remaining) {
      const owner = coordinator(w)
      if (owner) add(owner, w)
    }
    for (const w of remaining) {
      // A helper can outlive the worker that originally established the run's owner.
      const prior = seen.get(w.dispatchId)
      const seatId = w.runId && (ownedRunIds.get(w.runId) ||
        (prior?.runId === w.runId && prior.sessionId === w.sessionUuid && prior.seatId))
      if (seatId && !assigned.has(w.dispatchId)) add(seatId, w)
    }
    for (const rows of result.values()) {
      rows.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.dispatchId.localeCompare(b.dispatchId))
    }
    seenSubtasksByScope.set(scopeKey, seen)
    return result
  }

  function working(scopeKey: string, seatId: string, subtasks = resolveActiveSubtasksForScope(scopeKey)) {
    if (subtasks.has(seatId) || (optimisticWorkingUntil.get(runtimeKey(scopeKey, seatId)) ?? 0) > Date.now()) return true
    const rt = company.scopes[scopeKey]?.seatRuntime[seatId]
    return findSessionForScopedSeat(scopeKey, seatId, rt)?.state === 'working'
  }

  async function buildSnapshot(refreshCli: boolean, scopeKey: string, syncRules = false): Promise<StudioSnapshot> {
    if (refreshCli) await refreshCliData(true)
    const state = projectState(scopeKey)
    const scope = company.scopes[scopeKey]
    const activeScope = scope.meta
    const [{ employeesRoot }, { projects, known, live, focused }] = await Promise.all([readSettings(), listScopes()])
    const liveKeys = new Set(live.map((m) => m.scopeKey))
    const subtaskMaps = new Map([...known.keys()].map((key) => [key, resolveActiveSubtasksForScope(key)]))
    const scopes = await Promise.all(
      [...known.values()].map(async (meta) => {
        const other = company.scopes[meta.scopeKey]
        let pathMissing = false
        if (meta.workspacePath && !liveKeys.has(meta.scopeKey) && meta.scopeKey !== scopeKey) {
          pathMissing = await stat(meta.workspacePath).then(() => false, () => true)
        }
        return {
          ...meta,
          unreadCount: other?.meetingFeed.filter((m) => m.unread).length ?? 0,
          messageCount: other?.meetingFeed.length ?? 0,
          workingCount: state.seats.filter((s) => working(meta.scopeKey, s.id, subtaskMaps.get(meta.scopeKey))).length,
          pathMissing
        }
      })
    )

    const awaitingBossSeatIds = new Set<string>()
    for (const run of state.runs) {
      if (run.status !== 'active') continue
      for (const step of run.steps) {
        if (step.status === 'awaiting_boss') awaitingBossSeatIds.add(step.seatId)
      }
    }

    const deptById = new Map(state.departments.map((d) => [d.id, d]))
    const liveSeats: LiveSeatView[] = []
    let rulesMergedChanged = false
    const syncedSeats: EmployeeSeat[] = []

    const seatFiles = await Promise.all(state.seats.map((seat) => {
      const homeDir = resolveSeatHomeDir(seat, employeesRoot)
      return Promise.all([
        listInstalledSkillsForHome(homeDir),
        syncRules ? readDiskRulesForHome(homeDir) : [],
        readMemoryFilesForHome(homeDir),
        readProjectMemoryForHome(homeDir, activeScope)
      ])
    }))
    for (const [index, seat] of state.seats.entries()) {
      const dept = deptById.get(seat.departmentId) ?? state.departments[0]
      if (!dept) {
        syncedSeats.push(seat)
        continue
      }
      const homeDir = resolveSeatHomeDir(seat, employeesRoot)
      const [installedSkills, diskRules, memInfo, projectMemory] = seatFiles[index]
      const currentProjectRules = (seat.rules ?? []).filter((r) => r.ruleScope === 'project')
      const currentGlobalRules = (seat.rules ?? []).filter((r) => r.ruleScope !== 'project')
      const { merged: mergedGlobalRules, changed: seatRulesChanged } = mergeSeatRulesWithDisk(
        currentGlobalRules,
        diskRules.map((r) => ({ ...r, ruleScope: 'global' as const }))
      )
      const effectiveSeat = seatRulesChanged
        ? { ...seat, rules: [...currentProjectRules, ...mergedGlobalRules] }
        : seat
      syncedSeats.push(effectiveSeat)
      if (seatRulesChanged) {
        rulesMergedChanged = true
        void ensureEmployeeHomeFiles(homeDir, { ...effectiveSeat, rules: mergedGlobalRules }).catch(() => {})
      }

      const rt = scope.seatRuntime[seat.id]
      const sessionMatch = findSessionForScopedSeat(scopeKey, seat.id, rt)
      const key = runtimeKey(scopeKey, seat.id)
      const activeSubtasks = subtaskMaps.get(scopeKey)?.get(seat.id) ?? []
      const isOptimisticWorking = working(scopeKey, seat.id, subtaskMaps.get(scopeKey))
      const busyInOtherScopes = scopes.filter((m) => m.scopeKey !== scopeKey && working(m.scopeKey, seat.id, subtaskMaps.get(m.scopeKey)))
        .map((m) => m.workspaceName)

      let liveStatus: LiveSeatStatus = 'idle'
      let liveBubbleText = '待命'
      let liveActivityText: string | null = null
      const candidate = (effectiveSeat.lastReplyText || sessionMatch?.lastAssistantMessage || '').trim()
      const fullReply = isSilentBotReply(candidate) ? null : candidate

      if (activeSubtasks.length) {
        const [first] = activeSubtasks
        const n = activeSubtasks.length
        liveStatus = 'working'
        liveBubbleText = effectiveSeat.roleId === 'hr' ? `执行人事 · ${n} 子任务` : `工作中 · ${n} 个子任务`
        liveActivityText = `子任务：${first.title}${n > 1 ? ` 等 ${n} 项` : ''}${first.activityText ? ` · ${first.activityText}` : ''}`
        ensureWorkingPoll()
      } else if (awaitingBossSeatIds.has(effectiveSeat.id)) {
        liveStatus = 'approval'
        liveBubbleText = '待审批'
      } else if (
        sessionMatch?.state === 'blocked' ||
        sessionMatch?.state === 'waiting'
      ) {
        liveStatus = 'approval'
        liveBubbleText = '待审批'
      } else if (isOptimisticWorking) {
        liveStatus = 'working'
        liveBubbleText = effectiveSeat.roleId === 'hr' ? '执行人事中…' : '工作中…'
        liveActivityText =
          activeTaskNoteBySeat.get(key) ||
          sessionMatch?.title ||
          (effectiveSeat.roleId === 'hr' ? '正在执行招人、配技能或组织安排…' : '正在后台专注处理任务…')
        ensureWorkingPoll()
      } else if (fullReply && effectiveSeat.hasUnreadReply) {
        liveStatus = 'replied'
        liveBubbleText = '已回复 · 点看'
      } else if (sessionMatch?.state === 'done' && effectiveSeat.activeSessionId && !effectiveSeat.lastReplyText) {
        // Session just finished before poll read its output — kick poll once to hydrate full result!
        liveStatus = 'idle'
        liveBubbleText = '待命'
        ensureWorkingPoll(8000)
      }

      const sessionUuid = normalizeSessionUuid(effectiveSeat.activeSessionId)
      const compactSessionId = sessionUuid ? sessionUuid.replace(/[^a-z0-9]/gi, '') : ''
      liveSeats.push({
        seat: effectiveSeat,
        scopedSessionId: effectiveSeat.activeSessionId,
        scopedSessionShortId: compactSessionId ? compactSessionId.slice(-6) : null,
        busyInOtherScopes, hasProjectMemory: projectMemory.hasContent,
        department: dept,
        liveStatus,
        stopRequested: Boolean(rt?.stopRequested && liveStatus === 'working'),
        stopRequestDelivered: rt?.stopRequested ? rt.stopRequestDelivered : undefined,
        liveBubbleText,
        liveActivityText: stripMarkdownForPreview(liveActivityText, 180) || null,
        activeSubtasks, activeSubtaskCount: activeSubtasks.length,
        modelDisplayLabel: formatModelDisplay(cachedCatalog, effectiveSeat),
        lastOutputPreview: fullReply ? stripMarkdownForPreview(fullReply) : null,
        lastOutputFull: fullReply,
        activeRuleCount: (effectiveSeat.rules ?? []).filter((r) => r.enabled).length,
        installedSkills,
        isOfficialBot: effectiveSeat.bindingKind === 'orca-bot',
        hasMemory: memInfo.hasMemory,
        memoryJournalCount: memInfo.journalFiles.length
      })
    }

    const finalState = rulesMergedChanged ? await saveState(scopeKey, { ...state, seats: syncedSeats }) : state

    const seatById = new Map(finalState.seats.map((s) => [s.id, s]))
    const activeHandoffs: ActiveHandoffLink[] = []
    for (const ls of liveSeats) {
      if (ls.liveStatus !== 'working' && ls.liveStatus !== 'replied' && ls.liveStatus !== 'approval') continue
      const fromId = scope.seatRuntime[ls.seat.id]?.activeHandoffFromSeatId
      if (!fromId || fromId === ls.seat.id) continue
      const fromSeat = seatById.get(fromId)
      if (!fromSeat) continue
      activeHandoffs.push({
        fromSeatId: fromSeat.id,
        toSeatId: ls.seat.id,
        policy: fromSeat.handoffPolicy
      })
    }

    const assignedBotIds = new Set(
      finalState.seats.filter((s) => s.bindingKind === 'orca-bot' && s.botId).map((s) => s.botId!)
    )
    const unassignedBots = cachedBots.filter((b) => !assignedBotIds.has(b.id))

    if (!focused || focused.scopeKey === scopeKey) void updateStatusBar(liveSeats, scopes)

    const snap = JSON.parse(
      JSON.stringify({
        state: finalState, scopeKey, scopes, activeHandoffs, activeScope, companyRevision: company.companyRevision,
        liveSeats,
        officialBots: cachedBots,
        unassignedBots,
        agentCatalog: cachedCatalog,
        projects,
        activeWorkspaceName: activeScope.workspaceName,
        cliAvailable: cachedCatalog.some((a) => a.models.length > 0),
        cliExecutable: resolveOrcaExecutable(),
        cliWarning,
        meetingUnreadCount: meetingUnreadCount(finalState)
      })
    ) as StudioSnapshot
    recentSnapshots.set(scopeKey, snap)
    return snap
  }

  async function broadcastUpdate(refreshCli: boolean, scopeKey: string, skipIfUnchanged = false): Promise<StudioSnapshot> {
    const snap = await buildSnapshot(refreshCli, scopeKey)
    const feed = snap.state.meetingFeed ?? []
    const lastMsg = feed.length > 0 ? feed[feed.length - 1] : null
    const sig = JSON.stringify({
      u: snap.state.updatedAt, revision: snap.companyRevision,
      p: snap.state.activeProjectId,
      mf: feed.length,
      ml: lastMsg?.id ?? '',
      mu: snap.meetingUnreadCount,
      ho: (snap.activeHandoffs ?? []).map((h) => [h.fromSeatId, h.toSeatId, h.policy]),
      seats: snap.liveSeats.map((s) => [
        s.seat.id,
        s.liveStatus,
        s.stopRequested,
        s.stopRequestDelivered,
        s.liveBubbleText,
        s.liveActivityText ?? '',
        s.activeSubtasks?.map((t) => [t.dispatchId, t.state, t.activityText ?? '']),
        s.lastOutputPreview ?? '',
        s.activeRuleCount,
        s.installedSkills.length
      ])
    })
    if (skipIfUnchanged && sig === lastBroadcastSig.get(scopeKey)) {
      return snap
    }
    lastBroadcastSig.set(scopeKey, sig)
    orca.panels.post('studio.updated', snap)
    return snap
  }

  type Workspace = { id?: string | null; path: string; botHome?: boolean; bot?: unknown }
  function isBotHomeWorkspace(ws: Workspace) {
    const matches = (id?: string | null, home?: string | null) =>
      Boolean((id && ws.id === id) || (home && ws.path &&
        (normalizePathKey(home) === normalizePathKey(ws.path) ||
          normalizePathKey(ws.path).startsWith(normalizePathKey(home) + '/'))))
    return Boolean(ws.botHome || ws.bot || isBotHomePath(ws.path) ||
      cachedWorktrees.some((w) => (w.botHome || w.bot) && matches(w.worktreeId, w.path)) ||
      cachedBots.some((b) => matches(b.workspaceId, b.homePath)) ||
      company?.seats.some((s) => s.bindingKind === 'orca-bot' && matches(s.botFolderWorkspaceId, s.botHomePath)))
  }

  function usable(meta: ProjectScopeMeta) {
    return !isBotHomeWorkspace({ id: meta.workspaceId, path: meta.workspacePath }) &&
      (!meta.workspacePath || (path.isAbsolute(meta.workspacePath) && makeWorkspaceScopeKey(meta.workspacePath) === meta.scopeKey))
  }

  async function listScopes() {
    const [wsRes, projRes, ctx] = await Promise.all([
      orca.host.has('workspace.list') ? orca.host.call('workspace.list').catch(() => null) : null,
      orca.host.has('project.list') ? orca.host.call('project.list').catch(() => null) : null,
      orca.host.has('workspace.readContext') ? orca.host.call('workspace.readContext').catch(() => null) : null
    ])
    const local = (w: Workspace & { hostId?: string | null }) =>
      (!w.hostId || w.hostId === 'local') && !isBotHomeWorkspace(w)
    const workspaces = (wsRes?.workspaces ?? []).filter((w) => local(w) && w.path && path.isAbsolute(w.path))
    const projects: ProjectSummary[] = (projRes?.projects ?? []).filter((p) => !p.hidden && local(p) &&
      (!p.path || path.isAbsolute(p.path)) && !(wsRes?.workspaces ?? []).some((w) =>
        isBotHomeWorkspace(w) && (w.projectId === p.id || (p.path && w.path && normalizePathKey(w.path) === normalizePathKey(p.path)))))
      .map(({ id, name, path, kind }) => ({ id, name, path, kind }))
    const known = new Map<string, ProjectScopeMeta>()
    for (const ws of workspaces) {
      const scopeKey = makeWorkspaceScopeKey(ws.path)
      const project = projects.find((p) => p.path && makeWorkspaceScopeKey(p.path) === scopeKey)
      known.set(scopeKey, { scopeKey, workspaceId: ws.id, projectId: ws.projectId ?? project?.id ?? null,
        workspaceName: ws.name, workspacePath: ws.path, kind: ws.kind })
    }
    for (const p of projects) {
      const scopeKey = p.path ? makeWorkspaceScopeKey(p.path) : 'proj:' + p.id
      if (!known.has(scopeKey)) known.set(scopeKey, { scopeKey, workspaceId: null,
        projectId: p.id, workspaceName: p.name, workspacePath: p.path || '', kind: p.kind })
    }
    const live = [...known.values()]
    for (const { meta } of Object.values(company?.scopes ?? {})) {
      if (usable(meta) && !known.has(meta.scopeKey)) known.set(meta.scopeKey, meta)
    }
    knownScopes = known
    return { known, live, workspaces, projects, focused: live.find((m) => m.workspaceId && m.workspaceId === ctx?.workspaceId) }
  }

  async function resolveScopeMeta(input: ScopeInput = {}, legacy = false): Promise<ProjectScopeMeta> {
    const { known, live, focused } = await listScopes()
    const byProject = (id?: string | null) => id ? live.find((m) => m.projectId === id) : undefined
    const active = byProject(company?.activeProjectId)
    if (legacy) return active ?? focused ?? defaultMeta
    if (input.scopeKey) {
      const found = known.get(input.scopeKey)
      if (!found) throw new Error('项目已失效或属于 Bot Home，已拒绝跨项目回退')
      return found
    }
    const hint = input.scopeHint
    if (hint) {
      const keyed = hint.scopeKey && known.get(hint.scopeKey)
      if (keyed) {
        if (hint.workspacePath && makeWorkspaceScopeKey(hint.workspacePath) !== keyed.scopeKey) {
          throw new Error('大厅文件的项目路径与作用域不一致')
        }
        return keyed
      }
      if (hint.workspacePath) {
        const scopeKey = makeWorkspaceScopeKey(hint.workspacePath)
        const meta = known.get(scopeKey) ?? { scopeKey, workspacePath: hint.workspacePath,
          workspaceName: hint.workspaceName || hint.workspace || path.basename(hint.workspacePath),
          workspaceId: null, projectId: hint.projectId ?? null }
        if (!usable(meta) || (hint.scopeKey && hint.scopeKey !== scopeKey)) throw new Error('无效的大厅项目路径')
        return meta
      }
      if (hint.scopeKey?.startsWith('ws:')) throw new Error('无法找到指定的项目工作区')
      const byId = live.find((m) => m.workspaceId && m.workspaceId === hint.workspaceId) ?? byProject(hint.projectId)
      if (byId) return byId
      const name = hint.workspaceName || hint.workspace
      const named = live.filter((m) => m.workspaceName === name)
      if (named.length === 1) return named[0]
      if (hint.projectId && !live.length && !name && !hint.scopeKey) {
        return { ...defaultMeta, scopeKey: 'proj:' + hint.projectId, projectId: hint.projectId, workspaceName: hint.projectId }
      }
      if (name || hint.scopeKey || hint.projectId || hint.workspaceId) throw new Error('无法唯一定位大厅，请从对应项目重新打开')
    }
    return focused ?? active ?? live[0] ?? defaultMeta
  }

  function resolveWorktreeForScope(scopeKey: string) {
    const meta = company.scopes[scopeKey]?.meta
    if (!meta?.workspacePath || !usable(meta)) return null
    const wt = cachedWorktrees.find((w) => !w.botHome && !w.bot && makeWorkspaceScopeKey(w.path) === scopeKey)
    return { ...meta, selector: wt?.addressWorktree || `path:${meta.workspacePath}` }
  }

  async function workspaceRoot(scopeKey: string) {
    const target = resolveWorktreeForScope(scopeKey)
    if (!target || isBotHomeWorkspace({ path: await realpath(target.workspacePath) })) {
      throw new Error('未找到可用的本地项目目录，已拒绝跨项目访问')
    }
    return target.workspacePath
  }

  async function openHallInMainEditor(input: ScopeTarget = {}): Promise<{ opened: boolean; message: string }> {
    if (!orca.host.has('editor.open')) return { opened: false, message: '当前环境不支持打开大厅编辑器' }
    const { workspaces, focused } = await listScopes()
    const target = input.workspaceId ? workspaces.find((w) => w.id === input.workspaceId)
      : input.scopeKey ? workspaces.find((w) => makeWorkspaceScopeKey(w.path) === input.scopeKey)
      : input.projectId ? workspaces.find((w) => w.projectId === input.projectId)
      : workspaces.find((w) => w.id === focused?.workspaceId) ?? workspaces[0]
    if (!target || (input.scopeKey && makeWorkspaceScopeKey(target.path) !== input.scopeKey) ||
        isBotHomeWorkspace({ path: await realpath(target.path) })) {
      return { opened: false, message: '请先打开对应的本地代码工作区' }
    }
    const absFile = await assertLocalPath(target.path, ...HALL_FILE_REL.split('/'))
    const old = await readFile(absFile, 'utf8').catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return ''
    })
    const previous = old.trim() ? JSON.parse(old.replace(/^\uFEFF/, '')) : {}
    const anchor = { ...previous, schema: 'company-studio/v2', scopeKey: makeWorkspaceScopeKey(target.path),
      workspaceId: target.id, projectId: target.projectId ?? null, workspaceName: target.name,
      workspacePath: target.path, createdAt: previous.createdAt || new Date().toISOString() }
    if (JSON.stringify(anchor) !== JSON.stringify(previous)) {
      await mkdir(path.dirname(absFile), { recursive: true })
      await writeFile(absFile, JSON.stringify(anchor, null, 2) + '\n', 'utf8')
    }
    await orca.host.call('editor.open', { workspaceId: target.id, path: HALL_FILE_REL })
    return { opened: true, message: `已打开 2.5D 公司大厅 (${target.name})` }
  }

  async function dispatchSeat(
    state: CompanyState, scopeKey: string,
    seat: EmployeeSeat,
    prompt: string,
    taskTitle: string,
    opts?: {
      upstreamSummary?: string
      bossFeedback?: string
      newSession?: boolean
      autoHandoff?: boolean | null
      focusWindow?: boolean
      attachments?: readonly ComposerAttachment[]
      hrTargetSeat?: EmployeeSeat | null
      handoffFromSeatId?: string | null
    }
  ): Promise<DispatchOutcome> {
    const dept = state.departments.find((d) => d.id === seat.departmentId)
    const nextSeat = seat.nextSeatId
      ? (state.seats.find((s) => s.id === seat.nextSeatId) ?? null)
      : null
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const scope = company.scopes[scopeKey]
    const scopeMeta = scope.meta
    const runtime = scope.seatRuntime[seat.id]
    const existing = runtime?.sessionId
    if (existing && !canUseSessionForScope(existing, scopeKey, seat.id)) {
      return { delivered: false, detail: '已阻止跨项目会话复用' }
    }
    let folder = seat.botFolderWorkspaceId
    if (seat.bindingKind === 'orca-bot') {
      const bot = cachedBots.find((b) => b.id === seat.botId)
      folder = bot?.workspaceId || folder
      if (!seat.botName || !folder || !/^folder:\S+$/.test(folder)) {
        return { delivered: false, detail: '未定位到官方 Bot 的专属文件夹工作区，已按项目隔离红线拒绝回退到共享主聊天，请刷新同步官方 Bot。' }
      }
    }
    const resolvedTarget = resolveWorktreeForScope(scopeKey)
    if (!resolvedTarget) return { delivered: false, detail: '未找到可用的本地项目工作区' }
    await workspaceRoot(scopeKey)
    const installedSkills = await listInstalledSkillsForHome(homeDir)
    const projectMemoryPath = await ensureProjectMemoryFile(homeDir, seat.name, scopeMeta)
    const memory = await readProjectMemoryForHome(homeDir, scopeMeta)
    const context = { scopeMeta, projectMemoryPath, projectMemoryContent: memory.hasContent ? memory.content : null }

    let fullPrompt: string
    if (seat.locked || seat.roleId === 'hr') {
      const { rosterPath, actionsDir } = await writeHrRosterSnapshot({
        hrHomeDir: hrProjectHome(homeDir, scopeKey),
        state,
        catalog: cachedCatalog,
        employeesRoot
      })
      let targetHomeDir: string | null = null
      let targetInstalledSkills: string[] | undefined
      if (opts?.hrTargetSeat) {
        targetHomeDir = resolveSeatHomeDir(opts.hrTargetSeat, employeesRoot)
        await ensureEmployeeHomeFiles(targetHomeDir, opts.hrTargetSeat)
        targetInstalledSkills = await listInstalledSkillsForHome(targetHomeDir)
      }
      fullPrompt = buildHrGeneralPrompt({
        ...context,
        instruction: prompt,
        state,
        catalog: cachedCatalog,
        rosterPath,
        actionsDir,
        isOfficialHrBot: seat.bindingKind === 'orca-bot',
        targetSeat: opts?.hrTargetSeat ?? null,
        targetHomeDir,
        targetInstalledSkills,
        attachments: opts?.attachments,
        workspaceRoot: resolvedTarget?.workspacePath ?? null
      })
      const instruction = handoffInstruction(opts?.autoHandoff, nextSeat)
      if (instruction) fullPrompt += `\n\n${instruction}`
    } else {
      fullPrompt = buildDispatchPrompt({
        ...context,
        seat,
        departmentName: dept?.name ?? '未分配部门',
        homeDir,
        nextSeat,
        colleagues: state.seats.filter((s) => s.id !== seat.id),
        autoHandoffOverride: opts?.autoHandoff,
        taskTitle,
        prompt,
        upstreamSummary: opts?.upstreamSummary,
        bossFeedback: opts?.bossFeedback,
        attachments: opts?.attachments,
        installedSkills,
        workspaceRoot: resolvedTarget?.workspacePath ?? null
      })
    }

    await ensureEmployeeHomeFiles(homeDir, seat, {
      preserveExistingSoul: seat.bindingKind === 'orca-bot'
    })

    const parentBusy = findSessionForScopedSeat(scopeKey, seat.id, runtime)?.state === 'working' ||
      (optimisticWorkingUntil.get(runtimeKey(scopeKey, seat.id)) ?? 0) > Date.now()
    const steerNow = Boolean(!opts?.newSession && existing && parentBusy)
    const activeSubtasks = opts?.newSession ? [] : resolveActiveSubtasksForScope(scopeKey).get(seat.id) ?? []
    if (activeSubtasks.length) {
      const tasks = activeSubtasks.map((st) => `- ${st.dispatchId}：${stripMarkdownForPreview(st.title, 120)}`)
      fullPrompt += `\n\n当前项目正在运行的子任务：\n${tasks.join('\n')}\n` +
        '如果老板的新指令要求暂停、终止或变更方向，请立即按要求处理，或调用 orca orchestration worker-stop --environment local --dispatch <id> 停止对应子任务。'
    }

    async function recordDelivery(raw: string | null | undefined, detail: string, steered = false): Promise<DispatchOutcome> {
      const sessionId = toOrcaSessionHandle(raw)
      if (!sessionId || !canUseSessionForScope(sessionId, scopeKey, seat.id) ||
          (opts?.newSession && normalizeSessionUuid(existing) === normalizeSessionUuid(sessionId))) {
        return { delivered: false, detail: '未获得可独占的项目会话，已拒绝绑定' }
      }
      const now = Date.now()
      const uuid = normalizeSessionUuid(sessionId)!
      sessionOwnerIndex.set(uuid, { scopeKey, seatId: seat.id })
      const rt = scope.seatRuntime[seat.id] ?? runtimeOf(seat)
      scope.seatRuntime[seat.id] = { ...rt, sessionId, hasUnreadReply: false,
        sessionCreatedAt: existing === sessionId ? rt.sessionCreatedAt ?? now : now,
        lastDispatchedAt: now, stopRequested: false, pendingAutoHandoffOverride: opts?.autoHandoff ?? null,
        activeHandoffFromSeatId: opts?.handoffFromSeatId ?? null }
      if (seat.locked || seat.roleId === 'hr') company.lastHrDispatchScopeKey = scopeKey
      scope.updatedAt = company.updatedAt = now
      previousSessionState.set(uuid, 'working')
      const key = runtimeKey(scopeKey, seat.id)
      optimisticWorkingUntil.set(key, now + 20000)
      activeTaskNoteBySeat.set(key, taskTitle)
      await persist()
      if (seat.bindingKind === 'orca-bot' && seat.botName) recentlyDispatchedBots.set(seat.botName, now + 90000)
      ensureWorkingPoll(90000)
      if (steered) detail = `已实时插话发给「${seat.name}」（正在执行的任务将即时接收你的新指令）`
      return { delivered: true, sessionId, detail, steered }
    }

    if (seat.bindingKind === 'orca-bot') {
      const result = await (sessions.dispatchToOfficialBotScoped ?? dispatchToOfficialBotScoped)({
        botName: seat.botName!, botFolderWorkspaceId: folder!, existingSessionId: existing,
        subject: taskTitle, body: fullPrompt, newChat: opts?.newSession === true, steerNow,
        agent: seat.agent, model: seat.model, effort: seat.effort,
        launchFn: sessions.launchStudioChatViaCli, sendFn: sessions.sendToExistingSession
      })
      return result.delivered ? recordDelivery(result.sessionId, result.detail, result.steered) : result
    }

    if (!opts?.newSession && existing) {
      const sendRes = await sessions.sendToExistingSession(existing, fullPrompt, steerNow ? { now: true } : undefined)
      if (sendRes.delivered) return recordDelivery(existing, `已将任务发给 ${seat.name} 的项目专属会话`, sendRes.steered)
    }
    const target = resolvedTarget

    const picked = resolveModelSelection(cachedCatalog, seat.agent, seat.model, seat.effort)
    const cliLaunch = await sessions.launchStudioChatViaCli({
      worktreeSelector: target.selector,
      agent: picked.agent,
      model: picked.model,
      effort: picked.effort,
      prompt: fullPrompt,
      focus: opts?.focusWindow === true
    })

    if (cliLaunch.delivered) {
      return recordDelivery(cliLaunch.sessionId, `已派发给 ${seat.name}（${target.workspaceName}），正在后台工作中…`)
    }

    return {
      delivered: false,
      detail: `派活失败：${cliLaunch.detail}`
    }
  }

  async function bindScope(input: ScopeInput) {
    const meta = await resolveScopeMeta(input)
    const current = company.scopes[meta.scopeKey]
    if (!current || JSON.stringify(current.meta) !== JSON.stringify(meta)) {
      if (current) current.meta = meta
      else company.scopes[meta.scopeKey] = emptyScope(meta)
      await persist()
    }
    return meta
  }

  // Dispatch calls on different projects run concurrently, with writes ordered per project.
  const scopedRequests = new Set([
    'dispatchTask', 'meetingSend', 'meetingForward', 'meetingMarkRead', 'meetingSyncReports',
    'stopSubtask', 'stopEmployeeWork', 'markReplyRead', 'handoffOutput', 'readEmployeeOutput', 'readSubtaskOutput', 'openEmployeeChat', 'createRun',
    'advanceStep', 'searchWorkspaceFiles', 'saveAttachment', 'readEmployeeMemory',
    'readInstalledSkill', 'resetScopeSessions'
  ])
  const handle = (name: string, fn: (input: any, scopeKey: string) => Promise<any>) => {
    orca.panels.handle(name as any, async (raw: any) => {
      const input = raw ?? {}
      if (name === 'studio.openHall') return clean(await fn(input, ''))
      const meta = await bindScope(input)
      const key = meta.scopeKey
      return schedule(scopedRequests.has(name.slice(7)) ? key : null, async () => {
        if (input.attachments?.length) {
          const root = await workspaceRoot(key)
          const dir = await assertLocalPath(root, '.orca', 'studio-attachments')
          for (const att of input.attachments as ComposerAttachment[]) {
            if (path.resolve(path.dirname(att.absPath)) !== path.resolve(dir)) throw new Error('拒绝引用其他项目的附件')
            await assertLocalPath(dir, path.basename(att.absPath))
          }
        }
        return clean(await fn(input, key))
      })
    })
  }

  await refreshCliData('full')
  await loadState()
  await listScopes()
  await refreshSubtasks(cachedWorkers)
  if (Object.entries(company.scopes).some(([key, s]) => Object.values(s.seatRuntime).some((rt) => rt.sessionId) ||
      resolveActiveSubtasksForScope(key).size)) {
    ensureWorkingPoll(30000)
  }

  orca.commands.register('open-hall', async () => (await openHallInMainEditor()).message)
  orca.commands.register('refresh-state', async () => {
    const meta = await bindScope({})
    await schedule(null, async () => {
      await refreshCliData('full')
      return broadcastUpdate(false, meta.scopeKey)
    })
    return '已刷新工作室状态'
  })
  orca.events.on('agent.status.changed', () => ensureWorkingPoll(10000))
  const refreshWorkspace = () => {
    void bindScope({ followFocusedWorkspace: true }).then(({ scopeKey }) =>
      schedule(scopeKey, () => broadcastUpdate(false, scopeKey, true))).catch((err) => orca.log(String(err)))
  }
  orca.events.on('workspace.changed', refreshWorkspace)
  orca.events.on('workspace.created', refreshWorkspace)

  handle('studio.resolveScope', async (_, scopeKey) => company.scopes[scopeKey].meta)
  async function refreshSnapshot(scopeKey: string, refreshCli: boolean) {
    if (refreshCli) await refreshCliData('full')
    else if (Date.now() - lastCliFetchAt > 15000) {
      void refreshCliData(true)
        .then(() => schedule(scopeKey, () => broadcastUpdate(false, scopeKey)))
        .catch((err) => orca.log(String(err)))
    }
    const revision = company.companyRevision
    const changed = await syncCompany(scopeKey)
    const snap = await buildSnapshot(false, scopeKey, true)
    if (revision !== company.companyRevision) orca.panels.post('studio.updated', snap)
    for (const key of changed) if (key !== scopeKey) await broadcastUpdate(false, key)
    return snap
  }

  handle('studio.snapshot', async (input, scopeKey) => {
    const recent = recentSnapshots.get(scopeKey)
    const scope = company.scopes[scopeKey]
    if (input.scopeHint && !input.refreshCli && recent && recent.companyRevision === company.companyRevision &&
        recent.state.updatedAt === scope.updatedAt && recent.activeScope.workspaceName === scope.meta.workspaceName &&
        recent.activeScope.workspaceId === scope.meta.workspaceId) {
      void schedule(null, async () => {
        const next = await refreshSnapshot(scopeKey, false)
        if (JSON.stringify(recent) !== JSON.stringify(next)) orca.panels.post('studio.updated', next)
      }).catch((err) => orca.log(String(err)))
      return recent
    }
    return refreshSnapshot(scopeKey, Boolean(input.refreshCli))
  })
  handle('studio.openHall', openHallInMainEditor)

  handle('studio.saveCompanyName', async ({ companyName }, scopeKey) => {
    const cur = projectState(scopeKey)
    await saveState(scopeKey, { ...cur, companyName: companyName.trim() || cur.companyName })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.setActiveProject', async ({ projectId }) => {
    const meta = await bindScope({ scopeHint: projectId ? { projectId } : null })
    return buildSnapshot(false, meta.scopeKey)
  })

  handle('studio.updateDepartment', async ({ departmentId, name, capacity, accent, rugTint }, scopeKey) => {
    const cur = projectState(scopeKey)
    const targetDept = cur.departments.find((d) => d.id === departmentId)
    if (!targetDept || targetDept.locked) return buildSnapshot(false, scopeKey)
    const occupants = cur.seats
      .filter((s) => s.departmentId === departmentId)
      .sort((a, b) => a.seatIndex - b.seatIndex)
    const requestedCap =
      capacity !== undefined ? clampCapacity(capacity) : clampCapacity(targetDept.capacity)
    const safeCap = Math.max(1, Math.min(6, Math.max(occupants.length, requestedCap)))

    const departments = cur.departments.map((d) =>
      d.id === departmentId
        ? {
            ...d,
            ...(name !== undefined ? { name: name.trim() || d.name } : {}),
            ...(accent !== undefined ? { accent } : {}),
            ...(rugTint !== undefined ? { rugTint } : {}),
            capacity: safeCap
          }
        : d
    )

    const needsCompact = occupants.some((s) => s.seatIndex >= safeCap)
    const compactedIndexById = new Map<string, number>()
    if (needsCompact) {
      occupants.forEach((s, idx) => compactedIndexById.set(s.id, idx))
    }
    const seats = cur.seats.map((s) =>
      compactedIndexById.has(s.id) ? { ...s, seatIndex: compactedIndexById.get(s.id)! } : s
    )
    await saveState(scopeKey, { ...cur, departments, seats })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.removeDeskSlot', async ({ departmentId, slotIndex, deleteIfLast }, scopeKey) => {
    const cur = projectState(scopeKey)
    const d = cur.departments.find((x) => x.id === departmentId)
    if (!d || d.locked) return buildSnapshot(false, scopeKey)
    const cap = clampCapacity(d.capacity)
    const occupants = cur.seats.filter((s) => s.departmentId === departmentId)
    if (occupants.some((s) => s.seatIndex === slotIndex)) return buildSnapshot(false, scopeKey)
    if (cap <= 1) {
      if (deleteIfLast) {
        const remaining = cur.departments
          .filter((x) => x.id !== departmentId)
          .map((dept, order) => ({ ...dept, order }))
        await saveState(scopeKey, { ...cur, departments: remaining })
      }
    } else if (slotIndex >= 0 && slotIndex < cap) {
      const seats = cur.seats.map((s) =>
        s.departmentId === departmentId && s.seatIndex > slotIndex
          ? { ...s, seatIndex: s.seatIndex - 1 }
          : s
      )
      await saveState(scopeKey, {
        ...cur,
        departments: cur.departments.map((x) =>
          x.id === departmentId ? { ...x, capacity: cap - 1 } : x
        ),
        seats
      })
    }
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.deleteDepartment', async ({ departmentId, mode = 'evacuate' }, scopeKey) => {
    const cur = projectState(scopeKey)
    const target = cur.departments.find((d) => d.id === departmentId)
    if (!target || target.locked) return buildSnapshot(false, scopeKey)
    const remaining = cur.departments
      .filter((d) => d.id !== departmentId)
      .map((d, order) => ({ ...d, order }))
    const keptSeats = cur.seats.filter((s) => s.departmentId !== departmentId)
    const removedIds = new Set<string>()
    const occupied = cur.seats
      .filter((s) => s.departmentId === departmentId)
      .sort((a, b) => a.seatIndex - b.seatIndex)

    if (mode === 'evacuate' && remaining.length > 0) {
      for (const seat of occupied) {
        const slot = findFirstOpenSlot(remaining, keptSeats)
        if (slot) {
          keptSeats.push({ ...seat, departmentId: slot.departmentId, seatIndex: slot.seatIndex })
        } else {
          removedIds.add(seat.id)
        }
      }
    } else {
      for (const seat of occupied) removedIds.add(seat.id)
    }

    const cleanedSeats =
      removedIds.size > 0
        ? keptSeats.map((s) =>
            s.nextSeatId && removedIds.has(s.nextSeatId) ? { ...s, nextSeatId: null } : s
          )
        : keptSeats

    await saveState(scopeKey, { ...cur, departments: remaining, seats: cleanedSeats })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.moveSeat', async ({ seatId, targetDepartmentId, targetSlotIndex }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    const dept = cur.departments.find((d) => d.id === targetDepartmentId)
    if (!seat || !dept || seat.locked || dept.locked) return buildSnapshot(false, scopeKey)
    const cap = clampCapacity(dept.capacity)
    let desired: number | undefined
    if (targetSlotIndex !== undefined) {
      desired = targetSlotIndex
    } else {
      for (let idx = 0; idx < cap; idx += 1) {
        if (
          !cur.seats.some(
            (s) => s.id !== seatId && s.departmentId === targetDepartmentId && s.seatIndex === idx
          )
        ) {
          desired = idx
          break
        }
      }
    }
    if (desired === undefined || desired < 0 || desired >= cap) return buildSnapshot(false, scopeKey)
    if (seat.departmentId === targetDepartmentId && seat.seatIndex === desired) {
      return buildSnapshot(false, scopeKey)
    }
    const occupant = cur.seats.find(
      (s) => s.id !== seatId && s.departmentId === targetDepartmentId && s.seatIndex === desired
    )
    let seats = cur.seats.map((s) =>
      s.id === seatId ? { ...s, departmentId: targetDepartmentId, seatIndex: desired! } : s
    )
    if (occupant) {
      seats = seats.map((s) =>
        s.id === occupant.id
          ? { ...s, departmentId: seat.departmentId, seatIndex: seat.seatIndex }
          : s
      )
    }
    await saveState(scopeKey, { ...cur, seats })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.addDepartment', async ({ name, accent, rugTint }, scopeKey) => {
    const cur = projectState(scopeKey)
    const nextDept: Department = {
      id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      name: name.trim() || '新隔间',
      accent: accent || '#5b8cc9',
      rugTint: rugTint || '#ebf2fa',
      order: cur.departments.length,
      capacity: 2
    }
    await saveState(scopeKey, { ...cur, departments: [...cur.departments, nextDept] })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.assignBot', async ({ botId, departmentId, roleId }, scopeKey) => {
    await refreshCliData('full')
    const cur = projectState(scopeKey)
    const bot = cachedBots.find((b) => b.id === botId)
    if (!bot) return buildSnapshot(false, scopeKey)
    if (cur.seats.some((s) => s.botId === bot.id)) return buildSnapshot(false, scopeKey)
    const slot = findFirstOpenSlot(cur.departments, cur.seats, departmentId)
    if (!slot) return buildSnapshot(false, scopeKey)

    const tpl = roleId ? findRoleTemplate(roleId) : undefined
    const look = tpl?.look ?? LOOK_PRESETS[cur.seats.length % LOOK_PRESETS.length]
    const picked = resolveModelSelection(cachedCatalog, bot.agent || 'antigravity', null, null)
    const seat: EmployeeSeat = {
      id: `bot_${bot.id.slice(0, 8)}`,
      bindingKind: 'orca-bot',
      botId: bot.id,
      botName: bot.name,
      botHomePath: bot.homePath ?? null,
      botFolderWorkspaceId: bot.workspaceId ?? null,
      name: bot.name,
      title: tpl?.title ?? '正式版 Orca Bot',
      roleId: tpl?.roleId ?? 'custom',
      departmentId: slot.departmentId,
      seatIndex: slot.seatIndex,
      agent: picked.agent,
      model: picked.model,
      effort: picked.effort,
      projectId: null,
      handoffPolicy: tpl?.defaultHandoffPolicy ?? 'report_to_boss',
      nextSeatId: null,
      soulPurpose: bot.specialty || tpl?.soulPurpose || 'Orca 正式版 Bot 员工',
      look: { ...look },
      rules: []
    }
    await saveState(scopeKey, { ...cur, seats: [...cur.seats, seat] })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.hireEmployee', async (input, scopeKey) => {
    await refreshCliData(false)
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const slot = findFirstOpenSlot(cur.departments, cur.seats, input.departmentId)
    if (!slot) throw new Error('当前所有隔间工位已满，请先在「隔间」中添加工位')
    const picked = resolveModelSelection(cachedCatalog, input.agent, input.model, input.effort)
    const seatId = 'emp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
    const seat: EmployeeSeat = {
      id: seatId,
      bindingKind: 'studio-agent',
      name: input.name.trim(),
      title: input.title.trim() || input.name.trim(),
      roleId: input.roleId || 'custom',
      departmentId: slot.departmentId,
      seatIndex: slot.seatIndex,
      agent: picked.agent,
      model: picked.model,
      effort: picked.effort,
      projectId: null,
      handoffPolicy: input.handoffPolicy,
      nextSeatId: input.nextSeatId,
      soulPurpose: input.soulPurpose.trim() || `你是${input.title}`,
      look: { ...input.look },
      rules: []
    }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    seat.workspacePath = homeDir
    await ensureEmployeeHomeFiles(homeDir, seat)
    const { installed } = await installSkillsToHome(homeDir, input.skills || [])
    await saveState(scopeKey, { ...cur, seats: [...cur.seats, seat] })
    return {
      snapshot: await broadcastUpdate(false, scopeKey),
      seatId,
      message: `已招聘 ${seat.name} 入座（${installed.length} 项技能）`
    }
  })

  handle('studio.updateSeat', async ({ seatId, patch }, scopeKey) => {
    const cur = projectState(scopeKey)
    const allowed = ['name', 'title', 'departmentId', 'seatIndex', 'handoffPolicy', 'nextSeatId', 'soulPurpose', 'look']
    const changes = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k)))
    const nextSeats = cur.seats.map((s) => (s.id === seatId ? { ...s, ...changes } : s))
    const updated = nextSeats.find((s) => s.id === seatId)
    if (updated && (patch.title !== undefined || patch.soulPurpose !== undefined || patch.name !== undefined)) {
      const { employeesRoot } = await readSettings()
      await ensureEmployeeHomeFiles(resolveSeatHomeDir(updated, employeesRoot), updated)
    }
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.moveDepartment', async ({ seatId, targetDepartmentId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const movingSeat = cur.seats.find((s) => s.id === seatId)
    const dept = cur.departments.find((d) => d.id === targetDepartmentId)
    if (!movingSeat || !dept || movingSeat.locked || dept.locked) {
      return { snapshot: await buildSnapshot(false, scopeKey), moved: false, message: '固定人事岗位不可移动' }
    }
    const cap = clampCapacity(dept?.capacity)
    let freeIdx: number | undefined
    for (let idx = 0; idx < cap; idx += 1) {
      if (
        !cur.seats.some(
          (s) => s.id !== seatId && s.departmentId === targetDepartmentId && s.seatIndex === idx
        )
      ) {
        freeIdx = idx
        break
      }
    }
    if (freeIdx === undefined) {
      const snapshot = await buildSnapshot(false, scopeKey)
      return { snapshot, moved: false, message: '该隔间工位已满' }
    }
    const nextSeats = cur.seats.map((s) =>
      s.id === seatId ? { ...s, departmentId: targetDepartmentId, seatIndex: freeIdx! } : s
    )
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { snapshot, moved: true, message: '已调整所属隔间' }
  })

  handle('studio.removeSeat', async ({ seatId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const target = cur.seats.find((s) => s.id === seatId)
    if (!target || target.locked) return buildSnapshot(false, scopeKey)
    const nextSeats = cur.seats
      .filter((s) => s.id !== seatId)
      .map((s) => (s.nextSeatId === seatId ? { ...s, nextSeatId: null } : s))
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.setEmployeeModel', async ({ seatId, agent, model, effort }, scopeKey) => {
    await refreshCliData(false)
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { snapshot: await buildSnapshot(false, scopeKey), message: '未找到该员工' }
    const picked = resolveModelSelection(cachedCatalog, agent, model, effort)
    let botSyncMsg = ''
    if (seat.bindingKind === 'orca-bot' && seat.botName) {
      const botRes = await setOfficialBotModel({
        botNameOrId: seat.botName,
        agent: picked.agent,
        model: picked.model,
        effort: picked.effort
      })
      botSyncMsg = botRes.ok ? '（已同步到官方 Bot）' : `（${botRes.detail}）`
    }
    const modelChanged =
      seat.agent !== picked.agent || seat.model !== picked.model || seat.effort !== picked.effort
    if (modelChanged) {
      clearScopedSession(scopeKey, seatId)
    }
    const nextSeats = cur.seats.map((s) =>
      s.id === seatId ? { ...s, ...picked, activeSessionId: null } : s
    )
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { snapshot, message: `模型已保存${botSyncMsg}` }
  })

  async function installQuickRuleForSeat(
    scopeKey: string,
    cur: CompanyState,
    seat: EmployeeSeat,
    instruction: string,
    title?: string,
    requestedScope?: 'project' | 'global'
  ): Promise<{ snapshot: StudioSnapshot; rule: EmployeeRule; message: string }> {
    const content = instruction.trim()
    if (!content) throw new Error('请输入要安装的规则内容')
    const cleanTitle = (title?.trim() || content.replace(/\s+/g, ' ').slice(0, 16)).trim()
    const ruleScope: 'project' | 'global' = requestedScope === 'project' ? 'project' : 'global'
    const rule: EmployeeRule = {
      id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      slug: employeeRuleSlug(cleanTitle || content.slice(0, 24)) || `rule-${Date.now()}`,
      title: cleanTitle,
      content,
      enabled: true,
      installedBy: '安人事',
      createdAt: Date.now(),
      ruleScope
    }
    const rules = [...(seat.rules ?? []), rule]
    const nextSeats = cur.seats.map((s) => (s.id === seat.id ? { ...s, rules } : s))
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const meta = company.scopes[scopeKey].meta
    if (ruleScope === 'project') {
      await writeProjectRuleFile(homeDir, meta, rule)
    } else {
      const globalRules = rules.filter((r) => r.ruleScope !== 'project')
      await ensureEmployeeHomeFiles(homeDir, { ...seat, rules: globalRules })
      await writeEmployeeRuleFile(homeDir, rule)
    }
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false, scopeKey)
    const scopeLabel = ruleScope === 'project' ? `本项目(${meta.workspaceName})` : '全公司通用'
    return { snapshot, rule, message: `安人事已为 ${seat.name} 安装${scopeLabel}规则「${rule.title}」` }
  }

  handle('studio.searchGithubSkills', async ({ query }) => {
    const res = await searchOnlineGitHubSkills(query || '')
    return res
  })

  handle('studio.delegateToSteward', async ({ targetSeatId, instruction, mode = 'general', ruleScope, newSession, attachments }, scopeKey) => {
    const cur = projectState(scopeKey)
    const content = instruction.trim() || (mode === 'general' ? attachmentOnlyPrompt(attachments) : '')
    if (!content) throw new Error('请输入要交给安人事执行的指令')

    const candidateTarget = targetSeatId ? cur.seats.find((s) => s.id === targetSeatId) : undefined
    const targetSeat =
      candidateTarget && !candidateTarget.locked && candidateTarget.roleId !== 'hr'
        ? candidateTarget
        : null

    if (mode === 'quick_rule') {
      const ruleTarget = targetSeat ?? cur.seats.find((s) => !s.locked && s.roleId !== 'hr')
      if (!ruleTarget) throw new Error('请先添加或让安人事招聘一位业务员工，再为其保存岗位规则')
      const res = await installQuickRuleForSeat(scopeKey, cur, ruleTarget, content, undefined, ruleScope)
      return {
        snapshot: res.snapshot,
        outcome: { delivered: true, detail: res.message },
        candidates: [],
        message: res.message
      }
    }

    // Open-ended HR Steward dispatch: works with 0 or N employees!
    const stewardSeat = cur.seats.find((s) => s.locked || s.roleId === 'hr')!
    const bossLogged = appendMeetingMessage(cur, {
      id: meetingBossId('meeting_boss_hr'),
      kind: 'boss',
      source: 'direct',
      createdAt: Date.now(),
      authorName: '老板',
      targetSeatIds: [stewardSeat.id],
      targetNames: [stewardSeat.name],
      content: `@${stewardSeat.name}${targetSeat ? `（关于 ${targetSeat.name}）` : ''} ${content}`,
      attachments: Array.isArray(attachments)
        ? attachments.map(attachmentSummary)
        : [],
      unread: false,
      decisionState: 'replied',
      projectName: company.scopes[scopeKey].meta.workspaceName
    })
    await saveState(scopeKey, bossLogged)
    const outcome = await dispatchSeat(
      bossLogged, scopeKey,
      stewardSeat,
      content,
      `安人事执行：${content.slice(0, 28)}`,
      { focusWindow: false, newSession, attachments, hrTargetSeat: targetSeat }
    )
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      snapshot,
      outcome,
      candidates: [],
      message: outcome.steered ? outcome.detail : outcome.delivered
        ? '已交给安人事处理（后台执行中，招人/建隔间/装技能将自动同步到办公室）'
        : `委派提示：${outcome.detail}`
    }
  })

  handle('studio.toggleRule', async ({ seatId, ruleId, enabled }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return buildSnapshot(false, scopeKey)
    const targetRule = (seat.rules ?? []).find((r) => r.id === ruleId)
    if (!targetRule) return buildSnapshot(false, scopeKey)
    const rules = (seat.rules ?? []).map((r) =>
      r.id === ruleId ? { ...r, enabled: Boolean(enabled) } : r
    )
    const nextSeat = { ...seat, rules }
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const updatedRule = rules.find((r) => r.id === ruleId)!
    if (updatedRule.ruleScope === 'project') {
      await writeProjectRuleFile(homeDir, company.scopes[scopeKey].meta, updatedRule)
    } else {
      const globalRules = rules.filter((r) => r.ruleScope !== 'project')
      await ensureEmployeeHomeFiles(homeDir, { ...nextSeat, rules: globalRules })
    }
    await saveState(scopeKey, { ...cur, seats: cur.seats.map((s) => (s.id === seatId ? nextSeat : s)) })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.removeRule', async ({ seatId, ruleId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return buildSnapshot(false, scopeKey)
    const removed = (seat.rules ?? []).find((r) => r.id === ruleId)
    if (!removed) return buildSnapshot(false, scopeKey)
    const rules = (seat.rules ?? []).filter((r) => r.id !== ruleId)
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const nextSeat = { ...seat, rules }
    if (removed.ruleScope === 'project') {
      await removeProjectRuleFile(homeDir, company.scopes[scopeKey].meta, removed.slug)
    } else {
      await removeEmployeeRuleFile(homeDir, removed.slug)
      const globalRules = rules.filter((r) => r.ruleScope !== 'project')
      await ensureEmployeeHomeFiles(homeDir, { ...nextSeat, rules: globalRules })
    }
    await saveState(scopeKey, { ...cur, seats: cur.seats.map((s) => (s.id === seatId ? nextSeat : s)) })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.moveRuleScope', async ({ seatId, ruleId, targetScope }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return buildSnapshot(false, scopeKey)
    const target = (seat.rules ?? []).find((r) => r.id === ruleId)
    if (!target) return buildSnapshot(false, scopeKey)
    const nextScope: 'project' | 'global' = targetScope === 'project' ? 'project' : 'global'
    if ((target.ruleScope ?? 'global') === nextScope) return buildSnapshot(false, scopeKey)

    const movedRule: EmployeeRule = { ...target, ruleScope: nextScope }
    const rules = (seat.rules ?? []).map((r) => (r.id === ruleId ? movedRule : r))
    const nextSeat = { ...seat, rules }
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const meta = company.scopes[scopeKey].meta
    const globalRules = rules.filter((r) => r.ruleScope !== 'project')

    if (nextScope === 'project') {
      await removeEmployeeRuleFile(homeDir, target.slug)
      await writeProjectRuleFile(homeDir, meta, movedRule)
      await ensureEmployeeHomeFiles(homeDir, { ...nextSeat, rules: globalRules })
    } else {
      await removeProjectRuleFile(homeDir, meta, target.slug)
      await writeEmployeeRuleFile(homeDir, movedRule)
      await ensureEmployeeHomeFiles(homeDir, { ...nextSeat, rules: globalRules })
    }

    await saveState(scopeKey, { ...cur, seats: cur.seats.map((s) => (s.id === seatId ? nextSeat : s)) }, true)
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.markReplyRead', async ({ seatId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const nextFeed = (cur.meetingFeed ?? []).map((m) =>
      m.seatId === seatId
        ? { ...m, unread: false, decisionState: m.decisionState === 'pending' ? ('acknowledged' as const) : m.decisionState }
        : m
    )
    await saveState(scopeKey, {
      ...cur,
      seats: cur.seats.map((s) => (s.id === seatId ? { ...s, hasUnreadReply: false } : s)),
      meetingFeed: nextFeed
    })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.meetingSend', async (input, scopeKey) => {
    const cur = projectState(scopeKey)
    const rawPrompt = String(input?.prompt ?? '').trim()
    const attachments = Array.isArray(input?.attachments) ? input.attachments : []
    const explicitIds = Array.isArray(input?.targetSeatIds) ? input.targetSeatIds : []
    const { seatIds: parsedIds } = extractMeetingMentionTargets(rawPrompt, cur.seats, Boolean(input.broadcastAll))
    // The meeting composer inserts recipients into the draft even for files alone.
    let prompt = rawPrompt
    if (attachments.length) {
      const recipients = new Set(['@全员', '@all', ...cur.seats.map((s) => '@' + s.name.toLowerCase())])
      if (!prompt || prompt.toLowerCase().split(/\s+/).every((token) => recipients.has(token))) {
        prompt = [prompt, attachmentOnlyPrompt(attachments)].filter(Boolean).join(' ')
      }
    }
    const targetIds = [...new Set([...explicitIds, ...parsedIds])].filter((id) =>
      cur.seats.some((s) => s.id === id)
    )
    if (!prompt || targetIds.length === 0) {
      return {
        delivered: false,
        detail: prompt ? '请先点选上方 @员工 或输入 @ 指定执行人' : '请输入要发送的内容',
        deliveredSeatIds: [],
        failedSeatIds: [],
        snapshot: await buildSnapshot(false, scopeKey)
      }
    }
    const targets = targetIds
      .map((id) => cur.seats.find((s) => s.id === id)!)
      .filter(Boolean)
    const quote = input?.quoteMessageId
      ? (cur.meetingFeed ?? []).find((m) => m.id === input.quoteMessageId)
      : undefined
    let bossContent = prompt
    if (quote) {
      bossContent += `\n\n## 会议室引用上下文（来自 ${quote.authorName}）\n${quote.content}`
    }
    if (input.quoteMessageId && !quote) throw new Error('当前项目中找不到被引用的汇报')
    const activeProjName = company.scopes[scopeKey].meta.workspaceName

    const bossMsg: MeetingMessage = {
      id: meetingBossId(),
      kind: 'boss',
      source: 'meeting',
      autoHandoff: input?.autoHandoff ?? null,
      createdAt: Date.now(),
      authorName: '老板',
      targetSeatIds: targets.map((s) => s.id),
      targetNames: targets.map((s) => s.name),
      content: prompt,
      quoteMessageId: quote?.id ?? null,
      quoteAuthorName: quote?.authorName ?? null,
      quotePreview: quote?.content ? stripMarkdownForPreview(quote.content, 240) : null,
      attachments: attachments.map(attachmentSummary),
      unread: false,
      decisionState: 'replied',
      projectName: activeProjName
    }
    let next = appendMeetingMessage(cur, bossMsg)
    if (quote) {
      const nextDecision = /打回|重做|返工/.test(prompt) ? ('rejected' as const) : ('replied' as const)
      const nextFeed = (next.meetingFeed ?? []).map((m) =>
        m.id === quote.id ? { ...m, unread: false, decisionState: nextDecision } : m
      )
      next = {
        ...next,
        meetingFeed: nextFeed,
        seats: next.seats.map((s) =>
          s.id === quote.seatId
            ? { ...s, hasUnreadReply: nextFeed.some((m) => m.seatId === s.id && m.unread) }
            : s
        )
      }
    }
    await saveState(scopeKey, next)
    const steeredNames: string[] = []
    const deliveredSeatIds: string[] = []
    const failedSeatIds: string[] = []
    const failures: string[] = []
    for (const seat of targets) {
      const latestState = projectState(scopeKey)
      const freshSeat = latestState.seats.find((s) => s.id === seat.id) ?? seat
      const collaboration =
        targets.length > 1
          ? `\n\n本次会议同批协作成员：${targets.map((s) => s.name).join('、')}`
          : ''
      const outcome = await dispatchSeat(
        latestState, scopeKey,
        freshSeat,
        `${bossContent}${collaboration}`,
        `会议室指令：${prompt.slice(0, 36)}`,
        {
          newSession: input?.newSession === true,
          autoHandoff: input?.autoHandoff ?? null,
          attachments
        }
      )
      if (outcome.steered) steeredNames.push(seat.name)
      if (outcome.delivered) deliveredSeatIds.push(seat.id)
      else {
        failedSeatIds.push(seat.id)
        failures.push(`${seat.name}：${outcome.detail || '请检查会话或项目工作区状态'}`)
      }
    }
    const snapshot = await broadcastUpdate(false, scopeKey)
    const names = targets
      .filter((t) => deliveredSeatIds.includes(t.id))
      .map((t) => t.name)
      .join('、')
    const steering = steeredNames.length ? `，已实时插话发给「${steeredNames.join('、')}」` : ''
    const success = names ? `已派发给 ${names}${steering}，回复将自动汇入会议室` : ''
    const failure = failures.length ? `派发失败：${failures.join('；')}` : ''
    return {
      delivered: deliveredSeatIds.length > 0,
      detail: [success, failure].filter(Boolean).join('。'),
      deliveredSeatIds,
      failedSeatIds,
      snapshot
    }
  })

  handle('studio.meetingForward', async ({ messageId, fromSeatId, toSeatId, note, summary }, scopeKey) => {
    const cur = projectState(scopeKey)
    const from = cur.seats.find((s) => s.id === fromSeatId)
    const to = cur.seats.find((s) => s.id === toSeatId)
    const source = messageId ? (cur.meetingFeed ?? []).find((m) => m.id === messageId) : undefined
    if (!from || !to || (messageId && !source)) {
      return {
        outcome: { delivered: false, detail: '未找到交接员工' },
        snapshot: await buildSnapshot(false, scopeKey)
      }
    }
    const content = source?.content || summary || from.lastReplyText || '请承接当前会议任务继续推进'
    const outcome = await dispatchSeat(
      cur, scopeKey,
      to,
      `请承接「${from.name}」的会议汇报继续推进：\n${content}${note ? `\n\n老板补充要求：${note}` : ''}`,
      `会议转交：${from.name} → ${to.name}`,
      { upstreamSummary: content, handoffFromSeatId: from.id }
    )
    // A failed reply handoff leaves the report actionable. Keep legacy boss decisions unchanged.
    if (!outcome.delivered && (!source || source.kind === 'employee_report')) {
      return { outcome, snapshot: await buildSnapshot(false, scopeKey) }
    }
    const latest = projectState(scopeKey)
    let next = latest
    if (source) {
      const updatedFeed = (latest.meetingFeed ?? []).map((m) =>
        m.id === source.id ? { ...m, unread: false, decisionState: 'forwarded' as const } : m
      )
      next = {
        ...latest,
        meetingFeed: updatedFeed,
        seats: latest.seats.map((s) =>
          s.id === from.id
            ? { ...s, hasUnreadReply: updatedFeed.some((m) => m.seatId === s.id && m.unread) }
            : s
        )
      }
    }
    next = appendMeetingMessage(next, {
      id: `meeting_forward_${Date.now().toString(36)}`,
      kind: 'handoff',
      createdAt: Date.now(),
      authorName: '老板指挥台',
      seatId: from.id,
      targetSeatIds: [to.id],
      targetNames: [to.name],
      content: `老板决策：已将「${from.name}」的汇报转交给「${to.name}」${note ? `（附言：${note}）` : ''}`,
      unread: false,
      decisionState: 'forwarded'
    })
    await saveState(scopeKey, next)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { outcome, snapshot }
  })

  handle('studio.meetingMarkRead', async ({ messageId, seatId, all }, scopeKey) => {
    const cur = projectState(scopeKey)
    let feed = [...(cur.meetingFeed ?? [])]
    if (all) {
      feed = feed.map((m) => ({
        ...m,
        unread: false,
        decisionState: m.decisionState === 'pending' ? 'acknowledged' : m.decisionState
      }))
    } else if (messageId) {
      feed = feed.map((m) =>
        m.id === messageId
          ? {
              ...m,
              unread: false,
              decisionState: m.decisionState === 'pending' ? 'acknowledged' : m.decisionState
            }
          : m
      )
    } else if (seatId) {
      feed = feed.map((m) =>
        m.seatId === seatId
          ? {
              ...m,
              unread: false,
              decisionState: m.decisionState === 'pending' ? 'acknowledged' : m.decisionState
            }
          : m
      )
    }
    const seats = cur.seats.map((s) => ({
      ...s,
      hasUnreadReply: feed.some((m) => m.seatId === s.id && m.unread)
    }))
    await saveState(scopeKey, { ...cur, seats, meetingFeed: feed })
    return broadcastUpdate(false, scopeKey)
  })

  handle('studio.meetingSyncReports', async (_, scopeKey) => {
    await refreshCliData(true)
    const { addedCount } = await pollScope(scopeKey, true)
    return { addedCount, snapshot: await broadcastUpdate(false, scopeKey) }
  })

  handle('studio.dispatchTask', async ({ seatId, prompt, taskTitle, newSession, focusWindow, attachments, autoHandoff = null }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) {
      return {
        outcome: { delivered: false, detail: '未找到该员工' },
        snapshot: await buildSnapshot(false, scopeKey)
      }
    }
    if (!prompt?.trim()) prompt = attachmentOnlyPrompt(attachments)
    const bossLogged = appendMeetingMessage(cur, {
      id: meetingBossId(),
      kind: 'boss',
      source: 'direct',
      autoHandoff,
      createdAt: Date.now(),
      authorName: '老板',
      targetSeatIds: [seat.id],
      targetNames: [seat.name],
      content: `@${seat.name} ${prompt}`,
      attachments: Array.isArray(attachments)
        ? attachments.map(attachmentSummary)
        : [],
      unread: false,
      decisionState: 'replied'
    })
    await saveState(scopeKey, bossLogged)
    const outcome = await dispatchSeat(bossLogged, scopeKey, seat, prompt, taskTitle || `派活 · ${seat.title}`, {
      newSession,
      autoHandoff,
      focusWindow,
      attachments
    })
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { outcome, snapshot }
  })

  handle('studio.searchWorkspaceFiles', async ({ query }, scopeKey) => {
    if (!resolveWorktreeForScope(scopeKey)) return { rootPath: null, files: [] }
    const rootPath = await workspaceRoot(scopeKey)
    const result = await searchWorkspaceFiles(rootPath, query || '')
    const root = await realpath(rootPath)
    const safe = await Promise.all(result.files.map(async (file) => {
      const resolved = await realpath(path.join(rootPath, file.path)).catch(() => null)
      if (!resolved || isBotHomeWorkspace({ path: resolved })) return false
      const rel = path.relative(root, resolved)
      return !rel.startsWith('..') && !path.isAbsolute(rel)
    }))
    return { ...result, files: result.files.filter((_, i) => safe[i]) }
  })

  // Keep incomplete uploads in memory. Only the final save resolves the workspace
  // and writes the file, after rechecking ownership and byte count.
  const uploads = new Map<string, { scopeKey: string; data: string; timer: NodeJS.Timeout }>()
  orca.panels.handle('studio.stageAttachmentChunk', async ({ scopeKey, uploadId, offset, dataBase64 }) => {
    if (!company.scopes[scopeKey] || !dataBase64 || dataBase64.length > 60 * 1024 ||
        dataBase64.length % 4 || !/^[A-Za-z0-9+/]+$/.test(dataBase64)) throw new Error('附件分块无效')
    if (!uploadId) {
      if (offset !== 0 || uploads.size >= 4) throw new Error('正在保存其他附件，请稍后重试')
      const id = randomUUID()
      const timer = setTimeout(() => uploads.delete(id), 60000).unref()
      uploads.set(id, { scopeKey, data: '', timer })
      uploadId = id
    }
    const entry = uploads.get(uploadId)
    if (!entry || entry.scopeKey !== scopeKey || entry.data.length !== offset) throw new Error('附件传输失效，请重新添加')
    if ((offset + dataBase64.length) * 3 / 4 > MAX_ATTACHMENT_BYTES) throw new Error('单个文件不能超过 16 MB')
    entry.data += dataBase64
    entry.timer.refresh()
    return { uploadId }
  })

  handle('studio.saveAttachment', async ({ dataBase64, mimeType, fileName, uploadId, size }, scopeKey) => {
    if (uploadId) {
      const entry = uploads.get(uploadId)
      if (!entry || entry.scopeKey !== scopeKey) throw new Error('附件传输失效，请重新添加')
      clearTimeout(entry.timer)
      uploads.delete(uploadId)
      if (!Number.isSafeInteger(size)) throw new Error('文件大小无效')
      dataBase64 = entry.data + dataBase64
    }
    const rootPath = await workspaceRoot(scopeKey)
    return saveComposerAttachment({
      dataBase64,
      expectedSize: size,
      mimeType,
      fileName,
      workspaceRoot: rootPath
    })
  })

  let recordingOwner: string | null = null
  handle('studio.voiceStart', async (_, scopeKey) => {
    const result = await voiceManager.startRecording()
    if (result.ok) recordingOwner = scopeKey
    return result
  })

  handle('studio.voiceStop', async (input, scopeKey) => {
    if (recordingOwner !== scopeKey) return { ok: false, text: '', error: '当前项目没有正在进行的录音' }
    recordingOwner = null
    return voiceManager.stopRecording(Boolean(input?.cancel))
  })

  handle('studio.handoffOutput', async ({ fromSeatId, summary }, scopeKey) => {
    const cur = projectState(scopeKey)
    const fromSeat = cur.seats.find((s) => s.id === fromSeatId)
    if (!fromSeat || !fromSeat.nextSeatId) {
      return {
        outcome: { delivered: false, detail: '未配置下一棒同事' },
        snapshot: await buildSnapshot(false, scopeKey)
      }
    }
    const nextSeat = cur.seats.find((s) => s.id === fromSeat.nextSeatId)
    if (!nextSeat) {
      return {
        outcome: { delivered: false, detail: '未找到下一棒同事' },
        snapshot: await buildSnapshot(false, scopeKey)
      }
    }
    const outcome = await dispatchSeat(
      cur, scopeKey,
      nextSeat,
      `请承接 ${fromSeat.name} 的上游产出继续推进：\n${summary}`,
      `交接：${fromSeat.name} → ${nextSeat.name}`,
      { upstreamSummary: summary, handoffFromSeatId: fromSeat.id }
    )
    const latest = projectState(scopeKey)
    const withHandoff = appendMeetingMessage(latest, {
      id: `meeting_handoff_${fromSeat.id}_${Date.now().toString(36)}`,
      kind: 'handoff',
      createdAt: Date.now(),
      authorName: '老板指挥台',
      seatId: fromSeat.id,
      targetSeatIds: [nextSeat.id],
      targetNames: [nextSeat.name],
      content: `交接流转：已将「${fromSeat.name}」的产出交给「${nextSeat.name}」`,
      unread: false,
      decisionState: 'forwarded'
    })
    await saveState(scopeKey, withHandoff)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { outcome, snapshot }
  })

  async function stopChild(scopeKey: string, seatId: string, st: SubtaskWorkerView) {
    try {
      const result = await serialSubtaskCli(async () => {
        // A concurrent refresh may have replaced the owner while this request was queued.
        const bot = company.seats.find((s) => s.id === seatId)?.botName
        if (!workerListAvailable || (bot && unavailableBots.has(bot)) ||
            !resolveActiveSubtasksForScope(scopeKey).get(seatId)?.some((t) => t.dispatchId === st.dispatchId)) {
          return { ok: false, detail: '无法确认当前项目的子任务归属，请刷新后重试' }
        }
        return (sessions.stopOrchestrationWorker ?? stopOrchestrationWorker)(st.dispatchId)
      })
      if (result.ok) subtaskActivityByDispatch.delete(st.dispatchId)
      return result
    } catch (err) {
      return { ok: false, detail: String(err) }
    }
  }

  async function logStop(scopeKey: string, seatId: string, content: string) {
    const now = Date.now()
    await saveState(scopeKey, appendMeetingMessage(projectState(scopeKey), {
      id: `meeting_stop_${seatId}_${now}`, kind: 'system', createdAt: now, seatId,
      authorName: '系统', content, unread: false, decisionState: 'acknowledged'
    }))
    return broadcastUpdate(true, scopeKey)
  }

  handle('studio.stopSubtask', async ({ dispatchId, seatId }, scopeKey) => {
    await refreshCliData(true)
    const active = resolveActiveSubtasksForScope(scopeKey)
    for (const [owner, tasks] of active) {
      if (seatId != null && owner !== seatId) continue
      const st = tasks.find((task) => task.dispatchId === dispatchId)
      if (!st) continue
      const result = await stopChild(scopeKey, owner, st)
      if (!result.ok) {
        return { ok: false, stopped: false, message: `停止子任务失败：${result.detail}`,
          snapshot: await broadcastUpdate(true, scopeKey) }
      }
      const message = `⏹ 老板已终止子任务：${stripMarkdownForPreview(st.title)}`
      return { ok: true, stopped: true, message, snapshot: await logStop(scopeKey, owner, message) }
    }
    return { ok: false, stopped: false, message: '当前项目中未找到该运行中子任务（已按项目隔离策略拦截）',
      snapshot: await buildSnapshot(false, scopeKey) }
  })

  handle('studio.stopEmployeeWork', async ({ seatId }, scopeKey) => {
    await refreshCliData(true)
    const scope = company.scopes[scopeKey]
    const seat = company.seats.find((s) => s.id === seatId)
    const tasks = resolveActiveSubtasksForScope(scopeKey).get(seatId) ?? []
    const key = runtimeKey(scopeKey, seatId)
    const parent = findSessionForScopedSeat(scopeKey, seatId, scope.seatRuntime[seatId])
    const parentBusy = parent?.state === 'working' ||
      (!parent && (optimisticWorkingUntil.get(key) ?? 0) > Date.now())
    if (!seat || (!parentBusy && !tasks.length)) {
      optimisticWorkingUntil.delete(key)
      return { ok: false, stoppedSubtasks: 0, steeredParent: false, requiresManualStop: false,
        message: '当前项目中未找到该员工的运行中任务', snapshot: await buildSnapshot(false, scopeKey) }
    }
    const rt = scope.seatRuntime[seatId] ??= runtimeOf({})
    const handle = toOrcaSessionHandle(rt.sessionId)
    const uuid = normalizeSessionUuid(handle)
    if (rt.stopRequested && !tasks.length) {
      const status = rt.stopRequestDelivered === false ? '停止请求未确认送达' : '已请求停止'
      return { ok: false, stoppedSubtasks: 0, steeredParent: false, requiresManualStop: true,
        alreadyRequested: true, message: `「${seat.name}」${status}（已禁自动交接），如仍在运行请点「去原对话停」`,
        snapshot: await buildSnapshot(false, scopeKey) }
    }
    // Persist the handoff veto before waiting on any stop command, even if a child fails.
    rt.stopRequested = true
    rt.stopRequestDelivered = false
    rt.pendingAutoHandoffOverride = false
    optimisticWorkingUntil.delete(key)
    activeTaskNoteBySeat.delete(key)
    if (uuid && canUseSessionForScope(uuid, scopeKey, seatId)) awaitingParentUntil.delete(uuid)
    await persist()

    let stoppedSubtasks = 0
    for (const st of tasks) {
      const result = await stopChild(scopeKey, seatId, st)
      if (result.ok) stoppedSubtasks++
    }
    const scopeName = scope.meta.workspaceName
    const failed = tasks.length - stoppedSubtasks
    let steeredParent = false
    let message = stoppedSubtasks
      ? `⏹ 老板已强停「${seat.name}」在「${scopeName}」的 ${stoppedSubtasks} 个子任务`
      : `⏹ 「${seat.name}」已禁自动交接`
    let ok = !failed
    // --now can only steer a running chat. Never wake an idle parent to stop it.
    if (parentBusy) {
      const stopped = stoppedSubtasks ? `已强停 ${stoppedSubtasks} 个子任务，` : ''
      let status = '停止请求发送失败，未找到本项目的主会话'
      let delivered = false
      if (handle && canUseSessionForScope(handle, scopeKey, seatId)) {
        const stopPrompt = `[${scopeName}] 【老板紧急终止指令】${stopped}请立刻停止当前执行，不要再修改项目文件、不要启动新子任务、也不要交接给下一棒同事，停止后请简短回复确认。`
        try {
          const result = await sessions.sendToExistingSession(handle, stopPrompt, { now: true })
          delivered = result.delivered
          steeredParent = delivered && result.steered === true
          status = delivered
            ? `已向「${seat.name}」发送停止请求${steeredParent ? '' : '（已排队）'}`
            : `向「${seat.name}」发送停止请求失败：${result.detail}`
        } catch (err) {
          status = `向「${seat.name}」发送停止请求失败：${err instanceof Error ? err.message : String(err)}`
        }
      }
      ok = ok && delivered
      rt.stopRequestDelivered = delivered
      message = `⏹ ${stopped}${status}（已禁自动交接）。Orca 插件暂不支持强停主聊天，如仍在运行请点「去原对话停」`
    }
    if (failed) message += `，${failed} 个子任务停止失败`
    return { ok, stoppedSubtasks, steeredParent, requiresManualStop: parentBusy,
      message, snapshot: await logStop(scopeKey, seatId, message) }
  })

  handle('studio.readSubtaskOutput', async ({ dispatchId, seatId }, scopeKey) => {
    const active = resolveActiveSubtasksForScope(scopeKey)
    const current = [...active.values()].flat().find((st) => st.dispatchId === dispatchId)
    const worker = cachedWorkers.find((w) => w.dispatchId === dispatchId)
    const stillActive = worker ? worker.active : [...cachedBotWorkByBot.values()].some((items) =>
      items.some((i) => i.dispatchId === dispatchId && activeBotItem(i)))
    const prior = seenSubtasksByScope.get(scopeKey)?.get(dispatchId)
    const matched = current ?? (!stillActive && prior)
    if (!matched || (seatId && (current ? !active.get(seatId)?.includes(current) : prior?.seatId !== seatId))) {
      return { ok: false, state: null, text: '当前项目中未找到该子任务（已按项目隔离策略拦截）', turns: [] }
    }
    return { ...await readSubtask(matched), title: matched.title, agent: matched.agent }
  })

  handle('studio.readEmployeeOutput', async ({ seatId }, scopeKey) => {
    await refreshCliData(true)
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { ok: false, state: null, text: '未找到该员工' }
    const rt = company.scopes[scopeKey].seatRuntime[seatId]
    const id = rt?.sessionId
    if (id && canUseSessionForScope(id, scopeKey, seatId)) {
      const res = await sessions.readAgentSessionOutput?.(id)
      if (res?.ok && !isSilentBotReply(res.text)) return res
      const session = findSessionForScopedSeat(scopeKey, seatId, rt)
      let text = session?.lastAssistantMessage
      if (!text && seat.bindingKind === 'orca-bot' && seat.botName) {
        const chat = await sessions.fetchOfficialBotChatBySessionId?.(seat.botName, id)
        if (chat && !chat.home && normalizeSessionUuid(chat.id) === normalizeSessionUuid(id)) text = chat.lastSaid
      }
      if (text && !isSilentBotReply(text)) {
        return { ok: true, state: session?.state ?? 'done', text, turns: [{ role: 'assistant', text }] }
      }
    }
    if (seat.lastReplyText) {
      return {
        ok: true,
        state: 'done',
        text: seat.lastReplyText,
        turns: [{ role: 'assistant', text: seat.lastReplyText }]
      }
    }

    return { ok: false, state: null, text: '暂未收到回答，可在底部直接派活。', turns: [] }
  })

  handle('studio.openEmployeeChat', async ({ seatId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { opened: false, message: '未找到该员工' }
    const scopedSessionId = company.scopes[scopeKey].seatRuntime[seatId]?.sessionId
    if (!scopedSessionId || !canUseSessionForScope(scopedSessionId, scopeKey, seatId)) {
      return { opened: false, message: '该员工在本项目尚无专属对话，请先派活。' }
    }
    if (seat.bindingKind === 'orca-bot' && seat.botName) {
      return (sessions.openOfficialBotChat ?? openOfficialBotChat)(seat.botName, scopedSessionId)
    }
    const target = resolveWorktreeForScope(scopeKey)
    if (target?.workspaceId && orca.host.has('workspace.open')) {
      await orca.host.call('workspace.open', { workspaceId: target.workspaceId })
      return { opened: true, message: `已前往工作区「${target.workspaceName}」查看详情` }
    }
    return { opened: false, message: '未找到对应的工作区' }
  })

  handle('studio.createRun', async ({ title, objective, startSeatId, seatIds }, scopeKey) => {
    const cur = projectState(scopeKey)
    const steps = buildWorkflowSteps(cur, startSeatId, seatIds)
    const run: WorkflowRun = {
      id: 'run_' + Date.now().toString(36),
      title: title.trim(),
      objective: objective.trim(),
      status: steps.length ? 'active' : 'completed',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      steps
    }
    const nextState = await saveState(scopeKey, { ...cur, runs: [run, ...cur.runs].slice(0, 40) })
    const firstSeatId = steps[0]?.seatId
    const firstSeat = firstSeatId ? cur.seats.find((s) => s.id === firstSeatId) : undefined
    const outcome = firstSeat
      ? await dispatchSeat(nextState, scopeKey, firstSeat, run.objective, `立项 · ${run.title}`)
      : { delivered: false, detail: '请先添加至少一位流水线员工' }
    return { snapshot: await broadcastUpdate(true, scopeKey), runId: run.id, outcome }
  })

  handle('studio.advanceStep', async (input, scopeKey) => {
    const cur = projectState(scopeKey)
    const run = cur.runs.find((r) => r.id === input.runId)
    if (!run) return { snapshot: await buildSnapshot(false, scopeKey), outcome: null, message: '未找到流水线' }
    const idx = run.steps.findIndex((s) => s.id === input.stepId)
    if (idx < 0) return { snapshot: await buildSnapshot(false, scopeKey), outcome: null, message: '未找到节点' }
    const step = run.steps[idx]
    const seat = cur.seats.find((s) => s.id === step.seatId)
    let outcome: DispatchOutcome | null = null
    if (input.action === 'reject') {
      step.status = 'in_progress'
      step.bossFeedback = input.bossFeedback || '请按反馈修改'
      if (seat) {
        outcome = await dispatchSeat(cur, scopeKey, seat, run.objective, `打回修改 · ${run.title}`, {
          bossFeedback: step.bossFeedback
        })
      }
    } else if (input.action === 'complete' && step.policyAtStart === 'report_to_boss') {
      step.status = 'awaiting_boss'
      step.artifactSummary = input.artifactSummary || step.artifactSummary
    } else {
      step.status = 'completed'
      step.completedAt = Date.now()
      step.artifactSummary = input.artifactSummary || step.artifactSummary
      const next = run.steps[idx + 1]
      if (next) {
        next.status = 'in_progress'
        next.startedAt = Date.now()
        const nextSeat = cur.seats.find((s) => s.id === next.seatId)
        if (nextSeat) {
          outcome = await dispatchSeat(cur, scopeKey, nextSeat, run.objective, `接力 · ${run.title}`, {
            upstreamSummary: step.artifactSummary,
            handoffFromSeatId: step.seatId
          })
        }
      } else {
        run.status = 'completed'
      }
    }
    run.updatedAt = Date.now()
    await saveState(scopeKey, { ...(projectState(scopeKey)), runs: [...cur.runs] })
    return { snapshot: await broadcastUpdate(true, scopeKey), outcome, message: '流水线已更新' }
  })

  handle('studio.searchSkills', async ({ query }) => {
    const skills = await searchCompanySkills(query)
    return { skills }
  })

  handle('studio.installSkills', async ({ seatId, skills }, scopeKey) => {
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) {
      return { installed: [], skipped: skills.map((s: { slug: string }) => s.slug), snapshot: await buildSnapshot(false, scopeKey) }
    }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const { installed, skipped } = await installSkillsToHome(homeDir, skills)
    if (installed.length) await saveState(scopeKey, cur, true)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { installed, skipped, snapshot }
  })

  handle('studio.readInstalledSkill', async ({ seatId, slug }, scopeKey): Promise<InstalledSkillDetail> => {
    const seat = projectState(scopeKey).seats.find((s) => s.id === seatId)
    const homeDir = seat ? resolveSeatHomeDir(seat, (await readSettings()).employeesRoot) : ''
    const owner = { seatId, seatName: seat?.name ?? '', homeDir }
    const detail = seat ? await readInstalledSkillForHome(homeDir, slug) : { ok: false as const, error: '未找到对应员工' }
    if (detail.ok) return { ...owner, ...detail }
    return {
      ...owner, ...detail, slug, name: '', description: '', skillDir: '', skillMdPath: '',
      markdown: '', extraFiles: [], updatedAt: null
    }
  })

  handle('studio.removeSkill', async ({ seatId, slug }, scopeKey) => {
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { removed: false, snapshot: await buildSnapshot(false, scopeKey) }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const removed = await removeSkillFromHome(homeDir, slug)
    if (removed) await saveState(scopeKey, cur, true)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { removed, snapshot }
  })

  handle('studio.bindSeatToOfficialBot', async ({ seatId, botId }, scopeKey) => {
    await refreshCliData('full')
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    const bot = cachedBots.find((b) => b.id === botId || b.name === botId)
    if (!seat || !bot) {
      return { snapshot: await buildSnapshot(false, scopeKey), message: '未找到对应员工或官方 Bot' }
    }
    const oldHome = resolveSeatHomeDir(seat, employeesRoot)
    const realBotHome = bot.homePath ?? (await resolveOfficialBotHomeDirById(bot.id))
    const updatedSeat: EmployeeSeat = {
      ...seat,
      bindingKind: 'orca-bot',
      botId: bot.id,
      botName: bot.name,
      botHomePath: realBotHome ?? null,
      botFolderWorkspaceId: bot.workspaceId ?? null,
      activeSessionId: null,
      migratedLegacyToBot: realBotHome ? 2 : undefined
    }
    const botHome = resolveSeatHomeDir(updatedSeat, employeesRoot)
    const mig = await migrateEmployeeHomeToOfficialBot(oldHome, botHome, updatedSeat)
    if (seat.model || seat.agent) {
      await setOfficialBotModel({
        botNameOrId: bot.name,
        agent: seat.agent,
        model: seat.model,
        effort: seat.effort
      }).catch(() => {})
    }
    const nextSeats = cur.seats.map((s) => (s.id === seatId ? updatedSeat : s))
    await saveState(scopeKey, { ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      snapshot,
      message: `已将「${seat.name}」绑定到左侧官方 Bot「${bot.name}」（迁移 ${mig.migratedSkills.length} 项技能、${mig.migratedRules} 条规则）`
    }
  })

  handle('studio.syncOfficialBots', async (_, scopeKey) => {
    await refreshCliData('full')
    const cur = projectState(scopeKey)
    const res = await autoLinkOfficialBots(scopeKey, cur)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      snapshot,
      linked: res.linked,
      message:
        res.linked.length > 0
          ? `已自动绑定并迁移 ${res.linked.length} 位官方 Bot：${res.linked.join('、')}`
          : '已刷新左侧官方 Bots（未发现新的同名待绑定 Bot）'
    }
  })

  handle('studio.proposeOfficialBots', async (input, scopeKey) => {
    await refreshCliData('full')
    const cur = projectState(scopeKey)
    const unbound = cur.seats.filter((s) => s.bindingKind !== 'orca-bot')
    const requestedIds = Array.isArray(input?.seatIds) && input.seatIds.length > 0 ? new Set(input.seatIds) : null
    const targets = (requestedIds ? unbound.filter((s) => requestedIds.has(s.id)) : unbound).sort(
      (a, b) => (a.locked || a.roleId === 'hr' ? -1 : b.locked || b.roleId === 'hr' ? 1 : 0)
    )
    if (targets.length === 0) {
      return {
        snapshot: await buildSnapshot(false, scopeKey),
        delivered: true,
        proposerBotName: null,
        count: 0,
        message: '所有员工均已绑定为左侧官方 Bot！'
      }
    }

    const hrBot = cur.seats.find((s) => (s.locked || s.roleId === 'hr') && s.bindingKind === 'orca-bot' && s.botName)
    const proposer =
      (input?.proposerBotName ? cachedBots.find((b) => b.name === input.proposerBotName) : undefined) ??
      (hrBot?.botName ? cachedBots.find((b) => b.name === hrBot.botName) : undefined) ??
      cachedBots.find((b) => !b.paused) ??
      cachedBots[0]

    if (!proposer) {
      return {
        snapshot: await buildSnapshot(false, scopeKey),
        delivered: false,
        proposerBotName: null,
        count: targets.length,
        message:
          '请先在 Orca 左侧 Bots 点「＋」创建第 1 个官方 Bot（建议命名为「安人事」），之后即可在工作室里一键批量把全部员工转为左侧官方 Bots！'
      }
    }

    const cmdLines = targets.map((s, idx) => {
      const purpose = (s.soulPurpose || `${s.title}：${s.name}`).replace(/[\r\n"]+/g, ' ').trim().slice(0, 140)
      const validBotAgents = new Set(['antigravity', 'codex', 'claude', 'pi', 'gemini', 'opencode'])
      const ag = validBotAgents.has(s.agent) ? s.agent : 'antigravity'
      const parts = [
        `orca bot create --offer`,
        `--name "${s.name.replace(/"/g, '')}"`,
        `--purpose "${purpose}"`,
        `--agent ${ag}`
      ]
      if (s.model) {
        parts.push(`--model "${s.model}"`)
        if (s.effort) parts.push(`--effort "${s.effort}"`)
      }
      return `${idx + 1}. **${s.name}（${s.title}）**：\n   \`${parts.join(' ')}\``
    })

    const body = [
      `老板希望把「${cur.companyName}」的以下 ${targets.length} 位员工升级为 **Orca 左侧官方 Bots**（以获得完整的原生 MEMORY.md 长期记忆、MCP 工具与独立主聊天）。`,
      '',
      '请你**立刻逐条执行**下面每一条 `orca bot create --offer` 命令，向老板弹出官方的 **Create bot** 确认卡片（不要省略任何一位，也不要等老板确认后再跑下一条）：',
      '',
      ...cmdLines,
      '',
      '全部提议卡片发完后，简短回复「已弹出全部创建卡片，请在上方逐个点击 Create bot；点击后 2.5D 办公室会自动绑定并迁移各自的全部技能包与规则」。'
    ].join('\n')

    const res = await dispatchToOfficialBotHomeChat({
      botName: proposer.name,
      subject: `批量提议创建 ${targets.length} 位官方 Bot 员工`,
      body,
      worktreeId: proposer.workspaceId ?? null,
      agent: proposer.agent || 'antigravity'
    })

    if (res.delivered) {
      // Keep polling for 3 minutes so every Create bot click auto-links & migrates skills within 3s!
      ensureWorkingPoll(180000)
      if (input?.openProposerChat !== false) {
        await openOfficialBotChat(proposer.name).catch(() => {})
      }
    }

    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      snapshot,
      delivered: res.delivered,
      proposerBotName: proposer.name,
      count: targets.length,
      message: res.delivered
        ? `已通过官方 Bot「${proposer.name}」发起 ${targets.length} 张官方 Create bot 卡片——点击卡片确认后，工作室将在 3 秒内自动绑定并迁移全部技能包与规则！`
        : `发起提议失败：${res.detail}`
    }
  })

  handle('studio.readEmployeeMemory', async ({ seatId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) {
      return {
        seatId,
        seatName: '',
        homeDir: '',
        isOfficialBot: false,
        memoryMd: '',
        journalFiles: []
      }
    }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    await ensureEmployeeHomeFiles(homeDir, seat, {
      preserveExistingSoul: seat.bindingKind === 'orca-bot'
    })
    const meta = company.scopes[scopeKey].meta
    await ensureProjectMemoryFile(homeDir, seat.name, meta)
    const project = await readProjectMemoryForHome(homeDir, meta)
    const mem = await readMemoryFilesForHome(homeDir)
    const suspectedGlobalLeakLines = detectProjectMemoryLeakLines(mem.memoryMd, meta)
    return {
      scopeKey,
      projectName: meta.workspaceName,
      projectMemoryPath: project.filePath,
      projectMemoryMd: project.content,
      suspectedGlobalLeakLines,
      seatId: seat.id,
      seatName: seat.name,
      homeDir,
      isOfficialBot: seat.bindingKind === 'orca-bot',
      memoryMd: mem.memoryMd,
      journalFiles: mem.journalFiles
    }
  })

  handle('studio.saveEmployeeMemory', async ({ seatId, memoryMd, target, scopeKey: explicitKey }, scopeKey) => {
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { ok: false, snapshot: await buildSnapshot(false, scopeKey), message: '未找到该员工' }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const project = target === 'project' || (!target && explicitKey)
    if (project) await saveProjectMemoryForHome(homeDir, company.scopes[scopeKey].meta, memoryMd || '')
    else {
      await saveMemoryMdForHome(homeDir, memoryMd || '')
      await saveState(scopeKey, cur, true)
    }
    const snapshot = await broadcastUpdate(false, scopeKey)
    return { ok: true, snapshot, message: `已保存「${seat.name}」的${project ? '本项目专属记忆' : '通用记忆 (MEMORY.md)'}` }
  })

  handle('studio.moveMemoryLeaksToProject', async ({ seatId }, scopeKey) => {
    const cur = projectState(scopeKey)
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    const meta = company.scopes[scopeKey].meta
    if (!seat) {
      return {
        movedCount: 0,
        memory: {
          scopeKey,
          projectName: meta.workspaceName,
          seatId,
          seatName: '',
          homeDir: '',
          isOfficialBot: false,
          memoryMd: '',
          journalFiles: [],
          suspectedGlobalLeakLines: []
        },
        snapshot: await buildSnapshot(false, scopeKey),
        message: '未找到该员工'
      }
    }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    await ensureEmployeeHomeFiles(homeDir, seat, { preserveExistingSoul: seat.bindingKind === 'orca-bot' })
    const moved = await moveProjectMemoryLeaks(homeDir, seat.name, meta)
    if (moved.movedCount > 0) {
      await saveState(scopeKey, cur, true)
    }
    const mem = await readMemoryFilesForHome(homeDir)
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      movedCount: moved.movedCount,
      memory: {
        scopeKey,
        projectName: meta.workspaceName,
        projectMemoryPath: moved.projectMemoryPath,
        projectMemoryMd: moved.projectMemoryMd,
        suspectedGlobalLeakLines: detectProjectMemoryLeakLines(mem.memoryMd, meta),
        seatId: seat.id,
        seatName: seat.name,
        homeDir,
        isOfficialBot: seat.bindingKind === 'orca-bot',
        memoryMd: mem.memoryMd,
        journalFiles: mem.journalFiles
      },
      snapshot,
      message:
        moved.movedCount > 0
          ? `已将 ${moved.movedCount} 条「${meta.workspaceName}」相关记录从通用记忆安全移入本项目专属记忆`
          : '通用记忆很干净，无需迁移'
    }
  })

  handle('studio.resetScopeSessions', async (_, scopeKey) => {
    const scope = company.scopes[scopeKey]
    let resetCount = 0
    for (const seatId of Object.keys(scope.seatRuntime)) {
      if (clearScopedSession(scopeKey, seatId)) resetCount += 1
    }
    scope.updatedAt = company.updatedAt = Date.now()
    await persist()
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      resetCount,
      snapshot,
      message:
        resetCount > 0
          ? `已重置「${scope.meta.workspaceName}」的 ${resetCount} 条员工独立会话（会议记录与项目记忆已保留，不影响其他项目）`
          : `「${scope.meta.workspaceName}」当前无待重置的会话`
    }
  })

  handle('studio.pruneMissingScopes', async (_, scopeKey) => {
    const { live } = await listScopes()
    const liveKeys = new Set(live.map((m) => m.scopeKey))
    const removedNames: string[] = []
    for (const [key, sc] of Object.entries(company.scopes)) {
      if (key === scopeKey || liveKeys.has(key)) continue
      const p = sc.meta.workspacePath
      if (!p) continue
      const missing = await stat(p).then(() => false, () => true)
      if (!missing) continue
      for (const seatId of Object.keys(sc.seatRuntime)) {
        clearScopedSession(key, seatId)
      }
      delete company.scopes[key]
      seenSubtasksByScope.delete(key)
      lastSubtaskSig.delete(key)
      recentSnapshots.delete(key)
      lastBroadcastSig.delete(key)
      removedNames.push(sc.meta.workspaceName || key)
    }
    if (removedNames.length > 0) {
      company.updatedAt = Date.now()
      await persist()
    }
    const snapshot = await broadcastUpdate(false, scopeKey)
    return {
      removedCount: removedNames.length,
      removedNames,
      snapshot,
      message:
        removedNames.length > 0
          ? `已清理 ${removedNames.length} 个已失效项目的历史作用域：${removedNames.join('、')}`
          : '当前没有已失效的历史项目作用域'
    }
  })

  return { pollWorkingSeats }
}

export function deactivate(): void {
  activeWorkingPollStop?.()
  activeWorkingPollStop = null
  activeVoiceManager?.dispose()
  activeVoiceManager = null
}
