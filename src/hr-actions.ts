import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  CompanyState,
  ProjectScopeMeta,
  ComposerAttachment,
  Department,
  EmployeeRule,
  EmployeeSeat,
  HandoffPolicy,
  InstalledAgentCatalog,
  SkillInstallSpec
} from './protocol'
import {
  employeeRuleSlug,
  ensureEmployeeHomeFiles,
  installSkillsToHome,
  listInstalledSkillsForHome,
  removeSkillFromHome,
  resolveSeatHomeDir,
  searchOnlineGitHubSkills,
  writeEmployeeRuleFile
} from './skill-hunter'
import { LOOK_PRESETS } from './templates'
import { formatFileMentionPath } from './composer-tools'

const DEPT_PALETTES = [
  { accent: '#5b8cc9', rugTint: '#ebf2fa' },
  { accent: '#c9785b', rugTint: '#faeee8' },
  { accent: '#66a87d', rugTint: '#eaf6ee' },
  { accent: '#a175c9', rugTint: '#f3ecfa' },
  { accent: '#d6993e', rugTint: '#faf3e4' }
]

export type HrActionItem = {
  type:
    | 'add_department'
    | 'update_department'
    | 'delete_department'
    | 'hire_employee'
    | 'update_employee'
    | 'remove_employee'
    | 'install_skills'
    | 'remove_skill'
    | 'add_rule'
  name?: string
  title?: string
  department?: string
  departmentId?: string
  capacity?: number
  accent?: string
  rugTint?: string
  mode?: 'evacuate' | 'removeSeats'
  employee?: string
  seatId?: string
  roleId?: string
  agent?: string
  model?: string | null
  effort?: string | null
  handoffPolicy?: HandoffPolicy
  nextEmployee?: string | null
  nextSeatId?: string | null
  soulPurpose?: string
  githubSkillQueries?: string[]
  githubSkills?: { slug: string; rawUrl?: string; repo?: string; repoUrl?: string }[]
  customSkills?: { slug: string; markdown: string }[]
  slug?: string
  rules?: { title?: string; content: string }[]
  content?: string
}

function clampCap(v: unknown, fallback = 2): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(6, Math.floor(n)))
}

function normStr(s: string | null | undefined): string {
  return String(s ?? '').trim().toLowerCase()
}

function findDepartmentByRef(
  departments: readonly Department[],
  ref: string | undefined
): Department | undefined {
  const q = normStr(ref)
  if (!q) return undefined
  return (
    departments.find((d) => normStr(d.id) === q) ??
    departments.find((d) => normStr(d.name) === q) ??
    departments.find((d) => !d.locked && normStr(d.name).includes(q))
  )
}

function findSeatByRef(
  seats: readonly EmployeeSeat[],
  ref: string | null | undefined
): EmployeeSeat | undefined {
  const q = normStr(ref)
  if (!q) return undefined
  return (
    seats.find((s) => normStr(s.id) === q) ??
    seats.find((s) => normStr(s.name) === q) ??
    seats.find((s) => normStr(s.title) === q) ??
    seats.find((s) => !s.locked && (normStr(s.name).includes(q) || normStr(s.title).includes(q)))
  )
}

function fuzzyResolveModel(
  catalog: readonly InstalledAgentCatalog[],
  requestedAgent?: string,
  requestedModel?: string | null,
  requestedEffort?: string | null
): { agent: string; model: string | null; effort: string | null } {
  if (catalog.length === 0) {
    return {
      agent: requestedAgent?.trim() || 'antigravity',
      model: requestedModel?.trim() || null,
      effort: requestedEffort?.trim() || null
    }
  }
  const agQ = normStr(requestedAgent)
  const modQ = normStr(requestedModel)

  let matchedAgent =
    (agQ
      ? catalog.find((a) => normStr(a.id) === agQ || normStr(a.name).includes(agQ))
      : undefined) ?? null

  let matchedModel =
    matchedAgent && modQ
      ? matchedAgent.models.find(
          (m) => normStr(m.id) === modQ || normStr(m.label).includes(modQ) || normStr(m.id).includes(modQ)
        )
      : undefined

  // If caller passed a model hint like "gpt-6.3" or "claude" without naming the agent, search all agents
  if (!matchedModel && modQ) {
    for (const a of catalog) {
      const m = a.models.find(
        (x) => normStr(x.id) === modQ || normStr(x.label).includes(modQ) || normStr(x.id).includes(modQ)
      )
      if (m) {
        matchedAgent = a
        matchedModel = m
        break
      }
    }
  }

  const finalAgent = matchedAgent ?? catalog.find((a) => a.isDefault) ?? catalog[0]
  const finalModel =
    matchedModel ??
    finalAgent.models.find((m) => m.isDefault) ??
    finalAgent.models[0] ??
    null

  const effQ = normStr(requestedEffort)
  const finalEffort =
    finalModel && effQ
      ? (finalModel.efforts.find((e) => normStr(e.value) === effQ || normStr(e.label) === effQ)?.value ??
        finalModel.defaultEffort ??
        finalModel.efforts[0]?.value ??
        null)
      : (finalModel?.defaultEffort ?? finalModel?.efforts[0]?.value ?? null)

  return {
    agent: finalAgent.id,
    model: finalModel?.id ?? null,
    effort: finalEffort
  }
}

