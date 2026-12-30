import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { EmployeeRule, EmployeeSeat, SkillCatalogEntry, SkillInstallSpec } from './protocol'
import { checkedHome, checkFile, copySkill, deleteSkill, inspectEntry, skillLocations, skillRoots, UnsafeSkillPath, validSkillSlug, writableSkillFolders, writeIfChanged } from './skill-paths'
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
  const slug = sanitizeSlug(raw)
  return validSkillSlug(slug) ? slug : ''
}

// One slug maps to one rule file. Keep its identity when the same rule is installed again.
export function upsertEmployeeRule(current: readonly EmployeeRule[] = [], rule: EmployeeRule) {
  const previous = current.find(item => item.slug === rule.slug)
  const next = previous ? { ...rule, id: previous.id, createdAt: previous.createdAt } : rule
  const bySlug = new Map(current.map(item => [item.slug, item]))
  bySlug.set(rule.slug, next)
  return { rules: [...bySlug.values()], rule: next }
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
    if (!(await checkFile(file))) continue
    const original = await readFile(file, 'utf8')
    // An explicit end marker lets a rule itself contain Markdown headings. Also clean up legacy blocks.
    const text = original
      .replace(/^<!-- company-studio:rules -->\r?\n[\s\S]*?^<!-- \/company-studio:rules -->\r?\n?/gm, '')
      .replace(/^## 岗位专属规则（由安人事配置）\r?\n[\s\S]*?(?=^## |(?![\s\S]))/gm, '')
    if (!section && text === original) continue
    const block = section ? `\n\n<!-- company-studio:rules -->\n${section}\n<!-- /company-studio:rules -->` : ''
    await writeIfChanged(file, `${text.trimEnd()}${block}\n`)
  }
}

async function checkedRulesDir(homeDir: string): Promise<string> {
  const dir = path.join(await checkedHome(homeDir), 'rules')
  const entry = await inspectEntry(dir)
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new UnsafeSkillPath()
  return dir
}

export async function writeEmployeeRuleFile(homeDir: string, rule: EmployeeRule): Promise<void> {
  const slug = rule.slug || employeeRuleSlug(rule.title || rule.id)
  if (!validSkillSlug(slug)) throw new UnsafeSkillPath()
  const dir = await checkedRulesDir(homeDir)
  await mkdir(dir, { recursive: true })
  await writeIfChanged(path.join(dir, `${slug}.md`), `---\ntitle: ${rule.title.replace(/\r?\n/g, ' ')}\ninstalledBy: ${rule.installedBy}\nenabled: ${rule.enabled}\n---\n\n${rule.content.trim()}\n`)
}

export async function removeEmployeeRuleFile(homeDir: string, slug: string): Promise<void> {
  if (!validSkillSlug(slug)) throw new UnsafeSkillPath()
  const file = path.join(await checkedRulesDir(homeDir), `${slug}.md`)
  if (await checkFile(file)) await rm(file)
}

