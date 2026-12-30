import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { InstalledAgentCatalog, OfficialBotInfo } from './protocol'

const execFileAsync = promisify(execFile)

let logger: ((msg: string) => void) | null = null
let cachedExePath: string | null = null

export function setCliLogger(fn: (msg: string) => void): void {
  logger = fn
}

function logCli(msg: string): void {
  logger?.(`[company-studio cli] ${msg}`)
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

export function resolveOrcaExecutable(): string {
  if (cachedExePath && isExecutableFile(cachedExePath)) {
    return cachedExePath
  }
  const isWin = process.platform === 'win32'
  const candidates: string[] = []

  const envCmd = process.env.ORCA_CLI_COMMAND?.trim()
  if (envCmd) {
    if (isWin && envCmd.toLowerCase().endsWith('.cmd')) {
      candidates.push(envCmd.slice(0, -4) + '.exe')
    }
    candidates.push(envCmd)
  }

  if (isWin) {
    const execDir = path.dirname(process.execPath)
    candidates.push(
      path.join(execDir, 'orca.exe'),
      path.resolve(execDir, '..', 'bin', 'orca.exe'),
      path.resolve(execDir, 'resources', 'bin', 'orca.exe')
    )
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    candidates.push(
      path.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
      path.join(localAppData, 'Programs', 'Orca', 'resources', 'bin', 'orca.exe')
    )
    const rawPath = process.env.PATH || process.env.Path || ''
    for (const seg of rawPath.split(';')) {
      const trimmed = seg.trim().replace(/^"|"$/g, '')
      if (trimmed) {
        candidates.push(path.join(trimmed, 'orca.exe'))
      }
    }
  } else {
    const execDir = path.dirname(process.execPath)
    candidates.push(
      path.join(execDir, 'orca'),
      path.resolve(execDir, '..', 'bin', 'orca'),
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      '/usr/local/bin/orca'
    )
  }

  for (const cand of candidates) {
    if (path.isAbsolute(cand) && isExecutableFile(cand)) {
      cachedExePath = cand
      return cand
    }
  }
  return envCmd || 'orca'
}

function buildCleanCliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // Prevent inherited Electron/Bun worker flags from interfering with standalone orca.exe
  delete env.ELECTRON_RUN_AS_NODE
  delete env.BUN_BE_BUN
  delete env.BUN_OPTIONS
  delete env.ORCA_TERMINAL_HANDLE
  delete env.ORCA_AGENT_SESSION_ID
  delete env.ORCA_SESSION_ID
  if (!env.ORCA_USER_DATA_PATH && process.platform === 'win32') {
    const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    env.ORCA_USER_DATA_PATH = path.join(appData, 'orca')
  }
  return env
}

function parseJsonFromStdout(raw: string): unknown {
  const cleaned = raw.replace(/^\uFEFF/, '').trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
    }
    throw new Error(`CLI 返回非 JSON 内容：${cleaned.slice(0, 160)}`)
  }
}

export async function runOrcaJson<T>(
  args: string[],
  timeoutMs = 25000
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  if (process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI === '1') {
    return { ok: false, error: 'CLI disabled in test mode' }
  }
  const bin = resolveOrcaExecutable()
  try {
    const { stdout } = await execFileAsync(bin, [...args, '--json'], {
      timeout: timeoutMs,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
      env: buildCleanCliEnv()
    })
    const parsed = parseJsonFromStdout(stdout) as {
      ok?: boolean
      result?: T
      error?: { message?: string; code?: string }
    }
    if (parsed && parsed.ok === false) {
      const errMsg = parsed.error?.message || parsed.error?.code || 'CLI error'
      logCli(`command "${args.slice(0, 3).join(' ')}" returned error: ${errMsg}`)
      return { ok: false, error: errMsg }
    }
    return { ok: true, data: (parsed?.result ?? parsed) as T }
  } catch (err) {
    const errObj = err as { stdout?: string; stderr?: string; message?: string }
    if (errObj?.stdout) {
      try {
        const parsed = parseJsonFromStdout(errObj.stdout) as {
          error?: { message?: string; code?: string }
        }
        if (parsed?.error?.message) {
          logCli(`command "${args.slice(0, 3).join(' ')}" failed: ${parsed.error.message}`)
          return { ok: false, error: parsed.error.message }
        }
      } catch {
        // fall through to generic error message
      }
    }
    const detail = errObj?.stderr?.trim() || errObj?.message || String(err)
    logCli(`exec "${bin} ${args.slice(0, 3).join(' ')}" failed: ${detail}`)
    return { ok: false, error: detail }
  }
}

