/// <reference types="node" />
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { CompanyState } from './protocol'
import {
  type LiveAgentSessionRow, type BotWorkItemSummary, type OrchestrationWorkerRow,
  dispatchToOfficialBotScoped, normalizeSessionUuid, toOrcaSessionHandle, extractWorktreePath,
  parseEndpointSessionUuid, isOrchestrationWorkerActive, parseWorkerTranscript
} from './orca-cli-bridge'
import {
  buildProjectMemorySlug,
  installSkillsToHome,
  migrateEmployeeHomeToOfficialBot,
  readInstalledSkillForHome,
  removeSkillFromHome,
  resolveSeatHomeDir,
  searchCompanySkills
} from './skill-hunter'
import { saveComposerAttachment } from './composer-tools'
import * as workerMod from './worker'

process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI = '1'

describe('Skill installation boundaries', () => {
  async function withFixture(run: (home: string, target: string, requests: Request[]) => Promise<void>) {
    const root = await mkdtemp(fileURLToPath(new URL('../.skill-install-', import.meta.url)))
    const home = path.join(root, 'host')
    const target = path.join(root, 'employee')
    const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
    const previousHome = process.env[homeKey]
    const previousFetch = globalThis.fetch
    const requests: Request[] = []
    try {
      process.env[homeKey] = home
      assert.equal(os.homedir(), home)
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init)
        requests.push(request)
        if (request.url.endsWith('/redirect')) return Response.redirect('https://evil.example/SKILL.md')
        return new Response('# Fixture')
      }
      await mkdir(home)
      await mkdir(target)
      await run(home, target, requests)
    } finally {
      globalThis.fetch = previousFetch
      if (previousHome === undefined) delete process.env[homeKey]
      else process.env[homeKey] = previousHome
      await rm(root, { recursive: true, force: true })
    }
  }

  test('rejects invalid GitHub URLs without any request or write', () =>
    withFixture(async (_home, target, requests) => {
      const specs = [
        'http://127.0.0.1/',
        'https://evil.example/SKILL.md',
        'http://raw.githubusercontent.com/example/repo/main/SKILL.md',
        'https://raw.githubusercontent.com.evil.example/SKILL.md',
        'https://raw.githubusercontent.com@evil.example/SKILL.md',
        'not a URL'
      ].map((rawUrl, i) => ({ source: 'github' as const, slug: 'bad-' + i, rawUrl }))
      const result = await installSkillsToHome(target, specs)
      assert.deepEqual(result, { installed: [], skipped: specs.map((spec) => spec.slug) })
      assert.equal(requests.length, 0)
      assert.deepEqual(await readdir(target), [])
    }))

  test('requests only the allowed HTTPS origin and refuses redirects', () =>
    withFixture(async (_home, target, requests) => {
      const base = 'https://raw.githubusercontent.com/example/repo/main/'
      const result = await installSkillsToHome(target, [
        { source: 'github', slug: 'redirect', rawUrl: base + 'redirect' }
      ])
      assert.deepEqual(result, { installed: [], skipped: ['redirect'] })
      assert.deepEqual(await readdir(target), [])
      const valid = await installSkillsToHome(target, [
        { source: 'github', slug: 'valid', rawUrl: base + 'SKILL.md' }
      ])
      assert.deepEqual(valid, { installed: ['valid'], skipped: [] })
      assert.deepEqual(requests.map((req) => [req.url, req.redirect]), [
        [base + 'redirect', 'error'], [base + 'SKILL.md', 'error']
      ])
    }))

  test('rejects traversal, the home directory, links and non-file markers without writes', () =>
    withFixture(async (home, target, requests) => {
      const root = path.join(home, '.agents', 'skills')
      const outside = root + '-other'
      const nested = path.join(root, 'nested')
      const linked = path.join(root, 'linked')
      const marker = path.join(root, 'marker')
      const missing = path.join(root, 'missing')
      for (const dir of [home, root, outside, nested]) {
        await mkdir(dir, { recursive: true })
        await writeFile(path.join(dir, 'SKILL.md'), '# Outside')
      }
      await mkdir(missing)
      await mkdir(path.join(marker, 'SKILL.md'), { recursive: true })
      await symlink(outside, linked, 'junction')
      await symlink(outside, path.join(nested, 'assets'), 'junction')
      const specs = [
        '../', home, root, outside, root + '/../skills-other', linked, nested, marker, missing
      ].map((sourceDir, i) => ({ source: 'host-local' as const, slug: 'bad-' + i, sourceDir }))
      const result = await installSkillsToHome(target, specs)
      assert.deepEqual(result, { installed: [], skipped: specs.map((spec) => spec.slug) })
      assert.equal(requests.length, 0)
      assert.deepEqual(await readdir(target), [])
      assert.ok(!(await searchCompanySkills()).some((item) => item.sourceDir === linked))
    }))

  test('discovers and installs skills from all five local roots', () =>
    withFixture(async (home, target, requests) => {
      const roots = ['.agents', '.claude', '.codex', '.gemini/config', '.orca']
      const slugs = roots.map((_root, i) => 'fixture-' + i)
      for (const [i, root] of roots.entries()) {
        const skill = path.join(home, root, 'skills', slugs[i])
        await mkdir(skill, { recursive: true })
        await writeFile(path.join(skill, 'SKILL.md'), '# ' + slugs[i])
      }
      const found = await searchCompanySkills()
      assert.deepEqual(found.map((item) => item.slug), slugs)
      const result = await installSkillsToHome(target, found)
      assert.deepEqual(result, { installed: slugs, skipped: [] })
      for (const slug of slugs) {
        assert.equal(await readFile(path.join(target, 'skills', slug, 'SKILL.md'), 'utf8'), '# ' + slug)
      }
      assert.equal(requests.length, 0)
    }))

  test('leaves an existing installation untouched when a trusted root is a junction', () =>
    withFixture(async (home, target, requests) => {
      const outside = path.join(home, 'other')
      const existing = path.join(target, 'skills', 'keep')
      const root = path.join(home, '.codex', 'skills')
      await mkdir(path.dirname(root), { recursive: true })
      await mkdir(path.join(outside, 'keep'), { recursive: true })
      await writeFile(path.join(outside, 'keep', 'SKILL.md'), '# Untrusted')
      await symlink(outside, root, 'junction')
      await mkdir(existing, { recursive: true })
      await writeFile(path.join(existing, 'SKILL.md'), '# Original')
      const result = await installSkillsToHome(target, [
        { source: 'host-local', slug: 'keep', sourceDir: path.join(root, 'keep') }
      ])
      assert.deepEqual(result, { installed: [], skipped: ['keep'] })
      assert.equal(await readFile(path.join(existing, 'SKILL.md'), 'utf8'), '# Original')
      assert.deepEqual(await readdir(target), ['skills'])
      assert.deepEqual(await searchCompanySkills(), [])
      assert.equal(requests.length, 0)
    }))

  test('readInstalledSkill reads only the requested employee home and returns display metadata and companions', () =>
    withFixture(async (home, employeesRoot, requests) => {
      const host = mockHost({
        settings: { employeesRoot },
        results: {
          'workspace.list': { workspaces: [], truncated: false }, 'project.list': { projects: [], truncated: false },
          'workspace.readContext': null, 'statusBar.update': { ok: true }
        }
      })
      const worker = await mountWorker(workerMod, { host })
      try {
        const snap = await worker.request('studio.snapshot', { refreshCli: false })
        const seat = snap.state.seats[0]
        const homeDir = resolveSeatHomeDir(seat, employeesRoot)
        assert.ok(homeDir.startsWith(employeesRoot + path.sep))
        const skillDir = path.join(homeDir, 'skills', 'demo')
        const skillMdPath = path.join(skillDir, 'SKILL.md')
        for (const dir of ['scripts', 'scripts/deeper', '.private', 'node_modules']) {
          await mkdir(path.join(skillDir, dir), { recursive: true })
          await writeFile(path.join(skillDir, dir, 'run.py'), '')
        }
        await writeFile(path.join(home, 'secret'), '')
        await symlink(home, path.join(skillDir, 'escaped'), 'junction')
        await writeFile(path.join(skillDir, 'README.md'), '')
        await writeFile(skillMdPath, '---\r\nname: "演示"\r\ndescription: \'技能简介\'\r\n---\r\n\r\n# 内容\r\n')
        const input = { seatId: seat.id, slug: 'demo', scopeKey: snap.scopeKey }
        const result = await worker.request('studio.readInstalledSkill', input)
        assert.deepEqual(result, {
          ok: true, seatId: seat.id, seatName: seat.name, homeDir, skillDir, skillMdPath, slug: 'demo',
          name: '演示', description: '技能简介', markdown: '# 内容', extraFiles: ['README.md', 'scripts/run.py'],
          updatedAt: Math.floor((await stat(skillMdPath)).mtimeMs)
        })
        for (const slug of ['../secret', 'a/b', 'a\\b', 'a..b', ' demo', 'DEMO', 'a'.repeat(65), '']) {
          const invalid = await worker.request('studio.readInstalledSkill', { ...input, slug })
          assert.equal(invalid.ok, false)
          assert.equal(invalid.error, '无效的技能标识')
          assert.equal(invalid.markdown, '')
        }
        const missing = await worker.request('studio.readInstalledSkill', { ...input, slug: 'missing' })
        assert.equal(missing.ok, false)
        assert.ok(missing.error?.includes('未找到'))
        const unknown = await worker.request('studio.readInstalledSkill', { ...input, seatId: 'nobody' })
        assert.equal(unknown.ok, false)
        assert.equal(unknown.error, '未找到对应员工')
        assert.equal(requests.length, 0)
      } finally {
        await worker.deactivate()
      }
    }))

  test('installed skill details refuse junctions at each level and hard-linked markers', () =>
    withFixture(async (home, target) => {
      const root = path.join(target, 'skills')
      const outside = path.join(home, 'demo')
      await mkdir(outside)
      await writeFile(path.join(outside, 'SKILL.md'), 'private')
      await symlink(home, root, 'junction')
      assert.equal((await readInstalledSkillForHome(target, 'demo')).ok, false)
      await rm(root, { recursive: true })
      await mkdir(root)
      await symlink(outside, path.join(root, 'demo'), 'junction')
      assert.equal((await readInstalledSkillForHome(target, 'demo')).ok, false)
      for (const slug of ['linked', 'hard']) {
        const dir = path.join(root, slug)
        await mkdir(dir)
        const marker = path.join(dir, 'SKILL.md')
        if (slug === 'linked') await symlink(outside, marker, 'junction')
        else await link(path.join(outside, 'SKILL.md'), marker)
        assert.equal((await readInstalledSkillForHome(target, slug)).ok, false)
      }
    }))

  test('installed skill details enforce byte and companion limits and preserve frontmatter-only documents', () =>
    withFixture(async (_, target) => {
      const dir = path.join(target, 'skills', 'demo')
      await mkdir(dir, { recursive: true })
      const file = path.join(dir, 'SKILL.md')
      await writeFile(file, 'x'.repeat(256 * 1024 + 1))
      const large = await readInstalledSkillForHome(target, 'demo')
      assert.ok(!large.ok && large.error.includes('256 KB'))
      await writeFile(file, 'x'.repeat(256 * 1024))
      const max = await readInstalledSkillForHome(target, 'demo')
      assert.ok(max.ok && max.markdown.length === 256 * 1024 && max.name === 'demo')
      const text = '---\ndescription: >-\n  first\n  second\n---\n'
      await writeFile(file, text)
      for (let i = 0; i < 35; i++) await writeFile(path.join(dir, i + '.txt'), '')
      const result = await readInstalledSkillForHome(target, 'demo')
      assert.ok(result.ok && result.extraFiles.length === 30 && result.markdown === text && result.description === 'first second')
    }))

  test('skill uninstall removes local mirrors but leaves redirected folders untouched', () =>
    withFixture(async (home, target) => {
      const outside = path.join(home, 'demo')
      const primary = path.join(target, 'skills')
      const mirror = path.join(target, '.codex', 'skills')
      for (const root of [home, primary, mirror]) await mkdir(path.join(root, 'demo'), { recursive: true })
      await writeFile(path.join(outside, 'SKILL.md'), 'keep')
      await mkdir(path.join(target, '.agents'))
      await symlink(home, path.join(target, '.agents', 'skills'), 'junction')
      assert.equal(await removeSkillFromHome(target, '../demo'), false)
      assert.equal(await removeSkillFromHome(target, 'demo'), true)
      assert.deepEqual(await readdir(primary), [])
      assert.deepEqual(await readdir(mirror), [])
      assert.equal(await readFile(path.join(outside, 'SKILL.md'), 'utf8'), 'keep')
    }))
})

