import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { normalizeSessionUuid, toOrcaSessionHandle } from './orca-cli-bridge'
import { migrateEmployeeHomeToOfficialBot } from './skill-hunter'
import * as workerMod from './worker'

process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI = '1'

describe('AI Company Studio worker', () => {
  test('normalizes structured-agent-session and orca_session_id handles reliably', () => {
    assert.equal(
      normalizeSessionUuid('structured-agent-session-12345678-9abc-4def-8123-456789abcdef'),
      '12345678-9abc-4def-8123-456789abcdef'
    )
    assert.equal(
      normalizeSessionUuid('structured-agent-session-12345678-9abc-4def-8123-456789abcdef:deadbeef'),
      '12345678-9abc-4def-8123-456789abcdef'
    )
    assert.equal(
      toOrcaSessionHandle('structured-agent-session-12345678-9abc-4def-8123-456789abcdef'),
      'orca_session_id:12345678-9abc-4def-8123-456789abcdef'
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
})