export type WorktreePsEntry = {
  displayName: string
  path: string
  addressWorktree: string
  worktreeId?: string | null
  bot?: string | null
  botHome?: boolean
}

export async function fetchWorktreePs(): Promise<WorktreePsEntry[]> {
  const res = await runOrcaJson<{
    worktrees?: {
      displayName?: string
      path?: string
      worktreeId?: string
      bot?: string | null
      botHome?: boolean
      address?: { worktree?: string }
    }[]
  }>(['worktree', 'ps'])
  if (!res.ok) {
    return []
  }
  return (res.data.worktrees ?? [])
    .filter((w) => w.path && (w.address?.worktree || w.worktreeId))
    .map((w) => ({
      displayName: w.displayName || '',
      path: w.path!,
      addressWorktree: w.address?.worktree || w.worktreeId || '',
      worktreeId: w.worktreeId ?? w.address?.worktree ?? null,
      bot: w.bot ?? null,
      botHome: Boolean(w.botHome)
    }))
}

export type OfficialBotChatSummary = {
  id: string
  title: string
  home: boolean
  lastActivityAt: number
  lastAsked: string | null
  lastSaid: string | null
  closed: boolean
}

export async function fetchOfficialBotChats(botName: string): Promise<OfficialBotChatSummary[]> {
  const res = await runOrcaJson<{
    chats?: {
      id: string
      title?: string
      home?: boolean
      lastActivityAt?: number
      lastAsked?: string | null
      lastSaid?: string | null
      closed?: boolean
    }[]
  }>(['bot', 'chats', '--bot', botName], 12000)
  if (!res.ok) return []
  return (res.data.chats ?? []).map((c) => ({
    id: c.id,
    title: c.title || 'Home',
    home: Boolean(c.home),
    lastActivityAt: typeof c.lastActivityAt === 'number' ? c.lastActivityAt : 0,
    lastAsked: c.lastAsked ?? null,
    lastSaid: c.lastSaid ?? null,
    closed: Boolean(c.closed)
  }))
}

export async function fetchOfficialBots(worktrees?: readonly WorktreePsEntry[]): Promise<{
  bots: OfficialBotInfo[]
  warning: string | null
}> {
  const res = await runOrcaJson<{
    bots?: {
      id: string
      name: string
      agent: string
      paused?: boolean
      specialty?: string
      chats?: { count?: number; home?: boolean }
    }[]
  }>(['bot', 'list'])
  if (!res.ok) {
    return { bots: [], warning: `读取官方 Bot 列表失败：${res.error}` }
  }
  const wtList = worktrees ?? []
  const bots: OfficialBotInfo[] = (res.data.bots ?? []).map((b) => {
    const matchedWt = wtList.find((w) =>
      (w.bot === b.name || (w.botHome && w.displayName === b.name)) &&
      (w.addressWorktree.startsWith('folder:') || w.worktreeId?.startsWith('folder:'))
    )
    return {
      id: b.id,
      name: b.name,
      agent: b.agent,
      paused: Boolean(b.paused),
      specialty: b.specialty ?? '',
      chatCount: b.chats?.count ?? 0,
      hasHome: Boolean(b.chats?.home),
      homePath: matchedWt?.path ?? null,
      workspaceId: matchedWt?.addressWorktree.startsWith('folder:') ? matchedWt.addressWorktree : matchedWt?.worktreeId ?? null
    }
  })
  return { bots, warning: null }
}

