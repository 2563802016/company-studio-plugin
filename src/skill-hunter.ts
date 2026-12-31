import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, lstat, mkdir, open, opendir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ProjectScopeMeta, EmployeeRule, EmployeeSeat, SkillCatalogEntry, SkillInstallSpec } from './protocol'
import { findBundledSkill } from './templates'

const GH_HEADERS = {
  'User-Agent': 'orca-company-studio/3.1',
  Accept: 'application/vnd.github+json'
}

const ZH_TO_EN_SKILL_HINTS: [RegExp, string][] = [
  [/产品|需求|prd|竞品|原型/i, 'product prd'],
  [/设计|视觉|ui|ux|界面|交互/i, 'ui design'],
  [/前端|react|vue|css|网页/i, 'react frontend'],
  [/后端|接口|api|架构|开发|代码|全栈/i, 'fullstack backend api'],
  [/测试|qa|验收|自动化|质量/i, 'testing qa'],
  [/视频|剪辑|短视频|字幕|ffmpeg|抖音/i, 'video ffmpeg'],
  [/运营|增长|文案|社媒|小红书|营销/i, 'marketing growth'],
  [/游戏|数值|unity|cocos|动画/i, 'game'],
  [/数据|分析|埋点|sql|ab/i, 'analytics data']
]

function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export function employeeRuleSlug(raw: string): string {
  return sanitizeSlug(raw)
}

function renderRuleSection(rules: readonly EmployeeRule[] = []): string {
  const enabled = rules.filter((r) => r.enabled)
  if (enabled.length === 0) return ''
  return [
    '## 岗位专属规则（由安人事配置）',
    ...enabled.flatMap((r) => [`### ${r.title}`, r.content.trim(), ''])
  ]
    .join('\n')
    .trim()
}

async function syncRuleIndex(homeDir: string, rules: readonly EmployeeRule[] = []): Promise<void> {
  const section = renderRuleSection(rules)
  for (const file of [path.join(homeDir, 'SOUL.md'), path.join(homeDir, 'AGENTS.md')]) {
    let text = ''
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    text = text
      .replace(/^## 岗位专属规则（由安人事配置）[\s\S]*?(?=^## |$)/m, '')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()
    if (section) text = `${text}\n\n${section}\n`
    await writeFile(file, text, 'utf8')
  }
}

export async function writeEmployeeRuleFile(homeDir: string, rule: EmployeeRule): Promise<void> {
  const slug = sanitizeSlug(rule.slug || rule.title || rule.id) || rule.id
  await mkdir(path.join(homeDir, 'rules'), { recursive: true })
  await writeFile(
    path.join(homeDir, 'rules', `${slug}.md`),
    `---\ntitle: ${rule.title.replace(/\r?\n/g, ' ')}\ninstalledBy: ${rule.installedBy}\nenabled: ${rule.enabled}\n---\n\n${rule.content.trim()}\n`,
    'utf8'
  )
}

export async function removeEmployeeRuleFile(homeDir: string, slug: string): Promise<void> {
  const safe = sanitizeSlug(slug)
  if (safe) await rm(path.join(homeDir, 'rules', `${safe}.md`), { force: true }).catch(() => {})
}

export async function writeProjectRuleFile(
  homeDir: string,
  meta: ProjectScopeMeta,
  rule: EmployeeRule
): Promise<string> {
  const scopeSlug = buildProjectMemorySlug(meta.scopeKey, meta.workspaceName)
  const slug = sanitizeSlug(rule.slug || rule.title || rule.id) || rule.id
  const file = await assertLocalPath(homeDir, 'rules', 'projects', scopeSlug, `${slug}.md`)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    `---\ntitle: ${rule.title.replace(/\r?\n/g, ' ')}\ninstalledBy: ${rule.installedBy}\nenabled: ${rule.enabled}\nscopeKey: ${meta.scopeKey}\nproject: ${meta.workspaceName}\n---\n\n${rule.content.trim()}\n`,
    'utf8'
  )
  return file
}

export async function removeProjectRuleFile(
  homeDir: string,
  meta: ProjectScopeMeta,
  slug: string
): Promise<void> {
  const safe = sanitizeSlug(slug)
  if (!safe) return
  const scopeSlug = buildProjectMemorySlug(meta.scopeKey, meta.workspaceName)
  try {
    const file = await assertLocalPath(homeDir, 'rules', 'projects', scopeSlug, `${safe}.md`)
    await rm(file, { force: true }).catch(() => {})
  } catch {
    // ignore symlink/missing
  }
}

