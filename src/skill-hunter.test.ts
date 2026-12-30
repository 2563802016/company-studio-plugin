import { link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { processHrActionInbox } from './hr-actions'
import { ensureEmployeeHomeFiles, installSkillsToHome, listInstalledSkillsForHome, migrateEmployeeHomeToOfficialBot, removeSkillFromHome } from './skill-hunter'
import * as workerMod from './worker'

process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI = '1'

const spec = { slug: 'review', source: 'custom' as const, markdown: '# Review\n' }
const seat = { name: '小林', title: '测试', soulPurpose: '检查交付物', bindingKind: 'studio-agent' as const }
const rule = { id: 'check', slug: 'check', title: '检查', content: '核对清单\n## 补充\n记录依据', enabled: true, installedBy: '安人事', createdAt: 1 }
const roots = ['skills', '.agents/skills', '.claude/skills', '.codex/skills']
const linkType = process.platform === 'win32' ? 'junction' : 'dir'

async function isolated(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'studio-skills-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function put(file: string, text = 'sentinel') {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
}

async function junction(target: string, slot: string) {
  await mkdir(path.dirname(slot), { recursive: true })
  await symlink(target, slot, linkType)
}

describe('Skill filesystem boundaries', () => {
  test('reports only actual removals, including an orphaned mirror', () => isolated(async root => {
    const home = path.join(root, 'worker')
    assert.equal(await removeSkillFromHome(home, 'review'), false)
    await installSkillsToHome(home, [spec])
    for (const dir of roots) assert.equal(await readFile(path.join(home, dir, 'review/SKILL.md'), 'utf8'), spec.markdown)
    assert.equal(await removeSkillFromHome(home, 'review'), true)
    for (const dir of roots) await assert.rejects(lstat(path.join(home, dir, 'review')), /ENOENT/)
    assert.equal(await removeSkillFromHome(home, 'review'), false)
    await put(path.join(home, '.codex/skills/review/SKILL.md'))
    assert.equal(await removeSkillFromHome(home, 'review'), true)
    assert.equal(await removeSkillFromHome(home, 'review'), false)
  }))

  test('rejects traversal, Windows devices and aliases without rewriting the requested slug', () => isolated(async home => {
    const long = 'a'.repeat(64)
    await installSkillsToHome(home, [spec, { ...spec, slug: long }])
    const invalid = ['', '.', '..', '../review', '..\\review', '/review', 'C:\\review', 'review.', 'review ', ' review',
      'REVIEW', 'review:stream', 'review\0', 're/view', 'REVIEW~1', 'nul', 'com1', 'LPT9', long + 'b']
    for (const slug of invalid) {
      assert.equal(await removeSkillFromHome(home, slug), false, slug)
      assert.deepEqual((await installSkillsToHome(home, [{ ...spec, slug }])).installed, [])
    }
    const alias = home + path.sep + '..' + path.sep + path.basename(home)
    assert.equal(await removeSkillFromHome(alias, 'review'), false)
    assert.deepEqual(await listInstalledSkillsForHome(home), [long, 'review'])
  }))

  test('checks the home, its parent, every agent ancestor, skills root and leaf before any deletion', () => isolated(async root => {
    const redirects = ['parent', 'home', '.agents', '.claude', '.codex', ...roots, ...roots.map(dir => dir + '/review')]
    for (const [i, redirect] of redirects.entries()) {
      const area = path.join(root, String(i))
      const home = path.join(area, 'group', 'worker')
      const outside = path.join(area, 'worker-backup')
      const entry = redirect === 'parent' ? path.dirname(home) : redirect === 'home' ? home : path.join(home, redirect)
      const location = redirect === 'parent' ? 'worker/skills/review' : redirect.endsWith('/review') ? ''
        : redirect.endsWith('skills') ? 'review' : 'skills/review'
      const sentinel = path.join(outside, location, 'SKILL.md')
      await put(sentinel)
      await junction(outside, entry)
      const primary = path.join(home, 'skills/review/SKILL.md')
      const hasLocal = redirect.startsWith('.')
      if (hasLocal) await put(primary, 'local')
      assert.equal(await removeSkillFromHome(home, 'review'), false, redirect)
      assert.deepEqual((await installSkillsToHome(home, [spec])).installed, [], redirect)
      assert.equal(await readFile(sentinel, 'utf8'), 'sentinel', redirect)
      if (hasLocal) assert.equal(await readFile(primary, 'utf8'), 'local', redirect)
      assert.ok((await lstat(entry)).isSymbolicLink(), redirect)
    }
  }))

  test('preserves shared internal agent roots and removes same-slug leaf links without traversing them', () => isolated(async home => {
    const primary = path.join(home, 'skills')
    await mkdir(primary)
    await junction(primary, path.join(home, '.claude/skills'))
    await junction(path.join(home, '.claude'), path.join(home, '.agents'))
    await put(path.join(primary, 'review/SKILL.md'), spec.markdown)
    await junction(path.join(home, '.claude/skills/review'), path.join(home, '.codex/skills/review'))
    assert.deepEqual((await installSkillsToHome(home, [spec])).installed, [])
    assert.equal(await removeSkillFromHome(home, 'review'), true)
    assert.equal(await removeSkillFromHome(home, 'review'), false)
    assert.equal(await realpath(path.join(home, '.agents/skills')), primary)
    assert.ok((await lstat(path.join(home, '.claude/skills'))).isSymbolicLink())
    await assert.rejects(lstat(path.join(home, '.codex/skills/review')), /ENOENT/)
  }))

  test('rejects foreign skill aliases, dangling links and file collisions without deleting valid peers', () => isolated(async root => {
    for (const kind of ['foreign', 'dangling', 'collision', 'loop', 'unrelated']) {
      const home = path.join(root, kind)
      const slot = path.join(home, '.codex/skills/review')
      const other = path.join(home, 'skills/other')
      await put(path.join(home, 'skills/review/SKILL.md'), 'local')
      await put(path.join(other, 'SKILL.md'))
      if (kind === 'collision') await put(slot)
      if (kind === 'foreign') await junction(other, slot)
      if (kind === 'dangling') await junction(path.join(home, '.agents/skills/review'), slot)
      if (kind === 'loop') await junction(slot, slot)
      if (kind === 'unrelated') await junction(other, path.dirname(slot))
      assert.equal(await removeSkillFromHome(home, 'review'), false, kind)
      assert.equal(await readFile(path.join(other, 'SKILL.md'), 'utf8'), 'sentinel')
      assert.equal(await readFile(path.join(home, 'skills/review/SKILL.md'), 'utf8'), 'local')
    }
  }))

  test('never follows nested junctions during removal or writes through hard-linked markdown', () => isolated(async root => {
    const home = path.join(root, 'worker')
    const foreign = path.join(root, 'outside')
    const sentinel = path.join(foreign, 'sentinel')
    await put(sentinel)
    const folder = path.join(home, 'skills/review')
    await junction(foreign, path.join(folder, 'assets'))
    await link(sentinel, path.join(folder, 'SKILL.md'))
    assert.deepEqual((await installSkillsToHome(home, [spec])).installed, [])
    assert.equal(await readFile(sentinel, 'utf8'), 'sentinel')
    assert.equal(await removeSkillFromHome(home, 'review'), true)
    assert.equal(await readFile(sentinel, 'utf8'), 'sentinel')
  }))

  test('checks linked mirror metadata before writing the primary skill', () => isolated(async root => {
    const home = path.join(root, 'employee')
    const sentinel = path.join(root, 'external', 'SKILL.md')
    const mirror = path.join(home, '.codex/skills/review')
    await put(sentinel)
    await mkdir(mirror, { recursive: true })
    await link(sentinel, path.join(mirror, 'SKILL.md'))
    assert.deepEqual(await installSkillsToHome(home, [spec]), { installed: [], skipped: ['review'] })
    await assert.rejects(lstat(path.join(home, 'skills/review/SKILL.md')), /ENOENT/)
    assert.equal(await readFile(sentinel, 'utf8'), 'sentinel')
  }))
})

describe('Skill and rule lifecycle', () => {
  test('identical installs do not rewrite files, and repair missing mirrors without removing unrelated data', () => isolated(async root => {
    const home = path.join(root, 'employee')
    const installed = await installSkillsToHome(home, [spec, spec])
    assert.deepEqual(installed, { installed: ['review'], skipped: ['review'] })
    const skill = path.join(home, 'skills/review')
    const mirror = path.join(home, '.codex/skills/review')
    const before = await stat(path.join(mirror, 'SKILL.md'))
    assert.deepEqual((await installSkillsToHome(home, [spec])).installed, [])
    assert.equal((await stat(path.join(mirror, 'SKILL.md'))).mtimeMs, before.mtimeMs)
    await put(path.join(mirror, 'extra.txt'))
    await rm(path.join(mirror, 'SKILL.md'))
    await installSkillsToHome(home, [{ ...spec, source: 'host-local', sourceDir: skill }])
    assert.equal(await readFile(path.join(mirror, 'SKILL.md'), 'utf8'), spec.markdown)
    assert.equal(await readFile(path.join(mirror, 'extra.txt'), 'utf8'), 'sentinel')
    assert.deepEqual((await installSkillsToHome(home, [{ ...spec, markdown: 'updated' }])).installed, ['review'])
    assert.equal(await readFile(path.join(mirror, 'SKILL.md'), 'utf8'), 'updated')
  }))

  test('repeat migration preserves native Bot edits, memory and sections, without duplicating enabled rules', () => isolated(async root => {
    const source = path.join(root, 'source')
    const bot = path.join(root, 'bot')
    await installSkillsToHome(source, [spec])
    await ensureEmployeeHomeFiles(source, { ...seat, rules: [rule] })
    await put(path.join(source, 'MEMORY.md'), '# Memory\nSource')
    await put(path.join(bot, 'MEMORY.md'), '# Memory\nNative')
    await put(path.join(bot, 'SOUL.md'), '# Bot\n\n## 岗位专属规则（由安人事配置）\n### 旧规则\n旧内容\n\n## Native\nKeep me\n')
    await mkdir(path.join(bot, 'skills'))
    await junction(path.join(bot, 'skills'), path.join(bot, '.claude/skills'))
    assert.deepEqual(await migrateEmployeeHomeToOfficialBot(source, bot, seat), { migratedSkills: ['review'], migratedRules: 1 })
    await put(path.join(bot, 'skills/review/SKILL.md'), '# Native')
    const soul = await readFile(path.join(bot, 'SOUL.md'), 'utf8')
    assert.ok(soul.includes('## Native\nKeep me') && !soul.includes('旧内容'))
    assert.deepEqual(await migrateEmployeeHomeToOfficialBot(source, bot, seat), { migratedSkills: [], migratedRules: 0 })
    assert.deepEqual(await migrateEmployeeHomeToOfficialBot(bot, bot, seat), { migratedSkills: [], migratedRules: 0 })
    assert.equal(await readFile(path.join(bot, 'SOUL.md'), 'utf8'), soul)
    assert.equal(await readFile(path.join(bot, 'MEMORY.md'), 'utf8'), '# Memory\nNative')
    assert.equal(await readFile(path.join(bot, 'skills/review/SKILL.md'), 'utf8'), '# Native')
    for (const file of ['SOUL.md', 'AGENTS.md']) {
      const text = await readFile(path.join(bot, file), 'utf8')
      assert.equal(text.split(rule.content).length, 2)
    }
  }))

  test('migration rejects an escaping destination before modifying its files', () => isolated(async root => {
    const bot = path.join(root, 'bot')
    const source = path.join(root, 'source')
    const outside = path.join(root, 'outside')
    await installSkillsToHome(source, [spec])
    await put(path.join(outside, 'review/SKILL.md'))
    await junction(outside, path.join(bot, '.agents/skills'))
    await assert.rejects(migrateEmployeeHomeToOfficialBot(source, bot, seat), /路径不安全/)
    assert.equal(await readFile(path.join(outside, 'review/SKILL.md'), 'utf8'), 'sentinel')
    await assert.rejects(lstat(path.join(bot, 'skills/review')), /ENOENT/)
  }))
})

async function withEmployee(employeesRoot: string, run: (worker: Awaited<ReturnType<typeof mountWorker>>, seatId: string) => Promise<void>) {
  const host = mockHost({
    settings: { employeesRoot },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'workspace.readContext': null,
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(workerMod, { host })
  try {
    const snap = await worker.request('studio.addDepartment', { name: '测试部', accent: '#5b8cc9', rugTint: '#ebf2fa' })
    const hired = await worker.request('studio.hireEmployee', {
      ...seat, roleId: 'custom', departmentId: snap.state.departments[1].id, agent: 'codex',
      handoffPolicy: 'report_to_boss', nextSeatId: null, look: snap.state.seats[0].look, skills: [spec]
    })
    await run(worker, hired.seatId)
    assert.equal(worker.refusals.length, 0)
  } finally {
    await worker.deactivate()
  }
}

test('worker rule switches update disk, SOUL, AGENTS, live state and dispatch prompts without stale bodies', () =>
  isolated(root => withEmployee(root, async (worker, seatId) => {
    const added = await worker.request('studio.delegateRuleToHr', { targetSeatId: seatId, title: rule.title, instruction: rule.content })
    const repeated = await worker.request('studio.delegateRuleToHr', { targetSeatId: seatId, title: rule.title, instruction: rule.content })
    assert.equal(repeated.rule.id, added.rule.id)
    assert.equal(repeated.snapshot.liveSeats.find(item => item.seat.id === seatId)?.seat.rules?.length, 1)
    const home = path.join(root, seat.name)
    for (const enabled of [false, true, true, false]) {
      await worker.request('studio.toggleRule', { seatId, ruleId: added.rule.id, enabled })
      const snap = await worker.request('studio.snapshot', { refreshCli: false })
      const live = snap.liveSeats.find(item => item.seat.id === seatId)!
      assert.equal(live.activeRuleCount, Number(enabled))
      assert.equal(live.seat.rules?.[0].enabled, enabled)
      const disk = await readFile(path.join(home, 'rules', added.rule.slug + '.md'), 'utf8')
      assert.ok(disk.includes(`enabled: ${enabled}`))
      const prompt = workerMod.buildDispatchPrompt({
        seat: live.seat, departmentName: '测试部', homeDir: home, nextSeat: null, taskTitle: '验证', prompt: '核对'
      })
      assert.equal(prompt.includes(rule.content), enabled)
      for (const file of ['SOUL.md', 'AGENTS.md']) {
        const text = await readFile(path.join(home, file), 'utf8')
        assert.equal(text.split(rule.content).length - 1, Number(enabled))
        assert.equal(text.includes('记录依据'), enabled)
      }
    }
    const after = await worker.request('studio.removeRule', { seatId, ruleId: added.rule.id })
    assert.deepEqual(after.liveSeats.find(item => item.seat.id === seatId)?.seat.rules, [])
    await assert.rejects(lstat(path.join(home, 'rules', added.rule.slug + '.md')), /ENOENT/)
  }))
)

test('worker refuses redirected seat paths and reports real removal outcomes through RPC and HR receipts', () =>
  isolated(root => withEmployee(root, async (worker, seatId) => {
    const patch = { title: '测试', workspacePath: path.join(root, 'outside') }
    await assert.rejects(worker.request('studio.updateSeat', { seatId, patch }), /目录/)
    const outside = path.join(patch.workspacePath, 'skills/review/SKILL.md')
    await put(outside)
    for (const expected of [true, false]) {
      const result = await worker.request('studio.removeSkill', { seatId, slug: 'review' })
      assert.equal(result.removed, expected)
      assert.deepEqual(result.snapshot.liveSeats.find(item => item.seat.id === seatId)?.installedSkills, [])
    }
    const res = await worker.request('studio.installSkills', { seatId, skills: [spec] })
    assert.deepEqual(res.installed, ['review'])
    const hrHomeDir = path.join(root, 'test-inbox')
    for (const [i, expected] of [true, false].entries()) {
      await put(path.join(hrHomeDir, 'hr-actions', i + '.json'), JSON.stringify({ type: 'remove_skill', seatId, slug: 'review' }))
      const receipt = await processHrActionInbox({ hrHomeDir, employeesRoot: root, state: res.snapshot.state, catalog: [] })
      assert.equal(receipt.changed, expected)
      assert.match(receipt.summaryLines[0], expected ? /^已为/ : /^未移除/)
      const processed = path.join(hrHomeDir, 'hr-actions/processed')
      const resultFile = (await readdir(processed)).find(name => name.endsWith('-' + i + '.json.result.json'))!
      assert.equal(JSON.parse(await readFile(path.join(processed, resultFile), 'utf8')).ok, expected)
    }
    const home = path.join(root, seat.name)
    await put(path.join(home, 'skills/review/SKILL.md'), 'local')
    await junction(path.dirname(outside), path.join(home, '.codex/skills/review'))
    const blocked = await worker.request('studio.removeSkill', { seatId, slug: 'review' })
    assert.equal(blocked.removed, false)
    assert.deepEqual(blocked.snapshot.liveSeats.find(item => item.seat.id === seatId)?.installedSkills, ['review'])
    assert.equal(await readFile(outside, 'utf8'), 'sentinel')
  }))
)