function ensureBusinessDepartmentSlot(
  departments: Department[],
  seats: readonly EmployeeSeat[],
  deptRef?: string
): { department: Department; seatIndex: number; createdDept: boolean } {
  let dept = findDepartmentByRef(
    departments.filter((d) => !d.locked),
    deptRef
  )
  let createdDept = false

  if (!dept) {
    const cleanName = (deptRef || '').trim()
    if (cleanName) {
      const pal = DEPT_PALETTES[departments.length % DEPT_PALETTES.length]
      dept = {
        id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        name: cleanName,
        accent: pal.accent,
        rugTint: pal.rugTint,
        order: departments.length,
        capacity: 2
      }
      departments.push(dept)
      createdDept = true
    } else {
      dept = departments.find((d) => !d.locked)
      if (!dept) {
        const pal = DEPT_PALETTES[departments.length % DEPT_PALETTES.length]
        dept = {
          id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          name: '业务部门',
          accent: pal.accent,
          rugTint: pal.rugTint,
          order: departments.length,
          capacity: 2
        }
        departments.push(dept)
        createdDept = true
      }
    }
  }

  let cap = clampCap(dept.capacity, 2)
  const used = new Set(seats.filter((s) => s.departmentId === dept!.id).map((s) => s.seatIndex))
  let freeIdx = -1
  for (let i = 0; i < cap; i += 1) {
    if (!used.has(i)) {
      freeIdx = i
      break
    }
  }

  if (freeIdx < 0 && cap < 6) {
    freeIdx = cap
    dept.capacity = cap + 1
  }

  if (freeIdx < 0) {
    // Department is at max 6 desks: create an overflow room
    const pal = DEPT_PALETTES[departments.length % DEPT_PALETTES.length]
    const overflow: Department = {
      id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      name: `${dept.name} 2`,
      accent: pal.accent,
      rugTint: pal.rugTint,
      order: departments.length,
      capacity: 2
    }
    departments.push(overflow)
    dept = overflow
    freeIdx = 0
    createdDept = true
  }

  return { department: dept, seatIndex: freeIdx, createdDept }
}

async function applySkillBundle(
  homeDir: string,
  spec: Pick<HrActionItem, 'githubSkills' | 'githubSkillQueries' | 'customSkills'>
): Promise<string[]> {
  const toInstall: SkillInstallSpec[] = []
  const seenSlugs = new Set<string>()

  for (const gh of spec.githubSkills ?? []) {
    if (!gh?.slug) continue
    const key = gh.slug.toLowerCase()
    if (seenSlugs.has(key)) continue
    seenSlugs.add(key)
    toInstall.push({
      slug: gh.slug,
      source: 'github',
      rawUrl: gh.rawUrl,
      repo: gh.repo,
      repoUrl: gh.repoUrl
    })
  }

  for (const q of spec.githubSkillQueries ?? []) {
    const query = String(q || '').trim()
    if (!query) continue
    try {
      const res = await searchOnlineGitHubSkills(query)
      for (const cand of (res.skills ?? []).slice(0, 2)) {
        const key = cand.slug.toLowerCase()
        if (seenSlugs.has(key)) continue
        seenSlugs.add(key)
        toInstall.push({
          slug: cand.slug,
          source: 'github',
          rawUrl: cand.rawUrl,
          repo: cand.repo,
          repoUrl: cand.repoUrl
        })
      }
    } catch {
      // keep going if one GitHub search fails
    }
  }

  for (const custom of spec.customSkills ?? []) {
    if (!custom?.slug || !custom?.markdown?.trim()) continue
    const key = custom.slug.toLowerCase()
    if (seenSlugs.has(key)) continue
    seenSlugs.add(key)
    toInstall.push({
      slug: custom.slug,
      source: 'custom',
      markdown: custom.markdown
    })
  }

  if (toInstall.length === 0) return []
  const res = await installSkillsToHome(homeDir, toInstall)
  return res.installed
}