/** Read rules written to disk (e.g. by the Steward Agent directly) and merge with stored rules */
export async function readDiskRulesForHome(homeDir: string): Promise<EmployeeRule[]> {
  const rulesDir = path.join(homeDir, 'rules')
  let entries: string[]
  try {
    entries = await readdir(rulesDir)
  } catch {
    return []
  }
  const found: EmployeeRule[] = []
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.md')) continue
    const filePath = path.join(rulesDir, name)
    try {
      const raw = await readFile(filePath, 'utf8')
      const slug = sanitizeSlug(name.slice(0, -3)) || name.slice(0, -3)
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
      let title = slug
      let installedBy = '安人事'
      let enabled = true
      let content = raw.trim()
      if (fmMatch) {
        const fm = fmMatch[1]
        content = fmMatch[2].trim()
        const tM = fm.match(/^title:\s*(.+)$/m)
        const byM = fm.match(/^installedBy:\s*(.+)$/m)
        const enM = fm.match(/^enabled:\s*(.+)$/m)
        if (tM) title = tM[1].trim().replace(/^["']|["']$/g, '')
        if (byM) installedBy = byM[1].trim().replace(/^["']|["']$/g, '')
        if (enM) enabled = enM[1].trim().toLowerCase() !== 'false'
      }
      if (!content) continue
      const st = await stat(filePath).catch(() => null)
      found.push({
        id: `disk_${slug}`,
        slug,
        title,
        content,
        enabled,
        installedBy,
        createdAt: st ? Math.floor(st.mtimeMs) : Date.now()
      })
    } catch {
      // ignore unreadable files
    }
  }
  return found
}

export function resolveDefaultEmployeesRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim()) {
    return path.resolve(customRoot.trim())
  }
  return path.join(os.homedir(), '.orca', 'company-studio', 'employees')
}

export function resolveLegacyStudioHomeDir(
  seat: Pick<EmployeeSeat, 'name' | 'id'>,
  customEmployeesRoot?: string
): string {
  const safeName = sanitizeSlug(seat.name || seat.id) || seat.id
  return path.join(resolveDefaultEmployeesRoot(customEmployeesRoot), safeName)
}

/** Resolve the true on-disk folder (~/.orca/bots/<folder>) of an official Orca Bot by matching bot.json id */
export async function resolveOfficialBotHomeDirById(botId?: string | null): Promise<string | null> {
  if (!botId) return null
  const botsRoot = path.join(os.homedir(), '.orca', 'bots')
  let entries
  try {
    entries = await readdir(botsRoot, { withFileTypes: true })
  } catch {
    return null
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const botDir = path.join(botsRoot, ent.name)
    try {
      const raw = await readFile(path.join(botDir, 'bot.json'), 'utf8')
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as { id?: string }
      if (parsed?.id === botId) {
        return botDir
      }
    } catch {
      continue
    }
  }
  return null
}

export function resolveSeatHomeDir(seat: EmployeeSeat, customEmployeesRoot?: string): string {
  if (seat.bindingKind === 'orca-bot' && seat.botHomePath) return seat.botHomePath
  if (seat.workspacePath) {
    return seat.workspacePath
  }
  if (seat.bindingKind === 'orca-bot' && seat.botName) {
    return path.join(os.homedir(), '.orca', 'bots', seat.botName)
  }
  return resolveLegacyStudioHomeDir(seat, customEmployeesRoot)
}

export async function ensureEmployeeHomeFiles(
  homeDir: string,
  seat: Pick<EmployeeSeat, 'name' | 'title' | 'soulPurpose' | 'rules' | 'bindingKind'>,
  opts?: { preserveExistingSoul?: boolean }
): Promise<void> {
  await mkdir(path.join(homeDir, 'skills'), { recursive: true })
  await mkdir(path.join(homeDir, 'rules'), { recursive: true })
  await mkdir(path.join(homeDir, 'memory'), { recursive: true })
  const soulPath = path.join(homeDir, 'SOUL.md')
  const agentsPath = path.join(homeDir, 'AGENTS.md')
  const memoryPath = path.join(homeDir, 'MEMORY.md')
  const preserveSoul = opts?.preserveExistingSoul ?? seat.bindingKind === 'orca-bot'

  let hasExistingSoul = false
  try {
    const st = await stat(soulPath)
    hasExistingSoul = st.isFile() && st.size > 0
  } catch {
    hasExistingSoul = false
  }

  if (!preserveSoul || !hasExistingSoul) {
    const soulContent = `# ${seat.name} · ${seat.title}\n\n${seat.soulPurpose}\n\n## 工作协作原则\n- 严格读取本目录 \`skills/\` 下为你装配的岗位技能指南，以及 \`rules/\` 下安人事为你安装的岗位规则。\n- 交付物必须结构清晰，便于老板审批或无缝交给下一棒同事。\n`
    await writeFile(soulPath, soulContent, 'utf8')
  }

  try {
    await stat(agentsPath)
  } catch {
    await writeFile(
      agentsPath,
      `# ${seat.name} 工作指南\n\n请先阅读 \`SOUL.md\` 确认你的岗位职责，并遵守 \`skills/\` 与 \`rules/\` 目录中的技能与规则。\n`,
      'utf8'
    )
  }

  try {
    await stat(memoryPath)
  } catch {
    await writeFile(
      memoryPath,
      `# ${seat.name} 长期记忆\n\n`,
      'utf8'
    )
  }

  for (const rule of seat.rules ?? []) await writeEmployeeRuleFile(homeDir, rule)
  await syncRuleIndex(homeDir, seat.rules ?? [])
}

/** Migrate skills, rules, and initial memory from a Studio employee home into an Official Orca Bot home without clobbering native Bot files */
export async function migrateEmployeeHomeToOfficialBot(
  fromHomeDir: string,
  botHomeDir: string,
  seat: Pick<EmployeeSeat, 'name' | 'title' | 'soulPurpose' | 'rules'>
): Promise<{ migratedSkills: string[]; migratedRules: number }> {
  const migratedSkills: string[] = []
  let migratedRules = 0

  await ensureEmployeeHomeFiles(botHomeDir, { ...seat, bindingKind: 'orca-bot' }, { preserveExistingSoul: true })

  if (path.resolve(fromHomeDir).toLowerCase() === path.resolve(botHomeDir).toLowerCase()) {
    return { migratedSkills, migratedRules }
  }

  // Preserve each project's independent file when a studio employee becomes an official Bot.
  const projects = await assertLocalPath(fromHomeDir, 'memory', 'projects')
  for (const entry of await readdir(projects, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const dest = await assertLocalPath(botHomeDir, 'memory', 'projects', entry.name)
    await mkdir(path.dirname(dest), { recursive: true })
    await cp(path.join(projects, entry.name), dest, { force: false })
  }

  // 1. Copy skills into official bot's skills/ + .claude/skills + .agents/skills + .codex/skills
  const oldSkills = await listInstalledSkillsForHome(fromHomeDir)
  for (const slug of oldSkills) {
    const srcDir = path.join(fromHomeDir, 'skills', slug)
    const dstDir = path.join(botHomeDir, 'skills', slug)
    try {
      await mkdir(path.dirname(dstDir), { recursive: true })
      await cp(srcDir, dstDir, { recursive: true, force: false })
      await mirrorSkillToAgentDirs(botHomeDir, slug)
      migratedSkills.push(slug)
    } catch {
      // ignore already-existing or unreadable skill folder
    }
  }

  // 2. Copy disk rules into official bot's rules/ and sync rule section to SOUL.md
  const oldDiskRules = await readDiskRulesForHome(fromHomeDir)
  for (const r of oldDiskRules) {
    await writeEmployeeRuleFile(botHomeDir, r)
    migratedRules += 1
  }
  const combinedRules = [...(seat.rules ?? [])]
  for (const dr of oldDiskRules) {
    if (!combinedRules.some((x) => x.slug === dr.slug)) combinedRules.push(dr)
  }
  await syncRuleIndex(botHomeDir, combinedRules)

  // 3. Copy MEMORY.md only if bot's MEMORY.md has no real entries yet and source has meaningful content
  try {
    const srcMem = (await readFile(path.join(fromHomeDir, 'MEMORY.md'), 'utf8')).trim()
    const dstMem = (await readFile(path.join(botHomeDir, 'MEMORY.md'), 'utf8')).trim()
    const stripHeadings = (s: string) => s.replace(/^#[^\n]*$/gm, '').trim()
    if (stripHeadings(srcMem).length > 0 && stripHeadings(dstMem).length === 0) {
      await writeFile(path.join(botHomeDir, 'MEMORY.md'), srcMem + '\n', 'utf8')
    }
  } catch {
    // ignore missing memory files
  }

  return { migratedSkills, migratedRules }
}

export function buildProjectMemorySlug(scopeKey: string, workspaceName?: string | null): string {
  const name = (workspaceName || 'project').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 48)
  return `${name}-${createHash('sha256').update(scopeKey).digest('hex').slice(0, 8)}`
}

export function resolveProjectMemoryFilePath(homeDir: string, scopeKey: string, workspaceName?: string | null) {
  return path.join(homeDir, 'memory', 'projects', buildProjectMemorySlug(scopeKey, workspaceName) + '.md')
}

// Never follow an existing junction/symlink from a project directory into a different project.
export async function assertLocalPath(root: string, ...parts: string[]) {
  let current = root
  for (const part of parts) {
    current = path.join(current, part)
    const info = await lstat(current).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1)) throw new Error('项目隔离拒绝访问链接文件或目录')
  }
  return current
}