export async function fetchAgentCatalog(): Promise<{
  catalog: InstalledAgentCatalog[]
  warning: string | null
}> {
  const [installedRes, modelsRes] = await Promise.all([
    runOrcaJson<{ agents?: { id: string; name: string; default?: boolean }[] }>(
      ['agent', 'installed'],
      20000
    ),
    runOrcaJson<
      {
        agent: string
        models?: {
          id: string
          label?: string
          description?: string
          isDefault?: boolean
          defaultEffort?: string | null
          efforts?: { value: string; label?: string }[]
        }[]
      }[]
    >(['agent', 'models'], 30000)
  ])

  if (!installedRes.ok) {
    return {
      catalog: [],
      warning: `未能连接 Orca CLI (${resolveOrcaExecutable()})：${installedRes.error}`
    }
  }

  const modelsByAgent = new Map<string, InstalledAgentCatalog['models']>()
  if (modelsRes.ok && Array.isArray(modelsRes.data)) {
    for (const entry of modelsRes.data) {
      modelsByAgent.set(
        entry.agent,
        (entry.models ?? []).map((m) => ({
          id: m.id,
          label: m.label || m.id,
          ...(m.description ? { description: m.description } : {}),
          isDefault: Boolean(m.isDefault),
          defaultEffort: m.defaultEffort ?? m.efforts?.[0]?.value ?? null,
          efforts: (m.efforts ?? []).map((e) => ({
            value: e.value,
            label: e.label || e.value
          }))
        }))
      )
    }
  }

  const catalog: InstalledAgentCatalog[] = (installedRes.data.agents ?? []).map((a) => ({
    id: a.id,
    name: a.name || a.id,
    isDefault: Boolean(a.default),
    models: modelsByAgent.get(a.id) ?? []
  }))

  const warning = !modelsRes.ok ? `模型列表读取提示：${modelsRes.error}` : null
  return { catalog, warning }
}

export async function setOfficialBotModel(input: {
  botNameOrId: string
  agent: string
  model?: string | null
  effort?: string | null
}): Promise<{ ok: boolean; detail: string }> {
  const args = ['bot', 'set', '--bot', input.botNameOrId, '--agent', input.agent]
  if (input.model && input.model.trim()) {
    args.push('--model', input.model.trim())
  } else {
    args.push('--model', 'default')
  }
  if (input.effort && input.effort.trim()) {
    args.push('--effort', input.effort.trim())
  } else {
    args.push('--effort', 'default')
  }
  const res = await runOrcaJson<unknown>(args)
  if (!res.ok) {
    return { ok: false, detail: res.error }
  }
  return { ok: true, detail: '已同步更新正式版 Orca Bot 的 Agent 与模型配置。' }
}

export async function fetchOfficialBotChatBySessionId(botName: string, sessionId: string) {
  const uuid = normalizeSessionUuid(sessionId)
  if (!uuid) return undefined
  return (await fetchOfficialBotChats(botName)).find((chat) =>
    !chat.home && normalizeSessionUuid(chat.id) === uuid)
}

