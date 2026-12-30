import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const agents = ['.agents', '.claude', '.codex']
const deviceName = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i

export class UnsafeSkillPath extends Error {
  constructor() {
    super('技能路径不安全，已拒绝操作')
  }
}

export function validSkillSlug(slug: string): boolean {
  return typeof slug === 'string' && /^[a-z0-9_\u4e00-\u9fa5][a-z0-9_\u4e00-\u9fa5-]{0,63}$/.test(slug) && !slug.endsWith('-') && !deviceName.test(slug)
}

export async function inspectEntry(file: string) {
  try {
    return await lstat(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// The supplied employee home is the trust boundary. Never derive it by following a redirected ancestor.
export async function checkedHome(homeDir: string): Promise<string> {
  if (!path.isAbsolute(homeDir) || /(^|[\\/])\.{1,2}([\\/]|$)/.test(homeDir) || homeDir.includes('\0')) throw new UnsafeSkillPath()
  const home = path.resolve(homeDir)
  const root = path.parse(home).root
  if (root === home || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(homeDir))) throw new UnsafeSkillPath()
  let dir = root
  for (const name of home.slice(root.length).split(path.sep)) {
    if (process.platform === 'win32' && (/[. ]$|:/.test(name) || deviceName.test(name))) throw new UnsafeSkillPath()
    dir = path.join(dir, name)
    const entry = await inspectEntry(dir)
    if (!entry) continue
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new UnsafeSkillPath()
    const actual = await realpath(dir)
    if (path.relative(dir, actual)) throw new UnsafeSkillPath()
    dir = actual
  }
  return dir
}

// A Bot may share one skills directory between several agents. Permit aliases only between
// equivalent slots, never an arbitrary directory inside the home or a different skill.
async function resolveSlot(dir: string, allowed: string[]): Promise<string> {
  const entry = await inspectEntry(dir)
  if (!entry) return dir
  if (entry.isSymbolicLink()) {
    const link = path.resolve(path.dirname(dir), await readlink(dir))
    if (!allowed.includes(link)) throw new UnsafeSkillPath()
  } else if (!entry.isDirectory()) {
    throw new UnsafeSkillPath()
  }
  try {
    const resolved = await realpath(dir)
    if (!allowed.includes(resolved) || !(await stat(resolved)).isDirectory()) throw new UnsafeSkillPath()
    return resolved
  } catch (error) {
    if (['ELOOP', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new UnsafeSkillPath()
    throw error
  }
}

export async function skillRoots(homeDir: string, includeMirrors = true): Promise<string[]> {
  const home = await checkedHome(homeDir)
  const owners = [home, ...agents.map(agent => path.join(home, agent))]
  const allowed = owners.map(owner => path.join(owner, 'skills'))
  const roots = new Set<string>()
  for (const owner of owners) {
    const parent = owner === home ? home : await resolveSlot(owner, owners)
    roots.add(await resolveSlot(path.join(parent, 'skills'), allowed))
    if (!includeMirrors) break
  }
  return [...roots]
}

export async function skillLocations(homeDir: string, slug: string) {
  if (!validSkillSlug(slug)) throw new UnsafeSkillPath()
  const slots = (await skillRoots(homeDir)).map(root => path.join(root, slug))
  const allowed = [path.join(homeDir, 'skills', slug), ...agents.map(agent => path.join(homeDir, agent, 'skills', slug)), ...slots]
  const folders = new Set<string>()
  const aliases: string[] = []
  for (const slot of slots) {
    const resolved = await resolveSlot(slot, allowed)
    if (resolved !== slot) aliases.push(slot)
    folders.add(resolved)
  }
  return { folders: [...folders], aliases }
}

export async function writableSkillFolders(homeDir: string, slug: string) {
  const { folders } = await skillLocations(homeDir, slug)
  for (const folder of folders) await checkFile(path.join(folder, 'SKILL.md'))
  return folders
}

export async function deleteSkill(homeDir: string, slug: string): Promise<boolean> {
  const { folders, aliases } = await skillLocations(homeDir, slug)
  let removed = false
  for (const link of aliases) {
    if (await realpath(path.dirname(link)) !== path.dirname(link)) throw new UnsafeSkillPath()
    await unlink(link)
    removed = true
  }
  for (const folder of folders) {
    const entry = await inspectEntry(folder)
    if (!entry) continue
    if (!entry.isDirectory() || entry.isSymbolicLink() || await realpath(folder) !== folder) throw new UnsafeSkillPath()
    await rm(folder, { recursive: true })
    removed = true
  }
  return removed
}

export async function checkFile(file: string) {
  const entry = await inspectEntry(file)
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new UnsafeSkillPath()
  return entry
}

export async function writeIfChanged(file: string, text: string): Promise<boolean> {
  const entry = await checkFile(file)
  if (entry && await readFile(file, 'utf8') === text) return false
  await writeFile(file, text, { encoding: 'utf8', flag: entry ? 'w' : 'wx' })
  return true
}

function contains(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

// Merge only plain files. Never recursively erase a destination to refresh a mirror.
export async function copySkill(source: string, destination: string, overwrite = true): Promise<boolean> {
  const src = await realpath(source)
  if (!path.relative(src, destination)) return false
  if (contains(src, destination) || contains(destination, src)) throw new UnsafeSkillPath()
  const existing = await inspectEntry(destination)
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new UnsafeSkillPath()
  if (!existing) await mkdir(destination, { recursive: true })
  let changed = !existing
  for (const item of await readdir(src, { withFileTypes: true })) {
    const from = path.join(src, item.name)
    const to = path.join(destination, item.name)
    if (item.isDirectory()) {
      if (await copySkill(from, to, overwrite)) changed = true
    } else if (item.isFile()) {
      const current = await checkFile(to)
      if (current && (!overwrite || (await readFile(from)).equals(await readFile(to)))) continue
      await copyFile(from, to)
      changed = true
    } else {
      throw new UnsafeSkillPath()
    }
  }
  return changed
}
