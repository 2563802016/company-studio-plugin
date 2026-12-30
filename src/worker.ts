import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PluginRequestInput } from 'orca'
import type { JsonValue, OrcaWorkerApi, PluginEvents } from 'orca/worker'
import type {
  CompanyState,
  ComposerAttachment,
  Department,
  DispatchOutcome,
  EmployeeRule,
  EmployeeSeat,
  HandoffPolicy,
  InstalledAgentCatalog,
  LiveSeatStatus,
  LiveSeatView,
  OfficialBotInfo,
  ProjectSummary,
  StudioSnapshot,
  WorkflowRun,
  WorkflowStep
} from './protocol'
import {
  formatFileMentionPath,
  saveImageAttachment,
  searchWorkspaceFiles,
  StudioVoiceManager
} from './composer-tools'
import {
  buildHrGeneralPrompt,
  processHrActionInbox,
  writeHrRosterSnapshot
} from './hr-actions'
import {
  dispatchToOfficialBot,
  fetchAgentCatalog,
  fetchOfficialBotChats,
  fetchOfficialBots,
  fetchRunningAgentSessions,
  fetchWorktreePs,
  launchStudioChatViaCli,
  normalizeSessionUuid,
  openOfficialBotChat,
  readAgentSessionOutput,
  resolveOrcaExecutable,
  sendToExistingSession,
  setCliLogger,
  setOfficialBotModel,
  toOrcaSessionHandle,
  type LiveAgentSessionRow,
  type WorktreePsEntry
} from './orca-cli-bridge'
import {
  ensureEmployeeHomeFiles,
  employeeRuleSlug,
  installSkillsToHome,
  listInstalledSkillsForHome,
  migrateEmployeeHomeToOfficialBot,
  readDiskRulesForHome,
  readMemoryFilesForHome,
  removeEmployeeRuleFile,
  removeSkillFromHome,
  resolveLegacyStudioHomeDir,
  resolveOfficialBotHomeDirById,
  resolveSeatHomeDir,
  saveMemoryMdForHome,
  searchCompanySkills,
  searchOnlineGitHubSkills,
  upsertEmployeeRule
} from './skill-hunter'
import { DEFAULT_DEPARTMENTS, findRoleTemplate, LOOK_PRESETS, ROLE_TEMPLATES } from './templates'

const STATE_STORAGE_KEY = 'company_state_v1'
const HALL_FILE_REL = '.orca/company-hall.company-studio.json'
let activeWorkingPollStop: (() => void) | null = null
let activeVoiceManager: StudioVoiceManager | null = null

const FIXED_HR_DEPT_ID = 'fixed_hr_room'
const FIXED_HR_SEAT_ID = 'fixed_hr_seat'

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