export async function dispatchToOfficialBotScoped(input: {
  botName: string
  botFolderWorkspaceId: string | null
  existingSessionId?: string | null
  subject: string
  body: string
  newChat?: boolean
  agent?: string | null
  model?: string | null
  effort?: string | null
  launchFn?: typeof launchStudioChatViaCli
  steerNow?: boolean
  sendFn?: typeof sendToExistingSession
}): Promise<{ delivered: boolean; detail: string; sessionId?: string | null; createdNew?: boolean; steered?: boolean }> {
  const { botName, botFolderWorkspaceId, launchFn = launchStudioChatViaCli, sendFn = sendToExistingSession } = input
  if (!botFolderWorkspaceId || !/^folder:\S+$/.test(botFolderWorkspaceId)) {
    return { delivered: false, detail: `未定位到官方 Bot「${botName}」的专属文件夹工作区，已按项目隔离红线拒绝回退到共享主聊天，请先点击刷新同步官方 Bot。` }
  }
  const trimmedBody = input.body.trimStart()
  const text =
    trimmedBody.startsWith('[') || !input.subject.trim()
      ? input.body
      : `【${input.subject.trim()}】\n\n${input.body}`
  const handle = toOrcaSessionHandle(input.existingSessionId)
  if (normalizeSessionUuid(handle) === 'home') return { delivered: false, detail: '项目派活禁止使用 Home' }
  if (handle && !input.newChat) {
    const opts = input.steerNow ? { now: true } : undefined
    let result = await sendFn(handle, text, opts)
    if (!result.delivered) {
      await runOrcaJson(['bot', 'chats', 'open', normalizeSessionUuid(handle)!, '--bot', botName])
      result = await sendFn(handle, text, opts)
    }
    if (result.delivered) {
      return { delivered: true, sessionId: handle, createdNew: false, steered: result.steered, detail: `已发送到官方 Bot「${botName}」在本项目的专属对话` }
    }
  }
  const launch = await launchFn({
    worktreeSelector: botFolderWorkspaceId, agent: input.agent || 'antigravity',
    model: input.model, effort: input.effort, prompt: text, focus: false
  })
  const sessionId = toOrcaSessionHandle(launch.sessionId)
  if (!launch.delivered || !sessionId) return { delivered: false, detail: launch.delivered ? '未获得项目专属会话 ID' : launch.detail }
  return { delivered: true, sessionId, createdNew: true, detail: `已为官方 Bot「${botName}」新建项目专属对话` }
}

/** 仅供 studio.proposeOfficialBots 发起创建提议。严禁发送任何项目任务。 */
export async function dispatchToOfficialBotHomeChat(input: {
  botName: string
  subject: string
  body: string
  worktreeId?: string | null
  agent?: string | null
}): Promise<{ delivered: boolean; detail: string; sessionId?: string | null }> {
  const fullText = input.subject?.trim()
    ? `【${input.subject.trim()}】\n\n${input.body}`
    : input.body

  const chats = await fetchOfficialBotChats(input.botName)
  const targetChat = chats.find((c) => c.home && !c.closed) ?? chats.find((c) => c.home)

  if (targetChat?.id) {
    const handle = toOrcaSessionHandle(targetChat.id) ?? `orca_session_id:${targetChat.id}`
    let sendRes = await sendToExistingSession(handle, fullText)
    if (!sendRes.delivered) {
      // If the chat was closed/sleeping, wake it once then retry
      await runOrcaJson<unknown>(['bot', 'chats', 'open', targetChat.id, '--bot', input.botName]).catch(() => {})
      sendRes = await sendToExistingSession(handle, fullText)
    }
    if (sendRes.delivered) {
      return {
        delivered: true,
        sessionId: handle,
        detail: `已直发到左侧官方 Bot「${input.botName}」的主聊天，正在后台执行…`
      }
    }
    return {
      delivered: false,
      detail: `发送到官方 Bot「${input.botName}」主聊天失败：${sendRes.detail}`
    }
  }

  // Brand-new bot with no Home Chat yet: launch first chat in its bot folder worktree
  if (input.worktreeId) {
    const launchRes = await launchStudioChatViaCli({
      worktreeSelector: input.worktreeId,
      agent: input.agent || 'antigravity',
      prompt: fullText,
      focus: false
    })
    if (launchRes.delivered) {
      return {
        delivered: true,
        sessionId: launchRes.sessionId ?? null,
        detail: `已唤醒左侧官方 Bot「${input.botName}」并开始处理…`
      }
    }
    return { delivered: false, detail: launchRes.detail }
  }

  return {
    delivered: false,
    detail: `官方 Bot「${input.botName}」尚无主聊天，请先在左侧 Bots 列表点击一次它以激活主聊天。`
  }
}