async function projectMemoryPath(homeDir: string, meta: ProjectScopeMeta) {
  const file = resolveProjectMemoryFilePath(homeDir, meta.scopeKey, meta.workspaceName)
  return assertLocalPath(homeDir, 'memory', 'projects', path.basename(file))
}

export async function ensureProjectMemoryFile(homeDir: string, seatName: string, meta: ProjectScopeMeta) {
  const file = await projectMemoryPath(homeDir, meta)
  await mkdir(path.dirname(file), { recursive: true })
  const skeleton = [
    `# ${seatName} · ${meta.workspaceName} 专属记忆`,
    `<!-- ${meta.workspacePath} · ${meta.scopeKey} -->`,
    '<!-- 仅本项目可用。项目经验与决策请记录在这里，严禁写入共享 MEMORY.md。 -->', ''
  ].join('\n')
  await writeFile(file, skeleton, { encoding: 'utf8', flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  return file
}

export async function readProjectMemoryForHome(homeDir: string, meta: ProjectScopeMeta) {
  const filePath = await projectMemoryPath(homeDir, meta)
  const content = await readFile(filePath, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  const hasContent = Boolean(content.replace(/^#.*$|^<!--.*-->$/gm, '').trim())
  return { filePath, content, hasContent }
}

export async function saveProjectMemoryForHome(homeDir: string, meta: ProjectScopeMeta, content: string) {
  const file = await projectMemoryPath(homeDir, meta)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

/** Strict detector for lines in shared MEMORY.md that clearly reference a specific project's path or [projectName] tag. */
export function detectProjectMemoryLeakLines(
  globalMemoryMd: string,
  meta: ProjectScopeMeta
): string[] {
  const rawPath = (meta.workspacePath || '').trim()
  const normForward = rawPath ? rawPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : ''
  const normBack = rawPath ? rawPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : ''
  const name = (meta.workspaceName || '').trim()
  const nameLower = name.length >= 2 ? name.toLowerCase() : ''
  if ((!normForward || normForward.length < 4) && !nameLower) return []

  const leaks: string[] = []
  for (const line of String(globalMemoryMd || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('<!--')) continue
    const lower = trimmed.toLowerCase()
    const hitsPath =
      (normForward.length >= 4 && lower.includes(normForward)) ||
      (normBack.length >= 4 && lower.includes(normBack))
    const hitsTag =
      Boolean(nameLower) &&
      (lower.includes(`[${nameLower}]`) || lower.includes(`【${nameLower}】`))
    if (hitsPath || hitsTag) {
      leaks.push(line)
    }
  }
  return leaks
}

export async function moveProjectMemoryLeaks(
  homeDir: string,
  seatName: string,
  meta: ProjectScopeMeta
): Promise<{
  movedCount: number
  globalMemoryMd: string
  projectMemoryMd: string
  projectMemoryPath: string
}> {
  const globalPath = path.join(homeDir, 'MEMORY.md')
  let globalContent = ''
  try {
    globalContent = await readFile(globalPath, 'utf8')
  } catch {
    globalContent = ''
  }
  const leaks = detectProjectMemoryLeakLines(globalContent, meta)
  const projFile = await ensureProjectMemoryFile(homeDir, seatName, meta)
  const existingProj = await readProjectMemoryForHome(homeDir, meta)
  if (leaks.length === 0) {
    return {
      movedCount: 0,
      globalMemoryMd: globalContent,
      projectMemoryMd: existingProj.content,
      projectMemoryPath: projFile
    }
  }

  const leakSet = new Set(leaks)
  const remainingLines = globalContent.split(/\r?\n/).filter((line) => !leakSet.has(line))
  const nextGlobal = remainingLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'

  const existingTrimmedLines = new Set(
    existingProj.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  )
  const toAppend = leaks.filter((l) => !existingTrimmedLines.has(l.trim()))
  const nextProject =
    toAppend.length > 0
      ? `${existingProj.content.trimEnd()}\n${toAppend.join('\n')}\n`
      : existingProj.content

  await saveMemoryMdForHome(homeDir, nextGlobal)
  await saveProjectMemoryForHome(homeDir, meta, nextProject)
  return {
    movedCount: leaks.length,
    globalMemoryMd: nextGlobal,
    projectMemoryMd: nextProject,
    projectMemoryPath: projFile
  }
}

export async function readMemoryFilesForHome(homeDir: string): Promise<{
  memoryMd: string
  hasMemory: boolean
  journalFiles: { name: string; preview: string; updatedAt: number }[]
}> {
  let memoryMd = ''
  try {
    memoryMd = await readFile(path.join(homeDir, 'MEMORY.md'), 'utf8')
  } catch {
    memoryMd = ''
  }

  const journalFiles: { name: string; preview: string; updatedAt: number }[] = []
  const memDir = path.join(homeDir, 'memory')
  try {
    const ents = await readdir(memDir, { withFileTypes: true })
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.md')) continue
      const full = path.join(memDir, ent.name)
      try {
        const [raw, st] = await Promise.all([readFile(full, 'utf8'), stat(full)])
        journalFiles.push({
          name: ent.name,
          preview: raw.replace(/\s+/g, ' ').trim().slice(0, 180),
          updatedAt: Math.floor(st.mtimeMs)
        })
      } catch {
        // ignore unreadable file
      }
    }
  } catch {
    // no memory/ subdir yet
  }
  journalFiles.sort((a, b) => b.updatedAt - a.updatedAt)

  const meaningfulBody = memoryMd
    .replace(/^#[^\n]*$/gm, '')
    .trim()
  return {
    memoryMd,
    hasMemory: meaningfulBody.length > 0 || journalFiles.length > 0,
    journalFiles: journalFiles.slice(0, 20)
  }
}

export async function saveMemoryMdForHome(homeDir: string, content: string): Promise<void> {
  await mkdir(homeDir, { recursive: true })
  await writeFile(path.join(homeDir, 'MEMORY.md'), content.trimEnd() + '\n', 'utf8')
}

// Read only the two display fields, without evaluating YAML tags or references.
function parseSkillDocument(text: string) {
  const header = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m)
  if (!header || header.index !== 0) return { name: '', description: '', markdown: text }
  const lines = header[1].split(/\r?\n/)
  function field(key: string) {
    const index = lines.findIndex((line) => line.startsWith(key + ':'))
    if (index < 0) return ''
    const value = lines[index].slice(key.length + 1).trim()
    if (/^[>|][-+]?$/.test(value)) {
      const block = []
      for (let i = index + 1; i < lines.length && /^(?:\s|$)/.test(lines[i]); i++) block.push(lines[i].trim())
      return block.join(value[0] === '>' ? ' ' : '\n').trim()
    }
    return value.replace(/^(["'])(.*)\1$/, '$2')
  }
  return {
    name: field('name'), description: field('description'),
    markdown: text.slice(header[0].length).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd() || text
  }
}

async function readSkillFrontmatter(skillMdPath: string): Promise<{ name?: string; description?: string }> {
  try {
    const { name, description } = parseSkillDocument(await readFile(skillMdPath, 'utf8'))
    return { name, description }
  } catch {
    return {}
  }
}

function hostSkillRoots(): string[] {
  const home = path.resolve(os.homedir())
  return ['.agents', '.claude', '.codex', '.gemini/config', '.orca'].map((dir) =>
    path.join(home, dir, 'skills')
  )
}

function isStrictChild(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

async function trustedSkillRoot(root: string): Promise<string> {
  const home = os.homedir()
  await assertLocalPath(home, ...path.relative(home, root).split(path.sep))
  const resolved = await realpath(root)
  if (!isStrictChild(await realpath(home), resolved)) throw new Error('技能根目录越界')
  return resolved
}

async function validateSkillDir(root: string, realRoot: string, dir: string): Promise<string | null> {
  if (!isStrictChild(root, dir)) return null
  await assertLocalPath(root, ...path.relative(root, dir).split(path.sep))
  const realDir = await realpath(dir)
  if (!isStrictChild(realRoot, realDir)) return null
  const marker = path.join(realDir, 'SKILL.md')
  const info = await lstat(marker)
  if (!info.isFile() || info.nlink > 1 || !isStrictChild(realDir, await realpath(marker))) return null
  return realDir
}

async function resolveHostSkill(source: string): Promise<string | null> {
  if (!path.isAbsolute(source) || source.split(/[\\/]/).includes('..')) return null
  const dir = path.resolve(source)
  const root = hostSkillRoots().find((candidate) => isStrictChild(candidate, dir))
  return root ? validateSkillDir(root, await trustedSkillRoot(root), dir) : null
}

// Inspect the entire source before replacing an installed skill. A copied link could
// otherwise expose a file outside the skill when an agent opens it later.
async function checkSkillContents(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name)
    const info = await lstat(file)
    if (info.isDirectory()) await checkSkillContents(file)
    else if (!info.isFile() || info.nlink > 1) throw new Error('技能目录中存在链接或非常规文件')
  }
}

async function discoverHostLocalSkills(): Promise<SkillCatalogEntry[]> {
  const found: SkillCatalogEntry[] = []
  const seen = new Set<string>()

  for (const root of hostSkillRoots()) {
    let realRoot: string
    let entries: string[]
    try {
      realRoot = await trustedSkillRoot(root)
      entries = await readdir(realRoot)
    } catch {
      continue
    }
    for (const entryName of entries) {
      const skillDir = path.join(root, entryName)
      const resolved = await validateSkillDir(root, realRoot, skillDir).catch(() => null)
      if (!resolved) continue
      const slug = sanitizeSlug(entryName)
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const meta = await readSkillFrontmatter(path.join(resolved, 'SKILL.md'))
      found.push({
        slug,
        name: meta.name || entryName,
        description: meta.description || `本机技能：${skillDir}`,
        source: 'host-local',
        roleTags: ['local'],
        sourceDir: skillDir
      })
    }
  }
  return found
}

export async function searchCompanySkills(query?: string): Promise<SkillCatalogEntry[]> {
  const hostLocal = await discoverHostLocalSkills()
  const q = query?.trim().toLowerCase()
  if (!q) return hostLocal
  return hostLocal.filter(
    (item) =>
      item.slug.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q)
  )
}

function buildGithubSearchTerms(rawQuery: string): string {
  const trimmed = rawQuery.trim()
  const englishTokens = trimmed.match(/[a-zA-Z0-9_-]{2,}/g) ?? []
  const mapped: string[] = [...englishTokens]
  for (const [re, en] of ZH_TO_EN_SKILL_HINTS) {
    if (re.test(trimmed)) mapped.push(en)
  }
  const unique = [...new Set(mapped.join(' ').split(/\s+/).filter(Boolean))]
  return unique.slice(0, 4).join(' ')
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { headers: GH_HEADERS, signal: ctrl.signal })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchGithubSkill(rawUrl: string): Promise<string | null> {
  const url = new URL(rawUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'raw.githubusercontent.com') return null
  if (url.username || url.password || url.port) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch(url.href, {
      headers: { 'User-Agent': GH_HEADERS['User-Agent'] },
      signal: ctrl.signal,
      redirect: 'error'
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Parse a direct GitHub URL (repo or blob/raw SKILL.md) into installable entries */
async function inspectDirectGithubUrl(rawUrl: string): Promise<SkillCatalogEntry[]> {
  const blobMatch = rawUrl.match(
    /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/blob\/([^/\s]+)\/(.+\.md)/i
  )
  if (blobMatch) {
    const [, owner, repo, branch, filePath] = blobMatch
    const dirSlug = sanitizeSlug(path.posix.basename(path.posix.dirname(filePath))) || sanitizeSlug(repo)
    return [
      {
        slug: dirSlug,
        name: dirSlug,
        description: `GitHub 直链：${owner}/${repo}/${filePath}`,
        source: 'github',
        roleTags: ['github'],
        repo: `${owner}/${repo}`,
        rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
        repoUrl: rawUrl
      }
    ]
  }
  const repoMatch = rawUrl.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)/i)
  if (repoMatch) {
    const [, owner, rawRepo] = repoMatch
    const repo = rawRepo.replace(/\.git$/i, '')
    const repoMeta = await fetchJsonWithTimeout<{
      default_branch?: string
      stargazers_count?: number
      description?: string
    }>(`https://api.github.com/repos/${owner}/${repo}`)
    const branch = repoMeta?.default_branch || 'main'
    const tree = await fetchJsonWithTimeout<{ tree?: { path: string; type: string }[] }>(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
    )
    const skillFiles = (tree?.tree ?? [])
      .filter((t) => t.type === 'blob' && /(^|\/)SKILL\.md$/i.test(t.path))
      .slice(0, 12)
    return skillFiles.map((f) => {
      const parent = path.posix.dirname(f.path)
      const slug = sanitizeSlug(parent === '.' ? repo : path.posix.basename(parent)) || sanitizeSlug(repo)
      return {
        slug,
        name: slug,
        description: repoMeta?.description || `来自 GitHub ${owner}/${repo}`,
        source: 'github' as const,
        roleTags: ['github'],
        repo: `${owner}/${repo}`,
        stars: repoMeta?.stargazers_count ?? 0,
        rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${f.path}`,
        repoUrl: `https://github.com/${owner}/${repo}/blob/${branch}/${f.path}`
      }
    })
  }
  return []
}

/** Live GitHub skill hunter: searches high-star GitHub repositories containing real SKILL.md files */
export async function searchOnlineGitHubSkills(
  rawQuery: string
): Promise<{ skills: SkillCatalogEntry[]; warning: string | null }> {
  const q = rawQuery.trim()
  if (!q) return { skills: [], warning: null }
  if (process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI === '1') {
    return { skills: [], warning: '离线测试模式已跳过联网搜索' }
  }

  // Direct GitHub URL pasted by user
  if (/^https?:\/\/github\.com\//i.test(q)) {
    const direct = await inspectDirectGithubUrl(q)
    return {
      skills: direct,
      warning: direct.length === 0 ? '该 GitHub 仓库中未找到 SKILL.md 文件' : null
    }
  }

  const terms = buildGithubSearchTerms(q)
  const searchQuery = terms ? `${terms} SKILL.md` : `agent skills SKILL.md`
  const searchUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(searchQuery)}&sort=stars&order=desc&per_page=5`

  const data = await fetchJsonWithTimeout<{
    items?: {
      full_name: string
      default_branch?: string
      stargazers_count?: number
      description?: string | null
    }[]
  }>(searchUrl, 9000)

  if (!data || !Array.isArray(data.items)) {
    return { skills: [], warning: '连接 GitHub 超时或触发限流，请稍后重试或直接粘贴 GitHub 链接' }
  }

  const results: SkillCatalogEntry[] = []
  const seen = new Set<string>()
  const termWords = terms.toLowerCase().split(/\s+/).filter(Boolean)

  await Promise.all(
    data.items.slice(0, 4).map(async (repo) => {
      const branch = repo.default_branch || 'main'
      const tree = await fetchJsonWithTimeout<{ tree?: { path: string; type: string }[] }>(
        `https://api.github.com/repos/${repo.full_name}/git/trees/${branch}?recursive=1`,
        7000
      )
      const skillFiles = (tree?.tree ?? []).filter(
        (t) => t.type === 'blob' && /(^|\/)SKILL\.md$/i.test(t.path)
      )
      // Prioritize skill paths matching search terms
      skillFiles.sort((a, b) => {
        const score = (p: string) =>
          termWords.reduce((sum, w) => sum + (p.toLowerCase().includes(w) ? 1 : 0), 0)
        return score(b.path) - score(a.path)
      })
      for (const f of skillFiles.slice(0, 4)) {
        const parent = path.posix.dirname(f.path)
        const slug =
          sanitizeSlug(parent === '.' ? repo.full_name.split('/')[1] : path.posix.basename(parent)) ||
          sanitizeSlug(repo.full_name)
        const key = `${repo.full_name}:${slug}`
        if (!slug || seen.has(key)) continue
        seen.add(key)
        results.push({
          slug,
          name: slug,
          description: repo.description || `GitHub 专业技能 (${repo.full_name})`,
          source: 'github',
          roleTags: ['github'],
          repo: repo.full_name,
          stars: repo.stargazers_count ?? 0,
          rawUrl: `https://raw.githubusercontent.com/${repo.full_name}/${branch}/${f.path}`,
          repoUrl: `https://github.com/${repo.full_name}/blob/${branch}/${f.path}`
        })
      }
    })
  )

  results.sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0))
  return {
    skills: results.slice(0, 14),
    warning: results.length === 0 ? 'GitHub 暂未检索到包含 SKILL.md 的仓库，可尝试英文关键词或直接委派安人事上网深搜' : null
  }
}