function pickSmartRoleModel(
  catalog: readonly InstalledAgentCatalog[],
  roleId: string,
  fallbackAgent: string,
  fallbackModel?: string | null,
  fallbackEffort?: string | null
): { agent: string; model: string | null; effort: string | null } {
  const preferredByRole: Record<string, { agent: string; model: string; effort?: string }[]> = {
    pm: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }],
    ui: [
      { agent: 'antigravity', model: 'claude-sonnet-5-5', effort: 'high' },
      { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }
    ],
    dev: [
      { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
      { agent: 'antigravity', model: 'claude-opus-5-5', effort: 'high' }
    ],
    qa: [
      { agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
      { agent: 'antigravity', model: 'gemini-4-carbon', effort: 'medium' }
    ],
    video: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' }],
    hr: [{ agent: 'antigravity', model: 'gemini-4-carbon', effort: 'medium' }],
    growth: [{ agent: 'antigravity', model: 'gemini-4-neon', effort: 'medium' }]
  }

  for (const cand of preferredByRole[roleId] ?? []) {
    const ag = catalog.find((a) => a.id === cand.agent)
    const mod = ag?.models.find((m) => m.id === cand.model)
    if (ag && mod) {
      return resolveModelSelection(catalog, ag.id, mod.id, cand.effort ?? null)
    }
  }
  return resolveModelSelection(catalog, fallbackAgent, fallbackModel, fallbackEffort)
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

export function buildDispatchPrompt(input: {
  seat: EmployeeSeat
  departmentName: string
  homeDir: string
  nextSeat: EmployeeSeat | null
  taskTitle: string
  prompt: string
  upstreamSummary?: string
  bossFeedback?: string
  attachments?: readonly ComposerAttachment[]
  installedSkills?: readonly string[]
  workspaceRoot?: string | null
}): string {
  const enabledRules = (input.seat.rules ?? []).filter((r) => r.enabled)
  const lines = [
    `【AI 公司工作室派活】${input.taskTitle}`,
    `岗位：${input.departmentName} · ${input.seat.title}（${input.seat.name}）`,
    `专属目录：${input.homeDir}`,
    ...(input.workspaceRoot ? [`项目根目录：${input.workspaceRoot}`] : []),
    `完工策略：${policyLabel(input.seat.handoffPolicy)}`,
    input.nextSeat ? `下一棒同事：${input.nextSeat.name}（${input.nextSeat.title}）` : '下一棒：直接向老板汇报',
    '',
    '## 岗位职责',
    input.seat.soulPurpose
  ]
  if (enabledRules.length > 0) {
    lines.push(
      '',
      '## 必须严格遵守的岗位规则（由安人事安装）',
      ...enabledRules.map((r, idx) => `${idx + 1}. 【${r.title}】${r.content.trim()}`)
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

  const attachments = input.attachments ?? []
  if (attachments.length > 0) {
    lines.push(
      '',
      '## 附带图片附件（请直接使用读取/看图工具查看以下文件）',
      ...attachments.map(
        (att) => `- ${formatFileMentionPath(att.absPath)} （${att.name} · 路径：${att.absPath}）`
      )
    )
  }

  if (input.upstreamSummary) lines.push('', '## 上游交付摘要', input.upstreamSummary)
  if (input.bossFeedback) lines.push('', '## 老板修改意见', input.bossFeedback)
  lines.push(
    '',
    '## 交付规范',
    '1. 严格按岗位职责与上述岗位规则执行，涉及代码请基于当前项目真实文件分析或实现；若包含 @文件路径 或图片附件请务必读取查看。',
    '2. 完成后用清晰的分点总结核心产出、关键文件路径与下一棒建议。'
  )
  return lines.join('\n')
}

export function buildStewardHuntPrompt(input: {
  targetSeat: EmployeeSeat
  targetDepartmentName: string
  targetHomeDir: string
  installedSkills: readonly string[]
  instruction: string
  candidates: readonly import('./protocol').SkillCatalogEntry[]
}): string {
  const candLines =
    input.candidates.length > 0
      ? input.candidates
          .slice(0, 8)
          .map(
            (c, i) =>
              `${i + 1}. \`${c.slug}\` · GitHub: ${c.repo || ''} (★${c.stars ?? 0})\n   - 简介：${c.description}\n   - 原始文件：${c.rawUrl || c.repoUrl || ''}`
          )
      : ['（预检索暂无直接命中，请你主动联网搜索 GitHub / skills.sh / 开源 Agent Skills 仓库）']

  return [
    `【制度官·安人事委派任务】为「${input.targetSeat.name}」搜寻并安装专业 Skills / 制定岗位规则`,
    '',
    '## 你的角色',
    '你是公司的制度与技能官（安人事），负责代表老板为员工去 GitHub、skills.sh 等专业社区搜寻高质量 `SKILL.md` 并直接安装到员工目录，以及制定必须严格遵守的岗位规则。',
    '',
    '## 目标员工档案',
    `- 姓名：${input.targetSeat.name}`,
    `- 岗位：${input.targetDepartmentName} · ${input.targetSeat.title}`,
    `- 职责：${input.targetSeat.soulPurpose}`,
    `- 已有技能：${input.installedSkills.length > 0 ? input.installedSkills.join(', ') : '无'}`,
    `- 员工专属目录（必须把文件装在这里！）：${input.targetHomeDir}`,
    '',
    '## 老板指令',
    input.instruction,
    '',
    '## GitHub 预检索到的候选专业 Skills',
    ...candLines,
    '',
    '## 必须执行的落盘步骤',
    `1. 如果老板要求安装技能：从上述 GitHub 链接或你自行去 GitHub / skills.sh 搜到的高星专业仓库中，挑选最匹配的 1~3 个专业技能，拉取完整内容并写入 \`${input.targetHomeDir}\\skills\\<slug>\\SKILL.md\`（必须带 YAML frontmatter \`name\` 与 \`description\`），并同步复制一份到 \`${input.targetHomeDir}\\.agents\\skills\\<slug>\\SKILL.md\`。`,
    `2. 如果老板要求制定规则：将结构化、可执行的行为规则写入 \`${input.targetHomeDir}\\rules\\<slug>.md\`（头部包含 YAML frontmatter：\`title\`、\`installedBy: 安人事\`、\`enabled: true\`）。`,
    '3. 完成后向老板汇报：安装了哪些技能/规则、来源 GitHub 仓库链接、以及为什么适合该岗位。'
  ].join('\n')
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

function normalizePathKey(p: string): string {
  return p.replace(/[\\/]+$/, '').toLowerCase()
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  setCliLogger((msg) => orca.log(msg))
  const voiceManager = new StudioVoiceManager()
  activeVoiceManager = voiceManager

  const liveStatusByWorkspace = new Map<
    string,
    { state: 'working' | 'blocked' | 'waiting' | 'done'; title?: string; at: number }
  >()
  let cachedWorktrees: WorktreePsEntry[] = []
  let cachedBots: OfficialBotInfo[] = []
  let cachedCatalog: InstalledAgentCatalog[] = []
  let cachedSessions: LiveAgentSessionRow[] = []
  let cliWarning: string | null = null
  let lastCliFetchAt = 0
  let inflightCliRefresh: Promise<void> | null = null
  let workingPollTimer: ReturnType<typeof setInterval> | null = null
  let pollInFlight = false
  let recentDispatchUntil = 0
  const previousSessionState = new Map<string, string>()
  const optimisticWorkingUntil = new Map<string, number>()
  const activeTaskNoteBySeat = new Map<string, string>()
  let lastBroadcastSig = ''

  const findSessionForSeat = (seat: EmployeeSeat): LiveAgentSessionRow | undefined => {
    const seatUuid = normalizeSessionUuid(seat.activeSessionId)
    if (seatUuid) {
      const exact = cachedSessions.find((s) => normalizeSessionUuid(s.orcaSessionId) === seatUuid)
      if (exact) return exact
    }
    if (seat.bindingKind === 'orca-bot' && seat.botName) {
      return cachedSessions
        .filter((s) => s.workspace === seat.botName || s.title === seat.botName)
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
    }
    return undefined
  }

  const stopWorkingPoll = () => {
    if (workingPollTimer) clearInterval(workingPollTimer)
    workingPollTimer = null
    activeWorkingPollStop = null
  }

  const syncHrActionsIfAny = async (
    state: CompanyState
  ): Promise<{ state: CompanyState; changed: boolean }> => {
    const hrSeat = state.seats.find((s) => s.locked || s.roleId === 'hr')
    if (!hrSeat) return { state, changed: false }
    const { employeesRoot } = await readSettings()
    const hrHomeDir = resolveSeatHomeDir(hrSeat, employeesRoot)
    const res = await processHrActionInbox({
      hrHomeDir,
      state,
      catalog: cachedCatalog,
      employeesRoot,
      log: (msg) => orca.log(msg)
    })
    if (res.changed) {
      const saved = await saveState(res.state)
      return { state: saved, changed: true }
    }
    return { state, changed: false }
  }

  const autoLinkOfficialBots = async (
    state: CompanyState
  ): Promise<{ state: CompanyState; changed: boolean; linked: string[] }> => {
    if (cachedBots.length === 0) {
      return { state, changed: false, linked: [] }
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
          (b) => b.id === seat.botId || norm(b.name) === norm(seat.botName || seat.name)
        )
        const diskBotHome = await resolveOfficialBotHomeDirById(liveBot?.id ?? seat.botId)
        const realBotHome = liveBot?.homePath ?? diskBotHome ?? seat.workspacePath
        const nextWsId = liveBot?.workspaceId ?? seat.workspaceId
        let seatChanged = false
        let updated: EmployeeSeat = seat

        if (
          (liveBot && (liveBot.id !== seat.botId || liveBot.name !== seat.botName)) ||
          realBotHome !== seat.workspacePath ||
          nextWsId !== seat.workspaceId
        ) {
          updated = {
            ...updated,
            botId: liveBot?.id ?? seat.botId,
            botName: liveBot?.name ?? seat.botName,
            workspacePath: realBotHome,
            workspaceId: nextWsId
          }
          seatChanged = true
        }

        // One-time retroactive migration (v2: symlink-safe): copy legacy studio skills/rules into realBotHome
        if (realBotHome && updated.migratedLegacyToBot !== 2) {
          const legacyHome = resolveLegacyStudioHomeDir(updated, employeesRoot)
          await migrateEmployeeHomeToOfficialBot(legacyHome, realBotHome, updated)
          // Also check stray ~/.orca/bots/<name> if an earlier run guessed the folder by name
          const guessedBotHome = resolveSeatHomeDir({ ...updated, botName: updated.botName || updated.name, workspacePath: undefined })
          if (path.relative(guessedBotHome, realBotHome)) {
            await migrateEmployeeHomeToOfficialBot(guessedBotHome, realBotHome, updated)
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
        workspacePath: realBotHome,
        workspaceId: match.workspaceId ?? undefined,
        activeSessionId: null,
        migratedLegacyToBot: 2
      }
      await migrateEmployeeHomeToOfficialBot(oldHome, realBotHome, promotedSeat)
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

    if (!changed) return { state, changed: false, linked }
    const saved = await saveState({ ...state, seats: nextSeats })
    return { state: saved, changed: true, linked }
  }

  const pollWorkingSeats = async () => {
    if (pollInFlight) return
    pollInFlight = true
    try {
      await refreshCliData(true)
      const loaded = await loadState()
      const hrSync = await syncHrActionsIfAny(loaded)
      const botLink = await autoLinkOfficialBots(hrSync.state)
      const state = botLink.state
      let changed = hrSync.changed || botLink.changed
      let anyBusy = false
      const nextSeats = [...state.seats]
      const autoHandoffQueue: { fromSeat: EmployeeSeat; summary: string }[] = []
      for (const seat of nextSeats) {
        const seatUuid = normalizeSessionUuid(seat.activeSessionId)
        if (!seatUuid) continue
        const session = findSessionForSeat(seat)
        if (!session) continue
        if (session.state === 'working') {
          anyBusy = true
          // Fetch live tool/step activity so the boss sees WHAT the employee is doing in real time!
          if (seat.activeSessionId) {
            const liveRead = await readAgentSessionOutput(seat.activeSessionId)
            if (liveRead.ok && liveRead.text) {
              const firstLine = liveRead.text.replace(/\s+/g, ' ').trim().slice(0, 110)
              if (firstLine) activeTaskNoteBySeat.set(seat.id, firstLine)
            }
          }
        }
        const prev = previousSessionState.get(seatUuid)
        previousSessionState.set(seatUuid, session.state)
        const becameDone = session.state === 'done' && prev === 'working'
        const hasUnrecordedDone =
          session.state === 'done' &&
          !seat.lastReplyText &&
          Boolean(seat.activeSessionId) &&
          (session.updatedAt ?? 0) > (seat.lastReplyAt ?? 0)
        const freshAssistantText =
          session.state === 'done' &&
          session.lastAssistantMessage &&
          session.lastAssistantMessage.trim() !== (seat.lastReplyText ?? '').trim() &&
          (session.updatedAt ?? 0) > (seat.lastReplyAt ?? 0)
        if (becameDone || freshAssistantText || hasUnrecordedDone) {
          optimisticWorkingUntil.delete(seat.id)
          activeTaskNoteBySeat.delete(seat.id)
          const output = await readAgentSessionOutput(seat.activeSessionId!)
          const replyText = (output.ok && output.text ? output.text : session.lastAssistantMessage || '').trim()
          if (replyText) {
            const now = Date.now()
            seat.lastReplyText = replyText
            seat.hasUnreadReply = true
            seat.lastReplyAt = now
            changed = true
            if (
              (seat.handoffPolicy === 'auto_handoff' || seat.handoffPolicy === 'cc_and_handoff') &&
              seat.nextSeatId &&
              (seat.lastAutoHandoffAt ?? 0) < now - 5000
            ) {
              seat.lastAutoHandoffAt = now
              autoHandoffQueue.push({ fromSeat: { ...seat }, summary: replyText })
            }
          }
        }
      }
      if (changed) {
        const saved = await saveState({ ...state, seats: nextSeats })
        for (const item of autoHandoffQueue) {
          const nextTarget = saved.seats.find((s) => s.id === item.fromSeat.nextSeatId)
          if (!nextTarget) continue
          await dispatchSeat(
            saved,
            nextTarget,
            `请承接 ${item.fromSeat.name} 的产出继续推进：\n${item.summary.slice(0, 2000)}`,
            `自动交接：${item.fromSeat.name} → ${nextTarget.name}`,
            { upstreamSummary: item.summary.slice(0, 2000), focusWindow: false }
          )
        }
        await broadcastUpdate(false)
      } else if (anyBusy) {
        await broadcastUpdate(false, true)
      }
      if (!anyBusy && Date.now() > recentDispatchUntil) {
        stopWorkingPoll()
      }
    } finally {
      pollInFlight = false
    }
  }

  const ensureWorkingPoll = (graceMs = 0) => {
    if (graceMs > 0) {
      recentDispatchUntil = Math.max(recentDispatchUntil, Date.now() + graceMs)
    }
    if (!workingPollTimer) {
      workingPollTimer = setInterval(() => {
        void pollWorkingSeats()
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

  async function loadState(): Promise<CompanyState> {
    const raw = await orca.storage.get(STATE_STORAGE_KEY)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const candidate = raw as unknown as Partial<CompanyState>
      if (Array.isArray(candidate.departments) && Array.isArray(candidate.seats)) {
        return ensureFixedHrPresence({
          version: 1,
          companyName: candidate.companyName || 'AI 智造公司',
          activeProjectId: candidate.activeProjectId ?? null,
          departments: candidate.departments.map((d, idx) => ({
            ...d,
            order: typeof d.order === 'number' ? d.order : idx,
            capacity: clampCapacity(d.capacity)
          })),
          seats: candidate.seats.map((s) => ({
            ...s,
            rules: Array.isArray(s.rules) ? s.rules : [],
            hasUnreadReply: Boolean(s.hasUnreadReply),
            lastReplyText: s.lastReplyText ?? null,
            lastReplyAt: s.lastReplyAt ?? null
          })),
          runs: Array.isArray(candidate.runs) ? candidate.runs : [],
          updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now()
        })
      }
    }
    const { companyName } = await readSettings()
    return createDefaultState(companyName)
  }

  async function saveState(next: CompanyState): Promise<CompanyState> {
    const stamped: CompanyState = JSON.parse(
      JSON.stringify({ ...next, updatedAt: Date.now() })
    ) as CompanyState
    await orca.storage.set(STATE_STORAGE_KEY, stamped as unknown as JsonValue)
    return stamped
  }

  async function refreshCliData(force = false): Promise<void> {
    const hasModels = cachedCatalog.some((a) => a.models.length > 0)
    const stale = Date.now() - lastCliFetchAt > 15000
    if (!force && hasModels && !stale) {
      return
    }
    if (inflightCliRefresh) {
      return inflightCliRefresh
    }
    inflightCliRefresh = (async () => {
      const worktrees = await fetchWorktreePs()
      const [botsRes, catRes, sessions] = await Promise.all([
        fetchOfficialBots(worktrees),
        fetchAgentCatalog(),
        fetchRunningAgentSessions()
      ])
      cachedWorktrees = worktrees
      if (botsRes.bots.length > 0 || !botsRes.warning) {
        cachedBots = botsRes.bots
      }
      if (catRes.catalog.some((a) => a.models.length > 0)) {
        cachedCatalog = catRes.catalog
      } else if (cachedCatalog.length === 0 && catRes.catalog.length > 0) {
        cachedCatalog = catRes.catalog
      }
      cachedSessions = sessions
      cliWarning = catRes.warning || botsRes.warning
      lastCliFetchAt = Date.now()
    })().finally(() => {
      inflightCliRefresh = null
    })
    return inflightCliRefresh
  }

  async function hydrateSeatsWithRealModels(state: CompanyState): Promise<CompanyState> {
    if (!cachedCatalog.some((a) => a.models.length > 0) || state.seats.length === 0) {
      return state
    }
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
    if (!changed) {
      return state
    }
    return saveState({ ...state, seats: nextSeats })
  }

  async function updateStatusBar(liveSeats: readonly LiveSeatView[]): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const busy = liveSeats.filter((s) => s.liveStatus === 'working').length
    const replied = liveSeats.filter((s) => s.liveStatus === 'replied').length
    const approval = liveSeats.filter((s) => s.liveStatus === 'approval').length
    let text = '公司大厅'
    let tone: 'accent' | 'warning' | 'success' = 'accent'
    if (approval > 0) {
      text = `公司大厅 · ${approval} 待审批`
      tone = 'warning'
    } else if (busy > 0) {
      text = `公司大厅 · ${busy} 忙碌`
      tone = 'success'
    } else if (replied > 0) {
      text = `公司大厅 · ${replied} 新回复`
      tone = 'success'
    } else if (liveSeats.length > 0) {
      text = `公司大厅 (${liveSeats.length})`
    }
    await orca.host
      .call('statusBar.update', { id: 'company-hall-btn', text, tone, tooltip: '打开 2.5D 公司大厅' })
      .catch(() => {})
  }

  async function buildSnapshot(refreshCli = false): Promise<StudioSnapshot> {
    if (refreshCli) {
      await refreshCliData(true)
    } else if (!cachedCatalog.some((a) => a.models.length > 0)) {
      await refreshCliData(false)
    } else if (Date.now() - lastCliFetchAt > 15000) {
      void refreshCliData(true)
        .then(() => broadcastUpdate(false))
        .catch(() => {})
    }
    const rawState = await loadState()
    const hrSynced = await syncHrActionsIfAny(rawState)
    const botLinked = await autoLinkOfficialBots(hrSynced.state)
    const state = await hydrateSeatsWithRealModels(botLinked.state)
    const { employeesRoot } = await readSettings()

    const [wsRes, projRes, ctxRes] = await Promise.all([
      orca.host.has('workspace.list')
        ? orca.host.call('workspace.list', { includeStatus: true }).catch(() => null)
        : Promise.resolve(null),
      orca.host.has('project.list')
        ? orca.host.call('project.list').catch(() => null)
        : Promise.resolve(null),
      orca.host.has('workspace.readContext')
        ? orca.host.call('workspace.readContext').catch(() => null)
        : Promise.resolve(null)
    ])

    const workspaces = wsRes?.workspaces ?? []
    const projects: ProjectSummary[] = (projRes?.projects ?? [])
      .filter((p) => !p.hidden)
      .map((p) => ({ id: p.id, name: p.name, path: p.path, kind: p.kind }))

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

    for (const seat of state.seats) {
      const dept = deptById.get(seat.departmentId) ?? state.departments[0]
      if (!dept) {
        syncedSeats.push(seat)
        continue
      }
      const homeDir = resolveSeatHomeDir(seat, employeesRoot)
      const [installedSkills, diskRules, memInfo] = await Promise.all([
        listInstalledSkillsForHome(homeDir),
        readDiskRulesForHome(homeDir),
        readMemoryFilesForHome(homeDir)
      ])
      const { merged: mergedRules, changed: seatRulesChanged } = mergeSeatRulesWithDisk(
        seat.rules,
        diskRules
      )
      const effectiveSeat = seatRulesChanged ? { ...seat, rules: mergedRules } : seat
      syncedSeats.push(effectiveSeat)
      if (seatRulesChanged) {
        rulesMergedChanged = true
        await ensureEmployeeHomeFiles(homeDir, effectiveSeat)
      }

      const sessionMatch = findSessionForSeat(effectiveSeat)
      const sessionUuid = normalizeSessionUuid(effectiveSeat.activeSessionId)
      if (sessionUuid && sessionMatch?.state) {
        previousSessionState.set(sessionUuid, sessionMatch.state)
      }

      // Only use workspace-wide status for dedicated Bot workspaces, never shared code workspaces
      const matchedWs =
        effectiveSeat.bindingKind === 'orca-bot'
          ? workspaces.find(
              (w) =>
                (effectiveSeat.workspaceId && w.id === effectiveSeat.workspaceId) ||
                (effectiveSeat.workspacePath &&
                  normalizePathKey(w.path) === normalizePathKey(effectiveSeat.workspacePath))
            )
          : undefined
      const eventStatus = matchedWs ? liveStatusByWorkspace.get(matchedWs.id) : undefined
      const isOptimisticWorking = (optimisticWorkingUntil.get(effectiveSeat.id) ?? 0) > Date.now()

      let liveStatus: LiveSeatStatus = 'idle'
      let liveBubbleText = effectiveSeat.roleId === 'hr' ? '全能人事官' : '待命'
      let liveActivityText: string | null = null
      const fullReply =
        (effectiveSeat.lastReplyText || sessionMatch?.lastAssistantMessage || '').trim() || null

      if (awaitingBossSeatIds.has(effectiveSeat.id)) {
        liveStatus = 'approval'
        liveBubbleText = '待审批'
      } else if (
        sessionMatch?.state === 'blocked' ||
        sessionMatch?.state === 'waiting' ||
        eventStatus?.state === 'blocked' ||
        eventStatus?.state === 'waiting' ||
        matchedWs?.status?.state === 'permission'
      ) {
        liveStatus = 'approval'
        liveBubbleText = '待审批'
      } else if (
        sessionMatch?.state === 'working' ||
        eventStatus?.state === 'working' ||
        matchedWs?.status?.state === 'working' ||
        isOptimisticWorking
      ) {
        liveStatus = 'working'
        liveBubbleText = effectiveSeat.roleId === 'hr' ? '执行人事中…' : '工作中…'
        liveActivityText =
          activeTaskNoteBySeat.get(effectiveSeat.id) ||
          sessionMatch?.title ||
          (effectiveSeat.roleId === 'hr' ? '正在执行招人、配技能或组织安排…' : '正在后台专注处理任务…')
        ensureWorkingPoll()
      } else if (fullReply) {
        liveStatus = effectiveSeat.hasUnreadReply ? 'replied' : 'done'
        liveBubbleText = effectiveSeat.hasUnreadReply ? '已回复 · 点看' : '已完成 · 点看'
      } else if (sessionMatch?.state === 'done' && effectiveSeat.activeSessionId && !effectiveSeat.lastReplyText) {
        // Session just finished before poll read its output — kick poll once to hydrate full result!
        liveStatus = 'done'
        liveBubbleText = '已完成 · 点看'
        ensureWorkingPoll(8000)
      } else if (effectiveSeat.roleId === 'hr' && !sessionMatch) {
        liveStatus = 'meta'
        liveBubbleText = '全能人事官'
      } else if (sessionMatch?.state === 'done' || matchedWs?.status?.state === 'done') {
        liveStatus = 'done'
        liveBubbleText = '已完成'
      }

      liveSeats.push({
        seat: effectiveSeat,
        department: dept,
        liveStatus,
        liveBubbleText,
        liveActivityText,
        modelDisplayLabel: formatModelDisplay(cachedCatalog, effectiveSeat),
        lastOutputPreview: fullReply ? fullReply.replace(/\s+/g, ' ').slice(0, 260) : null,
        lastOutputFull: fullReply,
        activeRuleCount: (effectiveSeat.rules ?? []).filter((r) => r.enabled).length,
        installedSkills,
        isOfficialBot: effectiveSeat.bindingKind === 'orca-bot',
        hasMemory: memInfo.hasMemory,
        memoryJournalCount: memInfo.journalFiles.length
      })
    }

    const finalState = rulesMergedChanged ? await saveState({ ...state, seats: syncedSeats }) : state

    const assignedBotIds = new Set(
      finalState.seats.filter((s) => s.bindingKind === 'orca-bot' && s.botId).map((s) => s.botId!)
    )
    const unassignedBots = cachedBots.filter((b) => !assignedBotIds.has(b.id))

    await updateStatusBar(liveSeats)

    return JSON.parse(
      JSON.stringify({
        state: finalState,
        liveSeats,
        officialBots: cachedBots,
        unassignedBots,
        agentCatalog: cachedCatalog,
        projects,
        activeWorkspaceName: ctxRes?.displayName ?? null,
        cliAvailable: cachedCatalog.some((a) => a.models.length > 0),
        cliExecutable: resolveOrcaExecutable(),
        cliWarning
      })
    ) as StudioSnapshot
  }

  async function broadcastUpdate(refreshCli = false, skipIfUnchanged = false): Promise<StudioSnapshot> {
    const snap = await buildSnapshot(refreshCli)
    const sig = JSON.stringify({
      u: snap.state.updatedAt,
      p: snap.state.activeProjectId,
      seats: snap.liveSeats.map((s) => [
        s.seat.id,
        s.liveStatus,
        s.liveBubbleText,
        s.liveActivityText ?? '',
        s.lastOutputPreview ?? '',
        s.activeRuleCount,
        s.installedSkills.length
      ])
    })
    if (skipIfUnchanged && sig === lastBroadcastSig) {
      return snap
    }
    lastBroadcastSig = sig
    orca.panels.post('studio.updated', snap)
    return snap
  }

  async function openHallInMainEditor(): Promise<{ opened: boolean; message: string }> {
    if (!orca.host.has('workspace.list') || !orca.host.has('editor.open')) {
      return { opened: false, message: '当前环境不支持打开大厅编辑器' }
    }
    const [ctx, wsList] = await Promise.all([
      orca.host.call('workspace.readContext').catch(() => null),
      orca.host.call('workspace.list').catch(() => ({ workspaces: [], truncated: false }))
    ])
    const localWorkspaces = wsList.workspaces.filter((w) => !w.hostId || w.hostId === 'local')
    const target =
      (ctx?.workspaceId ? localWorkspaces.find((w) => w.id === ctx.workspaceId) : undefined) ??
      localWorkspaces[0]
    if (!target) return { opened: false, message: '请先打开本地项目' }
    const absFile = path.join(target.path, HALL_FILE_REL)
    try {
      await stat(absFile)
    } catch {
      await mkdir(path.dirname(absFile), { recursive: true })
      await writeFile(
        absFile,
        JSON.stringify(
          { schema: 'company-studio/v1', workspace: target.name, createdAt: new Date().toISOString() },
          null,
          2
        ) + '\n',
        'utf8'
      )
    }
    await orca.host.call('editor.open', { workspaceId: target.id, path: HALL_FILE_REL })
    return { opened: true, message: `已打开 2.5D 公司大厅 (${target.name})` }
  }

  async function resolveWorktreeSelectorForSeat(seat: EmployeeSeat): Promise<{
    selector: string
    workspaceId?: string
    workspaceName: string
    workspacePath?: string
  } | null> {
    await refreshCliData(false)
    const [wsList, projList, ctx, currentState] = await Promise.all([
      orca.host.has('workspace.list')
        ? orca.host.call('workspace.list').catch(() => ({ workspaces: [] }))
        : Promise.resolve({ workspaces: [] }),
      orca.host.has('project.list')
        ? orca.host.call('project.list').catch(() => ({ projects: [] }))
        : Promise.resolve({ projects: [] }),
      orca.host.has('workspace.readContext')
        ? orca.host.call('workspace.readContext').catch(() => null)
        : Promise.resolve(null),
      loadState()
    ])

    const localWs = wsList.workspaces.filter((w) => !w.hostId || w.hostId === 'local')
    const selectedProjectId = seat.projectId || currentState.activeProjectId
    const boundProj = selectedProjectId
      ? projList.projects.find((p) => p.id === selectedProjectId)
      : undefined
    const targetWs =
      (selectedProjectId ? localWs.find((w) => w.projectId === selectedProjectId) : undefined) ??
      (boundProj
        ? localWs.find((w) => normalizePathKey(w.path) === normalizePathKey(boundProj.path))
        : undefined) ??
      (seat.workspaceId ? localWs.find((w) => w.id === seat.workspaceId) : undefined) ??
      (ctx?.workspaceId ? localWs.find((w) => w.id === ctx.workspaceId) : undefined) ??
      localWs[0]

    if (targetWs) {
      const psMatch = cachedWorktrees.find(
        (w) => normalizePathKey(w.path) === normalizePathKey(targetWs.path)
      )
      return {
        selector: psMatch?.addressWorktree || `path:${targetWs.path}`,
        workspaceId: targetWs.id,
        workspaceName: targetWs.name,
        workspacePath: targetWs.path
      }
    }

    if (boundProj?.path) {
      return {
        selector: `path:${boundProj.path}`,
        workspaceName: boundProj.name,
        workspacePath: boundProj.path
      }
    }

    const firstPs =
      cachedWorktrees.find((w) => !w.addressWorktree.startsWith('folder:')) ?? cachedWorktrees[0]
    if (firstPs) {
      return {
        selector: firstPs.addressWorktree,
        workspaceName: firstPs.displayName || firstPs.path,
        workspacePath: firstPs.path
      }
    }
    return null
  }

  async function resolveWorkspaceRootForSeatId(seatId?: string): Promise<string | null> {
    const cur = await loadState()
    const seat = seatId ? cur.seats.find((s) => s.id === seatId) : undefined
    if (seat) {
      const resolved = await resolveWorktreeSelectorForSeat(seat)
      if (resolved?.workspacePath) return resolved.workspacePath
    }
    const [wsList, projList, ctx] = await Promise.all([
      orca.host.has('workspace.list')
        ? orca.host.call('workspace.list').catch(() => ({ workspaces: [] }))
        : Promise.resolve({ workspaces: [] }),
      orca.host.has('project.list')
        ? orca.host.call('project.list').catch(() => ({ projects: [] }))
        : Promise.resolve({ projects: [] }),
      orca.host.has('workspace.readContext')
        ? orca.host.call('workspace.readContext').catch(() => null)
        : Promise.resolve(null)
    ])
    const localWs = wsList.workspaces.filter((w) => !w.hostId || w.hostId === 'local')
    if (cur.activeProjectId) {
      const proj = projList.projects.find((p) => p.id === cur.activeProjectId)
      if (proj?.path) return proj.path
      const ws = localWs.find((w) => w.projectId === cur.activeProjectId)
      if (ws?.path) return ws.path
    }
    if (ctx?.workspaceId) {
      const ws = localWs.find((w) => w.id === ctx.workspaceId)
      if (ws?.path) return ws.path
    }
    return localWs[0]?.path ?? projList.projects[0]?.path ?? null
  }

  async function dispatchSeat(
    state: CompanyState,
    seat: EmployeeSeat,
    prompt: string,
    taskTitle: string,
    opts?: {
      upstreamSummary?: string
      bossFeedback?: string
      newSession?: boolean
      focusWindow?: boolean
      attachments?: readonly ComposerAttachment[]
      hrTargetSeat?: EmployeeSeat | null
    }
  ): Promise<DispatchOutcome> {
    const dept = state.departments.find((d) => d.id === seat.departmentId)
    const nextSeat = seat.nextSeatId
      ? (state.seats.find((s) => s.id === seat.nextSeatId) ?? null)
      : null
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const [installedSkills, resolvedTarget] = await Promise.all([
      listInstalledSkillsForHome(homeDir),
      resolveWorktreeSelectorForSeat(seat)
    ])

    let fullPrompt: string
    if (seat.locked || seat.roleId === 'hr') {
      const { rosterPath, actionsDir } = await writeHrRosterSnapshot({
        hrHomeDir: homeDir,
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
    } else {
      fullPrompt = buildDispatchPrompt({
        seat,
        departmentName: dept?.name ?? '未分配部门',
        homeDir,
        nextSeat,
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

    if (seat.bindingKind === 'orca-bot' && seat.botName) {
      const botMeta = cachedBots.find((b) => b.id === seat.botId || b.name === seat.botName)
      const botRes = await dispatchToOfficialBot({
        botName: seat.botName,
        subject: taskTitle,
        body: fullPrompt,
        newChat: opts?.newSession === true,
        worktreeId: seat.workspaceId ?? botMeta?.workspaceId ?? null,
        agent: seat.agent || botMeta?.agent || 'antigravity'
      })
      if (botRes.delivered) {
        const cur = await loadState()
        const nextSessionId = botRes.sessionId ?? seat.activeSessionId ?? null
        const updatedSeats = cur.seats.map((s) =>
          s.id === seat.id
            ? { ...s, activeSessionId: nextSessionId, hasUnreadReply: false }
            : s
        )
        await saveState({ ...cur, seats: updatedSeats })
        const sidUuid = normalizeSessionUuid(nextSessionId)
        if (sidUuid) previousSessionState.set(sidUuid, 'working')
        optimisticWorkingUntil.set(seat.id, Date.now() + 20000)
        activeTaskNoteBySeat.set(seat.id, taskTitle)
        ensureWorkingPoll(90000)
      }
      return botRes
    }

    if (!opts?.newSession && seat.activeSessionId) {
      const sendRes = await sendToExistingSession(seat.activeSessionId, fullPrompt)
      if (sendRes.delivered) {
        const sidUuid = normalizeSessionUuid(seat.activeSessionId)
        if (sidUuid) previousSessionState.set(sidUuid, 'working')
        optimisticWorkingUntil.set(seat.id, Date.now() + 18000)
        activeTaskNoteBySeat.set(seat.id, taskTitle)
        ensureWorkingPoll(90000)
        return {
          delivered: true,
          sessionId: toOrcaSessionHandle(seat.activeSessionId) ?? seat.activeSessionId,
          detail: `已留在房间内发给 ${seat.name}，正在后台处理…`
        }
      }
    }

    const target = resolvedTarget
    if (!target) {
      return {
        delivered: false,
        detail: '当前未找到可用的本地项目工作区'
      }
    }

    const picked = resolveModelSelection(cachedCatalog, seat.agent, seat.model, seat.effort)
    const cliLaunch = await launchStudioChatViaCli({
      worktreeSelector: target.selector,
      agent: picked.agent,
      model: picked.model,
      effort: picked.effort,
      prompt: fullPrompt,
      focus: opts?.focusWindow === true
    })

    if (cliLaunch.delivered) {
      const cur = await loadState()
      const nextSessionId =
        toOrcaSessionHandle(cliLaunch.sessionId) ?? cliLaunch.sessionId ?? seat.activeSessionId ?? null
      const updatedSeats = cur.seats.map((s) =>
        s.id === seat.id
          ? {
              ...s,
              agent: picked.agent,
              model: picked.model,
              effort: picked.effort,
              activeSessionId: nextSessionId,
              workspaceId: target.workspaceId ?? s.workspaceId,
              hasUnreadReply: false
            }
          : s
      )
      await saveState({ ...cur, seats: updatedSeats })
      const sidUuid = normalizeSessionUuid(nextSessionId)
      if (sidUuid) previousSessionState.set(sidUuid, 'working')
      optimisticWorkingUntil.set(seat.id, Date.now() + 18000)
      activeTaskNoteBySeat.set(seat.id, taskTitle)
      ensureWorkingPoll(90000)
      return {
        delivered: true,
        sessionId: nextSessionId,
        detail: `已派发给 ${seat.name}（${target.workspaceName}），正在后台工作中…`
      }
    }

    return {
      delivered: false,
      detail: `派活失败：${cliLaunch.detail}`
    }
  }

  const handle = (name: string, fn: (input: any) => Promise<any>) => {
    orca.panels.handle(name as any, async (input: any) => JSON.parse(JSON.stringify(await fn(input))))
  }

  orca.commands.register('open-hall', async () => {
    const res = await openHallInMainEditor()
    return res.message
  })

  orca.commands.register('refresh-state', async () => {
    await broadcastUpdate(true)
    return '已刷新工作室状态'
  })

  orca.events.on('agent.status.changed', (ev: PluginEvents['agent.status.changed']) => {
    const key = ev.workspaceListId || ev.workspaceId
    if (key) {
      liveStatusByWorkspace.set(key, {
        state: ev.state,
        title: ev.title,
        at: ev.receivedAt
      })
    }
    if (ev.state === 'working') ensureWorkingPoll(30000)
    void broadcastUpdate(false, true)
  })

  orca.events.on('workspace.changed', () => {
    void broadcastUpdate(false, true)
  })

  orca.events.on('workspace.created', () => {
    void broadcastUpdate(false, true)
  })

  handle('studio.snapshot', async (input) => buildSnapshot(Boolean(input?.refreshCli)))
  handle('studio.openHall', async () => openHallInMainEditor())

  handle('studio.saveCompanyName', async ({ companyName }) => {
    const cur = await loadState()
    await saveState({ ...cur, companyName: companyName.trim() || cur.companyName })
    return broadcastUpdate(false)
  })

  handle('studio.setActiveProject', async ({ projectId }) => {
    const cur = await loadState()
    await saveState({ ...cur, activeProjectId: projectId || null })
    return broadcastUpdate(false)
  })

  handle('studio.updateDepartment', async ({ departmentId, name, capacity, accent, rugTint }) => {
    const cur = await loadState()
    const targetDept = cur.departments.find((d) => d.id === departmentId)
    if (!targetDept || targetDept.locked) return buildSnapshot(false)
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
    await saveState({ ...cur, departments, seats })
    return broadcastUpdate(false)
  })

  handle('studio.removeDeskSlot', async ({ departmentId, slotIndex, deleteIfLast }) => {
    const cur = await loadState()
    const d = cur.departments.find((x) => x.id === departmentId)
    if (!d || d.locked) return buildSnapshot(false)
    const cap = clampCapacity(d.capacity)
    const occupants = cur.seats.filter((s) => s.departmentId === departmentId)
    if (occupants.some((s) => s.seatIndex === slotIndex)) return buildSnapshot(false)
    if (cap <= 1) {
      if (deleteIfLast) {
        const remaining = cur.departments
          .filter((x) => x.id !== departmentId)
          .map((dept, order) => ({ ...dept, order }))
        await saveState({ ...cur, departments: remaining })
      }
    } else if (slotIndex >= 0 && slotIndex < cap) {
      const seats = cur.seats.map((s) =>
        s.departmentId === departmentId && s.seatIndex > slotIndex
          ? { ...s, seatIndex: s.seatIndex - 1 }
          : s
      )
      await saveState({
        ...cur,
        departments: cur.departments.map((x) =>
          x.id === departmentId ? { ...x, capacity: cap - 1 } : x
        ),
        seats
      })
    }
    return broadcastUpdate(false)
  })

  handle('studio.deleteDepartment', async ({ departmentId, mode = 'evacuate' }) => {
    const cur = await loadState()
    const target = cur.departments.find((d) => d.id === departmentId)
    if (!target || target.locked) return buildSnapshot(false)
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

    await saveState({ ...cur, departments: remaining, seats: cleanedSeats })
    return broadcastUpdate(false)
  })

  handle('studio.moveSeat', async ({ seatId, targetDepartmentId, targetSlotIndex }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    const dept = cur.departments.find((d) => d.id === targetDepartmentId)
    if (!seat || !dept || seat.locked || dept.locked) return buildSnapshot(false)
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
    if (desired === undefined || desired < 0 || desired >= cap) return buildSnapshot(false)
    if (seat.departmentId === targetDepartmentId && seat.seatIndex === desired) {
      return buildSnapshot(false)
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
    await saveState({ ...cur, seats })
    return broadcastUpdate(false)
  })

  handle('studio.addDepartment', async ({ name, accent, rugTint }) => {
    const cur = await loadState()
    const nextDept: Department = {
      id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      name: name.trim() || '新隔间',
      accent: accent || '#5b8cc9',
      rugTint: rugTint || '#ebf2fa',
      order: cur.departments.length,
      capacity: 2
    }
    await saveState({ ...cur, departments: [...cur.departments, nextDept] })
    return broadcastUpdate(false)
  })

  handle('studio.initStarterCompany', async (input) => {
    await refreshCliData(true)
    const cur = await loadState()
    const { employeesRoot } = await readSettings()
    const departments =
      cur.departments.length > 0
        ? cur.departments
        : DEFAULT_DEPARTMENTS.map((d) => ({ ...d, capacity: 2 }))
    const nextSeats = [...cur.seats]
    const seatByRole = new Map<string, EmployeeSeat>()
    let createdCount = 0
    const useSmart = input.smartRoleModels !== false

    for (const tpl of ROLE_TEMPLATES.filter((t) => t.starterCore)) {
      const existing = nextSeats.find((s) => s.roleId === tpl.roleId)
      if (existing) {
        seatByRole.set(tpl.roleId, existing)
        continue
      }
      const slot = findFirstOpenSlot(departments, nextSeats, tpl.defaultDepartmentId)
      if (!slot) continue

      const chosen = useSmart
        ? pickSmartRoleModel(cachedCatalog, tpl.roleId, input.agent, input.model, input.effort)
        : resolveModelSelection(cachedCatalog, input.agent, input.model, input.effort)

      const seatId = 'emp_' + tpl.roleId + '_' + Date.now().toString(36) + '_' + createdCount
      const seat: EmployeeSeat = {
        id: seatId,
        bindingKind: 'studio-agent',
        name: tpl.defaultName,
        title: tpl.title,
        roleId: tpl.roleId,
        departmentId: slot.departmentId,
        seatIndex: slot.seatIndex,
        agent: chosen.agent,
        model: chosen.model,
        effort: chosen.effort,
        projectId: tpl.roleId === 'hr' ? null : (input.projectId ?? null),
        handoffPolicy: tpl.defaultHandoffPolicy,
        nextSeatId: null,
        soulPurpose: tpl.soulPurpose,
        look: { ...tpl.look },
        rules: []
      }
      const homeDir = resolveSeatHomeDir(seat, employeesRoot)
      seat.workspacePath = homeDir
      await ensureEmployeeHomeFiles(homeDir, seat)
      await installSkillsToHome(
        homeDir,
        tpl.recommendedSkills.map((slug) => ({ slug, source: 'company-library' as const }))
      )
      nextSeats.push(seat)
      seatByRole.set(tpl.roleId, seat)
      createdCount += 1
    }

    for (const seat of nextSeats) {
      if (seat.nextSeatId) continue
      const tpl = findRoleTemplate(seat.roleId)
      if (tpl?.defaultNextRoleId) {
        const downstream = seatByRole.get(tpl.defaultNextRoleId)
        if (downstream && downstream.id !== seat.id) seat.nextSeatId = downstream.id
      }
    }

    await saveState({ ...cur, departments, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return {
      snapshot,
      message: createdCount > 0 ? `已组建 ${createdCount} 人公司团队` : '公司团队已就位'
    }
  })

  handle('studio.assignBot', async ({ botId, departmentId, roleId }) => {
    await refreshCliData(true)
    const cur = await loadState()
    const bot = cachedBots.find((b) => b.id === botId)
    if (!bot) return buildSnapshot(false)
    if (cur.seats.some((s) => s.botId === bot.id)) return buildSnapshot(false)
    const slot = findFirstOpenSlot(cur.departments, cur.seats, departmentId)
    if (!slot) return buildSnapshot(false)

    const tpl = roleId ? findRoleTemplate(roleId) : undefined
    const look = tpl?.look ?? LOOK_PRESETS[cur.seats.length % LOOK_PRESETS.length]
    const picked = resolveModelSelection(cachedCatalog, bot.agent || 'antigravity', null, null)
    const seat: EmployeeSeat = {
      id: `bot_${bot.id.slice(0, 8)}`,
      bindingKind: 'orca-bot',
      botId: bot.id,
      botName: bot.name,
      workspacePath: bot.homePath ?? undefined,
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
    await saveState({ ...cur, seats: [...cur.seats, seat] })
    return broadcastUpdate(false)
  })

  handle('studio.hireEmployee', async (input) => {
    await refreshCliData(false)
    const cur = await loadState()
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
      projectId: input.projectId ?? null,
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
    await saveState({ ...cur, seats: [...cur.seats, seat] })
    return {
      snapshot: await broadcastUpdate(false),
      seatId,
      message: `已招聘 ${seat.name} 入座（${installed.length} 项技能）`
    }
  })

  handle('studio.updateSeat', async ({ seatId, patch }: PluginRequestInput<'studio.updateSeat'>) => {
    const allowed = ['name', 'title', 'departmentId', 'seatIndex', 'projectId', 'handoffPolicy', 'nextSeatId', 'soulPurpose', 'look']
    if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error('不能通过岗位设置更改员工目录或绑定信息')
    const cur = await loadState()
    const nextSeats = cur.seats.map((s) => (s.id === seatId ? { ...s, ...patch } : s))
    const updated = nextSeats.find((s) => s.id === seatId)
    if (updated && (patch.title !== undefined || patch.soulPurpose !== undefined || patch.name !== undefined)) {
      const { employeesRoot } = await readSettings()
      await ensureEmployeeHomeFiles(resolveSeatHomeDir(updated, employeesRoot), updated)
    }
    await saveState({ ...cur, seats: nextSeats })
    return broadcastUpdate(false)
  })

  handle('studio.moveDepartment', async ({ seatId, targetDepartmentId }) => {
    const cur = await loadState()
    const movingSeat = cur.seats.find((s) => s.id === seatId)
    const dept = cur.departments.find((d) => d.id === targetDepartmentId)
    if (!movingSeat || !dept || movingSeat.locked || dept.locked) {
      return { snapshot: await buildSnapshot(false), moved: false, message: '固定人事岗位不可移动' }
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
      const snapshot = await buildSnapshot(false)
      return { snapshot, moved: false, message: '该隔间工位已满' }
    }
    const nextSeats = cur.seats.map((s) =>
      s.id === seatId ? { ...s, departmentId: targetDepartmentId, seatIndex: freeIdx! } : s
    )
    await saveState({ ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return { snapshot, moved: true, message: '已调整所属隔间' }
  })

  handle('studio.removeSeat', async ({ seatId }) => {
    const cur = await loadState()
    const target = cur.seats.find((s) => s.id === seatId)
    if (!target || target.locked) return buildSnapshot(false)
    const nextSeats = cur.seats
      .filter((s) => s.id !== seatId)
      .map((s) => (s.nextSeatId === seatId ? { ...s, nextSeatId: null } : s))
    await saveState({ ...cur, seats: nextSeats })
    return broadcastUpdate(false)
  })

  handle('studio.setEmployeeModel', async ({ seatId, agent, model, effort }) => {
    await refreshCliData(false)
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { snapshot: await buildSnapshot(false), message: '未找到该员工' }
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
    const nextSeats = cur.seats.map((s) =>
      s.id === seatId ? { ...s, ...picked, activeSessionId: null } : s
    )
    await saveState({ ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return { snapshot, message: `模型已保存${botSyncMsg}` }
  })

  handle('studio.applySmartModels', async () => {
    await refreshCliData(true)
    const cur = await loadState()
    if (!cachedCatalog.some((a) => a.models.length > 0)) {
      return { snapshot: await buildSnapshot(false), message: '暂未读取到本机模型目录' }
    }
    const nextSeats = cur.seats.map((s) => {
      const picked = pickSmartRoleModel(cachedCatalog, s.roleId, s.agent, s.model, s.effort)
      return {
        ...s,
        agent: picked.agent,
        model: picked.model,
        effort: picked.effort,
        activeSessionId: null
      }
    })
    await saveState({ ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return { snapshot, message: '已按岗位推荐配好模型' }
  })

  handle('studio.delegateRuleToHr', async ({ targetSeatId, instruction, title }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === targetSeatId)
    if (!seat) throw new Error('未找到目标员工')
    const content = instruction.trim()
    if (!content) throw new Error('请输入要安装的规则内容')
    const cleanTitle = (title?.trim() || content.replace(/\s+/g, ' ').slice(0, 16)).trim()
    const rule: EmployeeRule = {
      id: `rule_${Date.now().toString(36)}`,
      slug: employeeRuleSlug(cleanTitle || content.slice(0, 24)) || `rule-${Date.now()}`,
      title: cleanTitle,
      content,
      enabled: true,
      installedBy: '安人事',
      createdAt: Date.now()
    }
    const { rules, rule: savedRule } = upsertEmployeeRule(seat.rules, rule)
    const nextSeats = cur.seats.map((s) => (s.id === seat.id ? { ...s, rules } : s))
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    await ensureEmployeeHomeFiles(homeDir, { ...seat, rules })
    await saveState({ ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return { snapshot, rule: savedRule, message: `安人事已为 ${seat.name} 安装规则「${rule.title}」` }
  })

  handle('studio.searchGithubSkills', async ({ query }) => {
    const res = await searchOnlineGitHubSkills(query || '')
    return res
  })

  handle('studio.delegateToSteward', async ({ targetSeatId, instruction, mode = 'general', newSession, attachments }) => {
    const cur = await loadState()
    const content = instruction.trim()
    if (!content) throw new Error('请输入要交给安人事执行的指令')

    const candidateTarget = targetSeatId ? cur.seats.find((s) => s.id === targetSeatId) : undefined
    const targetSeat =
      candidateTarget && !candidateTarget.locked && candidateTarget.roleId !== 'hr'
        ? candidateTarget
        : null

    if (mode === 'quick_rule') {
      const ruleTarget = targetSeat ?? cur.seats.find((s) => !s.locked && s.roleId !== 'hr')
      if (!ruleTarget) throw new Error('请先添加或让安人事招聘一位业务员工，再为其保存岗位规则')
      const cleanTitle = content.replace(/\s+/g, ' ').slice(0, 16).trim()
      const rule: EmployeeRule = {
        id: `rule_${Date.now().toString(36)}`,
        slug: employeeRuleSlug(cleanTitle || content.slice(0, 24)) || `rule-${Date.now()}`,
        title: cleanTitle,
        content,
        enabled: true,
        installedBy: '安人事',
        createdAt: Date.now()
      }
      const { rules } = upsertEmployeeRule(ruleTarget.rules, rule)
      const nextSeats = cur.seats.map((s) => (s.id === ruleTarget.id ? { ...s, rules } : s))
      const { employeesRoot } = await readSettings()
      const homeDir = resolveSeatHomeDir(ruleTarget, employeesRoot)
      await ensureEmployeeHomeFiles(homeDir, { ...ruleTarget, rules })
      await saveState({ ...cur, seats: nextSeats })
      const snapshot = await broadcastUpdate(false)
      return {
        snapshot,
        outcome: { delivered: true, detail: `安人事已为 ${ruleTarget.name} 安装规则「${rule.title}」` },
        candidates: [],
        message: `安人事已为 ${ruleTarget.name} 安装规则「${rule.title}」`
      }
    }

    // Open-ended HR Steward dispatch: works with 0 or N employees!
    const stewardSeat = cur.seats.find((s) => s.locked || s.roleId === 'hr')!
    const outcome = await dispatchSeat(
      cur,
      stewardSeat,
      content,
      `安人事执行：${content.slice(0, 28)}`,
      { focusWindow: false, newSession, attachments, hrTargetSeat: targetSeat }
    )
    const snapshot = await broadcastUpdate(true)
    return {
      snapshot,
      outcome,
      candidates: [],
      message: outcome.delivered
        ? '已交给安人事处理（后台执行中，招人/建隔间/装技能将自动同步到办公室）'
        : `委派提示：${outcome.detail}`
    }
  })

  handle('studio.toggleRule', async ({ seatId, ruleId, enabled }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return buildSnapshot(false)
    const rules = (seat.rules ?? []).map((r) =>
      r.id === ruleId ? { ...r, enabled: Boolean(enabled) } : r
    )
    const nextSeat = { ...seat, rules }
    const { employeesRoot } = await readSettings()
    await ensureEmployeeHomeFiles(resolveSeatHomeDir(seat, employeesRoot), nextSeat)
    await saveState({ ...cur, seats: cur.seats.map((s) => (s.id === seatId ? nextSeat : s)) })
    return broadcastUpdate(false)
  })

  handle('studio.removeRule', async ({ seatId, ruleId }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return buildSnapshot(false)
    const removed = (seat.rules ?? []).find((r) => r.id === ruleId)
    const rules = (seat.rules ?? []).filter((r) => r.id !== ruleId)
    const { employeesRoot } = await readSettings()
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    if (removed) await removeEmployeeRuleFile(homeDir, removed.slug)
    const nextSeat = { ...seat, rules }
    await ensureEmployeeHomeFiles(homeDir, nextSeat)
    await saveState({ ...cur, seats: cur.seats.map((s) => (s.id === seatId ? nextSeat : s)) })
    return broadcastUpdate(false)
  })

  handle('studio.markReplyRead', async ({ seatId }) => {
    const cur = await loadState()
    await saveState({
      ...cur,
      seats: cur.seats.map((s) => (s.id === seatId ? { ...s, hasUnreadReply: false } : s))
    })
    return broadcastUpdate(false)
  })

  handle('studio.dispatchTask', async ({ seatId, prompt, taskTitle, newSession, focusWindow, attachments }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) {
      return {
        outcome: { delivered: false, detail: '未找到该员工' },
        snapshot: await buildSnapshot(false)
      }
    }
    const outcome = await dispatchSeat(cur, seat, prompt, taskTitle || `派活 · ${seat.title}`, {
      newSession,
      focusWindow,
      attachments
    })
    const snapshot = await broadcastUpdate(true)
    return { outcome, snapshot }
  })

  handle('studio.searchWorkspaceFiles', async ({ seatId, query }) => {
    const rootPath = await resolveWorkspaceRootForSeatId(seatId)
    return searchWorkspaceFiles(rootPath, query || '')
  })

  handle('studio.saveAttachment', async ({ seatId, dataBase64, mimeType, fileName }) => {
    const rootPath = await resolveWorkspaceRootForSeatId(seatId)
    return saveImageAttachment({
      dataBase64,
      mimeType,
      fileName,
      workspaceRoot: rootPath
    })
  })

  handle('studio.voiceStart', async () => voiceManager.startRecording())

  handle('studio.voiceStop', async (input) => voiceManager.stopRecording(Boolean(input?.cancel)))

  handle('studio.handoffOutput', async ({ fromSeatId, summary }) => {
    const cur = await loadState()
    const fromSeat = cur.seats.find((s) => s.id === fromSeatId)
    if (!fromSeat || !fromSeat.nextSeatId) {
      return {
        outcome: { delivered: false, detail: '未配置下一棒同事' },
        snapshot: await buildSnapshot(false)
      }
    }
    const nextSeat = cur.seats.find((s) => s.id === fromSeat.nextSeatId)
    if (!nextSeat) {
      return {
        outcome: { delivered: false, detail: '未找到下一棒同事' },
        snapshot: await buildSnapshot(false)
      }
    }
    const outcome = await dispatchSeat(
      cur,
      nextSeat,
      `请承接 ${fromSeat.name} 的上游产出继续推进：\n${summary}`,
      `交接：${fromSeat.name} → ${nextSeat.name}`,
      { upstreamSummary: summary }
    )
    const snapshot = await broadcastUpdate(true)
    return { outcome, snapshot }
  })

  handle('studio.readEmployeeOutput', async ({ seatId }) => {
    await refreshCliData(true)
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { ok: false, state: null, text: '未找到该员工' }
    const botSession =
      seat.bindingKind === 'orca-bot' && seat.botName
        ? cachedSessions
            .filter((s) => s.workspace === seat.botName || s.title === seat.botName)
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
        : undefined
    let sessionId =
      seat.activeSessionId ||
      (botSession?.orcaSessionId ? `orca_session_id:${botSession.orcaSessionId}` : null)
    let botHomeLastSaid: string | null = null
    if (!sessionId && seat.bindingKind === 'orca-bot' && seat.botName) {
      const chats = await fetchOfficialBotChats(seat.botName)
      const homeChat = chats.find((c) => c.home && !c.closed) ?? chats[0]
      if (homeChat?.id) {
        sessionId = toOrcaSessionHandle(homeChat.id)
        botHomeLastSaid = homeChat.lastSaid ?? null
      }
    }
    if (sessionId) {
      const res = await readAgentSessionOutput(sessionId)
      if (res.ok && res.text) {
        const nextSeats = cur.seats.map((s) =>
          s.id === seat.id ? { ...s, activeSessionId: sessionId, lastReplyText: res.text, lastReplyAt: Date.now() } : s
        )
        await saveState({ ...cur, seats: nextSeats })
        return res
      }
    }
    if (botHomeLastSaid) {
      return {
        ok: true,
        state: 'done',
        text: botHomeLastSaid,
        turns: [{ role: 'assistant', text: botHomeLastSaid }]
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
    if (botSession?.lastAssistantMessage) {
      return {
        ok: true,
        state: botSession.state ?? 'done',
        text: botSession.lastAssistantMessage,
        turns: [{ role: 'assistant', text: botSession.lastAssistantMessage }]
      }
    }
    return { ok: false, state: null, text: '暂未收到回答，可在底部直接派活。', turns: [] }
  })

  handle('studio.openEmployeeChat', async ({ seatId }) => {
    const cur = await loadState()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { opened: false, message: '未找到该员工' }
    if (seat.bindingKind === 'orca-bot' && seat.botName) {
      return openOfficialBotChat(seat.botName)
    }
    const target = await resolveWorktreeSelectorForSeat(seat)
    if (target?.workspaceId && orca.host.has('workspace.open')) {
      await orca.host.call('workspace.open', { workspaceId: target.workspaceId })
      return { opened: true, message: `已前往工作区「${target.workspaceName}」查看详情` }
    }
    return { opened: false, message: '未找到对应的工作区' }
  })

  handle('studio.createRun', async ({ title, objective, startSeatId, seatIds }) => {
    const cur = await loadState()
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
    const nextState = await saveState({ ...cur, runs: [run, ...cur.runs].slice(0, 40) })
    const firstSeatId = steps[0]?.seatId
    const firstSeat = firstSeatId ? cur.seats.find((s) => s.id === firstSeatId) : undefined
    const outcome = firstSeat
      ? await dispatchSeat(nextState, firstSeat, run.objective, `立项 · ${run.title}`)
      : { delivered: false, detail: '请先添加至少一位流水线员工' }
    return { snapshot: await broadcastUpdate(true), runId: run.id, outcome }
  })

  handle('studio.advanceStep', async (input) => {
    const cur = await loadState()
    const run = cur.runs.find((r) => r.id === input.runId)
    if (!run) return { snapshot: await buildSnapshot(false), outcome: null, message: '未找到流水线' }
    const idx = run.steps.findIndex((s) => s.id === input.stepId)
    if (idx < 0) return { snapshot: await buildSnapshot(false), outcome: null, message: '未找到节点' }
    const step = run.steps[idx]
    const seat = cur.seats.find((s) => s.id === step.seatId)
    let outcome: DispatchOutcome | null = null
    if (input.action === 'reject') {
      step.status = 'in_progress'
      step.bossFeedback = input.bossFeedback || '请按反馈修改'
      if (seat) {
        outcome = await dispatchSeat(cur, seat, run.objective, `打回修改 · ${run.title}`, {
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
          outcome = await dispatchSeat(cur, nextSeat, run.objective, `接力 · ${run.title}`, {
            upstreamSummary: step.artifactSummary
          })
        }
      } else {
        run.status = 'completed'
      }
    }
    run.updatedAt = Date.now()
    await saveState({ ...cur, runs: [...cur.runs] })
    return { snapshot: await broadcastUpdate(true), outcome, message: '流水线已更新' }
  })

  handle('studio.searchSkills', async ({ query }) => {
    const skills = await searchCompanySkills(query)
    return { skills }
  })

  handle('studio.installSkills', async ({ seatId, skills }: PluginRequestInput<'studio.installSkills'>) => {
    const cur = await loadState()
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) {
      return { installed: [], skipped: skills.map((s) => s.slug), snapshot: await buildSnapshot(false) }
    }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const { installed, skipped } = await installSkillsToHome(homeDir, skills)
    const snapshot = await broadcastUpdate(false)
    return { installed, skipped, snapshot }
  })

  handle('studio.removeSkill', async ({ seatId, slug }: PluginRequestInput<'studio.removeSkill'>) => {
    const cur = await loadState()
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { removed: false, snapshot: await buildSnapshot(false) }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    const removed = await removeSkillFromHome(homeDir, slug)
    const snapshot = await broadcastUpdate(false)
    return { removed, snapshot }
  })

  handle('studio.bindSeatToOfficialBot', async ({ seatId, botId }) => {
    await refreshCliData(true)
    const cur = await loadState()
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    const bot = cachedBots.find((b) => b.id === botId || b.name === botId)
    if (!seat || !bot) {
      return { snapshot: await buildSnapshot(false), message: '未找到对应员工或官方 Bot' }
    }
    const oldHome = resolveSeatHomeDir(seat, employeesRoot)
    const realBotHome = bot.homePath ?? (await resolveOfficialBotHomeDirById(bot.id))
    const updatedSeat: EmployeeSeat = {
      ...seat,
      bindingKind: 'orca-bot',
      botId: bot.id,
      botName: bot.name,
      workspacePath: realBotHome ?? undefined,
      workspaceId: bot.workspaceId ?? undefined,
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
    await saveState({ ...cur, seats: nextSeats })
    const snapshot = await broadcastUpdate(false)
    return {
      snapshot,
      message: `已将「${seat.name}」绑定到左侧官方 Bot「${bot.name}」（迁移 ${mig.migratedSkills.length} 项技能、${mig.migratedRules} 条规则）`
    }
  })

  handle('studio.syncOfficialBots', async () => {
    await refreshCliData(true)
    const cur = await loadState()
    const res = await autoLinkOfficialBots(cur)
    const snapshot = await broadcastUpdate(false)
    return {
      snapshot,
      linked: res.linked,
      message:
        res.linked.length > 0
          ? `已自动绑定并迁移 ${res.linked.length} 位官方 Bot：${res.linked.join('、')}`
          : '已刷新左侧官方 Bots（未发现新的同名待绑定 Bot）'
    }
  })

  handle('studio.proposeOfficialBots', async (input) => {
    await refreshCliData(true)
    const cur = await loadState()
    const unbound = cur.seats.filter((s) => s.bindingKind !== 'orca-bot')
    const requestedIds = Array.isArray(input?.seatIds) && input.seatIds.length > 0 ? new Set(input.seatIds) : null
    const targets = (requestedIds ? unbound.filter((s) => requestedIds.has(s.id)) : unbound).sort(
      (a, b) => (a.locked || a.roleId === 'hr' ? -1 : b.locked || b.roleId === 'hr' ? 1 : 0)
    )
    if (targets.length === 0) {
      return {
        snapshot: await buildSnapshot(false),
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
        snapshot: await buildSnapshot(false),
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

    const res = await dispatchToOfficialBot({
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

    const snapshot = await broadcastUpdate(false)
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

  handle('studio.readEmployeeMemory', async ({ seatId }) => {
    const cur = await loadState()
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
    const mem = await readMemoryFilesForHome(homeDir)
    return {
      seatId: seat.id,
      seatName: seat.name,
      homeDir,
      isOfficialBot: seat.bindingKind === 'orca-bot',
      memoryMd: mem.memoryMd,
      journalFiles: mem.journalFiles
    }
  })

  handle('studio.saveEmployeeMemory', async ({ seatId, memoryMd }) => {
    const cur = await loadState()
    const { employeesRoot } = await readSettings()
    const seat = cur.seats.find((s) => s.id === seatId)
    if (!seat) return { ok: false, snapshot: await buildSnapshot(false), message: '未找到该员工' }
    const homeDir = resolveSeatHomeDir(seat, employeesRoot)
    await saveMemoryMdForHome(homeDir, memoryMd || '')
    const snapshot = await broadcastUpdate(false)
    return { ok: true, snapshot, message: `已保存「${seat.name}」的长期记忆 (MEMORY.md)` }
  })

  void buildSnapshot(true).catch((err) => {
    orca.log(`Initial studio snapshot warning: ${err instanceof Error ? err.message : String(err)}`)
  })
}

export function deactivate(): void {
  activeWorkingPollStop?.()
  activeWorkingPollStop = null
  activeVoiceManager?.dispose()
  activeVoiceManager = null
}