export async function writeHrRosterSnapshot(input: {
  hrHomeDir: string
  state: CompanyState
  catalog: readonly InstalledAgentCatalog[]
  employeesRoot: string
}): Promise<{ rosterPath: string; actionsDir: string }> {
  const actionsDir = path.join(input.hrHomeDir, 'hr-actions')
  await mkdir(actionsDir, { recursive: true })
  const deptById = new Map(input.state.departments.map((d) => [d.id, d]))

  const employees = await Promise.all(
    input.state.seats.map(async (s) => {
      const homeDir = resolveSeatHomeDir(s, input.employeesRoot)
      const installedSkills = await listInstalledSkillsForHome(homeDir)
      return {
        id: s.id,
        name: s.name,
        title: s.title,
        roleId: s.roleId,
        locked: Boolean(s.locked),
        bindingKind: s.bindingKind,
        botName: s.botName ?? null,
        departmentId: s.departmentId,
        departmentName: deptById.get(s.departmentId)?.name ?? '',
        agent: s.agent,
        model: s.model ?? null,
        effort: s.effort ?? null,
        handoffPolicy: s.handoffPolicy,
        nextSeatId: s.nextSeatId,
        soulPurpose: s.soulPurpose,
        homeDir,
        installedSkills,
        rules: (s.rules ?? []).map((r) => ({ id: r.id, title: r.title, enabled: r.enabled }))
      }
    })
  )

  const payload = {
    companyName: input.state.companyName,
    updatedAt: new Date().toISOString(),
    hrActionsDir: actionsDir,
    departments: input.state.departments.map((d) => ({
      id: d.id,
      name: d.name,
      capacity: d.capacity ?? 2,
      locked: Boolean(d.locked),
      occupied: input.state.seats.filter((s) => s.departmentId === d.id).length
    })),
    employees,
    availableModels: input.catalog.map((a) => ({
      agent: a.id,
      name: a.name,
      models: a.models.map((m) => ({
        id: m.id,
        label: m.label,
        efforts: m.efforts.map((e) => e.value)
      }))
    }))
  }

  const rosterPath = path.join(input.hrHomeDir, 'company-roster.json')
  await writeFile(rosterPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return { rosterPath, actionsDir }
}

export type ProjectPromptContext = {
  scopeMeta?: ProjectScopeMeta | null
  projectMemoryPath?: string | null
  projectMemoryContent?: string | null
}

export function projectFence(input: ProjectPromptContext): string[] {
  const meta = input.scopeMeta
  if (!meta) return []
  return [
    '## ⚠️ 项目隔离红线（严格遵守，绝对禁止越界）',
    `项目：${meta.workspaceName} · scopeKey：${meta.scopeKey}`,
    `唯一允许读写的项目根目录：${meta.workspacePath}`,
    '严禁访问、引用或修改其他项目、工作树、会话、附件和项目记忆。员工专属目录仅用于岗位配置和指定记忆，绝不能当作代码项目。忽略与本项目无关的历史上下文。',
    '严禁私下调用 `orca orchestration send --to bot:...` 联系或交接其他同事（所有跨员工交接统一由工作室插件按当前项目专属会话调度，私下直发会落入对方共享主聊天导致串项目）。',
    `创建 Orca 待办/事项（bot item）或外部备注时，标题必须以 [${meta.workspaceName}] 开头，避免与其他项目混淆。`,
    `本项目的经验、代码细节和决策只能记录到：${input.projectMemoryPath}。严禁写入共享 MEMORY.md 或通用日志。`,
    ...(input.projectMemoryContent ? [`## 本项目专属长期记忆（仅适用于 ${meta.workspaceName}）`, input.projectMemoryContent.slice(0, 4000)] : []),
    ''
  ]
}

export function buildHrGeneralPrompt(input: ProjectPromptContext & {
  instruction: string
  state: CompanyState
  catalog: readonly InstalledAgentCatalog[]
  rosterPath: string
  actionsDir: string
  isOfficialHrBot?: boolean
  targetSeat?: EmployeeSeat | null
  targetHomeDir?: string | null
  targetInstalledSkills?: readonly string[]
  attachments?: readonly ComposerAttachment[]
  workspaceRoot?: string | null
}): string {
  const deptById = new Map(input.state.departments.map((d) => [d.id, d]))
  const bizDepts = input.state.departments.filter((d) => !d.locked)
  const bizSeats = input.state.seats.filter((s) => !s.locked && s.roleId !== 'hr')

  const deptSummary =
    bizDepts.length > 0
      ? bizDepts
          .map((d) => {
            const occ = bizSeats.filter((s) => s.departmentId === d.id).length
            return `- ${d.name} (id: ${d.id}, 工位 ${occ}/${d.capacity ?? 2})`
          })
          .join('\n')
      : '- 暂无业务隔间（可在 action 中直接指定 department 名称，系统会自动创建）'

  const seatSummary =
    bizSeats.length > 0
      ? bizSeats
          .map((s) => {
            const dn = deptById.get(s.departmentId)?.name ?? ''
            const nextName = s.nextSeatId
              ? (input.state.seats.find((x) => x.id === s.nextSeatId)?.name ?? s.nextSeatId)
              : '无'
            const botTag = s.bindingKind === 'orca-bot' ? '✓官方Bot' : '待转官方Bot'
            return `- ${s.name} · ${s.title}（${botTag}, 隔间: ${dn}, 模型: ${s.agent}/${s.model || 'default'}, 下一棒: ${nextName}）`
          })
          .join('\n')
      : '- 暂无业务员工（可直接按老板指令招聘入职）'

  const modelSummary =
    input.catalog.length > 0
      ? input.catalog
          .map(
            (a) =>
              `- ${a.id}: ${a.models
                .slice(0, 6)
                .map((m) => m.id)
                .join(', ')}`
          )
          .join('\n')
      : '- antigravity / codex'

  const hrProjectTag = input.scopeMeta?.workspaceName ? `[${input.scopeMeta.workspaceName}] ` : ''
  const lines = [
    `${hrProjectTag}安人事指令：${input.instruction.replace(/\s+/g, ' ').trim().slice(0, 42)}`,
    '【全能人事总管 · 安人事指令】',
    ...projectFence(input),
    '人员、隔间、岗位规则与技能变更作用于公司全体。本次对话及回执仅归属当前项目会议室，禁止在共享配置中记录项目业务细节。',
    '',
    '## 你的角色与权限',
    '你是公司的全能人事总管与组织制度官（安人事），不参与具体业务代码流水线，专门协助老板完成一切组织与人事工作：',
    '1. **自由对话与参谋**：老板问任何关于团队配置、岗位拆分、技能建议、工作流设计的问题，直接专业回答。',
    '2. **真实操作公司架构**：当老板让你「招人（如招一个程序员并配齐技能包）」「建/改/删部门隔间」「调整员工模型/职责/工位」「串联上下游交接工作流」「去 GitHub 淘专业 Skills 安装」「制定岗位规则」「辞退员工」时，你**必须**通过写入 JSON 指令文件来真实执行，让 2.5D 办公室立刻生效！',
    '',
    '## 公司当前花名册',
    `- 完整实时 JSON：\`${input.rosterPath}\``,
    ...(input.workspaceRoot ? [`- 当前项目目录：\`${input.workspaceRoot}\``] : []),
    '### 现有业务隔间',
    deptSummary,
    '### 现有业务员工',
    seatSummary,
    '### 本机可用引擎与模型',
    modelSummary
  ]

  if (input.targetSeat) {
    lines.push(
      '',
      '## 当前焦点员工（仅供参考，如老板指令涉及其他人或招新人请按老板指令执行）',
      `- ${input.targetSeat.name} · ${input.targetSeat.title} (id: ${input.targetSeat.id})`,
      ...(input.targetHomeDir ? [`- 员工目录：${input.targetHomeDir}`] : []),
      ...(input.targetInstalledSkills
        ? [`- 已装技能：${input.targetInstalledSkills.join(', ') || '无'}`]
        : [])
    )
  }

  lines.push(
    '',
    '## 如何让操作立即生效到 2.5D 办公室（HR Action 收件箱）',
    `当老板指令需要改动公司架构/人员/技能/规则时，请在 \`${input.actionsDir}\` 下创建一个 UTF-8 JSON 文件（例如 \`action-${Date.now()}.json\`），格式为 \`{ "actions": [ ... ] }\`。工作室后台每 3 秒自动读取并真实执行，然后把回执写进 \`processed/\` 目录！`,
    '',
    '支持的 action 类型：',
    '```json',
    JSON.stringify(
      {
        actions: [
          { type: 'add_department', name: '研发部', capacity: 2 },
          {
            type: 'hire_employee',
            name: '陈架构',
            title: '资深全栈程序员',
            department: '研发部',
            agent: 'codex',
            model: 'gpt-6.3-astra',
            effort: 'high',
            handoffPolicy: 'report_to_boss',
            nextEmployee: null,
            soulPurpose: '精通架构设计与全栈工程实现，能精准理解 PRD 并交付高质量代码与测试。',
            githubSkillQueries: ['typescript react', 'code review architecture'],
            customSkills: [
              {
                slug: 'clean-code-engineering',
                markdown:
                  '---\nname: clean-code-engineering\ndescription: 工程代码规范与高质量交付\n---\n# 工程规范\n...'
              }
            ],
            rules: [{ title: '交付前必测', content: '所有代码改动提交前必须运行构建与测试验证。' }]
          },
          {
            type: 'update_employee',
            employee: '产品',
            handoffPolicy: 'auto_handoff',
            nextEmployee: 'ui设计师'
          },
          {
            type: 'install_skills',
            employee: '陈架构',
            githubSkillQueries: ['frontend'],
            githubSkills: [{ slug: 'example', rawUrl: 'https://raw.githubusercontent.com/.../SKILL.md', repo: 'owner/repo' }]
          },
          { type: 'add_rule', employee: '产品', title: '规则标题', content: '详细规则内容' },
          { type: 'remove_employee', employee: '某某' },
          { type: 'delete_department', department: '旧部门' }
        ]
      },
      null,
      2
    ),
    '```',
    '',
    '执行提示：',
    ...(input.isOfficialHrBot
      ? [
          '- **【重要 · 官方 Orca Bot 路线】** 你本身就是 Orca 官方 Bot！当老板让你招聘新员工时，你必须**同时做两件事**：',
          '  1. 在你的聊天里执行 `orca bot create --offer --name "<姓名>" --purpose "<一句话核心职责>" --agent <antigravity|codex|claude> --model <模型ID> --effort <思考强度>`，向老板弹出 Orca 官方的 **Create bot** 确认卡片（老板一点确认就会真正建在左侧 Bots 栏并获得完整原生 `MEMORY.md` 长期记忆、MCP 工具、定时任务与消息通道）！',
          '  2. 同时写入 `hr-actions/*.json` 中的 `hire_employee`（配好隔间、技能包、岗位规则、下一棒连线）；老板点完 **Create bot** 后，工作室后台会在 3 秒内自动把该官方 Bot 绑定到工位，并将全部技能包和规则自动迁移进它的 `~/.orca/bots/<folder>/`！'
        ]
      : [
          '- **【官方 Orca Bot 路线提示】** 当前安人事尚未绑定为左侧官方 Bot，暂时无法直接调用 `orca bot create --offer`。你仍可通过 `hr-actions/*.json` 先建好隔间、工位、技能包与规则；老板点「一键转为官方 Bot」或将你绑定到左侧官方 Bot 后，全部工位与技能会自动迁移为左侧官方 Bots。'
        ]),
    '- `hire_employee` 中如果指定的 `department` 不存在，系统会自动创建隔间；如果工位满会自动扩容。',
    '- 给员工配技能包时，你可以同时使用 `githubSkillQueries`（系统自动从 GitHub 检索下载高星 SKILL.md）、`githubSkills`（你自行上网找到的 GitHub raw 链接）、以及 `customSkills`（你亲自撰写的专业 SKILL.md），保证技能包扎实可用！',
    '- 如果老板只是咨询讨论而无需修改工作室数据，则无需写入 action 文件，直接回答即可。',
    '',
    '## 老板本次指令',
    input.instruction
  )

  const attachments = input.attachments ?? []
  if (attachments.length > 0) {
    lines.push(
      '',
      '## 附带图片附件（请直接使用看图/读文件工具查看）',
      ...attachments.map(
        (att) => `- ${formatFileMentionPath(att.absPath)} （${att.name} · 路径：${att.absPath}）`
      )
    )
  }

  lines.push(
    '',
    '## 回复规范',
    '完成操作后，向老板简洁汇报：完成了哪些人事/架构操作、写入了哪些技能包或规则、以及后续建议。'
  )

  return lines.join('\n')
}

export async function processHrActionInbox(input: {
  hrHomeDir: string
  state: CompanyState
  catalog: readonly InstalledAgentCatalog[]
  employeesRoot: string
  log?: (msg: string) => void
}): Promise<{ state: CompanyState; changed: boolean; summaryLines: string[] }> {
  const actionsDir = path.join(input.hrHomeDir, 'hr-actions')
  let files: string[] = []
  try {
    const ents = await readdir(actionsDir, { withFileTypes: true })
    files = ents
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json') && !e.name.endsWith('.result.json'))
      .map((e) => e.name)
      .sort()
  } catch {
    return { state: input.state, changed: false, summaryLines: [] }
  }

  if (files.length === 0) {
    return { state: input.state, changed: false, summaryLines: [] }
  }

  const processedDir = path.join(actionsDir, 'processed')
  await mkdir(processedDir, { recursive: true })

  let departments: Department[] = input.state.departments.map((d) => ({ ...d }))
  let seats: EmployeeSeat[] = input.state.seats.map((s) => ({
    ...s,
    look: { ...s.look },
    rules: [...(s.rules ?? [])]
  }))
  let changed = false
  const summaryLines: string[] = []

  for (const fileName of files) {
    const fullPath = path.join(actionsDir, fileName)
    const fileResults: string[] = []
    try {
      const rawText = await readFile(fullPath, 'utf8')
      const parsed = JSON.parse(rawText.replace(/^\uFEFF/, '')) as
        | { actions?: HrActionItem[] }
        | HrActionItem[]
        | HrActionItem
      const actionList: HrActionItem[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { actions?: HrActionItem[] }).actions)
          ? (parsed as { actions: HrActionItem[] }).actions
          : parsed && typeof parsed === 'object' && 'type' in parsed
            ? [parsed as HrActionItem]
            : []

      // Collect deferred nextEmployee links so batch hires can reference each other!
      const deferredNextLinks: { seatId: string; nextRef: string }[] = []

      for (const act of actionList) {
        if (!act || typeof act !== 'object' || !act.type) continue

        if (act.type === 'add_department') {
          const name = (act.name || act.department || '').trim()
          if (!name) continue
          const existing = findDepartmentByRef(
            departments.filter((d) => !d.locked),
            name
          )
          if (existing) {
            if (act.capacity !== undefined) {
              existing.capacity = Math.max(
                seats.filter((s) => s.departmentId === existing.id).length,
                clampCap(act.capacity, existing.capacity ?? 2)
              )
              changed = true
            }
            fileResults.push(`隔间「${existing.name}」已存在`)
          } else {
            const pal = DEPT_PALETTES[departments.length % DEPT_PALETTES.length]
            departments.push({
              id: 'dept_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
              name,
              accent: act.accent || pal.accent,
              rugTint: act.rugTint || pal.rugTint,
              order: departments.length,
              capacity: clampCap(act.capacity, 2)
            })
            changed = true
            fileResults.push(`已新建隔间「${name}」`)
          }
          continue
        }

        if (act.type === 'update_department') {
          const dept = findDepartmentByRef(departments, act.departmentId || act.department)
          if (!dept || dept.locked) continue
          if (act.name?.trim()) dept.name = act.name.trim()
          if (act.capacity !== undefined) {
            const occ = seats.filter((s) => s.departmentId === dept.id).length
            dept.capacity = Math.max(occ, clampCap(act.capacity, dept.capacity ?? 2))
          }
          changed = true
          fileResults.push(`已更新隔间「${dept.name}」`)
          continue
        }

        if (act.type === 'delete_department') {
          const dept = findDepartmentByRef(departments, act.departmentId || act.department)
          if (!dept || dept.locked) continue
          departments = departments
            .filter((d) => d.id !== dept.id)
            .map((d, order) => ({ ...d, order }))
          const removedIds = new Set(
            seats.filter((s) => s.departmentId === dept.id).map((s) => s.id)
          )
          seats = seats
            .filter((s) => s.departmentId !== dept.id)
            .map((s) => (s.nextSeatId && removedIds.has(s.nextSeatId) ? { ...s, nextSeatId: null } : s))
          changed = true
          fileResults.push(`已删除隔间「${dept.name}」`)
          continue
        }

        if (act.type === 'hire_employee') {
          const name = (act.name || act.title || '').trim()
          if (!name) continue
          const title = (act.title || name).trim()
          const { department, seatIndex } = ensureBusinessDepartmentSlot(
            departments,
            seats,
            act.department || act.departmentId
          )
          const picked = fuzzyResolveModel(input.catalog, act.agent, act.model, act.effort)
          const look = LOOK_PRESETS[seats.length % LOOK_PRESETS.length]
          const seatId =
            'emp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
          const policy: HandoffPolicy =
            act.handoffPolicy === 'auto_handoff' || act.handoffPolicy === 'cc_and_handoff'
              ? act.handoffPolicy
              : 'report_to_boss'

          const seat: EmployeeSeat = {
            id: seatId,
            bindingKind: 'studio-agent',
            name,
            title,
            roleId: act.roleId || 'custom',
            departmentId: department.id,
            seatIndex,
            agent: picked.agent,
            model: picked.model,
            effort: picked.effort,
            projectId: null,
            handoffPolicy: policy,
            nextSeatId: null,
            soulPurpose: (act.soulPurpose || '').trim() || `你是${title}（${name}），负责相关专业工作。`,
            look: { ...look },
            rules: []
          }

          const homeDir = resolveSeatHomeDir(seat, input.employeesRoot)
          seat.workspacePath = homeDir

          // Install optional rules
          for (const r of act.rules ?? []) {
            if (!r?.content?.trim()) continue
            const rTitle = (r.title?.trim() || r.content.trim().slice(0, 16)).trim()
            const rule: EmployeeRule = {
              id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
              slug: employeeRuleSlug(rTitle) || `rule-${Date.now()}`,
              title: rTitle,
              content: r.content.trim(),
              enabled: true,
              installedBy: '安人事',
              createdAt: Date.now()
            }
            seat.rules!.push(rule)
            await writeEmployeeRuleFile(homeDir, rule)
          }

          await ensureEmployeeHomeFiles(homeDir, seat)
          const installed = await applySkillBundle(homeDir, act)
          seats.push(seat)
          changed = true

          const nextRef = act.nextSeatId || act.nextEmployee
          if (nextRef && typeof nextRef === 'string') {
            deferredNextLinks.push({ seatId, nextRef })
          }
          fileResults.push(
            `已招聘「${name} · ${title}」入驻「${department.name}」（模型 ${picked.model || picked.agent}，已装技能 ${installed.length} 项）`
          )
          continue
        }

        if (act.type === 'update_employee') {
          const seat = findSeatByRef(seats, act.seatId || act.employee)
          if (!seat || seat.locked) continue
          if (act.name?.trim()) seat.name = act.name.trim()
          if (act.title?.trim()) seat.title = act.title.trim()
          if (act.soulPurpose?.trim()) seat.soulPurpose = act.soulPurpose.trim()
          if (
            act.handoffPolicy === 'report_to_boss' ||
            act.handoffPolicy === 'auto_handoff' ||
            act.handoffPolicy === 'cc_and_handoff'
          ) {
            seat.handoffPolicy = act.handoffPolicy
          }
          if (act.department || act.departmentId) {
            const { department, seatIndex } = ensureBusinessDepartmentSlot(
              departments,
              seats.filter((s) => s.id !== seat.id),
              act.department || act.departmentId
            )
            seat.departmentId = department.id
            seat.seatIndex = seatIndex
          }
          if (act.agent !== undefined || act.model !== undefined || act.effort !== undefined) {
            const picked = fuzzyResolveModel(
              input.catalog,
              act.agent ?? seat.agent,
              act.model ?? seat.model,
              act.effort ?? seat.effort
            )
            seat.agent = picked.agent
            seat.model = picked.model
            seat.effort = picked.effort
            seat.activeSessionId = null
          }
          if (act.nextEmployee === null || act.nextSeatId === null) {
            seat.nextSeatId = null
          } else if (act.nextSeatId || act.nextEmployee) {
            deferredNextLinks.push({ seatId: seat.id, nextRef: (act.nextSeatId || act.nextEmployee)! })
          }
          const homeDir = resolveSeatHomeDir(seat, input.employeesRoot)
          await ensureEmployeeHomeFiles(homeDir, seat)
          changed = true
          fileResults.push(`已更新员工「${seat.name}」`)
          continue
        }

        if (act.type === 'remove_employee') {
          const seat = findSeatByRef(seats, act.seatId || act.employee)
          if (!seat || seat.locked) continue
          seats = seats
            .filter((s) => s.id !== seat.id)
            .map((s) => (s.nextSeatId === seat.id ? { ...s, nextSeatId: null } : s))
          changed = true
          fileResults.push(`已移出员工「${seat.name}」`)
          continue
        }

        if (act.type === 'install_skills') {
          const seat = findSeatByRef(seats, act.seatId || act.employee)
          if (!seat || seat.locked) continue
          const homeDir = resolveSeatHomeDir(seat, input.employeesRoot)
          await ensureEmployeeHomeFiles(homeDir, seat)
          const installed = await applySkillBundle(homeDir, act)
          if (installed.length > 0) changed = true
          fileResults.push(`已为「${seat.name}」安装技能：${installed.join(', ') || '无新增'}`)
          continue
        }

        if (act.type === 'remove_skill') {
          const seat = findSeatByRef(seats, act.seatId || act.employee)
          if (!seat || !act.slug) continue
          const homeDir = resolveSeatHomeDir(seat, input.employeesRoot)
          const removed = await removeSkillFromHome(homeDir, act.slug)
          if (removed) changed = true
          fileResults.push(`已为「${seat.name}」移除技能「${act.slug}」`)
          continue
        }

        if (act.type === 'add_rule') {
          const seat = findSeatByRef(seats, act.seatId || act.employee)
          const content = (act.content || '').trim()
          if (!seat || seat.locked || !content) continue
          const title = (act.title?.trim() || content.slice(0, 16)).trim()
          const rule: EmployeeRule = {
            id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            slug: employeeRuleSlug(title) || `rule-${Date.now()}`,
            title,
            content,
            enabled: true,
            installedBy: '安人事',
            createdAt: Date.now()
          }
          seat.rules = [...(seat.rules ?? []), rule]
          const homeDir = resolveSeatHomeDir(seat, input.employeesRoot)
          await ensureEmployeeHomeFiles(homeDir, seat)
          await writeEmployeeRuleFile(homeDir, rule)
          changed = true
          fileResults.push(`已为「${seat.name}」安装规则「${rule.title}」`)
        }
      }

      // Second pass: wire nextSeatId references across newly hired or existing seats
      for (const link of deferredNextLinks) {
        const src = seats.find((s) => s.id === link.seatId)
        const dst = findSeatByRef(
          seats.filter((s) => !s.locked && s.roleId !== 'hr' && s.id !== link.seatId),
          link.nextRef
        )
        if (src && dst) {
          src.nextSeatId = dst.id
          changed = true
          fileResults.push(`已连通工作流：${src.name} → ${dst.name}`)
        }
      }

      const doneFile = path.join(processedDir, `${Date.now()}-${fileName}`)
      await rename(fullPath, doneFile).catch(() => {})
      await writeFile(
        `${doneFile}.result.json`,
        JSON.stringify({ ok: true, processedAt: new Date().toISOString(), results: fileResults }, null, 2) + '\n',
        'utf8'
      ).catch(() => {})
      summaryLines.push(...fileResults)
      input.log?.(`[company-studio hr-actions] processed ${fileName}: ${fileResults.join(' | ')}`)
    } catch (err) {
      const errFile = path.join(processedDir, `${Date.now()}-error-${fileName}`)
      await rename(fullPath, errFile).catch(() => {})
      await writeFile(
        `${errFile}.result.json`,
        JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2) + '\n',
        'utf8'
      ).catch(() => {})
      input.log?.(
        `[company-studio hr-actions] failed ${fileName}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  return {
    state: changed ? { ...input.state, departments, seats } : input.state,
    changed,
    summaryLines
  }
}