export async function listInstalledSkillsForHome(homeDir: string): Promise<string[]> {
  const skillsDir = path.join(homeDir, 'skills')
  try {
    const entries = await readdir(skillsDir, { withFileTypes: true })
    const result: string[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      try {
        const s = await stat(path.join(skillsDir, ent.name, 'SKILL.md'))
        if (s.isFile()) result.push(ent.name)
      } catch {
        // ignore folders without SKILL.md
      }
    }
    return result.sort()
  } catch {
    return []
  }
}

async function listSkillCompanions(skillDir: string) {
  const files: string[] = []
  async function scan(dir: string, prefix = '') {
    const entries = await opendir(dir).catch(() => null)
    if (!entries) return
    for await (const entry of entries) {
      const name = entry.name
      if (entry.isSymbolicLink() || name.startsWith('.') || /^(skill\.md|node_modules)$/i.test(name)) continue
      if (entry.isFile()) files.push(prefix + name)
      else if (entry.isDirectory() && !prefix) {
        const child = await assertLocalPath(skillDir, name)
        await scan(child, name + '/')
      }
      if (files.length >= 30) break
    }
  }
  await scan(skillDir)
  return files.sort()
}

export async function readInstalledSkillForHome(homeDir: string, slug: string) {
  const fail = (error: string) => ({ ok: false as const, error })
  const safe = typeof slug === 'string' ? sanitizeSlug(slug) : ''
  if (!safe || safe !== slug || /[\\/]|\.\./.test(slug)) return fail('无效的技能标识')
  try {
    const skillDir = await assertLocalPath(homeDir, 'skills', safe)
    if (!(await lstat(path.join(homeDir, 'skills'))).isDirectory() || !(await lstat(skillDir)).isDirectory()) {
      return fail('技能目录无效')
    }
    const skillMdPath = await assertLocalPath(skillDir, 'SKILL.md')
    const st = await lstat(skillMdPath)
    if (!st.isFile() || st.nlink !== 1) return fail('SKILL.md 必须是普通文件')
    if (st.size > 256 * 1024) return fail('SKILL.md 超过 256 KB，无法预览')

    // Recheck the opened file and bound the read even if it grows after lstat.
    const file = await open(skillMdPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    let text: string
    try {
      const opened = await file.stat()
      if (opened.dev !== st.dev || opened.ino !== st.ino || opened.size !== st.size || opened.nlink !== 1) {
        return fail('技能文件已变更，请重新打开')
      }
      const bytes = Buffer.alloc(st.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
        if (!bytesRead) return fail('技能文件已变更，请重新打开')
        offset += bytesRead
      }
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } finally {
      await file.close()
    }
    const { name, description, markdown } = parseSkillDocument(text)
    return {
      ok: true as const, slug: safe, name: name || safe, description, skillDir, skillMdPath,
      markdown, extraFiles: await listSkillCompanions(skillDir), updatedAt: Math.floor(st.mtimeMs)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fail('未找到已安装的技能或 SKILL.md')
    return fail('无法安全读取技能，请检查文件路径、权限和 UTF-8 编码')
  }
}

async function mirrorSkillToAgentDirs(homeDir: string, slug: string): Promise<void> {
  const skillsRoot = path.join(homeDir, 'skills')
  const srcDir = path.join(skillsRoot, slug)
  let realSkillsRoot: string
  try {
    realSkillsRoot = (await realpath(skillsRoot)).toLowerCase()
  } catch {
    realSkillsRoot = path.resolve(skillsRoot).toLowerCase()
  }
  for (const agent of ['.agents', '.claude', '.codex']) {
    try {
      const dest = await assertLocalPath(homeDir, agent, 'skills', slug)
      const destParent = path.dirname(dest)
      await mkdir(destParent, { recursive: true })
      const realDestParent = (await realpath(destParent)).toLowerCase()
      // Official Orca Bots symlink .claude/skills -> ../skills; never rm/cp when parent resolves to skills/ itself!
      if (realDestParent === realSkillsRoot) {
        continue
      }
      await rm(dest, { recursive: true, force: true })
      await cp(srcDir, dest, { recursive: true })
    } catch {
      // best effort mirror
    }
  }
}

export async function installSkillsToHome(
  homeDir: string,
  specs: readonly SkillInstallSpec[]
): Promise<{ installed: string[]; skipped: string[] }> {
  const installed: string[] = []
  const skipped: string[] = []
  for (const spec of specs) {
    const slug = sanitizeSlug(spec.slug)
    if (!slug) {
      skipped.push(spec.slug)
      continue
    }
    try {
      const targetDir = await assertLocalPath(homeDir, 'skills', slug)
      await assertLocalPath(targetDir, 'SKILL.md')
      if (spec.source === 'company-library') {
        const bundled = findBundledSkill(spec.slug) ?? findBundledSkill(slug)
        if (!bundled) {
          skipped.push(spec.slug)
          continue
        }
        await mkdir(targetDir, { recursive: true })
        await writeFile(path.join(targetDir, 'SKILL.md'), bundled.markdown, 'utf8')
      } else if (spec.source === 'host-local' && spec.sourceDir) {
        const sourceDir = await resolveHostSkill(spec.sourceDir)
        if (
          !sourceDir ||
          !path.relative(sourceDir, targetDir) ||
          isStrictChild(sourceDir, targetDir) ||
          isStrictChild(targetDir, sourceDir)
        ) {
          skipped.push(spec.slug)
          continue
        }
        await checkSkillContents(sourceDir)
        await rm(targetDir, { recursive: true, force: true })
        await cp(sourceDir, targetDir, { recursive: true })
      } else if (spec.source === 'github' && spec.rawUrl) {
        const md = await fetchGithubSkill(spec.rawUrl)
        if (!md || !md.trim()) {
          skipped.push(spec.slug)
          continue
        }
        const normalized = /^---\r?\n/.test(md)
          ? md
          : `---\nname: ${slug}\ndescription: Installed from GitHub ${spec.repo || spec.repoUrl || ''}\n---\n\n${md}`
        await mkdir(targetDir, { recursive: true })
        await writeFile(path.join(targetDir, 'SKILL.md'), normalized, 'utf8')
      } else if (spec.source === 'custom' && spec.markdown) {
        await mkdir(targetDir, { recursive: true })
        await writeFile(path.join(targetDir, 'SKILL.md'), spec.markdown, 'utf8')
      } else {
        skipped.push(spec.slug)
        continue
      }
      await mirrorSkillToAgentDirs(homeDir, slug)
      installed.push(slug)
    } catch {
      skipped.push(spec.slug)
    }
  }
  return { installed, skipped }
}

export async function removeSkillFromHome(homeDir: string, slug: string): Promise<boolean> {
  if (typeof slug !== 'string' || !slug || sanitizeSlug(slug) !== slug) return false
  try {
    const dir = await assertLocalPath(homeDir, 'skills', slug)
    if (!(await lstat(dir)).isDirectory()) return false
    await rm(dir, { recursive: true })
  } catch {
    return false
  }
  // Mirrors are optional. Never follow a redirected agent or skills directory.
  for (const agent of ['.agents', '.claude', '.codex']) {
    try {
      const dir = await assertLocalPath(homeDir, agent, 'skills', slug)
      await rm(dir, { recursive: true, force: true })
    } catch {
      // Best effort, as when installing.
    }
  }
  return true
}