export async function openOfficialBotChat(
  botName: string,
  targetSessionId?: string | null
): Promise<{ opened: boolean; message: string }> {
  const target = targetSessionId == null
    ? (await fetchOfficialBotChats(botName)).find((c) => c.home)?.id
    : normalizeSessionUuid(targetSessionId)
  if (!target) {
    return {
      opened: false,
      message: `官方 Bot「${botName}」尚无打开的会话，请在左侧 Bots 列表中点击一次它以激活主聊天。`
    }
  }
  const openRes = await runOrcaJson<unknown>([
    'bot',
    'chats',
    'open',
    target,
    '--bot',
    botName,
    '--focus'
  ])
  if (!openRes.ok) {
    return { opened: false, message: `打开官方 Bot 对话窗失败：${openRes.error}` }
  }
  return { opened: true, message: `已打开官方 Bot「${botName}」的${targetSessionId ? '项目专属对话' : '主聊天'}。` }
}

export function normalizeSessionUuid(raw: string | null | undefined): string | null {
  if (!raw) return null
  let s = raw.trim()
  if (!s) return null
  if (s.startsWith('orca_session_id:')) s = s.slice('orca_session_id:'.length)
  if (s.startsWith('structured-agent-session-')) s = s.slice('structured-agent-session-'.length)
  const colonIdx = s.indexOf(':')
  if (colonIdx > 0) s = s.slice(0, colonIdx)
  return s.trim().toLowerCase() || null
}

export function toOrcaSessionHandle(raw: string | null | undefined): string | null {
  const uuid = normalizeSessionUuid(raw)
  return uuid ? `orca_session_id:${uuid}` : null
}

export async function launchStudioChatViaCli(input: {
  worktreeSelector: string
  agent: string
  model?: string | null
  effort?: string | null
  prompt: string
  focus?: boolean
}): Promise<{ delivered: boolean; detail: string; sessionId?: string | null }> {
  const args = [
    'agent',
    'launch',
    '--worktree',
    input.worktreeSelector,
    '--agent',
    input.agent,
    '--surface',
    'chat'
  ]
  if (input.focus === true) {
    args.push('--focus')
  }
  const model = input.model?.trim()
  const effort = input.effort?.trim()
  if (model) {
    args.push('--model', model)
    // Orca CLI enforces that --effort is only valid alongside --model
    if (effort) {
      args.push('--effort', effort)
    }
  }
  args.push('--prompt', input.prompt)

  const res = await runOrcaJson<{
    outcome?: { kind?: string; handle?: string; sessionId?: string }
    prompt?: { outcome?: string }
  }>(args, 30000)

  if (!res.ok) {
    return { delivered: false, detail: res.error }
  }
  if (res.data.outcome?.kind && res.data.outcome.kind !== 'structured') {
    return { delivered: false, detail: '未能启动独立 Chat，请检查员工的聊天引擎配置' }
  }
  const rawHandle = res.data.outcome?.sessionId ?? res.data.outcome?.handle ?? null
  const handle = toOrcaSessionHandle(rawHandle) ?? rawHandle
  return {
    delivered: true,
    sessionId: handle,
    detail: `已通过 ${input.agent}${model ? ` / ${model}` : ''}${effort ? ` (${effort})` : ''} 开始处理`
  }
}

export async function sendToExistingSession(
  sessionId: string,
  prompt: string,
  opts?: { now?: boolean }
): Promise<{ delivered: boolean; detail: string; steered?: boolean }> {
  const args = ['agent', 'send', toOrcaSessionHandle(sessionId) ?? sessionId, prompt]
  if (opts?.now) {
    const immediate = await runOrcaJson([...args, '--now'], 25000)
    if (immediate.ok) return { delivered: true, steered: true, detail: '已实时插话' }
    // The running turn may just have ended, or this engine may not support steering.
  }
  const res = await runOrcaJson(args, 25000)
  return res.ok
    ? { delivered: true, steered: false, detail: '已发送到当前员工会话，正在后台处理…' }
    : { delivered: false, steered: false, detail: res.error }
}