describe('AI Company Studio worker', () => {
  test('normalizes structured-agent-session and orca_session_id handles reliably', () => {
    assert.equal(
      normalizeSessionUuid('structured-agent-session-1d350b6d-5d52-4284-8a3b-38e6866ad5a2'),
      '1d350b6d-5d52-4284-8a3b-38e6866ad5a2'
    )
    assert.equal(
      normalizeSessionUuid('structured-agent-session-1d350b6d-5d52-4284-8a3b-38e6866ad5a2:c5ac4a13'),
      '1d350b6d-5d52-4284-8a3b-38e6866ad5a2'
    )
    assert.equal(
      toOrcaSessionHandle('structured-agent-session-1d350b6d-5d52-4284-8a3b-38e6866ad5a2'),
      'orca_session_id:1d350b6d-5d52-4284-8a3b-38e6866ad5a2'
    )
  })
  test('starts with ONLY fixed HR post (zero default business rooms or employees) and lets user add custom rooms', async () => {
    const host = mockHost({
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'workspace.readContext': null,
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(workerMod, { host })

    const initial = await worker.request('studio.snapshot', { refreshCli: false })
    assert.equal(initial.state.departments.length, 1)
    assert.equal(initial.state.departments[0].locked, true)
    assert.equal(initial.state.seats.length, 1)
    assert.equal(initial.state.seats[0].roleId, 'hr')
    assert.equal(initial.state.seats[0].locked, true)

    // Fixed HR room & seat cannot be deleted
    const tryDelHrRoom = await worker.request('studio.deleteDepartment', {
      departmentId: initial.state.departments[0].id
    })
    assert.equal(tryDelHrRoom.state.departments.length, 1)
    const tryRmHrSeat = await worker.request('studio.removeSeat', {
      seatId: initial.state.seats[0].id
    })
    assert.equal(tryRmHrSeat.state.seats.length, 1)

    const afterAdd = await worker.request('studio.addDepartment', {
      name: 'AI 实验室',
      accent: '#5b8cc9',
      rugTint: '#ebf2fa'
    })
    assert.equal(afterAdd.state.departments.length, 2)
    assert.equal(afterAdd.state.departments[1].name, 'AI 实验室')
    assert.equal(worker.refusals.length, 0)

    await worker.deactivate()
  })

  test('hires custom-role employees, switches model, and runs custom-ordered workflow tree', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-company-studio-test-'))
    const host = mockHost({
      settings: { companyName: '我的工作室', employeesRoot: tmpRoot },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'workspace.readContext': null,
        'statusBar.update': { ok: true },
        'notifications.show': { delivered: true }
      }
    })
    const worker = await mountWorker(workerMod, { host })

    try {
      const d1 = await worker.request('studio.addDepartment', {
        name: '策划室',
        accent: '#c98a3b',
        rugTint: '#f7ead6'
      })
      const d2 = await worker.request('studio.addDepartment', {
        name: '设计室',
        accent: '#c7688a',
        rugTint: '#f8e6ec'
      })
      const dept1Id = d1.state.departments.find((d) => d.name === '策划室')!.id
      const dept2Id = d2.state.departments.find((d) => d.name === '设计室')!.id

      const hired1 = await worker.request('studio.hireEmployee', {
        name: '阿明',
        title: '游戏数值策划',
        roleId: 'custom',
        departmentId: dept1Id,
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        handoffPolicy: 'report_to_boss',
        nextSeatId: null,
        soulPurpose: '负责自定义游戏数值体系',
        look: {
          outfitColor: '#7cb5ec',
          chairColor: '#74a8dc',
          hairColor: '#2e2c2f',
          hairStyle: 'bob',
          accessory: 'glasses'
        },
        skills: []
      })
      assert.equal(hired1.snapshot.liveSeats.length, 2)

      const hired2 = await worker.request('studio.hireEmployee', {
        name: '小美',
        title: '主美',
        roleId: 'custom',
        departmentId: dept2Id,
        agent: 'codex',
        model: 'gpt-6.3-astra',
        effort: 'medium',
        handoffPolicy: 'auto_handoff',
        nextSeatId: null,
        soulPurpose: '负责视觉与界面设计',
        look: {
          outfitColor: '#f2a2ba',
          chairColor: '#e895ae',
          hairColor: '#7a4b2a',
          hairStyle: 'bun',
          accessory: 'beret'
        },
        skills: []
      })

      const modelRes = await worker.request('studio.setEmployeeModel', {
        seatId: hired1.seatId,
        agent: 'codex',
        model: 'gpt-6.3-astra',
        effort: 'max'
      })
      const updated1 = modelRes.snapshot.liveSeats.find((s) => s.seat.id === hired1.seatId)
      assert.equal(updated1?.seat.agent, 'codex')
      assert.equal(updated1?.seat.model, 'gpt-6.3-astra')
      assert.equal(updated1?.seat.effort, 'max')

      // Custom workflow sequence chosen explicitly by user (seatIds)
      const created = await worker.request('studio.createRun', {
        title: '新活动策划',
        objective: '先定数值再出视觉',
        seatIds: [hired1.seatId, hired2.seatId]
      })
      const run = created.snapshot.state.runs[0]
      assert.equal(run.steps.length, 2)
      assert.equal(run.steps[0].seatId, hired1.seatId)
      assert.equal(run.steps[1].seatId, hired2.seatId)
      assert.equal(run.steps[0].status, 'in_progress')

      const submitted = await worker.request('studio.advanceStep', {
        runId: run.id,
        stepId: run.steps[0].id,
        action: 'complete',
        artifactSummary: '数值表已完成'
      })
      assert.equal(submitted.snapshot.state.runs[0].steps[0].status, 'awaiting_boss')

      const approved = await worker.request('studio.advanceStep', {
        runId: run.id,
        stepId: run.steps[0].id,
        action: 'approve_and_handoff'
      })
      assert.equal(approved.snapshot.state.runs[0].steps[0].status, 'completed')
      assert.equal(approved.snapshot.state.runs[0].steps[1].status, 'in_progress')
      assert.equal(worker.refusals.length, 0)
    } finally {
      await worker.deactivate()
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('supports active project, Steward rules & disk sync, and flexible/deletable desks & rooms', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-company-studio-v3-'))
    const host = mockHost({
      settings: { companyName: '极简工作室', employeesRoot: tmpRoot },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'workspace.readContext': null,
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(workerMod, { host })
    try {
      const r1 = await worker.request('studio.addDepartment', { name: '一号间', accent: '#5b8cc9', rugTint: '#ebf2fa' })
      const r2 = await worker.request('studio.addDepartment', { name: '二号间', accent: '#c9785b', rugTint: '#faeee8' })
      const r3 = await worker.request('studio.addDepartment', { name: '三号间', accent: '#66a87d', rugTint: '#eaf6ee' })
      const dept1 = r1.state.departments.find((d) => d.name === '一号间')!.id
      const dept2 = r2.state.departments.find((d) => d.name === '二号间')!.id
      const dept3 = r3.state.departments.find((d) => d.name === '三号间')!.id

      const emp1 = await worker.request('studio.hireEmployee', {
        name: '林一',
        title: '产品架构师',
        roleId: 'custom',
        departmentId: dept1,
        agent: 'antigravity',
        handoffPolicy: 'report_to_boss',
        nextSeatId: null,
        soulPurpose: '产品设计',
        look: { outfitColor: '#7cb5ec', chairColor: '#74a8dc', hairColor: '#2e2c2f', hairStyle: 'bob', accessory: 'glasses' },
        skills: []
      })
      const emp2 = await worker.request('studio.hireEmployee', {
        name: '苏二',
        title: '交互设计师',
        roleId: 'custom',
        departmentId: dept2,
        agent: 'antigravity',
        handoffPolicy: 'auto_handoff',
        nextSeatId: null,
        soulPurpose: '视觉设计',
        look: { outfitColor: '#f2a2ba', chairColor: '#e895ae', hairColor: '#7a4b2a', hairStyle: 'bun', accessory: 'beret' },
        skills: []
      })

      const active = await worker.request('studio.setActiveProject', { projectId: 'project-work' })
      assert.equal(active.state.activeProjectId, 'project-work')

      const delegated = await worker.request('studio.delegateToSteward', {
        targetSeatId: emp1.seatId,
        instruction: '写 PRD 前必须先检查接口字段并附带验收清单。',
        mode: 'quick_rule'
      })
      assert.equal(delegated.outcome.delivered, true)

      const home = path.join(tmpRoot, '林一')
      const soul = await readFile(path.join(home, 'SOUL.md'), 'utf8')
      assert.ok(soul.includes('岗位专属规则'))

      // Disk rule written by Steward Agent syncs automatically
      await writeFile(
        path.join(home, 'rules', 'steward-disk-rule.md'),
        '---\ntitle: 制度官磁盘规则\ninstalledBy: 安人事\nenabled: true\n---\n\n上线前必须确认接口字段。\n',
        'utf8'
      )
      const afterDiskSync = await worker.request('studio.snapshot', { refreshCli: false })
      const syncedEmp = afterDiskSync.liveSeats.find((x) => x.seat.id === emp1.seatId)
      assert.ok(syncedEmp?.seat.rules?.some((r) => r.slug === 'steward-disk-rule'))

      // Resize room without deleting seats in other rooms
      const resized = await worker.request('studio.updateDepartment', {
        departmentId: dept2,
        capacity: 4,
        name: '视觉工作室'
      })
      assert.equal(resized.state.departments.find((d) => d.id === dept2)?.capacity, 4)
      assert.equal(resized.state.seats.length, 3)

      // Move & swap seats
      const moved = await worker.request('studio.moveSeat', {
        seatId: emp2.seatId,
        targetDepartmentId: dept2,
        targetSlotIndex: 2
      })
      assert.equal(moved.state.seats.find((s) => s.id === emp2.seatId)?.seatIndex, 2)

      const swapped = await worker.request('studio.moveSeat', {
        seatId: emp1.seatId,
        targetDepartmentId: dept2,
        targetSlotIndex: 2
      })
      assert.equal(swapped.state.seats.find((s) => s.id === emp1.seatId)?.departmentId, dept2)
      assert.equal(swapped.state.seats.find((s) => s.id === emp2.seatId)?.departmentId, dept1)

      // Delete empty desk slot & delete rooms (fixed HR room stays protected)
      const shrunk = await worker.request('studio.removeDeskSlot', {
        departmentId: dept2,
        slotIndex: 0
      })
      assert.equal(shrunk.state.departments.find((d) => d.id === dept2)?.capacity, 3)

      const delEmpty = await worker.request('studio.deleteDepartment', { departmentId: dept3 })
      assert.equal(delEmpty.state.departments.length, 3)

      const delOccupied = await worker.request('studio.deleteDepartment', {
        departmentId: dept2,
        mode: 'evacuate'
      })
      assert.equal(delOccupied.state.departments.length, 2)
      assert.equal(delOccupied.state.seats.length, 3)
      assert.equal(worker.refusals.length, 0)
    } finally {
      await worker.deactivate()
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('supports @ workspace file search, pasted image attachment saving, voice RPC, and autonomous HR action inbox', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'orca-company-studio-v4-'))
    const projDir = path.join(tmpRoot, 'demo-project')
    const empRoot = path.join(tmpRoot, 'employees')
    await mkdir(path.join(projDir, 'src', 'components'), { recursive: true })
    await mkdir(path.join(projDir, 'node_modules', 'ignored-pkg'), { recursive: true })
    await writeFile(path.join(projDir, 'README.md'), '# Demo Project\n', 'utf8')
    await writeFile(path.join(projDir, 'src', 'components', 'StudioHeader.tsx'), 'export const StudioHeader = () => null\n', 'utf8')
    await writeFile(path.join(projDir, 'node_modules', 'ignored-pkg', 'index.js'), '// skip\n', 'utf8')

    const host = mockHost({
      settings: { companyName: '全能智造', employeesRoot: empRoot },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_demo',
              kind: 'folder',
              projectId: 'proj_demo',
              name: 'demo-project',
              path: projDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': {
          projects: [
            {
              id: 'proj_demo',
              name: 'demo-project',
              path: projDir,
              kind: 'git',
              hostId: 'local',
              hidden: false
            }
          ],
          truncated: false
        },
        'workspace.readContext': {
          workspaceId: 'ws_demo',
          branch: 'main',
          displayName: 'demo-project',
          terminals: []
        },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(workerMod, { host })

    try {
      // 1. '@' workspace file search skips node_modules and matches StudioHeader.tsx
      const fileRes = await worker.request('studio.searchWorkspaceFiles', { query: 'StudioHeader' })
      assert.equal(fileRes.rootPath, projDir)
      assert.ok(fileRes.files.some((f) => f.path === 'src/components/StudioHeader.tsx'))
      assert.ok(!fileRes.files.some((f) => f.path.includes('node_modules')))

      // 2. Pasted image attachment persists to workspace .orca/studio-attachments/
      const tinyPngBase64 =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8f4AAAAASUVORK5CYII='
      const att = await worker.request('studio.saveAttachment', {
        dataBase64: tinyPngBase64,
        mimeType: 'image/png',
        fileName: 'ui-mock.png'
      })
      assert.ok(att.absPath.includes('studio-attachments'))
      const savedBytes = await readFile(att.absPath)
      assert.ok(savedBytes.length > 20)

      // 3. Prompt builder injects invoked /skill SKILL.md path and image attachment path
      const initial = await worker.request('studio.snapshot', { refreshCli: false })
      const hrSeat = initial.state.seats[0]
      const prompt = workerMod.buildDispatchPrompt({
        seat: hrSeat,
        departmentName: '研发部',
        homeDir: path.join(empRoot, 'dev'),
        nextSeat: null,
        taskTitle: '开发首页',
        prompt: '请参考 @src/components/StudioHeader.tsx 并使用 /clean-code 完成页面',
        attachments: [att],
        installedSkills: ['clean-code'],
        workspaceRoot: projDir
      })
      assert.ok(prompt.includes('clean-code'))
      assert.ok(prompt.includes('SKILL.md'))
      assert.ok(prompt.includes(att.absPath))

      // 4. Voice start/stop RPC works cleanly in test mode
      const vStart = await worker.request('studio.voiceStart', {})
      assert.equal(vStart.ok, true)
      const vStop = await worker.request('studio.voiceStop', { cancel: false })
      assert.equal(vStop.ok, true)
      assert.ok(vStop.text.length > 0)

      // 5. Autonomous HR Action Inbox: 安人事 hires programmer + creates dept + installs skill & rule + wires workflow!
      const hrActionsDir = path.join(empRoot, '安人事', 'hr-actions')
      await mkdir(hrActionsDir, { recursive: true })
      await writeFile(
        path.join(hrActionsDir, '01-hire-dev.json'),
        JSON.stringify({
          actions: [
            {
              type: 'hire_employee',
              name: '林产品',
              title: '产品经理',
              department: '产品研发中心',
              handoffPolicy: 'auto_handoff',
              nextEmployee: '陈架构',
              soulPurpose: '负责需求梳理'
            },
            {
              type: 'hire_employee',
              name: '陈架构',
              title: '资深全栈程序员',
              department: '产品研发中心',
              agent: 'codex',
              model: 'gpt-6.3-astra',
              effort: 'high',
              soulPurpose: '负责架构与工程实现',
              customSkills: [
                {
                  slug: 'fullstack-pro',
                  markdown: '---\nname: fullstack-pro\ndescription: 全栈工程规范\n---\n# Fullstack Pro\n'
                }
              ],
              rules: [{ title: '必跑测试', content: '交付前必须通过全部测试。' }]
            }
          ]
        }),
        'utf8'
      )

      const afterHr = await worker.request('studio.snapshot', { refreshCli: false })
      assert.ok(afterHr.state.departments.some((d) => d.name === '产品研发中心'))
      const devLive = afterHr.liveSeats.find((s) => s.seat.name === '陈架构')
      const pmLive = afterHr.liveSeats.find((s) => s.seat.name === '林产品')
      assert.ok(devLive)
      assert.ok(pmLive)
      assert.equal(pmLive?.seat.nextSeatId, devLive?.seat.id)
      assert.ok(devLive?.installedSkills.includes('fullstack-pro'))
      assert.equal(devLive?.activeRuleCount, 1)
      assert.equal(worker.refusals.length, 0)

      // 6. Long-term memory read/save & migration to Official Orca Bot home (preserving native Bot SOUL.md)
      const memSave = await worker.request('studio.saveEmployeeMemory', {
        seatId: devLive!.seat.id,
        memoryMd: '# 陈架构 长期记忆\n\n- 偏好 TypeScript 严格模式与模块化设计\n'
      })
      assert.equal(memSave.ok, true)
      const devHome = path.join(empRoot, '陈架构')
      await writeFile(path.join(devHome, 'memory', '2026-12-30.md'), '今日完成了架构评审\n', 'utf8')
      const memRead = await worker.request('studio.readEmployeeMemory', { seatId: devLive!.seat.id })
      assert.ok(memRead.memoryMd.includes('TypeScript 严格模式'))
      assert.equal(memRead.journalFiles.length, 1)

      const mockBotHome = path.join(tmpRoot, 'official-bot-dev')
      await mkdir(path.join(mockBotHome, 'skills'), { recursive: true })
      await mkdir(path.join(mockBotHome, '.claude'), { recursive: true })
      // Mirror Orca's real Official Bot layout: .claude/skills -> ../skills junction/symlink!
      await symlink(path.join(mockBotHome, 'skills'), path.join(mockBotHome, '.claude', 'skills'), 'junction')
      await writeFile(path.join(mockBotHome, 'SOUL.md'), '# 陈架构\n\n官方 Bot 原生 SOUL\n', 'utf8')
      const mig = await migrateEmployeeHomeToOfficialBot(devHome, mockBotHome, devLive!.seat)
      assert.ok(mig.migratedSkills.includes('fullstack-pro'))
      const migratedSkillMd = await readFile(path.join(mockBotHome, 'skills', 'fullstack-pro', 'SKILL.md'), 'utf8')
      assert.ok(migratedSkillMd.includes('Fullstack Pro'))
      const botSoul = await readFile(path.join(mockBotHome, 'SOUL.md'), 'utf8')
      assert.ok(botSoul.includes('官方 Bot 原生 SOUL'))
      assert.ok(botSoul.includes('岗位专属规则'))
      const botMem = await readFile(path.join(mockBotHome, 'MEMORY.md'), 'utf8')
      assert.ok(botMem.includes('TypeScript 严格模式'))

      // 7. proposeOfficialBots returns clean guidance when no official bots exist in offline mode
      const propRes = await worker.request('studio.proposeOfficialBots', {})
      assert.equal(propRes.delivered, false)
      assert.ok(propRes.message.includes('官方 Bot'))
    } finally {
      await worker.deactivate()
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('meeting and dock handoff overrides apply to one reply and preserve the seat workflow', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'orca-company-handoff-'))
    const host = mockHost({
      settings: { employeesRoot: root },
      results: {
        'workspace.list': {
          workspaces: [{ id: 'demo', kind: 'folder', projectId: 'demo', name: '测试', path: root, hostId: 'local', branch: null }],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'workspace.readContext': null,
        'statusBar.update': { ok: true }
      }
    })
    const sessionId = 'orca_session_id:1d350b6d-5d52-4284-8a3b-38e6866ad5a2'
    const nextSessionId = 'orca_session_id:2d350b6d-5d52-4284-8a3b-38e6866ad5a2'
    const prompts: string[] = []
    let reply = ''
    let poll!: () => Promise<void>
    const worker = await mountWorker({
      deactivate: workerMod.deactivate,
      default: async (orca) => {
        const studio = await workerMod.activateStudio(orca, {
          fetchOrchestrationWorkers: async () => [],
          launchStudioChatViaCli: async ({ prompt }) => {
            prompts.push(prompt)
            return { delivered: true, sessionId: prompts.length === 1 ? sessionId : nextSessionId, detail: '新会话' }
          },
          sendToExistingSession: async (_, prompt) => {
            prompts.push(prompt)
            return { delivered: true, detail: '复用会话' }
          },
          fetchRunningAgentSessions: async () => [{
            orcaSessionId: sessionId, agent: 'codex', state: reply ? 'done' : 'working',
            lastAssistantMessage: reply, updatedAt: Date.now()
          }]
        })
        poll = studio.pollWorkingSeats
      }
    }, { host })
    try {
      const dept = await worker.request('studio.addDepartment', { name: '研发部', accent: '#5b8cc9', rugTint: '#ebf2fa' })
      const departmentId = dept.state.departments.find((d) => d.name === '研发部')!.id
      const hire = (name: string, nextSeatId: string | null) => worker.request('studio.hireEmployee', {
        name, departmentId, title: '工程师', roleId: 'custom', agent: 'codex', nextSeatId,
        handoffPolicy: nextSeatId ? 'auto_handoff' : 'report_to_boss', soulPurpose: '交付任务', skills: [],
        look: { outfitColor: '#7cb5ec', chairColor: '#74a8dc', hairColor: '#2e2c2f', hairStyle: 'bob', accessory: 'none' }
      })
      const qa = await hire('评测员', null)
      const dev = await hire('程序员', qa.seatId)
      const seatId = dev.seatId
      const seat = dev.snapshot.state.seats.find((s) => s.id === seatId)!
      const nextSeat = dev.snapshot.state.seats.find((s) => s.id === qa.seatId)!
      const prompt = workerMod.buildDispatchPrompt({
        seat, nextSeat, departmentName: '研发部', homeDir: root, taskTitle: '修改', prompt: '修复问题',
        autoHandoffOverride: false
      })
      assert.ok(prompt.includes('本次仅向老板汇报'))
      assert.ok(prompt.includes('严禁主动发消息或交接给下一棒同事'))
      assert.ok(!prompt.includes(nextSeat.name))

      const sent = await worker.request('studio.meetingSend', { prompt: '@程序员 修复问题', autoHandoff: false })
      assert.equal(sent.delivered, true)
      assert.equal(sent.snapshot.state.meetingFeed?.at(-1)?.autoHandoff, false)
      assert.equal(sent.snapshot.state.seats.find((s) => s.id === seatId)?.pendingAutoHandoffOverride, false)
      assert.ok(prompts[0].includes('已临时关闭自动交接'))
      reply = '已修复问题'
      await poll()
      const after = await worker.request('studio.snapshot', {})
      assert.equal(prompts.length, 1)
      assert.equal(after.state.meetingFeed?.at(-1)?.kind, 'employee_report')
      assert.equal(after.state.meetingFeed?.at(-1)?.unread, true)
      assert.equal(after.state.meetingFeed?.at(-1)?.decisionState, 'pending')
      assert.equal(after.state.seats.find((s) => s.id === seatId)?.pendingAutoHandoffOverride, null)
      assert.equal(after.state.seats.find((s) => s.id === seatId)?.handoffPolicy, 'auto_handoff')

      await worker.request('studio.updateSeat', { seatId, patch: { handoffPolicy: 'report_to_boss' } })
      for (const autoHandoff of [false, true]) {
        reply = ''
        const sentTask = await worker.request('studio.dispatchTask', { seatId, prompt: '继续修改', autoHandoff })
        assert.equal(sentTask.outcome.delivered, true)
        assert.equal(sentTask.snapshot.state.seats.find((s) => s.id === seatId)?.pendingAutoHandoffOverride, autoHandoff)
        assert.equal(sentTask.snapshot.state.meetingFeed?.at(-1)?.autoHandoff, autoHandoff)
        assert.ok(prompts.at(-1)?.includes(autoHandoff ? '自动交接给下一棒同事「评测员」' : '本次仅向老板汇报'))
        reply = autoHandoff ? '已完成，请评测' : '已修改，请老板确认'
        await poll()
        const snap = await worker.request('studio.snapshot', {})
        assert.equal(snap.state.seats.find((s) => s.id === seatId)?.pendingAutoHandoffOverride, null)
        assert.equal(snap.state.meetingFeed?.at(-1)?.kind, autoHandoff ? 'handoff' : 'employee_report')
        if (autoHandoff) assert.equal(snap.state.seats.find((s) => s.id === qa.seatId)?.activeSessionId, nextSessionId)
      }
      assert.equal(prompts.length, 4)

      // An omitted override must use the configured workflow again.
      reply = ''
      const followup = await worker.request('studio.dispatchTask', { seatId, prompt: '按默认策略完成' })
      assert.equal(followup.snapshot.state.meetingFeed?.at(-1)?.autoHandoff, null)
      assert.equal(followup.snapshot.state.seats.find((s) => s.id === seatId)?.pendingAutoHandoffOverride, null)
      reply = '默认仅向老板汇报'
      await poll()
      assert.equal(prompts.length, 5)
      assert.equal(worker.refusals.length, 0)
    } finally {
      await worker.deactivate()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('integrated meeting feed supports targeted sends, broadcast filtering, forwarding and read state', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'orca-company-meeting-'))
    const host = mockHost({
      settings: { companyName: '会议测试', employeesRoot: root },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'workspace.readContext': null,
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(workerMod, { host })
    try {
      const dept = await worker.request('studio.addDepartment', { name: '业务部', accent: '#5b8cc9', rugTint: '#ebf2fa' })
      const d = dept.state.departments.find((x) => x.name === '业务部')!.id
      const hire = async (name: string) => worker.request('studio.hireEmployee', {
        name, title: '工程师', roleId: 'custom', departmentId: d, agent: 'antigravity', handoffPolicy: 'report_to_boss', nextSeatId: null,
        soulPurpose: '交付任务', look: { outfitColor: '#7cb5ec', chairColor: '#74a8dc', hairColor: '#2e2c2f', hairStyle: 'bob', accessory: 'none' }, skills: []
      })
      const a = await hire('甲')
      const b = await hire('乙')
      const sent = await worker.request('studio.meetingSend', { prompt: '@甲 @乙 请同步进度', targetSeatIds: [a.seatId, b.seatId] })
      const firstBoss = sent.snapshot.state.meetingFeed?.find((m) => m.kind === 'boss')
      assert.equal(firstBoss?.targetSeatIds?.length, 2)
      assert.equal(firstBoss?.content, '@甲 @乙 请同步进度')
      const broadcast = await worker.request('studio.meetingSend', { prompt: '@全员 站会同步' })
      const broadcastMsg = broadcast.snapshot.state.meetingFeed?.filter((m) => m.kind === 'boss').at(-1)
      assert.equal(broadcastMsg?.targetSeatIds?.includes(broadcast.snapshot.state.seats[0].id), false)
      assert.equal(broadcastMsg?.targetSeatIds?.length, 2)
      const forwarded = await worker.request('studio.meetingForward', { messageId: firstBoss?.id, fromSeatId: a.seatId, toSeatId: b.seatId, note: '请继续处理' })
      assert.ok(forwarded.snapshot.state.meetingFeed?.some((m) => m.kind === 'handoff'))
      const read = await worker.request('studio.meetingMarkRead', { all: true })
      assert.equal(read.meetingUnreadCount, 0)
      // Verify meetingFeed persists across subsequent studio.snapshot calls (regression test for loadState preservation)
      const persistedSnap = await worker.request('studio.snapshot', { refreshCli: false })
      assert.ok((persistedSnap.state.meetingFeed?.length ?? 0) >= 3)
      // Verify studio.meetingSyncReports does not create duplicates when run repeatedly
      const sync1 = await worker.request('studio.meetingSyncReports', undefined)
      const sync2 = await worker.request('studio.meetingSyncReports', undefined)
      assert.equal(sync2.addedCount, 0)
      assert.equal(sync1.snapshot.state.meetingFeed?.length, sync2.snapshot.state.meetingFeed?.length)
      assert.equal(worker.refusals.length, 0)
    } finally {
      await worker.deactivate()
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('V5 项目隔离红线', () => {
  async function fixture(kind: 'orca-bot' | 'studio-agent' = 'orca-bot', history = false, missingFolder = false, idleBots = 0) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'studio-isolation-'))
    const a = path.join(root, 'project-a')
    const b = path.join(root, 'project-b')
    const home = path.join(root, '.orca', 'bots', 'bot-10')
    const employeesRoot = path.join(root, 'employees')
    await Promise.all([a, b, home].map((dir) => mkdir(dir, { recursive: true })))
    const A = workerMod.makeWorkspaceScopeKey(a)
    const B = workerMod.makeWorkspaceScopeKey(b)
    const workspaces = [
      { id: 'folder:bot', name: '员工', path: home, projectId: 'bot', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 } },
      { id: 'folder:external', name: '另一个官方 Bot', path: path.join(root, 'other-home'), projectId: 'other' },
      { id: 'wsA', name: '项目甲', path: a, projectId: 'projA' },
      { id: 'wsB', name: '项目乙', path: b, projectId: 'projB' }
    ].map((w) => ({ ...w, kind: 'folder', hostId: 'local', branch: null }))
    const seat = {
      id: 'dev', name: '员工', title: '开发', roleId: 'dev', departmentId: 'dept', seatIndex: 0,
      agent: 'codex', model: 'test-model', effort: 'high', projectId: 'projB', soulPurpose: '实现需求',
      look: { outfitColor: '#321', hairStyle: 'bob' }, rules: [], handoffPolicy: 'auto_handoff', nextSeatId: 'qa'
    }
    const legacy = {
      version: 1, activeProjectId: 'projA', companyName: '测试公司', updatedAt: 1,
      departments: [{ id: 'dept', name: '研发', order: 1, capacity: 2 + idleBots }],
      seats: [
        { ...seat, bindingKind: kind,
          ...(kind === 'orca-bot' ? { botId: 'bot-id', botName: '员工', workspacePath: home,
            workspaceId: missingFolder ? 'wrong' : 'folder:bot', activeSessionId: 'orca_session_id:shared-home' } : {}),
          ...(history ? { lastReplyText: '原始汇报', lastReplyAt: 42, hasUnreadReply: true } : {}) },
        { ...seat, bindingKind: 'studio-agent', id: 'qa', name: '质检', seatIndex: 1,
          handoffPolicy: 'report_to_boss', nextSeatId: null, activeSessionId: history ? 'orca_session_id:old-qa' : null },
        ...Array.from({ length: idleBots }, (_, i) => ({
          ...seat, id: 'idle-' + i, seatIndex: 2 + i, name: '空闲' + i, bindingKind: 'orca-bot',
          botName: '空闲' + i, botId: 'idle-bot-' + i, workspaceId: 'folder:idle-' + i,
          workspacePath: path.join(root, 'idle-' + i)
        }))
      ],
      runs: history ? [{ id: 'old-run', status: 'completed', steps: [] }] : [],
      meetingFeed: history ? ['原始汇报', 'NO_REPLY'].map((content) => ({
        id: content, content, seatId: 'dev', kind: 'employee_report', unread: true, createdAt: 42
      })) : []
    }
    const host = mockHost({
      capabilities: ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'agent:read', 'agent:launch', 'notifications:show'],
      settings: { employeesRoot },
      storage: JSON.parse(JSON.stringify({ company_state_v1: legacy })),
      results: {
        'workspace.list': { workspaces, truncated: false },
        'project.list': { projects: workspaces.map((w) => ({ id: w.projectId, name: w.name, path: w.path, kind: 'folder', hostId: 'local' })), truncated: false },
        'workspace.readContext': { workspaceId: history ? 'wsB' : 'folder:bot', displayName: '员工', terminals: [], branch: '' },
        'editor.open': { opened: true }, 'statusBar.update': { ok: true }
      }
    })
    const launches: { worktreeSelector: string; prompt: string; id: string }[] = []
    const sent: string[] = []
    const opened: string[] = []
    const messages: { id: string; prompt: string; now?: boolean }[] = []
    const stops: string[] = []
    const failedStops = new Set<string>()
    const failedSends = new Set<string>()
    const children: OrchestrationWorkerRow[] = []
    const items: BotWorkItemSummary[] = []
    const reads: string[] = []
    const botQueries: string[] = []
    const calls = { worktrees: 0, bots: 0, catalog: 0, sessions: 0, workers: 0 }
    function child(dispatchId: string, overrides: Partial<OrchestrationWorkerRow> = {},
      bot: Partial<BotWorkItemSummary> | null = {}) {
      const w: OrchestrationWorkerRow = {
        dispatchId, runId: 'run-1', taskId: dispatchId + '-task', workerState: 'ready',
        dispatchStatus: 'dispatched', terminalState: 'running', coordinatedFrom: null, worktreeId: 'repo::' + a,
        sessionUuid: null, agent: 'codex', stageDetail: 'input_accepted', stageActivity: 'working',
        livenessVerdict: 'live', active: true, ...overrides
      }
      children.push(w)
      if (bot) items.push({ dispatchId, id: dispatchId, title: '检查 ' + dispatchId, agent: 'codex',
        state: 'working', workspace: '项目甲', startedAt: 1, source: { source: 'chat', title: '[项目甲] 派活' }, ...bot })
      return w
    }
    const rows: LiveAgentSessionRow[] = [
      { orcaSessionId: 'shared-home', agent: 'codex', title: '员工', workspace: '员工',
        lastAssistantMessage: '绝密主会话', state: 'working', updatedAt: Date.now() + 999999 }
    ]
    let poll!: () => Promise<void>
    let forcedId = ''
    const start = (targetHost = host) => mountWorker({
      deactivate: workerMod.deactivate,
      default: async (orca) => {
        const studio = await workerMod.activateStudio(orca, {
          stopOrchestrationWorker: async (dispatchId) => {
            stops.push(dispatchId)
            if (failedStops.has(dispatchId)) throw new Error('子任务停止失败')
            const child = children.find((w) => w.dispatchId === dispatchId && w.active)
            if (!child) return { ok: false, detail: '未找到' }
            child.active = false
            return { ok: true, detail: '已停止' }
          },
          fetchOrchestrationWorkers: async () => {
            calls.workers++
            return children.map((w) => ({ ...w }))
          },
          fetchBotWorkList: async (name) => {
            botQueries.push(name)
            return items.map((i) => ({ ...i }))
          },
          readWorkerSubtaskOutput: async (dispatchId) => {
            reads.push(dispatchId)
            return { ok: true, state: children.find((w) => w.dispatchId === dispatchId)?.active ? 'working' : 'done',
              text: '输出 ' + dispatchId, turns: [{ role: 'tool', text: 'shell ×3' }] }
          },
          launchStudioChatViaCli: async ({ worktreeSelector, prompt }) => {
            const id = forcedId || 'orca_session_id:scoped-' + launches.length
            launches.push({ id, prompt, worktreeSelector })
            rows.push({ orcaSessionId: id, agent: 'codex', state: 'working', title: '员工', updatedAt: Date.now() })
            return { delivered: true, detail: 'ok', sessionId: id }
          },
          sendToExistingSession: async (id, prompt, opts) => {
            sent.push(id)
            messages.push({ id, prompt, now: opts?.now })
            if (failedSends.has(id)) return { delivered: false, detail: '会话不可用' }
            return { delivered: true, detail: 'ok', steered: opts?.now === true }
          },
          fetchWorktreePs: async () => {
            calls.worktrees++
            return [{
              displayName: '另一个官方 Bot', path: path.join(root, 'other-home'),
              worktreeId: 'folder:external', addressWorktree: 'folder:external', botHome: true
            }]
          },
          fetchOfficialBots: async () => {
            calls.bots++
            return { bots: [], warning: null }
          },
          fetchAgentCatalog: async () => {
            calls.catalog++
            return { catalog: [], warning: null }
          },
          fetchRunningAgentSessions: async () => {
            calls.sessions++
            return rows.map((row) => ({ ...row }))
          },
          openOfficialBotChat: async (_, id) => {
            opened.push(String(id))
            return { opened: true, message: 'ok' }
          },
          fetchOfficialBotChatBySessionId: async () => ({
            id: 'shared-home', title: '员工', home: true, lastAsked: null,
            lastSaid: '绝密主会话', closed: false, lastActivityAt: Date.now() + 999999
          })
        })
        poll = studio.pollWorkingSeats
      }
    }, { host: targetHost })
    const worker = await start()
    const snap = (scopeKey: string) => worker.request('studio.snapshot', { scopeKey })
    const dispatch = (scopeKey: string, autoHandoff = false) => worker.request('studio.dispatchTask', {
      scopeKey, seatId: 'dev', prompt: scopeKey === A ? '甲的需求' : '乙的需求', autoHandoff
    })
    function finish(id: string, text: string) {
      Object.assign(rows.find((s) => s.orcaSessionId === id)!, {
        state: 'done', updatedAt: Date.now(), lastAssistantMessage: text
      })
    }
    const stored = () => host.data().storage.company_state_v1 as CompanyState
    const close = async () => {
      await worker.deactivate()
      await rm(root, { recursive: true, force: true })
    }
    return { a, b, A, B, home, root, worker, host, snap, dispatch, finish, launches, sent, opened,
      child, children, items, reads, botQueries, calls, rows, messages, stops, failedStops, failedSends,
      start, stored, close, poll: () => poll(), force: (id: string) => { forcedId = id } }
  }

  test('V6.3 轮询只记录一秒至不足一天的真实派活耗时', async () => {
    const f = await fixture()
    const originalNow = Date.now
    try {
      let now = originalNow()
      Date.now = () => now
      for (const elapsed of [999, 1000, 3210, 72000, 86400000]) {
        await f.dispatch(f.A)
        now += elapsed
        f.finish(f.launches[0].id, `汇报 ${elapsed}`)
        await f.poll()
        const report = (await f.snap(f.A)).state.meetingFeed?.find((m) => m.content === `汇报 ${elapsed}`)
        assert.equal(report?.kind, 'employee_report')
        assert.equal(report?.durationMs ?? null, elapsed >= 1000 && elapsed < 86400000 ? elapsed : null)
      }
    } finally {
      Date.now = originalNow
      await f.close()
    }
  })

  test('V6.3 转交历史回复只发送该条汇报并保留其他回复未读状态', async () => {
    const f = await fixture()
    try {
      for (const text of ['第一条独立结论', '第二条独立结论']) {
        await f.dispatch(f.A)
        f.finish(f.launches[0].id, text)
        await f.poll()
      }
      const reports = (await f.snap(f.A)).state.meetingFeed!.filter((m) => m.kind === 'employee_report')
      assert.equal(reports.length, 2)
      const { employeeForwardInput } = await import(new URL('../ui/office-views.js', import.meta.url).href)
      const result = await f.worker.request('studio.meetingForward', {
        scopeKey: f.A, ...employeeForwardInput(reports[0], 'dev', 'qa')
      })
      assert.ok(result.outcome.delivered)
      const sent = f.launches.at(-1)!.prompt
      assert.match(sent, /第一条独立结论/)
      assert.ok(!sent.includes('第二条独立结论') && !sent.includes('甲的需求'))
      const updated = result.snapshot.state.meetingFeed!.filter((m) => m.kind === 'employee_report')
      assert.deepEqual(updated.map((m) => [m.id, m.decisionState, m.unread]), [
        [reports[0].id, 'forwarded', false], [reports[1].id, 'pending', true]
      ])
      assert.ok(result.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.seat.hasUnreadReply)
    } finally { await f.close() }
  })

  test('V6.3 转交失败不清除未读或生成已转交记录', async () => {
    const f = await fixture('orca-bot', false, true)
    try {
      const scopeKey = f.A
      await f.worker.request('studio.dispatchTask', { scopeKey, seatId: 'qa', prompt: '核对结果' })
      f.finish(f.launches[0].id, '等待转交的汇报')
      await f.poll()
      const feed = (await f.snap(scopeKey)).state.meetingFeed!
      const message = feed.find((m) => m.kind === 'employee_report')!
      assert.ok(message.unread)
      const result = await f.worker.request('studio.meetingForward', {
        scopeKey, messageId: message.id, fromSeatId: 'qa', toSeatId: 'dev'
      })
      assert.equal(result.outcome.delivered, false)
      assert.deepEqual(result.snapshot.state.meetingFeed, feed)
    } finally { await f.close() }
  })

  test('V6.4 附件保留中文和安全扩展名，拒绝路径、设备名、空文件与超大文件', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'studio-files-'))
    try {
      const save = (fileName: string, mimeType = '', dataBase64 = 'data:;base64,YWJj') =>
        saveComposerAttachment({ workspaceRoot: root, fileName, mimeType, dataBase64 })
      for (const [name, mime, ext] of [['需求.MD', '', '.md'], ['配置.json', 'application/octet-stream', '.json'],
        ['日志.txt', '', '.txt'], ['文档', 'application/pdf', '.pdf'], ['数据.verylongextension', '', '.bin']]) {
        const file = await save(name, mime)
        assert.equal(file.kind, 'file')
        assert.equal(path.dirname(file.absPath), path.join(root, '.orca', 'studio-attachments'))
        assert.ok(path.basename(file.absPath).includes(name.slice(0, 2)))
        assert.equal(path.extname(file.absPath), ext)
        assert.equal(await readFile(file.absPath, 'utf8'), 'abc')
      }
      assert.equal((await save('图.JPG')).kind, 'image')
      assert.equal((await save('截图', 'image/png')).kind, 'image')
      for (const name of ['../越界.md', '..\\越界.md', 'C:\\绝对路径.txt', 'con.txt', 'PRN', 'aux.zip', 'nul.log', 'COM1.bak.txt', 'lpt9']) {
        await assert.rejects(save(name), /文件名无效/)
      }
      await assert.rejects(save('空.txt', '', ''), /文件内容为空/)
      await assert.rejects(save('大.zip', '', Buffer.alloc(16 * 1024 * 1024 + 1).toString('base64')), /16 MB/)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('V6.4 分块附件按项目与偏移校验，完整写入后不可复用，拒绝不完整文件', async () => {
    const f = await fixture()
    try {
      await f.snap(f.A)
      await f.snap(f.B)
      const data = Buffer.alloc(100 * 1024, 0x5a)
      data.write('测试')
      const encoded = data.toString('base64')
      const chunk = 56 * 1024
      const stage = (scopeKey: string, offset: number, uploadId?: string) =>
        f.worker.request('studio.stageAttachmentChunk', {
          scopeKey, offset, uploadId, dataBase64: encoded.slice(offset, offset + chunk)
        })
      const { uploadId } = await stage(f.A, 0)
      await assert.rejects(stage(f.B, chunk, uploadId), /传输失效/)
      await assert.rejects(stage(f.A, 0, uploadId), /传输失效/)
      assert.equal((await stage(f.A, chunk, uploadId)).uploadId, uploadId)
      const save = (scopeKey: string, id: string) => f.worker.request('studio.saveAttachment', {
        scopeKey, uploadId: id, size: data.length, dataBase64: encoded.slice(2 * chunk), fileName: '大文件.zip', mimeType: ''
      })
      await assert.rejects(save(f.B, uploadId), /传输失效/)
      const file = await save(f.A, uploadId)
      assert.ok((await readFile(file.absPath)).equals(data))
      await assert.rejects(save(f.A, uploadId), /传输失效/)
      await assert.rejects(save(f.A, (await stage(f.A, 0)).uploadId), /传输不完整/)
    } finally { await f.close() }
  })

  test('V6.4 会议室与单人派活支持仅附 Markdown，拒绝跨项目，混合附件和人事指令共用文件提示', async () => {
    const f = await fixture()
    try {
      const file = await f.worker.request('studio.saveAttachment', {
        scopeKey: f.A, dataBase64: 'YWJj', mimeType: '', fileName: '说明.md'
      })
      const image = await f.worker.request('studio.saveAttachment', {
        scopeKey: f.A, dataBase64: 'YWJj', mimeType: 'image/png', fileName: '截图.png'
      })
      const args = { scopeKey: f.A, prompt: '', attachments: [file] }
      const meeting = await f.worker.request('studio.meetingSend', { ...args, targetSeatIds: ['dev'] })
      assert.ok(meeting.delivered)
      const direct = await f.worker.request('studio.dispatchTask', { ...args, seatId: 'dev' })
      assert.ok(direct.outcome.delivered)
      for (const { prompt } of [f.launches[0], f.messages[0]]) {
        assert.ok(prompt.includes('请查看附带的文件并按要求处理'))
        assert.ok(prompt.includes('附带文件附件'))
        assert.ok(prompt.includes('说明.md · 3 B'))
        assert.ok(prompt.includes(file.absPath))
        assert.ok(!prompt.includes('附带图片附件'))
      }
      const seat = direct.snapshot.liveSeats.find((s) => s.seat.id === 'dev')!.seat
      const input = { seat, departmentName: '研发', homeDir: f.home, nextSeat: null, taskTitle: '测试', prompt: '检查' }
      const mixed = workerMod.buildDispatchPrompt({ ...input, attachments: [file, image] })
      assert.ok(mixed.includes('附带文件附件') && mixed.includes(image.absPath) && mixed.includes(file.absPath))
      assert.ok(workerMod.buildDispatchPrompt({ ...input, attachments: [image] }).includes('附带图片附件'))
      const addressed = await f.worker.request('studio.meetingSend', { ...args, prompt: '@员工 ' })
      assert.ok(addressed.delivered)
      assert.ok(f.messages.at(-1)!.prompt.includes('@员工 请查看附带的文件并按要求处理'))
      await f.worker.request('studio.delegateToSteward', { scopeKey: f.A, instruction: '', attachments: [file, image] })
      assert.ok(f.launches.at(-1)!.prompt.includes('附带文件附件'))
      await assert.rejects(f.worker.request('studio.dispatchTask', { ...args, scopeKey: f.B, seatId: 'dev' }), /其他项目的附件/)
      await assert.rejects(f.worker.request('studio.meetingSend', { ...args, scopeKey: f.B, targetSeatIds: ['dev'] }), /其他项目的附件/)
    } finally { await f.close() }
  })

  test('V6.2 安人事委派只在源项目记录指令和附件，不刷新 CLI', async () => {
    const f = await fixture()
    try {
      await f.snap(f.B)
      const before = structuredClone(f.stored().scopes![f.B])
      const calls = { ...f.calls }
      const file = await f.worker.request('studio.saveAttachment', {
        scopeKey: f.A, dataBase64: 'aW1hZ2U=', mimeType: 'image/png', fileName: '组织图.png'
      })
      const res = await f.worker.request('studio.delegateToSteward', {
        scopeKey: f.A, targetSeatId: 'dev', instruction: '  评估岗位  ', mode: 'general',
        attachments: [file]
      })
      assert.ok(res.outcome.delivered)
      assert.deepEqual(f.calls, calls)
      assert.deepEqual(f.stored().scopes![f.B], before)
      const hr = res.snapshot.liveSeats.find((s) => s.seat.roleId === 'hr')!.seat
      const feed = f.stored().scopes![f.A].meetingFeed
      assert.equal(feed.length, 1)
      const msg = feed[0]
      assert.match(msg.id, /^meeting_boss_hr_\w+_[a-z0-9]{4}$/)
      assert.equal(msg.kind, 'boss')
      assert.equal(msg.source, 'direct')
      assert.equal(msg.projectName, '项目甲')
      assert.equal(msg.scopeKey, f.A)
      assert.deepEqual(msg.targetSeatIds, [hr.id])
      assert.deepEqual(msg.targetNames, [hr.name])
      assert.equal(msg.content, `@${hr.name}（关于 员工） 评估岗位`)
      assert.deepEqual(msg.attachments, [{ name: file.name, absPath: file.absPath, kind: 'image' }])
      assert.equal(msg.unread, false)
      assert.equal(msg.decisionState, 'replied')
    } finally { await f.close() }
  })

  test('V6.2 大厅点名、全员和直聊的往返消息在员工页互通，重启后仍按人和项目隔离', async () => {
    const { filterSeatConversationMessages } = await import(new URL('../ui/office-views.js', import.meta.url).href)
    const f = await fixture()
    try {
      const scopeKey = f.A
      const meeting = (prompt: string) => f.worker.request('studio.meetingSend', { scopeKey, prompt, autoHandoff: false })
      const first = await meeting('@员工 看问题')
      assert.ok(first.delivered)
      const id = f.launches[0].id
      f.finish(id, '已定位')
      await f.poll()
      assert.ok((await meeting('@全员 同步')).delivered)
      f.finish(id, '已同步')
      await f.poll()
      assert.ok((await f.dispatch(scopeKey)).outcome.delivered)
      f.finish(id, '已修复')
      await f.poll()
      const check = (snap: Awaited<ReturnType<typeof f.snap>>) => {
        const thread = filterSeatConversationMessages(snap, 'dev')
        assert.deepEqual(thread.map((m: { content: string }) => m.content),
          ['@员工 看问题', '已定位', '@全员 同步', '已同步', '@员工 甲的需求', '已修复'])
        assert.deepEqual(thread.map((m: { source?: string }) => m.source).filter(Boolean), ['meeting', 'meeting', 'direct'])
        assert.deepEqual(filterSeatConversationMessages(snap, 'qa'), [thread[2]])
        assert.deepEqual(filterSeatConversationMessages(snap, 'missing'), [])
      }
      check(await f.snap(scopeKey))
      await f.worker.deactivate()
      const again = await f.start()
      try {
        check(await again.request('studio.snapshot', { scopeKey }))
        assert.deepEqual((await again.request('studio.snapshot', { scopeKey: f.B })).state.meetingFeed, [])
      } finally { await again.deactivate() }
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  test('V5.3.1 前后端点名一致，支持中文直连、分隔符、最长姓名且排除邮箱和英文长词', async () => {
    const views = await import(new URL('../ui/office-views.js', import.meta.url).href)
    const seats = ['程序', '程序员', 'Dev', 'UI设计师', 'example', '安人事'].map((name, i) =>
      ({ id: name, name, roleId: i === 5 ? 'hr' : 'custom', locked: i === 5 }))
    const check = (text: string, seatIds: string[], hasAll = false) => {
      const expected = { hasAll, seatIds }
      assert.deepEqual(workerMod.extractMeetingMentionTargets(text, seats), expected)
      assert.deepEqual(views.extractMentionedSeatIds(text, seats.map((seat) => ({ seat }))), expected)
    }
    for (const sep of '：:、；;()（）[]【】，。！？,!?') {
      check(`@程序员${sep}帮我查一下`, ['程序员'])
      check(`通知${sep}@程序员那我问你`, ['程序员'])
    }
    check('@程序员那我问你，@ui设计师 改一下；@DEV查下 @程序员', ['程序员', 'UI设计师', 'Dev'])
    check('user@example.com user@all.com @devfoo @dev_1 @alliance 前文@程序员', [])
    check('@安人事请看一下', ['安人事'])
    for (const text of ['@全员请同步', '【@ALL】', '@all请同步']) {
      check(text, seats.slice(0, -1).map((s) => s.id), true)
    }
  })

  test('V5.3.1 会议与停靠栏立即返回老板消息和工作态，后台仅查询派活的一个 Bot', async () => {
    const f = await fixture('orca-bot', false, false, 7)
    try {
      const baseline = { ...f.calls }
      const meeting = await f.worker.request('studio.meetingSend', { scopeKey: f.A, prompt: '@员工：看一下' })
      assert.deepEqual(meeting.deliveredSeatIds, ['dev'])
      assert.equal(meeting.snapshot.state.seats.filter((s) => s.bindingKind === 'orca-bot').length, 8)
      assert.equal(meeting.snapshot.state.meetingFeed?.at(-1)?.content, '@员工：看一下')
      assert.equal(meeting.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.liveStatus, 'working')
      assert.deepEqual(f.calls, baseline)
      const dock = await f.dispatch(f.A)
      assert.ok(dock.outcome.delivered)
      assert.equal(dock.snapshot.state.meetingFeed?.at(-1)?.kind, 'boss')
      assert.equal(dock.snapshot.state.meetingFeed?.at(-1)?.content, '@员工 甲的需求')
      assert.equal(dock.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.liveStatus, 'working')
      assert.deepEqual(f.calls, baseline)
      assert.deepEqual(f.botQueries, [])
      await f.poll()
      assert.deepEqual(f.botQueries, ['员工'])
      assert.deepEqual(f.calls, { ...baseline, sessions: baseline.sessions + 1, workers: baseline.workers + 1 })
    } finally { await f.close() }
  })

  test('V5.3.1 缺少目标的会议指令不会误发、写入会议记录或触发刷新', async () => {
    const f = await fixture()
    try {
      const before = await f.snap(f.A)
      const baseline = { ...f.calls }
      for (const prompt of ['请同步', 'user@all.com user@员工.cn', '@不存在']) {
        const res = await f.worker.request('studio.meetingSend', { scopeKey: f.A, prompt })
        assert.equal(res.delivered, false)
        assert.match(res.detail, /请先点选上方 @员工/)
        assert.deepEqual(res.snapshot.state.meetingFeed, before.state.meetingFeed)
      }
      assert.deepEqual(f.calls, baseline)
      assert.equal(f.launches.length + f.sent.length, 0)
      assert.deepEqual((await f.snap(f.A)).state.meetingFeed, before.state.meetingFeed)
    } finally { await f.close() }
  })

  test('V5.3.1 会议派发失败返回具体原因，部分成功时标明未送达员工', async () => {
    const f = await fixture('orca-bot', false, true)
    try {
      const failed = await f.worker.request('studio.meetingSend', { scopeKey: f.A, prompt: '@员工帮忙看下' })
      assert.equal(failed.delivered, false)
      assert.deepEqual(failed.failedSeatIds, ['dev'])
      assert.match(failed.detail, /员工.*拒绝回退/)
      const partial = await f.worker.request('studio.meetingSend', { scopeKey: f.A, prompt: '@全员请同步' })
      assert.deepEqual(partial.deliveredSeatIds, ['qa'])
      assert.deepEqual(partial.failedSeatIds, ['dev'])
      assert.match(partial.detail, /质检.*派发失败.*员工/)
      assert.equal(f.launches.length, 1)
    } finally { await f.close() }
  })

  test('V5.3.1 委派安人事、会议转交和交接均不等待 CLI 刷新', async () => {
    const f = await fixture()
    try {
      const scopeKey = f.A
      const baseline = { ...f.calls }
      const hr = await f.worker.request('studio.delegateToSteward', { scopeKey, instruction: '同步安排', mode: 'general' })
      assert.ok(hr.outcome.delivered)
      const forward = await f.worker.request('studio.meetingForward', {
        scopeKey, fromSeatId: 'qa', toSeatId: 'dev', summary: '检查结果'
      })
      assert.ok(forward.outcome.delivered)
      const handoff = await f.worker.request('studio.handoffOutput', { scopeKey, fromSeatId: 'dev', summary: '请接手' })
      assert.ok(handoff.outcome.delivered)
      assert.deepEqual(f.calls, baseline)
      assert.deepEqual(f.botQueries, [])
    } finally { await f.close() }
  })

  test('V5.3.1 目录缓存 60 秒，手动刷新强制更新，每位 Bot 派活窗口独立到期', async () => {
    const f = await fixture('orca-bot', false, false, 1)
    const originalNow = Date.now
    try {
      let now = originalNow()
      Date.now = () => now
      await f.dispatch(f.A)
      now += 30000
      await f.worker.request('studio.dispatchTask', { scopeKey: f.A, seatId: 'idle-0', prompt: '另一项' })
      await f.poll()
      assert.deepEqual(f.botQueries, ['员工', '空闲0'])
      assert.equal(f.calls.catalog, 1)
      now += 31000
      await f.poll()
      assert.equal(f.calls.catalog, 2)
      now += 30000
      f.botQueries.length = 0
      await f.poll()
      assert.deepEqual(f.botQueries, ['空闲0'])
      assert.equal(f.calls.catalog, 2)
      await f.worker.request('studio.snapshot', { scopeKey: f.A, refreshCli: true })
      assert.equal(f.calls.catalog, 3)
      assert.equal(f.calls.worktrees, 3)
      assert.equal(f.calls.bots, 3)
    } finally {
      Date.now = originalNow
      await f.close()
    }
  })

  test('V5.3 预览清理 Markdown，保留原始完整交付与字符边界', async () => {
    const f = await fixture()
    try {
      const parent = (await f.dispatch(f.A)).outcome.sessionId!
      const reply = ['## 结果', '### **完成** __检查__', '> - `code` [说明](https://example.com)',
        '| a | b |', '|:---|---:|', '| *内容* | ~~旧~~ |', '---', '***', '___',
        '```js', 'const x = 1', '```', '```ts', 'x'.repeat(120), '```'].join('\n')
      f.finish(parent, reply)
      await f.poll()
      const dev = (await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(dev.lastOutputFull, reply)
      assert.equal(dev.lastOutputPreview, '结果 完成 检查 code 说明 a b 内容 旧 const x = 1 [代码片段]')
      assert.equal(workerMod.stripMarkdownForPreview('🌱🌱🌱🌱', 3), '🌱🌱…')
    } finally { await f.close() }
  })

  test('V5.3 官方 Bot 与独立员工只向忙碌的项目专属会话实时插话', async () => {
    for (const kind of ['orca-bot', 'studio-agent'] as const) {
      const f = await fixture(kind)
      try {
        const parent = (await f.dispatch(f.A)).outcome.sessionId!
        f.child('ctx_live', { coordinatedFrom: parent }, kind === 'orca-bot' ? {} : null)
        f.child('ctx_foreign', { worktreeId: 'repo::' + f.b })
        await f.poll()
        const steering = await f.dispatch(f.A)
        assert.equal(steering.outcome.steered, true)
        assert.ok(steering.outcome.detail.includes('实时插话'))
        assert.equal(f.messages[0].id, parent)
        assert.equal(f.messages[0].now, true)
        assert.ok(f.messages[0].prompt.includes('ctx_live'))
        assert.ok(f.messages[0].prompt.includes('worker-stop --environment local --dispatch'))
        assert.ok(!f.messages[0].prompt.includes('ctx_foreign'))
        f.children[0].active = false
        f.finish(parent, '已完成纠偏')
        await f.poll()
        await f.dispatch(f.A)
        assert.ok(!f.messages[1].now)
        assert.ok(!f.messages[1].prompt.includes('ctx_live'))
      } finally { await f.close() }
    }
  })

  test('V6.4 强停项目甲的所有子任务并请求主聊天停止，禁用交接且不影响乙', async () => {
    const f = await fixture()
    try {
      const a = (await f.dispatch(f.A, true)).outcome.sessionId!
      const b = (await f.dispatch(f.B, true)).outcome.sessionId!
      f.child('a1', { coordinatedFrom: a })
      f.child('a2', { coordinatedFrom: a })
      f.child('b1', { coordinatedFrom: b, worktreeId: 'repo::' + f.b, runId: 'other' },
        { workspace: '项目乙', source: { source: 'chat', title: '[项目乙] 派活' } })
      await f.poll()
      const denied = await f.worker.request('studio.stopSubtask', { scopeKey: f.B, dispatchId: 'a1', seatId: 'dev' })
      assert.equal(denied.ok, false)
      assert.ok(denied.message.includes('隔离'))
      assert.deepEqual(f.stops, [])
      const result = await f.worker.request('studio.stopEmployeeWork', { scopeKey: f.A, seatId: 'dev' })
      assert.equal(result.ok, true)
      assert.equal(result.stoppedSubtasks, 2)
      assert.equal(result.steeredParent, true)
      assert.deepEqual(f.stops, ['a1', 'a2'])
      assert.deepEqual(f.sent, [a])
      assert.equal(f.messages[0].now, true)
      assert.ok(f.messages[0].prompt.includes('[项目甲] 【老板紧急终止指令】'))
      assert.ok(f.messages[0].prompt.includes('强停 2 个子任务'))
      assert.equal(f.stored().scopes![f.A].seatRuntime.dev.pendingAutoHandoffOverride, false)
      assert.equal(f.stored().scopes![f.B].seatRuntime.dev.pendingAutoHandoffOverride, true)
      assert.equal(result.requiresManualStop, true)
      assert.equal(result.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.stopRequested, true)
      assert.match(result.message, /强停 2 个子任务.*发送停止请求.*已禁自动交接.*去原对话停/)
      assert.ok(!result.message.includes('老板已终止'))
      assert.ok(result.snapshot.state.meetingFeed?.some((m) => m.kind === 'system' && m.content === result.message))
      assert.equal(result.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.activeSubtaskCount, 0)
      const other = await f.snap(f.B)
      assert.equal(other.liveSeats.find((s) => s.seat.id === 'dev')?.activeSubtaskCount, 1)
      assert.ok(!other.state.meetingFeed?.some((m) => m.content.includes('终止')))
      f.finish(a, '已终止\n[[HANDOFF:质检|不要交接]]')
      await f.poll()
      // A queued stop can produce two replies, the old turn and a later acknowledgement.
      f.finish(a, '确认已停止')
      await f.poll()
      assert.equal(f.launches.length, 2)
      assert.deepEqual(f.sent, [a])
      await f.dispatch(f.A, true)
      f.finish(a, '新任务已完成')
      await f.poll()
      assert.equal(f.launches.length, 3)
    } finally { await f.close() }
  })

  test('V6.4 同回合重复停止只发送一次指令并写一次系统条，新派活重置标记', async () => {
    const f = await fixture()
    try {
      const id = (await f.dispatch(f.A)).outcome.sessionId!
      const stop = () => f.worker.request('studio.stopEmployeeWork', { scopeKey: f.A, seatId: 'dev' })
      const [first, again] = await Promise.all([stop(), stop()])
      assert.equal(first.requiresManualStop, true)
      assert.equal(again.ok, false)
      assert.equal(again.stoppedSubtasks, 0)
      assert.equal(again.steeredParent, false)
      assert.equal(again.requiresManualStop, true)
      assert.equal(again.alreadyRequested, true)
      assert.equal(f.messages.length, 1)
      assert.equal(again.snapshot.state.meetingFeed?.filter((m) => m.kind === 'system').length, 1)
      f.finish(id, '已停止')
      await f.poll()
      const next = await f.dispatch(f.A)
      f.rows.find((r) => r.orcaSessionId === id)!.state = 'working'
      assert.equal(next.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.stopRequested, false)
      assert.equal((await stop()).steeredParent, true)
      assert.equal(f.messages.filter((m) => m.prompt.includes('老板紧急终止指令')).length, 2)
    } finally { await f.close() }
  })

  test('V6.4 停止请求发送失败时提示原因和手动入口，保留交接拦截且不重复发送', async () => {
    const f = await fixture()
    try {
      const id = (await f.dispatch(f.A, true)).outcome.sessionId!
      f.failedSends.add(id)
      const stop = () => f.worker.request('studio.stopEmployeeWork', { scopeKey: f.A, seatId: 'dev' })
      const result = await stop()
      assert.equal(result.ok, false)
      assert.equal(result.requiresManualStop, true)
      assert.match(result.message, /发送停止请求失败.*会话不可用.*去原对话停/)
      const seat = result.snapshot.liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(seat.stopRequested, true)
      assert.equal(seat.stopRequestDelivered, false)
      assert.equal(seat.seat.pendingAutoHandoffOverride, false)
      assert.match((await stop()).message, /未确认送达/)
      assert.deepEqual(f.sent, [id])
    } finally { await f.close() }
  })

  test('V6.4 仅强停子任务时不唤醒已结束的主聊天', async () => {
    const f = await fixture()
    try {
      const parent = (await f.dispatch(f.A)).outcome.sessionId!
      f.finish(parent, '主聊天已完成')
      // The CLI already knows the turn ended, even before the first status poll.
      f.child('remaining', { coordinatedFrom: parent })
      const res = await f.worker.request('studio.stopEmployeeWork', { scopeKey: f.A, seatId: 'dev' })
      assert.equal(res.requiresManualStop, false)
      assert.equal(res.stoppedSubtasks, 1)
      assert.match(res.message, /已强停.*1 个子任务/)
      assert.deepEqual(f.sent, [])
    } finally { await f.close() }
  })

  test('V5.3 子任务停止异常后继续停止其余任务并准确报告失败数', async () => {
    const f = await fixture()
    try {
      const parent = (await f.dispatch(f.A, true)).outcome.sessionId!
      f.child('first')
      f.child('second')
      f.failedStops.add('first')
      const result = await f.worker.request('studio.stopEmployeeWork', { scopeKey: f.A, seatId: 'dev' })
      assert.equal(result.ok, false)
      assert.equal(result.stoppedSubtasks, 1)
      assert.ok(result.message.includes('1 个子任务停止失败'))
      assert.deepEqual(f.stops, ['first', 'second'])
      assert.deepEqual(f.sent, [parent])
      assert.equal(f.stored().scopes![f.A].seatRuntime.dev.pendingAutoHandoffOverride, false)
    } finally { await f.close() }
  })

  test('V5.3 单独停止需要匹配活跃子任务和员工，不能使用历史记录', async () => {
    const f = await fixture()
    try {
      await f.dispatch(f.A)
      f.child('only')
      f.child('other')
      await f.poll()
      const stop = (seatId?: string) => f.worker.request('studio.stopSubtask', {
        scopeKey: f.A, dispatchId: 'only', seatId
      })
      assert.equal((await stop('qa')).ok, false)
      const result = await stop('dev')
      assert.equal(result.stopped, true)
      assert.ok(result.snapshot.state.meetingFeed?.some((m) => m.kind === 'system' && m.content.includes('检查 only')))
      assert.equal((await stop()).stopped, false)
      assert.deepEqual(f.stops, ['only'])
      assert.equal(f.children[1].active, true)
      assert.deepEqual(f.sent, [])
    } finally { await f.close() }
  })

  test('V5.2 并行子任务保持工作中，拒绝共享 Home、其他项目路径和来源', async () => {
    const f = await fixture()
    try {
      await f.snap(f.B)
      await f.poll()
      assert.deepEqual(f.botQueries, [])
      const parent = (await f.dispatch(f.A)).outcome.sessionId!
      f.finish(parent, '已启动 2 个并行子任务')
      f.child('ctx_sub_2', {}, { startedAt: 2, idle: true })
      f.child('ctx_sub_1', {}, { progressNote: '正在核对变更', waitsOnBackground: true })
      f.child('secret_home', {}, { source: { source: 'chat', title: 'Home' } })
      f.child('secret_b', { worktreeId: 'repo::' + f.b })
      f.child('secret_other', {}, { source: { source: 'chat', title: '项目乙：派活' } })
      await f.poll()
      const a = (await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(a.liveStatus, 'working')
      assert.equal(a.activeSubtaskCount, 2)
      assert.ok(a.liveBubbleText.includes('2 个子任务'))
      assert.deepEqual(a.activeSubtasks?.map((t) => [t.title, t.activityText, t.stateLabel]), [
        ['检查 ctx_sub_1', '正在核对变更', '后台任务运行中'], ['检查 ctx_sub_2', 'shell ×3', '等待确认']
      ])
      assert.deepEqual(f.reads, ['ctx_sub_2'])
      const snapB = await f.snap(f.B)
      const b = snapB.liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(b.liveStatus, 'idle')
      assert.equal(b.activeSubtaskCount, 0)
      assert.deepEqual(b.busyInOtherScopes, ['项目甲'])
      assert.ok(!JSON.stringify(snapB).includes('ctx_sub_'))
    } finally { await f.close() }
  })

  test('V5.2 中间汇报与显式对接均不提前交接，最终回复只派一次', async () => {
    const f = await fixture()
    try {
      const parent = (await f.dispatch(f.A, true)).outcome.sessionId!
      const first = f.child('ctx_sub_1')
      const second = f.child('ctx_sub_2')
      f.finish(parent, '已启动整改子任务\n[[HANDOFF:质检|中途请勿派发]]')
      await f.poll()
      first.active = false
      await f.poll()
      const interim = await f.snap(f.A)
      assert.equal(interim.state.meetingFeed?.filter((m) => m.content === '已启动整改子任务').length, 1)
      assert.equal(interim.liveSeats.find((s) => s.seat.id === 'dev')?.seat.pendingAutoHandoffOverride, true)
      assert.equal(f.launches.length, 1)
      second.active = false
      await f.poll()
      assert.equal(f.launches.length, 1)
      f.finish(parent, '整改完成')
      await f.poll()
      await f.poll()
      const after = (await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(after.seat.pendingAutoHandoffOverride, null)
      assert.notEqual(after.liveStatus, 'working')
      assert.equal(f.launches.length, 2)
      assert.ok(f.launches[1].prompt.includes('整改完成') && !f.launches[1].prompt.includes('中途请勿派发'))
    } finally { await f.close() }
  })

  test('V5.2 子任务进程读取按项目隔离，刚结束的进程只允许原项目刷新', async () => {
    const f = await fixture()
    try {
      const dispatchId = 'ctx_sub_1'
      const task = f.child(dispatchId, {}, { progressNote: '处理中' })
      const read = (scopeKey: string) => f.worker.request('studio.readSubtaskOutput', { scopeKey, dispatchId, seatId: 'dev' })
      await f.poll()
      const result = await read(f.A)
      assert.ok(result.ok)
      assert.equal(result.text, '输出 ctx_sub_1')
      assert.deepEqual(result.turns, [{ role: 'tool', text: 'shell ×3' }])
      assert.equal((await read(f.B)).ok, false)
      task.active = false
      await f.poll()
      assert.equal((await read(f.A)).state, 'done')
      assert.equal((await read(f.B)).ok, false)
      assert.deepEqual(f.reads, [dispatchId, dispatchId])
      assert.equal(f.botQueries.length, 1)
    } finally { await f.close() }
  })

  test('V5.2 studio-agent 与同批协助任务按会话归属，每轮只抽样四项', async () => {
    const f = await fixture('studio-agent')
    try {
      const parent = (await f.dispatch(f.A, false)).outcome.sessionId!
      const other = (await f.dispatch(f.B)).outcome.sessionId!
      f.finish(parent, '已启动检查')
      f.child('one', { coordinatedFrom: parent, sessionUuid: 'helper' }, null)
      f.rows.push({ orcaSessionId: 'helper', agent: 'codex', state: 'blocked', title: '等待权限' })
      for (let i = 0; i < 5; i++) f.child('helper-' + i, {}, null)
      f.child('other', { coordinatedFrom: other }, null)
      await f.poll()
      const a = (await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(a.activeSubtaskCount, 6)
      assert.equal(a.activeSubtasks?.find((s) => s.title === '等待权限')?.state, 'waiting')
      assert.equal(f.reads.length, 4)
      await f.poll()
      assert.equal(new Set(f.reads).size, 6)
      assert.ok(!f.reads.includes('other'))
      f.children[0].active = false
      await f.poll()
      assert.equal((await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')?.activeSubtaskCount, 5)
      for (const child of f.children) child.active = false
      f.finish(parent, '检查完成\n[[HANDOFF:质检|只汇报老板]]')
      await f.poll()
      assert.equal(f.launches.length, 2)
    } finally { await f.close() }
  })

  test('V5.2 独立工作树和 Bot 工作目录需要专属聊天，来源更正为 Home 后撤销读取', async () => {
    const f = await fixture()
    try {
      f.child('external', { worktreeId: 'repo::' + path.join(f.root, 'branch') }, { progressNote: '已启动' })
      f.child('scoped', { worktreeId: f.home }, { progressNote: '进行中' })
      f.child('unknown', { worktreeId: f.home }, { source: { source: 'chat', title: null } })
      f.child('wrong', { worktreeId: null }, { workspace: '项目乙' })
      await f.poll()
      const dev = (await f.snap(f.A)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(dev.activeSubtaskCount, 2)
      assert.equal(dev.liveStatus, 'working')
      f.items[0].source = { source: 'chat', title: 'Home' }
      await f.poll()
      f.children[0].active = false
      await f.poll()
      const res = await f.worker.request('studio.readSubtaskOutput', { scopeKey: f.A, dispatchId: 'external' })
      assert.equal(res.ok, false)
      assert.deepEqual(f.reads, [])
    } finally { await f.close() }
  })

  test('V5.2 解析工作树、终态、会话和工具步骤', () => {
    assert.equal(extractWorktreePath('folder:a', [{ addressWorktree: 'folder:a', displayName: '目录', path: '/a' }]), '/a')
    assert.equal(extractWorktreePath('id::/b', []), '/b')
    assert.equal(parseEndpointSessionUuid('structured:ABC'), 'abc')
    assert.equal(isOrchestrationWorkerActive({ projection: { liveness: { verdict: 'exited' } } }), false)
    assert.equal(isOrchestrationWorkerActive({ dispatchStatus: 'cancelled' }), false)
    assert.equal(isOrchestrationWorkerActive({ terminalState: 'released' }), false)
    const parsed = parseWorkerTranscript({ status: { worker: 'ready' }, transcript: { messages: [
      { role: 'user', blocks: [{ type: 'text', text: '问题' }] },
      { role: 'assistant', blocks: [{ type: 'tool-call', name: 'shell' }, { type: 'tool-result' }] },
      { role: 'assistant', blocks: [{ type: 'tool-call', name: 'shell' }, { type: 'tool-call', name: 'read', state: 'running' }] },
      { role: 'assistant', blocks: [{ type: 'text', text: '进度' }] }
    ] } })
    assert.equal(parsed.state, 'working')
    assert.equal(parsed.turns[1].text, 'shell ×2 · read…')
    assert.equal(parsed.text, '进度')
    assert.equal(parseWorkerTranscript({ projection: { stage: { detail: 'settled' } } }).state, 'done')
  })

  for (const kind of ['orca-bot', 'studio-agent'] as const) {
    test(kind + ' 同员工双项目并发、精确轮询、单次交接与续聊互不干扰', async () => {
      const f = await fixture(kind)
      try {
        const { A, B, worker } = f
        const [first, second] = await Promise.all([f.dispatch(A, true), f.dispatch(B, false)])
        const idA = first.outcome.sessionId!
        const idB = second.outcome.sessionId!
        assert.ok(idA && idB)
        assert.notEqual(idA, idB)
        assert.deepEqual(f.sent, [])
        assert.equal(f.launches.length, 2)
        for (const [id, key, dir, forbidden] of [[idA, A, f.a, f.b], [idB, B, f.b, f.a]]) {
          const launch = f.launches.find((row) => row.id === id)!
          assert.equal(launch.worktreeSelector, kind === 'orca-bot' ? 'folder:bot' : 'path:' + dir)
          assert.ok(launch.prompt.includes('⚠️ 项目隔离红线'))
          assert.ok(launch.prompt.includes(key) && launch.prompt.includes('项目根目录：' + dir))
          assert.ok(!launch.prompt.includes('项目根目录：' + f.home) && !launch.prompt.includes(forbidden))
          assert.ok(launch.prompt.includes('严禁写入共享 MEMORY.md'))
        }
        const before = await f.snap(A)
        assert.deepEqual(before.liveSeats.find((l) => l.seat.id === 'dev')?.busyInOtherScopes, ['项目乙'])
        assert.equal(before.state.scopes, undefined)
        assert.equal(f.stored().seats.find((s) => s.id === 'dev')?.activeSessionId, undefined)
        f.finish(idB, '乙的私有输出')
        const prevPosts = worker.posts.length
        await f.poll()
        const postKeys = worker.posts.slice(prevPosts).map((p) => (p.payload as { scopeKey: string }).scopeKey)
        assert.deepEqual(postKeys, [B])
        const sa = await f.snap(A)
        const sb = await f.snap(B)
        assert.equal(sa.meetingUnreadCount, 0)
        assert.equal(sb.meetingUnreadCount, 1)
        assert.equal(sb.liveSeats.find((l) => l.seat.id === 'dev')?.lastOutputFull, '乙的私有输出')
        assert.equal(sb.state.meetingFeed?.at(-1)?.scopeKey, B)
        assert.equal(sa.liveSeats.find((l) => l.seat.id === 'dev')?.lastOutputFull, null)
        assert.ok(!JSON.stringify(sa).includes('乙的私有输出'))
        assert.ok(!JSON.stringify(sa).includes('绝密主会话'))
        const output = await worker.request('studio.readEmployeeOutput', { scopeKey: A, seatId: 'dev' })
        assert.equal(output.ok, false)
        assert.equal((await worker.request('studio.meetingSyncReports', { scopeKey: A })).addedCount, 0)
        f.finish(idA, '甲的私有输出')
        await f.poll()
        const after = await f.snap(A)
        assert.equal(after.meetingUnreadCount, 1)
        assert.equal(after.state.meetingFeed?.at(-1)?.kind, 'handoff')
        assert.ok(after.state.meetingFeed?.every((msg) => msg.scopeKey === A))
        assert.equal(f.launches[2].worktreeSelector, 'path:' + f.a)
        assert.ok(f.launches[2].prompt.includes('甲的私有输出') && !f.launches[2].prompt.includes('乙的私有输出'))
        const unchanged = await f.snap(B)
        assert.deepEqual(unchanged.state, sb.state)
        assert.equal(unchanged.companyRevision, before.companyRevision)
        await f.dispatch(B)
        assert.deepEqual(f.sent, [idB])
      } finally { await f.close() }
    })
  }

  test('文件、图片与同一员工的两份项目记忆物理隔离，全局记忆保持原样', async () => {
    const f = await fixture()
    try {
      const { worker, A, B } = f
      await worker.request('studio.saveEmployeeMemory', { seatId: 'dev', target: 'global', memoryMd: '通用规范' })
      const paths = []
      for (const [scopeKey, dir, label] of [[A, f.a, '甲'], [B, f.b, '乙']]) {
        await writeFile(path.join(dir, label + '-target.ts'), label, 'utf8')
        const files = await worker.request('studio.searchWorkspaceFiles', { scopeKey, seatId: 'dev', query: 'target' })
        assert.equal(files.rootPath, dir)
        assert.deepEqual(files.files.map((x) => x.name), [label + '-target.ts'])
        const image = await worker.request('studio.saveAttachment', {
          scopeKey, dataBase64: 'aW1hZ2U=', mimeType: 'image/png', fileName: '图.png'
        })
        assert.equal(path.dirname(image.absPath), path.join(dir, '.orca', 'studio-attachments'))
        assert.equal(await readFile(image.absPath, 'utf8'), 'image')
        await assert.rejects(worker.request('studio.dispatchTask', {
          scopeKey: scopeKey === A ? B : A, seatId: 'dev', prompt: '跨项目图片', attachments: [image]
        }), /其他项目的附件/)
        await worker.request('studio.saveEmployeeMemory', { scopeKey, seatId: 'dev', target: 'project', memoryMd: label + '的长期记忆' })
        const data = await worker.request('studio.readEmployeeMemory', { scopeKey, seatId: 'dev' })
        assert.equal(data.memoryMd.trim(), '通用规范')
        assert.equal(data.projectMemoryMd, label + '的长期记忆')
        assert.equal(path.dirname(data.projectMemoryPath!), path.join(f.home, 'memory', 'projects'))
        paths.push(data.projectMemoryPath!)
      }
      assert.notEqual(paths[0], paths[1])
      assert.equal(await readFile(paths[0], 'utf8'), '甲的长期记忆')
      assert.equal(await readFile(paths[1], 'utf8'), '乙的长期记忆')
      await f.dispatch(A)
      assert.ok(f.launches[0].prompt.includes('甲的长期记忆') && !f.launches[0].prompt.includes('乙的长期记忆'))
      assert.equal((await readFile(path.join(f.home, 'MEMORY.md'), 'utf8')).trim(), '通用规范')
    } finally { await f.close() }
  })

  test('忽略焦点 Bot Home，兼容 v1 大厅并按指定工作区升级 v2 锚点', async () => {
    const f = await fixture()
    try {
      const { A, B, worker, host } = f
      const resolved = await worker.request('studio.resolveScope', { followFocusedWorkspace: true })
      assert.equal(resolved.scopeKey, A)
      const snap = await worker.request('studio.snapshot', { scopeHint: { workspace: '项目乙' } })
      assert.equal(snap.scopeKey, B)
      assert.equal(snap.projects.length, 2)
      assert.equal(snap.liveSeats.find((l) => l.seat.id === 'dev')?.liveStatus, 'idle')
      assert.equal((await worker.request('studio.openHall', { workspaceId: 'folder:bot' })).opened, false)
      const opened = await worker.request('studio.openHall', {})
      assert.equal(opened.opened, true, opened.message)
      const hall = path.join(f.b, '.orca', 'company-hall.company-studio.json')
      await mkdir(path.dirname(hall), { recursive: true })
      await writeFile(hall, JSON.stringify({ schema: 'company-studio/v1', workspace: '项目乙' }), 'utf8')
      await worker.request('studio.openHall', { scopeKey: B })
      const anchor = JSON.parse(await readFile(hall, 'utf8'))
      assert.equal(anchor.schema, 'company-studio/v2')
      assert.equal(anchor.scopeKey, B)
      assert.equal(anchor.workspacePath, f.b)
      assert.deepEqual(host.callsOf('editor.open').map((x) => (x as {workspaceId: string}).workspaceId), ['wsA', 'wsB'])
      assert.equal((await worker.request('studio.snapshot', { scopeHint: anchor })).scopeKey, B)
      await assert.rejects(f.snap(workerMod.makeWorkspaceScopeKey(f.home)), /Bot Home/)
      assert.equal(workerMod.makeWorkspaceScopeKey(f.a + path.sep), A)
      assert.equal((await worker.request('studio.resolveScope', {
        scopeHint: { workspacePath: path.join(f.root, 'unlisted') }
      })).scopeKey, workerMod.makeWorkspaceScopeKey(path.join(f.root, 'unlisted')))
    } finally { await f.close() }
  })

  test('V1 无损迁移且重启幂等，清除官方 Home 句柄并保留独立员工会话', async () => {
    const f = await fixture('orca-bot', true)
    try {
      const state = f.stored()
      assert.equal(state.version, 2)
      assert.equal(state.companyRevision, 1)
      const dev = state.seats.find((s) => s.id === 'dev')!
      assert.equal(dev.botHomePath, f.home)
      assert.equal(dev.botFolderWorkspaceId, 'folder:bot')
      assert.equal(dev.workspacePath, undefined)
      assert.equal(dev.projectId, undefined)
      const scope = state.scopes![f.A]
      assert.equal(scope.seatRuntime.dev.sessionId, null)
      assert.equal(scope.seatRuntime.dev.lastReplyText, '原始汇报')
      assert.equal(scope.seatRuntime.qa.sessionId, 'orca_session_id:old-qa')
      assert.deepEqual(scope.meetingFeed.map((m) => m.content), ['原始汇报'])
      assert.equal(scope.meetingFeed[0].scopeKey, f.A)
      assert.equal(scope.runs[0].id, 'old-run')
      assert.equal((await f.snap(f.B)).state.runs.length, 0)
      assert.equal((await f.snap(f.B)).meetingUnreadCount, 0)
      const prior = f.stored()
      await f.worker.deactivate()
      const again = await f.start()
      try {
        assert.deepEqual(f.stored(), prior)
        assert.equal((await again.request('studio.snapshot', { scopeKey: f.A })).meetingUnreadCount, 1)
      } finally { await again.deactivate() }
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  test('无会话时不能误开，跨作用域 UUID 复用被拒绝，官方 Bot 只打开指定对话', async () => {
    const f = await fixture()
    try {
      const { worker, A, B } = f
      const first = await f.dispatch(A)
      const id = first.outcome.sessionId!
      assert.equal((await worker.request('studio.openEmployeeChat', { scopeKey: B, seatId: 'dev' })).opened, false)
      await worker.request('studio.openEmployeeChat', { scopeKey: A, seatId: 'dev' })
      assert.deepEqual(f.opened, [id])
      f.force('structured-agent-session-' + normalizeSessionUuid(id) + ':suffix')
      const second = await f.dispatch(B)
      assert.equal(second.outcome.delivered, false)
      assert.equal(f.stored().scopes![B].seatRuntime.dev.sessionId, null)
      assert.ok(worker.logs.some((line) => line.includes('拒绝跨作用域')))
      const changed = await worker.request('studio.saveCompanyName', { scopeKey: B, companyName: '新公司' })
      assert.equal(changed.companyRevision, first.snapshot.companyRevision + 1)
      assert.equal((await f.snap(A)).state.companyName, '新公司')
    } finally { await f.close() }
  })

  test('缺少 Bot folder 时强制拒绝，绝不调用共享 Home 或启动普通项目会话', async () => {
    const f = await fixture('orca-bot', false, true)
    try {
      const result = await f.dispatch(f.A)
      assert.equal(result.outcome.delivered, false)
      assert.match(result.outcome.detail, /拒绝回退/)
      const bridge = await dispatchToOfficialBotScoped({
        botName: '员工', botFolderWorkspaceId: null, subject: '工作', body: '测试',
        launchFn: async () => assert.fail('unexpected launch'), sendFn: async () => assert.fail('unexpected send')
      })
      assert.equal(bridge.delivered, false)
      assert.equal(f.launches.length + f.sent.length, 0)
    } finally { await f.close() }
  })

  test('相同 UUID 的历史冲突保留最早归属并清空冲突方，隔离独立工作树', async () => {
    const f = await fixture()
    try {
      await f.dispatch(f.A)
      await f.dispatch(f.B)
      const stored = f.stored()
      const a = stored.scopes![f.A].seatRuntime.dev
      const b = stored.scopes![f.B].seatRuntime.dev
      a.sessionCreatedAt = 200
      b.sessionCreatedAt = 100
      a.sessionId = b.sessionId
      a.lastReplyText = '冲突记录'
      await f.worker.deactivate()
      const host = mockHost({
        settings: { employeesRoot: path.join(f.root, 'employees') },
        storage: JSON.parse(JSON.stringify({ company_state_v1: stored })),
        results: {
          'workspace.list': { workspaces: [f.a, f.b].map((dir, idx) => ({
            id: 'worktree' + idx, name: '同名', path: dir, projectId: 'same-repo',
            kind: 'worktree', hostId: 'local', branch: 'branch' + idx
          })), truncated: false },
          'project.list': { projects: [], truncated: false }, 'workspace.readContext': null,
          'statusBar.update': { ok: true }
        }
      })
      const next = await f.start(host)
      try {
        const snap = await next.request('studio.snapshot', { scopeKey: f.A })
        assert.equal(snap.activeScope.projectId, 'same-repo')
        assert.equal(snap.liveSeats.find((l) => l.seat.id === 'dev')?.scopedSessionId, null)
        assert.ok(!JSON.stringify(snap).includes('冲突记录'))
        const other = await next.request('studio.snapshot', { scopeKey: f.B })
        assert.equal(other.liveSeats.find((l) => l.seat.id === 'dev')?.scopedSessionId, b.sessionId)
        assert.notEqual(buildProjectMemorySlug(f.A, '同名'), buildProjectMemorySlug(f.B, '同名'))
        assert.ok(next.logs.some((line) => line.includes('拒绝跨作用域')))
      } finally { await next.deactivate() }
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  test('安人事的组织变更全公司可见，回执和语音只归属源项目', async () => {
    const f = await fixture()
    try {
      const { A, B, worker } = f
      for (const scopeKey of [A, B]) {
        const res = await worker.request('studio.delegateToSteward', { scopeKey, instruction: '增加隔间' })
        assert.ok(res.outcome.delivered)
        const launch = f.launches.at(-1)!
        assert.ok(launch.prompt.includes('项目隔离红线') && launch.prompt.includes(scopeKey))
      }
      const actions = path.join(f.root, 'employees', '安人事', 'hr-projects', buildProjectMemorySlug(A), 'hr-actions')
      await writeFile(path.join(actions, 'hire.json'), JSON.stringify({ type: 'add_department', name: '运营组' }), 'utf8')
      const sb = await f.snap(B)
      assert.ok(sb.state.departments.some((d) => d.name === '运营组'))
      assert.deepEqual(sb.state.meetingFeed?.map((m) => [m.scopeKey, m.kind, m.source]), [[B, 'boss', 'direct']])
      assert.equal((await f.snap(A)).state.meetingFeed?.at(-1)?.kind, 'system')
      await worker.request('studio.voiceStart', { scopeKey: A })
      assert.equal((await worker.request('studio.voiceStop', { scopeKey: B })).ok, false)
      assert.equal((await worker.request('studio.voiceStop', { scopeKey: A })).ok, true)
    } finally { await f.close() }
  })

  test('V5.1 派活首行自动带 [项目名] 前缀、不禁止同事对接、支持 [[HANDOFF:...]] 在本项目内直接对接任意同事并亮起绿线', async () => {
    const f = await fixture('orca-bot')
    try {
      const { A, B, worker } = f
      const rA = await worker.request('studio.dispatchTask', { scopeKey: A, seatId: 'dev', prompt: '甲的需求' })
      const rB = await worker.request('studio.dispatchTask', { scopeKey: B, seatId: 'dev', prompt: '乙的需求' })
      assert.equal(rA.outcome.delivered, true)
      assert.equal(rB.outcome.delivered, true)
      const firstLineA = f.launches[0].prompt.split(/\r?\n/)[0]
      const firstLineB = f.launches[1].prompt.split(/\r?\n/)[0]
      assert.ok(firstLineA.startsWith('[项目甲]'), `expected [项目甲] prefix, got: ${firstLineA}`)
      assert.ok(firstLineB.startsWith('[项目乙]'), `expected [项目乙] prefix, got: ${firstLineB}`)
      // Never forbid cross-colleague coordination!
      assert.ok(!f.launches[0].prompt.includes('严禁私下调用'))
      assert.ok(f.launches[0].prompt.includes('[[HANDOFF:'))
      assert.ok(f.launches[0].prompt.includes('标题必须以 [项目甲] 开头'))
      const liveA = (await f.snap(A)).liveSeats.find((s) => s.seat.id === 'dev')
      const liveB = (await f.snap(B)).liveSeats.find((s) => s.seat.id === 'dev')
      assert.ok(liveA?.scopedSessionShortId && liveA.scopedSessionShortId.length === 6)
      assert.ok(liveB?.scopedSessionShortId && liveB.scopedSessionShortId.length === 6)
      assert.notEqual(liveA?.scopedSessionShortId, liveB?.scopedSessionShortId)

      // Even when qa's default policy is report_to_boss & nextSeatId is null, boss-ordered [[HANDOFF:员工|...]] hands off directly inside project A!
      const qaRun = await worker.request('studio.dispatchTask', {
        scopeKey: A,
        seatId: 'qa',
        prompt: '把整改清单直接交接给员工去修复'
      })
      assert.equal(qaRun.outcome.delivered, true)
      f.finish(
        qaRun.outcome.sessionId!,
        '已完成排查，整改清单如下：\n1. 修复按钮点击无响应\n\n[[HANDOFF:员工|请按整改清单逐项修复]]'
      )
      await f.poll()
      const afterHandoffA = await f.snap(A)
      const afterHandoffB = await f.snap(B)
      // Raw [[HANDOFF:...]] marker is stripped from displayed report, and handoff card is logged in project A
      const qaMsg = afterHandoffA.state.meetingFeed?.find((m) => m.kind === 'employee_report' && m.seatId === 'qa')
      assert.ok(qaMsg?.content.includes('修复按钮点击无响应'))
      assert.ok(!qaMsg?.content.includes('[[HANDOFF:'))
      assert.ok(afterHandoffA.state.meetingFeed?.some((m) => m.kind === 'handoff' && m.content.includes('同事对接：质检 → 员工')))
      // Active green handoff line lights up qa -> dev ONLY in project A, never in project B!
      assert.deepEqual(
        afterHandoffA.activeHandoffs?.map((h) => [h.fromSeatId, h.toSeatId]),
        [['qa', 'dev']]
      )
      assert.equal(afterHandoffB.activeHandoffs?.length ?? 0, 0)
      assert.equal(afterHandoffB.state.meetingFeed?.filter((m) => m.kind === 'handoff').length ?? 0, 0)
    } finally { await f.close() }
  })

  test('V5.1 项目专属规则与全公司通用规则完全隔离，并支持一键互转', async () => {
    const f = await fixture('orca-bot')
    try {
      const { A, B, worker } = f
      // Add a project-only rule in Project A and a global rule
      const projRule = await worker.request('studio.delegateToSteward', {
        scopeKey: A,
        targetSeatId: 'dev',
        instruction: '仅项目甲生效：小游戏包体严禁超过 4MB',
        mode: 'quick_rule',
        ruleScope: 'project'
      })
      assert.equal(projRule.outcome.delivered, true)
      const globalRule = await worker.request('studio.delegateToSteward', {
        scopeKey: A,
        targetSeatId: 'dev',
        instruction: '通用规范：所有接口必须写单元测试',
        mode: 'quick_rule',
        ruleScope: 'global'
      })
      assert.equal(globalRule.outcome.delivered, true)

      // Project A sees both rules; Project B sees ONLY the global rule; shared SOUL.md has ONLY global rule
      const seatA = (await f.snap(A)).liveSeats.find((s) => s.seat.id === 'dev')!
      const seatB = (await f.snap(B)).liveSeats.find((s) => s.seat.id === 'dev')!
      assert.equal(seatA.seat.rules?.length, 2)
      assert.equal(seatB.seat.rules?.length, 1)
      assert.equal(seatB.seat.rules?.[0].ruleScope, 'global')
      const soul = await readFile(path.join(f.home, 'SOUL.md'), 'utf8')
      assert.ok(soul.includes('所有接口必须写单元测试'))
      assert.ok(!soul.includes('小游戏包体严禁超过 4MB'))

      // Dispatch in A vs B verifies prompt injection isolation
      await f.dispatch(A, false)
      await f.dispatch(B, false)
      assert.ok(f.launches[0].prompt.includes('小游戏包体严禁超过 4MB'))
      assert.ok(f.launches[0].prompt.includes('所有接口必须写单元测试'))
      assert.ok(!f.launches[1].prompt.includes('小游戏包体严禁超过 4MB'))
      assert.ok(f.launches[1].prompt.includes('所有接口必须写单元测试'))

      // Move the project rule from A -> global, now B sees it too; then move back to project
      const pRuleId = seatA.seat.rules!.find((r) => r.ruleScope === 'project')!.id
      await worker.request('studio.moveRuleScope', {
        scopeKey: A, seatId: 'dev', ruleId: pRuleId, targetScope: 'global'
      })
      assert.equal((await f.snap(B)).liveSeats.find((s) => s.seat.id === 'dev')?.seat.rules?.length, 2)
      await worker.request('studio.moveRuleScope', {
        scopeKey: A, seatId: 'dev', ruleId: pRuleId, targetScope: 'project'
      })
      assert.equal((await f.snap(B)).liveSeats.find((s) => s.seat.id === 'dev')?.seat.rules?.length, 1)
    } finally { await f.close() }
  })

  test('V5.1 自动检测并一键将混入共享 MEMORY.md 的项目记录移入项目专属记忆', async () => {
    const f = await fixture('orca-bot')
    try {
      const { A, B, worker } = f
      await worker.request('studio.saveEmployeeMemory', {
        scopeKey: A,
        seatId: 'dev',
        target: 'global',
        memoryMd: [
          '# 程序员 长期记忆',
          '- 通用偏好：偏好严格 TypeScript 类型检查',
          `- [项目甲] 战斗模块主循环在 ${f.a}\\src\\battle.ts`,
          `- 路径备注：${f.a}/config.json 不要提交本地密钥`
        ].join('\n')
      })

      const memA = await worker.request('studio.readEmployeeMemory', { scopeKey: A, seatId: 'dev' })
      assert.equal(memA.suspectedGlobalLeakLines?.length, 2)
      const memB = await worker.request('studio.readEmployeeMemory', { scopeKey: B, seatId: 'dev' })
      assert.equal(memB.suspectedGlobalLeakLines?.length, 0)

      const moved = await worker.request('studio.moveMemoryLeaksToProject', { scopeKey: A, seatId: 'dev' })
      assert.equal(moved.movedCount, 2)
      assert.equal(moved.memory.suspectedGlobalLeakLines?.length, 0)
      assert.ok(moved.memory.memoryMd.includes('偏好严格 TypeScript 类型检查'))
      assert.ok(!moved.memory.memoryMd.includes('battle.ts'))
      assert.ok(moved.memory.projectMemoryMd?.includes('battle.ts'))
      assert.ok(moved.memory.projectMemoryMd?.includes('config.json'))
    } finally { await f.close() }
  })

  test('V5.1 仅重置当前项目会话与清理已失效项目作用域，不影响其他项目', async () => {
    const f = await fixture('orca-bot')
    try {
      const { A, B, worker } = f
      const rA = await f.dispatch(A, false)
      const rB = await f.dispatch(B, false)
      const sidB = rB.outcome.sessionId
      assert.ok(rA.outcome.sessionId && sidB)

      // Save project A memory before reset
      await worker.request('studio.saveEmployeeMemory', {
        scopeKey: A, seatId: 'dev', target: 'project', memoryMd: '# 甲记忆\n- 保留架构约定\n'
      })

      // Reset ONLY project A sessions
      const resetRes = await worker.request('studio.resetScopeSessions', { scopeKey: A })
      assert.equal(resetRes.resetCount, 1)
      assert.equal(resetRes.snapshot.liveSeats.find((s) => s.seat.id === 'dev')?.scopedSessionId, null)
      // Project A's meetingFeed and project memory remain preserved
      assert.ok((resetRes.snapshot.state.meetingFeed?.length ?? 0) >= 1)
      const memAfterReset = await worker.request('studio.readEmployeeMemory', { scopeKey: A, seatId: 'dev' })
      assert.ok(memAfterReset.projectMemoryMd?.includes('保留架构约定'))
      // Project B's session is 100% untouched!
      assert.equal((await f.snap(B)).liveSeats.find((s) => s.seat.id === 'dev')?.scopedSessionId, sidB)

      // Add a ghost scope whose folder is deleted from disk, then prune it
      const ghostDir = path.join(f.root, 'deleted-old-project')
      await mkdir(ghostDir, { recursive: true })
      const ghostMeta = await worker.request('studio.resolveScope', {
        scopeHint: { workspacePath: ghostDir, workspaceName: '已删项目' }
      })
      assert.ok(f.stored().scopes![ghostMeta.scopeKey])
      await rm(ghostDir, { recursive: true, force: true })

      const beforePrune = await f.snap(A)
      assert.ok(beforePrune.scopes.some((s) => s.scopeKey === ghostMeta.scopeKey && s.pathMissing))

      const pruned = await worker.request('studio.pruneMissingScopes', { scopeKey: A })
      assert.equal(pruned.removedCount, 1)
      assert.deepEqual(pruned.removedNames, ['已删项目'])
      assert.equal(f.stored().scopes![ghostMeta.scopeKey], undefined)
      assert.ok(f.stored().scopes![A])
      assert.ok(f.stored().scopes![B])
    } finally { await f.close() }
  })

  test('V5.1 已读回归待命、默认不显示交接绿线、仅在真实交接执行中显示对应连线', async () => {
    const f = await fixture('orca-bot')
    try {
      const { A, worker } = f
      // Idle office: zero active handoff arcs, everyone shows 待命
      const initSnap = await f.snap(A)
      assert.equal(initSnap.activeHandoffs?.length ?? 0, 0)
      assert.equal(initSnap.liveSeats.find((s) => s.seat.id === 'dev')?.liveBubbleText, '待命')

      // Direct boss task with autoHandoff enabled + reply -> dev unread shows 已回复 · 点看, and qa starts via handoff
      const d = await f.dispatch(A, true)
      assert.equal((await f.snap(A)).activeHandoffs?.length ?? 0, 0)
      f.finish(d.outcome.sessionId!, '已修复完成')
      await f.poll()
      const unreadSnap = await f.snap(A)
      assert.equal(unreadSnap.liveSeats.find((s) => s.seat.id === 'dev')?.liveStatus, 'replied')
      assert.equal(unreadSnap.liveSeats.find((s) => s.seat.id === 'dev')?.liveBubbleText, '已回复 · 点看')
      // Because dev handed off to qa, qa is now working via handoff!
      assert.deepEqual(
        unreadSnap.activeHandoffs?.map((h) => [h.fromSeatId, h.toSeatId]),
        [['dev', 'qa']]
      )

      // Mark dev read -> dev returns immediately to 待命 (never stuck on 已完成 · 点看)
      const afterReadDev = await worker.request('studio.markReplyRead', { scopeKey: A, seatId: 'dev' })
      assert.equal(afterReadDev.liveSeats.find((s) => s.seat.id === 'dev')?.liveStatus, 'idle')
      assert.equal(afterReadDev.liveSeats.find((s) => s.seat.id === 'dev')?.liveBubbleText, '待命')
      // qa is still working on dev's handoff -> green line dev -> qa stays visible!
      assert.deepEqual(
        afterReadDev.activeHandoffs?.map((h) => [h.fromSeatId, h.toSeatId]),
        [['dev', 'qa']]
      )

      // qa finishes and boss marks all read -> qa returns to 待命 and activeHandoffs returns to []!
      const qaSid = afterReadDev.liveSeats.find((s) => s.seat.id === 'qa')?.scopedSessionId!
      f.finish(qaSid, '测试全部通过')
      await f.poll()
      const afterReadAll = await worker.request('studio.meetingMarkRead', { scopeKey: A, all: true })
      assert.equal(afterReadAll.liveSeats.find((s) => s.seat.id === 'qa')?.liveStatus, 'idle')
      assert.equal(afterReadAll.liveSeats.find((s) => s.seat.id === 'qa')?.liveBubbleText, '待命')
      assert.equal(afterReadAll.activeHandoffs?.length ?? 0, 0)
    } finally { await f.close() }
  })
})

describe('V6 聚焦办公室与管理抽屉', () => {
  const loadViews = () => import(new URL('../ui/office-views.js', import.meta.url).href)
  const payload = `"><img src=x onerror=alert(1)>&'`
  const escaped = '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;&#39;'
  const department = { id: 'eng', name: '研发' + payload, capacity: 3, accent: payload }
  const dev = {
    seat: {
      id: 'dev', name: '开发' + payload, title: '开发工程师', departmentId: 'eng', seatIndex: 0,
      nextSeatId: 'qa', handoffPolicy: 'auto_handoff', soulPurpose: '</textarea>' + payload,
      look: { outfitColor: payload }, agent: 'codex'
    },
    department, installedSkills: ['skill' + payload], activeRuleCount: 2,
    scopedSessionShortId: 'abc123', scopedSessionId: 'session' + payload,
    liveStatus: 'working', liveBubbleText: '工作中', activeSubtaskCount: 1,
    activeSubtasks: [{ title: '测试' + payload, dispatchId: 'child' + payload, state: 'working' }],
    lastOutputFull: '**上一轮结果**'
  }
  const qa = {
    ...dev, seat: { ...dev.seat, id: 'qa', name: '质检', seatIndex: 1, nextSeatId: null },
    isOfficialBot: true, liveStatus: 'replied', activeSubtaskCount: 0, activeSubtasks: []
  }
  const snap = {
    state: { departments: [department], seats: [dev.seat, qa.seat], meetingFeed: [] },
    agentCatalog: [], activeScope: { workspaceName: '隔离项目' + payload }, liveSeats: [dev, qa],
    officialBots: [{ id: 'qa' }], unassignedBots: [{ id: 'bot' + payload, name: '未入座' + payload }],
    meetingUnreadCount: 1
  }
  function inOrder(html: string, ...markers: string[]) {
    let previous = -1
    for (const marker of markers) {
      const index = html.indexOf(marker)
      assert.ok(index > previous, `缺失或顺序错误：${marker}`)
      previous = index
    }
  }

  test('V6.4 运行条和停止事件跳转到原对话，普通事件不显示跳转', async () => {
    const { renderWorkingStrip, renderMeetingEvent, employeePlaceholder } = await loadViews()
    const stopped = { ...dev, activeSubtasks: [], stopRequested: true }
    const bar = renderWorkingStrip([stopped])
    assert.ok(bar.includes('已发停止 · 请确认原对话') && bar.includes('↗ 去原对话停'))
    assert.ok(bar.includes('data-goto-seat="dev"') && !bar.includes('data-stop-seat'))
    assert.ok(employeePlaceholder(stopped).includes('已禁自动交接'))
    const failed = { ...stopped, stopRequestDelivered: false }
    assert.match(renderWorkingStrip([failed]), /未确认送达.*去原对话停/s)
    assert.ok(employeePlaceholder(failed).includes('未确认送达'))
    const event = { kind: 'system', seatId: payload, content: '⏹ 请点「去原对话停」', createdAt: 1 }
    assert.ok(renderMeetingEvent(event).includes(`data-goto-seat="${escaped}">↗ 去原对话`))
    for (const change of [{ kind: 'handoff' }, { seatId: '' }, { content: '其他事件' }]) {
      assert.ok(!renderMeetingEvent({ ...event, ...change }).includes('data-goto-seat'))
    }
  })

  test('V6.4 文件芯片与图片独立编号，文件名与预览地址安全转义', async () => {
    const { renderComposerAttachmentsMarkup } = await loadViews()
    const file = { name: payload + '.md', size: 2048, kind: 'file' }
    const chip = renderComposerAttachmentsMarkup([file])
    assert.ok(chip.includes('att-file-chip') && chip.includes('>MD<') && chip.includes('2.0 KB'))
    assert.ok(chip.includes(escaped) && !chip.includes('<img'))
    assert.ok(renderComposerAttachmentsMarkup([{ ...file, uploading: true }]).includes('保存中…'))
    const image = { name: '图.png', previewUrl: payload }
    const html = renderComposerAttachmentsMarkup([file, image, image])
    assert.ok(html.includes(`<img src="${escaped}"`) && !html.includes(payload))
    inOrder(html, 'data-rm-att-idx="0"', '#1', 'data-rm-att-idx="1"', '#2', 'data-rm-att-idx="2"')
  })

  test('V6.2 员工记录按本人或目标筛选，时间相同时稳定且不改原数组', async () => {
    const { filterSeatConversationMessages } = await loadViews()
    const feed = [
      { seatId: 'dev', createdAt: 4 }, { targetSeatIds: ['dev', 'qa'], createdAt: 2 },
      { seatId: 'qa', createdAt: 1 }, { seatId: 'dev', createdAt: 2 },
      { targetSeatIds: ['dev'] }, { seatId: 'dev', scopeKey: 'B' }
    ]
    const ordered = [feed[4], feed[1], feed[3], feed[0]]
    assert.deepEqual(filterSeatConversationMessages({ scopeKey: 'A', state: { meetingFeed: feed } }, 'dev'), ordered)
    assert.equal(feed[0].createdAt, 4)
    assert.deepEqual(filterSeatConversationMessages({}, 'dev'), [])
  })

  test('V6.3 无框对话保留来源、引用附件与真实耗时，仅折叠超长历史回复', async () => {
    const { renderEmployeeResult } = await loadViews()
    const employee = { ...dev, seat: { ...dev.seat, name: '开发', hasUnreadReply: true }, lastOutputFull: '末'.repeat(1300) }
    const boss = { kind: 'boss', targetSeatIds: ['dev'], content: '@开发： 查错' }
    const group = { ...boss, targetSeatIds: ['dev', 'qa'] }
    const report = { kind: 'employee_report', seatId: 'dev', modelLabel: payload }
    const state = { meetingFeed: [
      { ...boss, source: 'meeting', autoHandoff: true },
      { ...report, id: 'long', durationMs: 3210, content: '**开头**' + payload.repeat(50) },
      { ...boss, content: '@开发，' + payload, quoteMessageId: 'q', quoteAuthorName: payload, quotePreview: '摘录' + payload,
        attachments: [{ name: payload, kind: 'image' }, { name: '说明.md' }], autoHandoff: false },
      { ...group, content: '@全员 同步' }, { ...group, content: '@开发 @质检 复查' },
      { kind: 'handoff', seatId: 'dev', content: '交接' }, { kind: 'system', seatId: 'dev', content: '⏹ 终止' + payload },
      { ...report, id: 'lines', durationMs: 72000, content: '行\n'.repeat(30) },
      { ...report, id: 'last', content: ' ' + employee.lastOutputFull, unread: true }
    ] }
    const data = { ...snap, state }
    const html = renderEmployeeResult(data, employee, false)
    inOrder(html, 'employee-chat-pane', 'employee-chat-topbar', '执行中', 'btn-seat-load-native',
      'btn-result-read', '完整对话', '↗ 详情', 'employee-result-body', '会议室</span>', '自动交接',
      'employee-chat-bubble-user', '>查错<', 'employee-chat-reply', '工作了 3 秒',
      '<strong>开头</strong>', '交给 质检', '引用 ' + escaped, '摘录' + escaped, '🖼 ' + escaped, '📄 说明.md',
      '会议室 · @全员', '@全员 同步', '会议室 · 2 人', '@开发 @质检 复查', 'meeting-event-strip', '>交接<',
      '终止', '工作了 1 分 12 秒', '新回复', '上一轮结果', employee.lastOutputFull, 'btn-employee-scroll-bottom" hidden')
    assert.ok(!/data-seat-chat-fallback|<img |@开发：|@开发，|data-seat-chat-expand="last"/.test(html))
    assert.ok(!/employee-result-card|employee-chat-bubble-assistant|btn-quick-handoff|btn-toggle-result|对话记录|仅汇报/.test(html))
    assert.ok(!html.split('</header>')[0].includes('交给'))
    assert.equal(html.match(/is-collapsed/g)?.length, 2)
    assert.equal(html.match(/会议室<\/span>/g)?.length, 2)
    assert.equal(html.match(/meeting-event-strip/g)?.length, 2)
    const expanded = renderEmployeeResult(data, employee, true, { expandedSeatChatIds: new Set(['long']) })
    assert.match(expanded, /data-seat-chat-expand="long" aria-expanded="true">收起全文/)
    assert.match(expanded, /data-seat-chat-expand="lines" aria-expanded="false">展开全文/)
  })

  test('V6.3 每条回复独立操作，菜单含所有其他同事，单聊气泡无时间或身份噪音', async () => {
    const { renderEmployeeResult, renderCommandDock } = await loadViews()
    const sel = { ...dev, liveStatus: 'idle', modelDisplayLabel: '模型' + payload, lastOutputFull: '',
      seat: { ...dev.seat, name: '开发' } }
    const other = { ...qa, seat: { ...qa.seat, id: 'hr' + payload, name: '人事' + payload } }
    const report = { kind: 'employee_report', seatId: 'dev', createdAt: 3000, modelLabel: '旧模型' }
    const state = { meetingFeed: [
      { kind: 'boss', content: '@开发 查错', targetSeatIds: ['dev'], createdAt: 100, autoHandoff: false },
      { ...report, id: 'one', content: '字'.repeat(1200), durationMs: 999, decisionState: 'forwarded' },
      { ...report, id: 'two' + payload, content: '行\n'.repeat(29) + payload, durationMs: 86400000, unread: true }
    ] }
    const data = { ...snap, state, liveSeats: [sel, qa, other] }
    for (const compact of [false, true]) {
      const html = renderEmployeeResult(data, sel, compact)
      assert.equal(html.includes('模型' + escaped), !compact)
      assert.ok(!/旧模型|工作了|is-collapsed|<img |执行中/.test(html))
      const user = html.split('employee-chat-msg is-user')[1].split('employee-chat-reply')[0]
      assert.ok(!/我|仅汇报|自动交接|<time|@开发|employee-chat-meta/.test(user))
      assert.match(user, /employee-chat-bubble-user[\s\S]*>查错</)
      const rows = html.split('class="employee-chat-actions"').slice(1)
      assert.equal(rows.length, 2)
      for (const [i, id] of ['one', 'two' + escaped].entries()) {
        inOrder(rows[i], `data-seat-chat-copy="${id}">复制`, `data-seat-chat-quote="${id}"`, '↩',
          `data-seat-forward-next="${id}">交给 质检 →`, `data-seat-forward-select="${id}"`,
          '<option value="qa">质检', `<option value="hr${escaped}">人事${escaped}`,
          i ? `data-seat-chat-read="${id}"` : '已转交', '<time>')
        assert.ok(!rows[i].includes('<option value="dev">'))
      }
    }
    const employeeQuote = { seatId: 'dev', authorName: payload, content: payload }
    const dock = renderCommandDock(data, sel, { employeeQuote })
    inOrder(dock, 'meeting-quote-banner', '引用 ' + escaped, 'btn-employee-clear-quote', 'dock-task-input')
    assert.ok(!dock.includes('<img '))
    assert.ok(!renderCommandDock(data, qa, { employeeQuote }).includes('meeting-quote-banner'))
    const css = await readFile(new URL('../ui/styles.css', import.meta.url), 'utf8')
    assert.match(css, /\.employee-chat-bubble-user\s*{[^}]*background: #f2f0ec;[^}]*color: var\(--ink\)/)
    assert.ok(!css.includes('employee-result-card'))
  })

  test('V6.3 兜底和原生记录无框、安全转义，交接只传正文且不伪造消息 ID', async () => {
    const { renderEmployeeResult, employeeConversation, employeeForwardInput } = await loadViews()
    const sel = { ...dev, liveStatus: 'idle', lastOutputFull: '**兜底**' + payload }
    const data = { ...snap, scopeKey: 'A' }
    const empty = { ...sel, lastOutputFull: '' }
    assert.match(renderEmployeeResult(data, empty), /btn-seat-load-native/)
    const fallback = renderEmployeeResult(data, sel)
    inOrder(fallback, 'btn-seat-load-native', 'data-seat-chat-fallback="1"', '<strong>兜底</strong>' + escaped,
      'data-seat-chat-copy=""', 'data-seat-chat-quote=""', 'data-seat-forward-next=""', 'data-seat-forward-select=""')
    assert.deepEqual(employeeForwardInput(employeeConversation(data, sel).items[0], 'dev', 'qa'),
      { fromSeatId: 'dev', toSeatId: 'qa', summary: sel.lastOutputFull })
    const entry = { sessionId: sel.scopedSessionId, turns: ['user', 'tool', 'assistant'].map((role) => ({ role, text: role + payload })) }
    const ui = { employeeNativeCache: new Map([['A:dev', entry]]) }
    const native = renderEmployeeResult(data, sel, false, ui)
    inOrder(native, 'btn-seat-back-feed', '← 返回聊天', 'btn-seat-refresh-native', 'employee-chat-bubble-user', 'user' + escaped,
      'chat-tool-pill', 'tool' + escaped, 'employee-chat-reply', 'assistant' + escaped, 'data-seat-forward-next=""')
    assert.ok(!native.includes('<img '))
    assert.match(renderEmployeeResult(data, sel, false, { ...ui, employeePreferFeed: true }), /兜底/)
    const feed = { ...data, state: { meetingFeed: [{ kind: 'boss', targetSeatIds: ['dev'], content: '派活' }] } }
    assert.match(renderEmployeeResult(feed, sel, false, ui), /派活/)
    assert.match(renderEmployeeResult(feed, sel, false, { ...ui, employeeChatMode: 'native' }), /chat-tool-pill/)
  })

  test('会议室和单人派活在两种宽度均保持结果、运行条、输入框顺序', async () => {
    const views = await loadViews()
    for (const compact of [false, true]) {
      const meeting = views.renderMeetingDock(snap, { meetingQuote: { authorName: '老板', content: '引用' } }, compact)
      inOrder(meeting, 'meeting-room-head', 'meeting-filters', 'slot-meeting-feed', 'slot-meeting-working',
        'data-stop-subtask=', 'meeting-mention-bar', 'meeting-quote-banner', 'id="meeting-input"', 'id="btn-meeting-send"')
      const employee = views.renderCommandDock(snap, dev, {}, compact)
      inOrder(employee, 'slot-employee-result', 'employee-result-body', 'slot-dock-alerts', 'data-stop-seat=',
        'dock-task-input', 'btn-open-settings', 'btn-send-task')
      for (const html of [meeting, employee]) {
        inOrder(html, 'data-meeting-home', 'data-select-seat="dev"', 'data-select-seat="qa"')
        assert.ok(!/btn-empty-hire|data-assign-bot|bottom-workspace|sidebar-console|bot-sync-bar|<img /.test(html))
      }
    }
    const idle = { ...qa, liveStatus: 'idle' }
    const live = views.renderDockLiveFeedback({ ...snap, liveSeats: [idle] }, idle)
    assert.match(live, /id="employee-result-body" class="employee-result-body">/)
    assert.ok(live.includes('<div id="slot-dock-alerts"></div>'))
  })

  test('团队页签支持实时状态、快捷配置、官方 Bot 入座与去制度官招人', async () => {
    const views = await loadViews()
    const team = views.renderTeamDrawer(snap, null)
    inOrder(team, 'data-drawer-tab="team"', 'data-drawer-tab="cubicles"', '团队与工作状态',
      'data-assign-bot=', '在岗员工', '待处理汇报', 'data-select-seat="dev"', 'data-drawer-config-seat="dev"',
      '去制度官招人', '去隔间管理')
    assert.ok(!/data-drawer-tab="settings"/.test(team))
    for (const text of ['工作中 · 1 个子任务', '已回复 · 点看', '→ 质检', '1 技能 · 2 规则', 'btn-propose-all-bots', 'btn-sync-official-bots']) {
      assert.ok(team.includes(text), text)
    }
    assert.match(views.renderTeamDrawer(snap, dev), /data-drawer-tab="settings"/)
  })

  test('隔间保留选人、高亮、拖放、调容、移除和空位管理', async () => {
    const views = await loadViews()
    const html = views.renderCubiclesDrawer(snap, { selectedSeatId: 'dev' })
    for (const marker of ['btn-add-dept', 'data-dept-rename', 'data-dept-cap-delta', 'data-dept-delete',
      'desk-chip selected', 'data-select-seat="dev"', 'data-drag-seat="dev"', 'data-drop-slot="2"',
      'data-vacate-seat', 'data-hire-slot-dept', 'data-del-slot-dept', 'data-drawer-tab="settings"']) {
      assert.ok(html.includes(marker), marker)
    }
  })

  test('配置保留原控制台操作及固定人事保护', async () => {
    const views = await loadViews()
    const html = views.renderSettingsDrawer(snap, dev)
    for (const id of ['propose-bot', 'bind-bot', 'name', 'title', 'agent', 'model', 'effort', 'dept', 'next',
      'handoff-now', 'purpose', 'add-skill', 'open-rules', 'hair', 'acc', 'open-memory', 'open-chat', 'remove-seat']) {
      assert.ok(html.includes(`id="drw-${id}"`), id)
    }
    for (const marker of ['#abc123', '跟随当前隔离项目', '交给 质检', 'data-drw-color', 'data-drw-rm-skill']) {
      assert.ok(html.includes(marker), marker)
    }
    assert.equal(html.match(/data-drw-policy=/g)?.length, 3)
    const hr = { ...qa, seat: { ...qa.seat, locked: true, roleId: 'hr' } }
    const fixed = views.renderSettingsDrawer(snap, hr)
    assert.ok(!/drw-(name|title|dept|remove-seat|propose-bot|bind-bot|next)/.test(fixed))
    assert.match(fixed, /✓ 官方 Bot/)
    assert.match(fixed, /去淘 GitHub 技能/)
    assert.match(fixed, /固定独立岗位/)
    assert.match(views.renderCommandDock(snap, hr, {}, true), /btn-open-settings/)
  })

  test('三个管理页签转义不可信的正文、属性、技能及岗位职责', async () => {
    const views = await loadViews()
    const unsafe = { ...dev, seat: { ...dev.seat, id: 'id' + payload } }
    const data = { ...snap, liveSeats: [unsafe, qa] }
    const settings = views.renderSettingsDrawer(data, unsafe)
    assert.ok(settings.includes('&lt;/textarea&gt;' + escaped))
    assert.ok(settings.includes('data-drw-rm-skill="skill' + escaped + '"'))
    for (const html of [views.renderTeamDrawer(data, unsafe), views.renderCubiclesDrawer(data, {}), settings]) {
      assert.ok(html.includes(escaped))
      assert.ok(!html.includes(payload))
      assert.ok(!/<img |background:&quot;/.test(html))
    }
  })

  test('临时提示按时消失，悬停暂停，手动关闭取消计时并保留 CLI 警告', async () => {
    const app = await readFile(new URL('../ui/office-app.js', import.meta.url), 'utf8')
    const css = await readFile(new URL('../ui/styles.css', import.meta.url), 'utf8')
    assert.match(css, /#slot-toast:not\(:empty\)\s*\{[^}]*top: 56px;/)
    assert.match(app, /async function switchLocalScope[^}]+clearBannerTimer\(\)/)
    const slot = { innerHTML: '', matches: () => false, onmouseenter() {}, onmouseleave() {} }
    const dismiss = { onclick() {} }
    const ui = { banner: null, bannerError: false }
    let now = 0
    const timers = new Map<() => void, number>()
    // Run the real timer and toast code without booting the office or making host calls.
    const setBanner = runInNewContext([
      app.slice(app.indexOf('let bannerTimer'), app.indexOf('function pickDefaultModelForAgent')),
      app.slice(app.indexOf('function renderToast()'), app.indexOf('function syncOfficeLayout()')),
      'setBanner'
    ].join('\n'), {
      ui, snapshot: { cliAvailable: false, cliWarning: 'CLI unavailable' }, esc: (await loadViews()).esc,
      document: { getElementById: (id: string) => id === 'slot-toast' ? slot : id === 'btn-dismiss-toast' ? dismiss : null },
      performance: { now: () => now },
      setTimeout: (fn: () => void, delay: number) => { timers.set(fn, delay); return fn },
      clearTimeout: (fn: () => void) => timers.delete(fn)
    })
    setBanner('temporary')
    assert.deepEqual([...timers.values()], [3200])
    now = 500
    slot.onmouseenter()
    assert.equal(timers.size, 0)
    now = 10000
    slot.onmouseleave()
    assert.deepEqual([...timers.values()], [2700])
    now += 2600
    slot.onmouseenter()
    slot.onmouseleave()
    assert.deepEqual([...timers.values()], [1200])
    setBanner('error', true)
    assert.deepEqual([...timers.values()], [6500])
    const [expire] = timers.keys()
    expire()
    assert.equal(ui.banner, null)
    assert.equal(ui.bannerError, false)
    assert.ok(slot.innerHTML.includes('CLI unavailable') && !slot.innerHTML.includes('btn-dismiss-toast'))
    setBanner('again')
    dismiss.onclick()
    assert.equal(timers.size, 0)
    assert.ok(slot.innerHTML.includes('btn-retry-cli') && !slot.innerHTML.includes('again'))
  })

  test('制度官、规则及配置抽屉的技能查看与卸载按钮并列，绑定实际目标员工', async () => {
    const views = await loadViews()
    const target = { ...qa, seat: { ...qa.seat, id: 'qa' + payload } }
    const data = { ...snap, liveSeats: [dev, target] }
    const ui = { equipSeatId: target.seat.id, stewardTargetId: target.seat.id }
    for (const [html, attr] of [
      [views.renderHrPage(data, ui), 'data-hr-rm-skill'],
      [views.renderRulesModal(data, 'dev', ui), 'data-modal-rm-skill'],
      [views.renderSettingsDrawer(data, target), 'data-drw-rm-skill']
    ]) {
      const chip = html.match(/<span class="skill-chip(?: installed)?">[\s\S]*?<\/span>/)?.[0] ?? ''
      inOrder(chip, 'data-view-skill="skill' + escaped + '"', 'data-view-skill-seat="qa' + escaped + '"',
        '</button>', attr + '="skill' + escaped + '"')
      assert.equal(chip.match(/<button\b/g)?.length, 2)
      assert.match(chip, /<\/button>\s*<button[^>]*class="chip-x"/)
      assert.ok(!chip.includes(payload))
    }
  })

  test('技能详情转义元数据、正文和读取错误，支持返回规则弹窗', async () => {
    const { renderSkillDetailModal } = await loadViews()
    const ui = { activeModal: 'skill', skillDetailSlug: 'slug' + payload, skillDetailReturnModal: 'rules' }
    const detail = {
      ok: true, name: 'name' + payload, seatName: 'owner' + payload, description: 'description' + payload,
      skillMdPath: 'path' + payload, extraFiles: ['files/' + payload],
      markdown: '# 文档\n- body' + payload + '\n[bad](javascript:alert(1))\n~~~\n<script>bad()</script>\n~~~'
    }
    const html = renderSkillDetailModal(snap, { ...ui, skillDetailData: detail })
    for (const key of ['slug', 'name', 'owner', 'description', 'path', 'files/', 'body']) {
      assert.ok(html.includes(key + escaped))
    }
    for (const marker of ['复制路径', '卸载此技能', '返回', '<h3>文档</h3>', '<pre><code>&lt;script&gt;']) {
      assert.ok(html.includes(marker))
    }
    assert.ok(!/<img\b|<script\b|href="javascript:/i.test(html))
    const failure = renderSkillDetailModal(snap, { ...ui, skillDetailData: { ok: false, error: 'error' + payload } })
    assert.ok(failure.includes('error' + escaped) && !failure.includes(payload))
    assert.ok(renderSkillDetailModal(snap, { ...ui, skillDetailLoading: true }).includes('正在读取技能详情…'))
  })

  test('聚焦布局只有管理入口，工作条变化时立即对齐已贴底的会议流', async () => {
    const app = await readFile(new URL('../ui/office-app.js', import.meta.url), 'utf8')
    const css = await readFile(new URL('../ui/styles.css', import.meta.url), 'utf8')
    assert.ok(app.includes('id="btn-open-manage"'))
    assert.ok(app.includes('id="btn-stage-expand"'))
    assert.ok(!/btn-empty-hire|btn-open-team|btn-open-cubicles|btn-top-settings|renderBottomWorkspace|renderSidebarQuickRouting/.test(app))
    assert.match(app, /meetingWorking\.innerHTML\s*=[^\n]+\n\s*if \(ui\.meetingPinnedBottom\) scrollMeetingFeedToBottom\(false\)/)
    assert.match(css, /\.studio-shell\.office-locked\s*\{[^}]*height: 100vh;[^}]*overflow: hidden;/)
    assert.match(css, /\.meeting-working-strip\s*\{[^}]*max-height: 132px;[^}]*overflow-y: auto;/)
    assert.ok(!/\.meeting-working-strip\s*\{[^}]*position: absolute|\.bottom-workspace/.test(css))
  })

  test('弹性舞台保留三列隔间，缩放按钮和滚轮共用上下限，控件不触发拖拽', async () => {
    const { IsometricOfficeController } = await import(new URL('../ui/office-scene.js', import.meta.url).href)
    const camera = Object.create(IsometricOfficeController.prototype)
    camera.camState = { targetZoom: 1, targetTheta: 0.24 }
    camera.zoom(0.16)
    assert.equal(camera.camState.targetZoom, 1.16)
    camera.zoom(100)
    assert.equal(camera.camState.targetZoom, 2.2)
    camera.zoom(-100)
    assert.equal(camera.camState.targetZoom, 0.55)
    assert.equal(camera.camState.targetTheta, 0.24)
    const scene = await readFile(new URL('../ui/office-scene.js', import.meta.url), 'utf8')
    const app = await readFile(new URL('../ui/office-app.js', import.meta.url), 'utf8')
    const css = await readFile(new URL('../ui/styles.css', import.meta.url), 'utf8')
    assert.ok(scene.includes("closest('[data-office-ui], button, input, select')"))
    assert.ok(scene.includes('this.zoom(-e.deltaY'))
    assert.match(scene, /const cols = ordered\.length <= 2 .+ : 3/)
    for (const cls of ['stage-top-left', 'stage-top-right', 'orbit-controls']) {
      assert.match(app, new RegExp('class="' + cls + '"[^>]*data-office-ui="1"'))
    }
    assert.match(css, /#slot-office-stage\s*\{\s*flex: 0 4 380px;\s*min-height: 205px;/)
    assert.match(css, /#slot-office-stage\s*\{\s*flex: 0 4 250px;\s*min-height: 165px;/)
    assert.match(css, /\.stage-expanded #slot-office-stage\s*\{\s*flex: 0 0 390px;/)
  })
})