/** Read rules written to disk (e.g. by the Steward Agent directly) and merge with stored rules */
export async function readDiskRulesForHome(homeDir: string): Promise<EmployeeRule[]> {
  let rulesDir: string
  let entries: string[]
  try {
    rulesDir = await checkedRulesDir(homeDir)
    entries = await readdir(rulesDir)
  } catch {
    return []
  }
  const found: EmployeeRule[] = []
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.md')) continue
    const filePath = path.join(rulesDir, name)
    try {
      const slug = name.slice(0, -3)
      if (!validSkillSlug(slug) || !(await checkFile(filePath))) continue
      const raw = await readFile(filePath, 'utf8')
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
  const safeName = sanitizeSlug(seat.name || seat.id) || sanitizeSlug(seat.id)
  if (!safeName) throw new UnsafeSkillPath()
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
  if (seat.workspacePath) {
    return seat.workspacePath
  }
  if (seat.bindingKind === 'orca-bot' && seat.botName) {
    if (/[/\\:]/.test(seat.botName) || /^\.{1,2}$/.test(seat.botName)) throw new UnsafeSkillPath()
    return path.join(os.homedir(), '.orca', 'bots', seat.botName)
  }
  return resolveLegacyStudioHomeDir(seat, customEmployeesRoot)
}

export async function ensureEmployeeHomeFiles(
  homeDir: string,
  seat: Pick<EmployeeSeat, 'name' | 'title' | 'soulPurpose' | 'rules' | 'bindingKind'>,
  opts?: { preserveExistingSoul?: boolean; preserveExistingRules?: boolean }
): Promise<void> {
  const [skillsDir] = await skillRoots(homeDir)
  const rulesDir = await checkedRulesDir(homeDir)
  await mkdir(skillsDir, { recursive: true })
  await mkdir(rulesDir, { recursive: true })
  await mkdir(path.join(homeDir, 'memory'), { recursive: true })
  const soulPath = path.join(homeDir, 'SOUL.md')
  const agentsPath = path.join(homeDir, 'AGENTS.md')
  const memoryPath = path.join(homeDir, 'MEMORY.md')
  const preserveSoul = opts?.preserveExistingSoul ?? seat.bindingKind === 'orca-bot'

  const hasExistingSoul = (await checkFile(soulPath))?.size
  if (!preserveSoul || !hasExistingSoul) {
    const soulContent = `# ${seat.name} · ${seat.title}\n\n${seat.soulPurpose}\n\n## 工作协作原则\n- 严格读取本目录 \`skills/\` 下为你装配的岗位技能指南，以及 \`rules/\` 下安人事为你安装的岗位规则。\n- 交付物必须结构清晰，便于老板审批或无缝交给下一棒同事。\n`
    await writeIfChanged(soulPath, soulContent)
  }

  if (!(await checkFile(agentsPath))) {
    await writeIfChanged(agentsPath, `# ${seat.name} 工作指南\n\n请先阅读 \`SOUL.md\` 确认你的岗位职责，并遵守 \`skills/\` 与 \`rules/\` 目录中的技能与规则。\n`)
  }

  if (!(await checkFile(memoryPath))) await writeIfChanged(memoryPath, `# ${seat.name} 长期记忆\n\n`)
  for (const rule of seat.rules ?? []) {
    if (opts?.preserveExistingRules && validSkillSlug(rule.slug) && await checkFile(path.join(rulesDir, `${rule.slug}.md`))) continue
    await writeEmployeeRuleFile(homeDir, rule)
  }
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

  const source = await checkedHome(fromHomeDir)
  const destination = await checkedHome(botHomeDir)
  const sameHome = !path.relative(source, destination)
  const existing = await readDiskRulesForHome(destination)
  const rules = new Map(existing.map(rule => [rule.slug, rule]))
  for (const rule of seat.rules ?? []) {
    if (!rules.has(rule.slug)) rules.set(rule.slug, rule)
  }
  if (!sameHome) {
    for (const rule of await readDiskRulesForHome(source)) {
      if (!rules.has(rule.slug)) rules.set(rule.slug, rule)
      if (!existing.some(current => current.slug === rule.slug)) migratedRules++
    }
  }
  await ensureEmployeeHomeFiles(destination, { ...seat, rules: [...rules.values()], bindingKind: 'orca-bot' }, {
    preserveExistingSoul: true, preserveExistingRules: true
  })
  if (sameHome || !(await inspectEntry(source))) return { migratedSkills, migratedRules }

  for (const slug of await listInstalledSkillsForHome(source, true)) {
    const { folders: [src] } = await skillLocations(source, slug)
    const [target, ...mirrors] = await writableSkillFolders(destination, slug)
    const copied = await copySkill(src, target, false)
    const mirrored = await mirrorSkillToAgentDirs(target, mirrors, false)
    if (copied || mirrored) migratedSkills.push(slug)
  }

  const sourceMemory = path.join(source, 'MEMORY.md')
  const targetMemory = path.join(destination, 'MEMORY.md')
  if (await checkFile(sourceMemory)) {
    const srcMem = (await readFile(sourceMemory, 'utf8')).trim()
    const dstMem = (await readFile(targetMemory, 'utf8')).trim()
    const stripHeadings = (s: string) => s.replace(/^#[^\n]*$/gm, '').trim()
    if (stripHeadings(srcMem) && !stripHeadings(dstMem)) await writeIfChanged(targetMemory, srcMem + '\n')
  }
  return { migratedSkills, migratedRules }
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

async function readSkillFrontmatter(skillMdPath: string): Promise<{ name?: string; description?: string }> {
  try {
    const text = await readFile(skillMdPath, 'utf8')
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!match) return {}
    const fm = match[1]
    const nameMatch = fm.match(/^name:\s*(.+)$/m)
    const descMatch = fm.match(/^description:\s*(.+)$/m)
    return {
      name: nameMatch?.[1]?.trim().replace(/^["']|["']$/g, ''),
      description: descMatch?.[1]?.trim().replace(/^["']|["']$/g, '')
    }
  } catch {
    return {}
  }
}

async function discoverHostLocalSkills(): Promise<SkillCatalogEntry[]> {
  const home = os.homedir()
  const roots = [
    path.join(home, '.agents', 'skills'),
    path.join(home, '.claude', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    path.join(home, '.orca', 'skills')
  ]
  const found: SkillCatalogEntry[] = []
  const seen = new Set<string>()

  for (const root of roots) {
    let entries: string[]
    try {
      entries = await readdir(root)
    } catch {
      continue
    }
    for (const entryName of entries) {
      const skillDir = path.join(root, entryName)
      const skillMd = path.join(skillDir, 'SKILL.md')
      try {
        const s = await stat(skillMd)
        if (!s.isFile()) continue
      } catch {
        continue
      }
      const slug = sanitizeSlug(entryName)
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const meta = await readSkillFrontmatter(skillMd)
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

async function fetchTextWithTimeout(url: string, timeoutMs = 10000): Promise<string | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { headers: { 'User-Agent': GH_HEADERS['User-Agent'] }, signal: ctrl.signal })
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

export async function listInstalledSkillsForHome(homeDir: string, strict = false): Promise<string[]> {
  try {
    const [root] = await skillRoots(homeDir, strict)
    if (!(await inspectEntry(root))) return []
    const result: string[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!validSkillSlug(entry.name) || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
      try {
        const folder = entry.isSymbolicLink() ? (await skillLocations(homeDir, entry.name)).folders[0] : path.join(root, entry.name)
        if (await checkFile(path.join(folder, 'SKILL.md'))) result.push(entry.name)
      } catch (error) {
        if (strict || !(error instanceof UnsafeSkillPath)) throw error
      }
    }
    return result.sort()
  } catch (error) {
    if (!strict && error instanceof UnsafeSkillPath) return []
    throw error
  }
}

async function mirrorSkillToAgentDirs(source: string, mirrors: string[], overwrite = true): Promise<boolean> {
  let changed = false
  for (const mirror of mirrors) {
    if (await copySkill(source, mirror, overwrite)) changed = true
  }
  return changed
}

async function skillMarkdown(spec: SkillInstallSpec): Promise<string | undefined> {
  if (spec.source === 'company-library') return findBundledSkill(spec.slug)?.markdown
  if (spec.source === 'custom') return spec.markdown
  if (spec.source !== 'github' || !spec.rawUrl) return
  const md = await fetchTextWithTimeout(spec.rawUrl, 12000)
  if (!md?.trim()) return
  return /^---\r?\n/.test(md) ? md : `---\nname: ${spec.slug}\ndescription: Installed from GitHub ${spec.repo || spec.repoUrl || ''}\n---\n\n${md}`
}

export async function installSkillsToHome(
  homeDir: string,
  specs: readonly SkillInstallSpec[]
): Promise<{ installed: string[]; skipped: string[] }> {
  const installed: string[] = []
  const skipped: string[] = []
  for (const spec of specs) {
    const { slug } = spec
    try {
      const [target, ...mirrors] = await writableSkillFolders(homeDir, slug)
      let changed: boolean
      if (spec.source === 'host-local' && spec.sourceDir) {
        const source = await realpath(spec.sourceDir)
        if (!(await checkFile(path.join(source, 'SKILL.md')))) {
          skipped.push(slug)
          continue
        }
        changed = await copySkill(source, target)
      } else {
        const md = await skillMarkdown(spec)
        if (!md) {
          skipped.push(slug)
          continue
        }
        await mkdir(target, { recursive: true })
        changed = await writeIfChanged(path.join(target, 'SKILL.md'), md)
      }
      const mirrored = await mirrorSkillToAgentDirs(target, mirrors)
      if (changed || mirrored) installed.push(slug)
      else skipped.push(slug)
    } catch (error) {
      if (!(error instanceof UnsafeSkillPath)) throw error
      skipped.push(slug)
    }
  }
  return { installed, skipped }
}

export async function removeSkillFromHome(homeDir: string, slug: string): Promise<boolean> {
  try {
    return await deleteSkill(homeDir, slug)
  } catch (error) {
    if (error instanceof UnsafeSkillPath) return false
    throw error
  }
}