export async function stopOrchestrationWorker(dispatchId: string): Promise<{
  ok: boolean; detail: string; processAction?: string | null
}> {
  const res = await runOrcaJson<{ processAction?: string | null }>(
    ['orchestration', 'worker-stop', '--environment', 'local', '--dispatch', dispatchId], 20000)
  return res.ok
    ? { ok: true, detail: '子任务已终止', processAction: res.data?.processAction ?? null }
    : { ok: false, detail: res.error }
}

export type SessionChatTurn = {
  role: 'user' | 'assistant' | 'tool'
  text: string
}

export async function readAgentSessionOutput(
  sessionId: string
): Promise<{ ok: boolean; state: string | null; text: string; turns: SessionChatTurn[] }> {
  const handle = toOrcaSessionHandle(sessionId) ?? sessionId
  const res = await runOrcaJson<{
    state?: string | null
    entries?: { kind?: string; role?: string; name?: string; state?: string; text?: string; content?: string }[]
    messages?: { kind?: string; role?: string; name?: string; state?: string; text?: string; content?: string }[]
  }>(['agent', 'read', handle, '--limit', '16'], 15000)
  if (!res.ok) {
    return { ok: false, state: null, text: `读取对话失败：${res.error}`, turns: [] }
  }
  const items = res.data.entries ?? res.data.messages ?? []
  const turns: SessionChatTurn[] = []
  let pendingTools: string[] = []
  const flushTools = () => {
    if (pendingTools.length === 0) return
    const counts = new Map<string, number>()
    for (const name of pendingTools) counts.set(name, (counts.get(name) ?? 0) + 1)
    const summary = [...counts.entries()]
      .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name))
      .join(' · ')
    turns.push({ role: 'tool', text: summary })
    pendingTools = []
  }

  for (const m of items) {
    if (m.kind === 'tool' && m.name) {
      pendingTools.push(`${m.name}${m.state === 'running' ? '…' : ''}`)
      continue
    }
    const body = (m.text ?? m.content ?? '').trim()
    if (!body) continue
    flushTools()
    if (m.role === 'user' || m.kind === 'user') {
      // Trim verbose studio header wrapper for clean user bubble display
      const reqIdx = body.indexOf('## 本次任务要求')
      const cleanUser =
        reqIdx >= 0
          ? body
              .slice(reqIdx + '## 本次任务要求'.length)
              .split(/\n## /)[0]
              .trim()
          : body.slice(0, 500)
      turns.push({ role: 'user', text: cleanUser || body.slice(0, 300) })
    } else if (m.role === 'assistant' || m.kind === 'assistant' || m.kind === 'message') {
      turns.push({ role: 'assistant', text: body })
    }
  }
  flushTools()

  const assistantTurns = turns.filter((t) => t.role === 'assistant')
  const latestText = assistantTurns[assistantTurns.length - 1]?.text ?? ''
  if (latestText) {
    return { ok: true, state: res.data.state ?? null, text: latestText, turns }
  }
  const toolSteps = items
    .filter((m) => m.kind === 'tool' && m.name)
    .map((m) => `${m.name}${m.state === 'completed' ? ' ✓' : ' …'}`)
  if (res.data.state === 'working') {
    const stepSummary =
      toolSteps.length > 0 ? `\n\n近期操作：${toolSteps.slice(-6).join(' → ')}` : ''
    return {
      ok: true,
      state: 'working',
      text: `员工正在后台专注执行中，尚未输出最终答复…${stepSummary}`,
      turns
    }
  }
  return {
    ok: true,
    state: res.data.state ?? null,
    text:
      toolSteps.length > 0
        ? `已执行步骤：${toolSteps.slice(-6).join(' → ')}（等待最终总结输出）`
        : '员工正在思考或尚未输出回复，请稍后刷新查看。',
    turns
  }
}

export type OrchestrationWorkerRow = {
  dispatchId: string
  taskId: string | null
  runId: string | null
  workerState: string
  dispatchStatus: string
  terminalState: string | null
  coordinatedFrom: string | null
  worktreeId: string | null
  sessionUuid: string | null
  agent: string | null
  stageDetail: string | null
  stageActivity: string | null
  livenessVerdict: string | null
  active: boolean
  createdAt?: number | null
}

export type BotWorkItemSummary = {
  id: string
  title: string
  agent: string | null
  state: string | null
  idle?: boolean
  waitsOnBackground?: boolean
  progressNote?: string | null
  progressUpdatedAt?: number | null
  dispatchId: string
  workspace: string | null
  startedAt: number | null
  source: { source: string; title: string | null }
}

export function extractWorktreePath(id: string | null | undefined, worktrees: readonly WorktreePsEntry[]) {
  if (!id) return null
  const sep = id.indexOf('::')
  if (sep >= 0) return id.slice(sep + 2) || null
  const match = worktrees.find((w) => w.addressWorktree === id || w.worktreeId === id ||
    (id.startsWith('folder:') && w.worktreeId === id.slice(7)))
  return match?.path || (path.win32.isAbsolute(id) || path.posix.isAbsolute(id) ? id : null)
}

export function parseEndpointSessionUuid(endpoint?: string | null) {
  return endpoint?.startsWith('structured:') ? normalizeSessionUuid(endpoint.slice(11)) : null
}

type WorkerProjection = {
  stage?: { worker?: string; dispatch?: string; detail?: string; activity?: string }
  liveness?: { verdict?: string }
  provider?: { id?: string }
  workspace?: { id?: string }
  outcome?: string
}
type RawWorker = Partial<OrchestrationWorkerRow> & {
  resource?: { worktreeId?: string; endpointIncarnation?: string }
  projection?: WorkerProjection
}
const SETTLED = new Set(['succeeded', 'completed', 'failed', 'stopped', 'abandoned', 'cancelled'])

export function isOrchestrationWorkerActive(raw: RawWorker) {
  const stage = raw.projection?.stage
  return (stage?.detail ?? raw.stageDetail) !== 'settled' &&
    !SETTLED.has(raw.dispatchStatus || stage?.dispatch || '') &&
    !SETTLED.has(raw.workerState || stage?.worker || '') &&
    (raw.projection?.liveness?.verdict ?? raw.livenessVerdict) !== 'exited' && raw.terminalState !== 'released'
}

export async function fetchOrchestrationWorkers(limit = 40): Promise<OrchestrationWorkerRow[]> {
  const res = await runOrcaJson<{ workers?: RawWorker[] }>(
    ['orchestration', 'worker-list', '--environment', 'local', '--full', '--limit', String(limit)], 15000)
  if (!res.ok) throw new Error(res.error)
  return (res.data.workers ?? []).filter((w) => w.dispatchId).map((w) => ({
    dispatchId: w.dispatchId!, taskId: w.taskId ?? null, runId: w.runId ?? null,
    workerState: w.workerState || w.projection?.stage?.worker || '',
    dispatchStatus: w.dispatchStatus || w.projection?.stage?.dispatch || '',
    terminalState: w.terminalState ?? null, coordinatedFrom: w.coordinatedFrom ?? null,
    worktreeId: w.resource?.worktreeId || w.projection?.workspace?.id || null,
    sessionUuid: parseEndpointSessionUuid(w.resource?.endpointIncarnation),
    agent: w.projection?.provider?.id || w.agent || null,
    stageDetail: w.projection?.stage?.detail ?? null, stageActivity: w.projection?.stage?.activity ?? null,
    livenessVerdict: w.projection?.liveness?.verdict ?? null,
    active: isOrchestrationWorkerActive(w), createdAt: w.createdAt ?? null
  }))
}

export async function fetchBotWorkList(botName: string): Promise<BotWorkItemSummary[]> {
  const res = await runOrcaJson<{ items?: BotWorkItemSummary[] }>(['bot', 'work', 'list', '--bot', botName], 12000)
  if (!res.ok) throw new Error(res.error)
  return res.data.items ?? []
}

type WorkerTranscript = {
  status?: { worker?: string; terminal?: string; liveness?: string }
  projection?: WorkerProjection
  transcript?: { messages?: { role?: string; blocks?: {
    type: string; name?: string; state?: string; text?: string; callId?: string
  }[] }[] }
}

export function parseWorkerTranscript(data: WorkerTranscript) {
  const { projection, status } = data
  const stage = projection?.stage
  const states = [status?.worker, stage?.worker, stage?.dispatch, stage?.activity, stage?.detail, projection?.outcome]
  const active = isOrchestrationWorkerActive({ projection, workerState: status?.worker,
    terminalState: status?.terminal, livenessVerdict: status?.liveness })
  const state = states.some((s) => s && ['failed', 'stopped', 'abandoned', 'cancelled'].includes(s)) ? 'failed'
    : !active || states.some((s) => s === 'done' || s === 'completed' || s === 'succeeded') ? 'done'
    : states.some((s) => s === 'waiting' || s === 'blocked' || s === 'idle') ? 'waiting' : 'working'
  const turns: SessionChatTurn[] = []
  const tools = new Map<string, number>()
  const flush = () => {
    if (!tools.size) return
    turns.push({ role: 'tool', text: [...tools].map(([name, n]) => n > 1 ? `${name} ×${n}` : name).join(' · ') })
    tools.clear()
  }
  const messages = data.transcript?.messages ?? []
  const finished = new Set(messages.flatMap((m) => (m.blocks ?? [])
    .filter((b) => b.type === 'tool-result' && b.callId).map((b) => b.callId)))
  let latest = ''
  for (const msg of messages) {
    for (const block of msg.blocks ?? []) {
      if (block.type === 'tool-call' && block.name) {
        const name = block.name + (block.state === 'running' && !finished.has(block.callId) ? '…' : '')
        tools.set(name, (tools.get(name) ?? 0) + 1)
      } else if (block.type === 'text' && block.text?.trim() && (msg.role === 'assistant' || msg.role === 'user')) {
        flush()
        const text = block.text.trim()
        turns.push({ role: msg.role, text })
        if (msg.role === 'assistant') latest = text
      }
    }
  }
  flush()
  const step = turns.filter((t) => t.role === 'tool').at(-1)?.text
  const hint = state === 'working' ? '子任务正在运行，尚未输出最终答复…'
    : state === 'waiting' ? '子任务正在等待确认' : state === 'failed' ? '子任务已中止' : '子任务已结束'
  return { ok: true, state, text: latest || hint + (step ? `\n近期操作：${step}` : ''), turns }
}

export async function readWorkerSubtaskOutput(dispatchId: string, sessionUuid?: string | null):
    Promise<{ ok: boolean; state: string | null; text: string; turns: SessionChatTurn[] }> {
  const res = await runOrcaJson<WorkerTranscript>(
    ['orchestration', 'worker-read', '--environment', 'local', '--dispatch', dispatchId, '--limit', '16'], 15000)
  const output = res.ok ? parseWorkerTranscript(res.data)
    : { ok: false, state: null, text: `读取子任务失败：${res.error}`, turns: [] }
  if (sessionUuid && !output.turns.length) {
    const fallback = await readAgentSessionOutput(sessionUuid)
    if (fallback.ok && (fallback.turns.length || !output.ok)) return fallback
  }
  return output
}

export type LiveAgentSessionRow = {
  orcaSessionId: string
  agent: string
  state: 'working' | 'blocked' | 'waiting' | 'done' | string
  worktreeId?: string
  workspace?: string
  title?: string
  lastAssistantMessage?: string | null
  updatedAt?: number
}

export async function fetchRunningAgentSessions(): Promise<LiveAgentSessionRow[]> {
  const res = await runOrcaJson<{ agents?: LiveAgentSessionRow[] }>(['agent', 'list'], 15000)
  if (!res.ok) {
    return []
  }
  return res.data.agents ?? []
}
