# AI 公司工作室 V5.2 — 员工子任务/并行进程实时可观测方案

> 目标：解决「员工（尤其是官方 Bot，如 `程序员`）在当前项目目录下启动一个或多个子任务 / Orchestration Worker 后，工作室立刻错误显示为 `待命`、看不到子任务进程、甚至提前误触发自动交接」的问题。
>
> 设计原则：**严格项目隔离红线零妥协 · 全流程持续可见 · 界面极简克制（空闲零干扰）· Windows CLI 轻量低开销**。

---

## 1. 根因分析

1. **为什么 `程序员` 干着活却显示 `待命`？**
   - Orca 官方 Bot（如 `程序员`，位于 `~/.orca/bots/<bot-id>`）接到项目派活后，会通过 `orca orchestration worker-start` 在当前项目工作区（如 `C:\projects\project-a`）启动一个或多个后台 **Orchestration Worker**（结构化会话 `structworker_*`，UI 顶部标签带 `⚙` 图标）。
   - Bot 启动子任务后，自己的本轮对话随即结束（`state: "done"`，回复类似「已启动 3 项 P2 和 1 项 P3 整改…」），进入异步等待状态，直到子任务发回 `worker_done` 邮件才会唤醒 Bot 汇总最终交付。
   - 当前 `src/worker.ts` 只检查 `seat.activeSessionId` 对应的主对话状态，完全没有关联该员工在当前项目下启动的活跃子任务，导致：
     1. 员工瞬间变回 **`待命`**，老板误以为干完了或卡死了；
     2. 看不到子任务开到了几个、各自跑到哪一步；
     3. 若员工配置了 `auto_handoff`，`pollScope()` 可能把「已启动子任务」这条中间回复误当成最终交付，提前把任务交给了下一棒（如 `测试与评测`）。

2. **Orca 已有且可从可信 Worker 直接读取的权威数据源**
   - `orca orchestration worker-list --environment local --full --limit 40 --json`（剥离终端/会话环境变量后返回 `scope.source: "all"`）：单次调用即可拿到本机全部近期 Worker，含 `dispatchId`、`taskId`、`runId`、`workerState`、`dispatchStatus`、`terminalState`、`coordinatedFrom`、`resource.worktreeId`（如 `<uuid>::C:\projects\project-a`）、`resource.endpointIncarnation`（如 `structured:<sessionUuid>`）、`projection.stage`、`projection.liveness.verdict`。
   - `orca bot work list --bot <botName> --json`：返回该官方 Bot 启动的所有未关闭工作项（支持并行多子任务），含 `id`、`title`、`agent`、`state`（`working | completed | failed | stopped | unverifiable`）、`idle`、`waitsOnBackground`、`progressNote`、`progressUpdatedAt`、`dispatchId`、`workspace`、`startedAt`、`source: { source, title }`（其中 `source.title` 对应发起聊天的标题，例如项目专属会话 `"project-a 派活 · ..."` 与共享主聊天 `"Home"` 清晰区分）。
   - `orca orchestration worker-read --environment local --dispatch <dispatchId> --limit 16 --json`：直接读取指定子任务的结构化 transcript（含 `tool-call` / `tool-result` / `text` blocks）与实时状态。
   - `orca agent list --json`（已有的 `cachedSessions`）：活跃的结构化子任务会话 `endpointIncarnation` UUID 往往可直接命中，0 额外 CLI 开销即可补充实时状态与标题。

---

## 2. 核心设计目标与硬红线

1. **红线 1 — 严守项目隔离（绝对不串台）**
   - 项目 A（`scopeKey = ws:c:/projects/project-a`）**只能**归属和展示属于项目 A 的子任务。
   - 项目 B（`scopeKey = ws:c:/projects/project-b`）**绝对不能**看到项目 A 的子任务，也不能因为员工在项目 A 跑子任务而把项目 B 里的该员工标成 `working`（项目 B 仅通过已有 `busyInOtherScopes` 显示温和提示 `另在 project-a 忙碌`）。
   - `studio.readSubtaskOutput` 必须校验 `dispatchId` 属于当前 `scopeKey`，跨项目请求直接拒绝。
   - 严禁把来自官方 Bot 共享 `Home` 聊天的子任务（`source.title === 'Home'` 且未绑定当前项目 `rt.sessionId`）串入项目作用域。

2. **红线 2 — 子任务未全部彻底结束前，员工始终保持「工作中」**
   - 只要员工在当前项目下有 `>= 1` 个活跃子任务（无论 1 个还是多个并行，或是子任务再拉起的同 `runId` 协助子任务）：
     - `working(scopeKey, seatId)` 必须返回 `true`；
     - 2.5D 小人保持打字动画、蓝光屏幕、蓝色地面光环，头顶气泡显示 **`工作中 · N 个子任务`**；
     - 员工胶囊、状态栏、顶部计数芯片、会议大厅与单人停靠栏的工作进度条均持续展示忙碌态；
     - 后台 3 秒轮询 `workingPollTimer` 持续运行，不得提前停止。

3. **红线 3 — 禁止在子任务进行中提前误触发自动交接**
   - 当 `pollScope()` 收到员工的新回复（如「已启动 3 项整改子任务…」），但该员工在当前 `scopeKey` 下仍有活跃子任务时：
     - 允许将这条中间进度回复正常记录到会议室信息流（带去重），让老板知晓；
     - **严禁**触发 `auto_handoff` 或 `[[HANDOFF:...]]`；
     - **必须保留** `seat.pendingAutoHandoffOverride`（不清空为 `null`），直到所有子任务结束、员工发出真正的最终完工汇报时，再按原策略或老板本次的开关状态（`交下一棒` / `仅汇报老板`）执行交接。

4. **红线 4 — Windows 页面文件与并发安全（防 `os error 1455`）**
   - `buildCleanCliEnv()` 必须清理 `ORCA_TERMINAL_HANDLE`、`ORCA_AGENT_SESSION_ID`、`ORCA_SESSION_ID`，确保 CLI 永远运行在干净的非终端环境。
   - 空闲态（`worker-list` 无活跃 Worker 且无最近派活）**0 额外 `bot work list` 调用**。
   - 存在活跃 Worker 时，对相关官方 Bot 的 `bot work list` 与 `worker-read` 调用必须**串行执行**（严禁一次性并发拉起 8 个 `orca.exe`），且单轮轮询中 `worker-read` 进度抽样上限为 4 个子任务（已有 `progressNote` 时直接复用不额外调 `worker-read`）。

5. **红线 5 — 界面极简清爽（空闲 0 干扰）**
   - 员工无活跃子任务时，界面与现有版本完全一致，不新增任何常驻标签、栏位或按钮。
   - 有活跃子任务时，仅在现有蓝色工作条内缩进展示紧凑子任务进程行，并在现有「查看结果 / 进度」弹窗顶部按需浮现轻量切换标签（`主对话` | `⚙ 子任务 1` | `⚙ 子任务 2`）。
   - 所有新增 UI 文本必须经过 `esc()` 转义，严格保留 `01f5540` 提交中的 XSS 与安全边界修复。

---

## 3. 协议层改造（`src/protocol.ts`）

### 3.1 新增类型

```ts
export type SubtaskWorkerState = 'working' | 'waiting' | 'done' | 'failed'

export type SubtaskWorkerView = {
  dispatchId: string
  taskId?: string | null
  runId?: string | null
  title: string
  agent: string | null
  state: SubtaskWorkerState
  stateLabel: string
  workspacePath?: string | null
  workspaceName?: string | null
  activityText?: string | null
  startedAt?: number | null
  sessionId?: string | null
}
```

### 3.2 扩展 `LiveSeatView`

```ts
export type LiveSeatView = {
  // ...现有字段保持不变
  activeSubtasks?: SubtaskWorkerView[]
  activeSubtaskCount?: number
}
```

### 3.3 新增 RPC（`PluginRequests`）

```ts
'studio.readSubtaskOutput': {
  input: { scopeKey?: string | null; seatId?: string | null; dispatchId: string }
  output: {
    ok: boolean
    state: string | null
    title?: string | null
    agent?: string | null
    text: string
    turns?: { role: 'user' | 'assistant' | 'tool'; text: string }[]
  }
}
```

> 注：不修改 `orca-plugin.json` 的任何 `capabilities`，确保更新时保持 `approval: "kept"`。

---

## 4. CLI 桥接层改造（`src/orca-cli-bridge.ts`）

1. **环境变量清理 (`buildCleanCliEnv`)**：
   - 增加删除：`delete env.ORCA_TERMINAL_HANDLE`、`delete env.ORCA_AGENT_SESSION_ID`、`delete env.ORCA_SESSION_ID`。

2. **类型与辅助函数导出**：
   - `OrchestrationWorkerRow`：
     ```ts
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
     ```
   - `BotWorkItemSummary`：
     ```ts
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
     ```
   - `extractWorktreePath(worktreeId, worktrees)`：
     - 若含 `::`（如 `<uuid>::C:\projects\project-a`），取 `::` 右侧路径；
     - 若为 `folder:<uuid>` 或匹配 `worktrees` 中的 `addressWorktree` / `worktreeId`，返回对应的 `w.path`；
     - 若本身是绝对路径，直接返回；否则返回 `null`。
   - `isOrchestrationWorkerActive(raw)`：
     - 终态集合 `SETTLED = new Set(['succeeded', 'completed', 'failed', 'stopped', 'abandoned', 'cancelled'])`；
     - 活跃判定：
       - `stage.detail !== 'settled'` 且
       - `!SETTLED.has(dispatchStatus)` 且
       - `!SETTLED.has(workerState)` 且
       - `liveness.verdict !== 'exited'` 且
       - `terminalState !== 'released'`。
   - `parseEndpointSessionUuid(endpointIncarnation)`：
     - 解析 `"structured:<uuid>"` -> `normalizeSessionUuid(uuid)`。

3. **三个新增查询方法**：
   - `fetchOrchestrationWorkers(limit = 40): Promise<OrchestrationWorkerRow[]>`：
     - 调用 `runOrcaJson(['orchestration', 'worker-list', '--environment', 'local', '--full', '--limit', String(limit)], 15000)`；
     - 映射每条记录（兼容 `resource.worktreeId` / `projection.workspace.id`、`projection.provider.id`、`resource.endpointIncarnation`）。
   - `fetchBotWorkList(botName: string): Promise<BotWorkItemSummary[]>`：
     - 调用 `runOrcaJson(['bot', 'work', 'list', '--bot', botName], 12000)`；
     - 返回 `res.data.items ?? []`。
   - `readWorkerSubtaskOutput(dispatchId: string, sessionUuid?: string | null)`：
     - 调用 `runOrcaJson(['orchestration', 'worker-read', '--environment', 'local', '--dispatch', dispatchId, '--limit', '16'], 15000)`；
     - 解析 `transcript.messages[]`：
       - `block.type === 'tool-call'`：聚合同步/连续工具调用为 `{ role: 'tool', text }`（例如 `shell ×3 · read_file…`，正在运行的工具标 `…`）；
       - `block.type === 'text'`：按 `msg.role` 转为 `user` / `assistant` turn；
     - 结合 `status.worker` / `projection.stage` 推导可读状态（`working` / `waiting` / `done` / `failed`）；
     - 若 `turns` 为空且状态仍为 `working`，生成清晰的进行中提示（附带最近工具步骤）；
     - 若 `worker-read` 失败或无有效内容且传入了 `sessionUuid`，优雅降级调用 `readAgentSessionOutput(sessionUuid)`。

---

## 5. Worker 核心调度与归属引擎改造（`src/worker.ts`）

### 5.1 依赖注入与缓存
- 在 `activateStudio(orca, sessions)` 的 `sessions` 参数中新增可选注入项（方便单元测试全模拟，不触碰真实 CLI）：
  - `fetchOrchestrationWorkers?: typeof fetchOrchestrationWorkers`
  - `fetchBotWorkList?: typeof fetchBotWorkList`
  - `readWorkerSubtaskOutput?: typeof readWorkerSubtaskOutput`
- Worker 内部维护轻量缓存：
  - `cachedWorkers: OrchestrationWorkerRow[] = []`
  - `cachedBotWorkByBot = new Map<string, BotWorkItemSummary[]>()`
  - `subtaskActivityByDispatch = new Map<string, string>()`
  - `seenSubtasksByScope = new Map<string, Map<string, SubtaskWorkerView>>()`（记录本项目曾出现过的子任务元数据，上限每项目 40 条，用于子任务刚完成时弹窗仍可点击刷新读取最终输出，同时依然严格按 `scopeKey` 隔离！）

### 5.2 `refreshCliData()` 的按需低开销拉取
- `cachedWorkers = await (sessions.fetchOrchestrationWorkers ?? fetchOrchestrationWorkers)()`（1 次调用）。
- 判断是否需要刷新 `bot work list`：
  - 存在活跃 Worker（`cachedWorkers.some((w) => w.active)`）**或** 存在正在/刚派活的官方 Bot 座位（`Date.now() < recentDispatchUntil` 或已有 `cachedBotWorkByBot` 中的活跃项待确认收尾）。
  - 需要时，**串行**遍历公司内已绑定官方 Bot 的座位（按 `botName` 去重），调用 `(sessions.fetchBotWorkList ?? fetchBotWorkList)(botName)` 更新 `cachedBotWorkByBot`。
  - 若无活跃 Worker 且无需收尾，清空旧活跃缓存而不额外起进程。

### 5.3 严格项目隔离归属算法 `resolveActiveSubtasksForScope(scopeKey)`

核心原则：**双重锚定（工作区归属 × 发起者归属），任何跨项目信号一律 Fail-Closed 拒绝**。

1. **计算当前作用域信息**：
   - `scope = company.scopes[scopeKey]`
   - `scopePath = scope.meta.workspacePath ? normalizePathKey(scope.meta.workspacePath) : ''`
   - `scopeName = (scope.meta.workspaceName || '').trim().toLowerCase()`
   - 其他已知项目路径集合 `otherScopePaths` 与其他项目名称集合 `otherScopeNames`（排除自身）。

2. **来源标题匹配辅助 `sourceTitleMatchesScope(title)`**：
   - `clean = String(title || '').trim().toLowerCase().replace(/^\[([^\]]+)\]/, '$1')`
   - 若 `!clean` -> 返回 `'unknown'`；
   - 若 `clean === 'home'` -> 返回 `'home'`（严禁归入项目作用域！）；
   - 若 `scopeName && (clean === scopeName || clean.startsWith(scopeName + ' ') || clean.startsWith(scopeName + '：') || clean.startsWith(scopeName + ':'))` -> 返回 `'match'`；
   - 若命中任意其他项目名 `otherName` 前缀 -> 返回 `'other'`（**严格拒绝**）；
   - 否则返回 `'unknown'`。

3. **工作区匹配辅助 `workerMatchesScope(worktreeId, workspaceName, sourceTitle)`**：
   - 先检查 `titleMatch = sourceTitleMatchesScope(sourceTitle)`：
     - 若 `titleMatch === 'other'` -> 直接 `false`；
     - 若 `titleMatch === 'home'` -> 直接 `false`（除非 `coordinatedFrom` 明确命中本项目 `rt.sessionId`）。
   - 解析 `rawPath = extractWorktreePath(worktreeId, cachedWorktrees)`：
     - **情况 A：`rawPath` 是非 Bot Home 的真实本地路径**：
       - `wp = normalizePathKey(rawPath)`；
       - 若 `scopePath && (wp === scopePath || wp.startsWith(scopePath + '/'))` -> `true`；
       - 若 `wp` 落在任意其他已知项目的路径下 -> 直接 `false`；
       - 若 `wp` 是独立 git child worktree（不在任何其他项目路径下），仅当 `workspaceName`（小写）等于 `scopeName` 且 `titleMatch === 'match'` 时返回 `true`，否则 `false`。
     - **情况 B：`rawPath` 是 Bot Home 路径（`isBotHomePath` / `isBotHomeWorkspace`）**：
       - 仅当 `titleMatch === 'match'` 时返回 `true`（说明确由本项目的专属聊天发起，绝不串给其他项目），否则 `false`。
     - **情况 C：`rawPath` 为空**：
       - 仅当 `workspaceName && scopeName && workspaceName.toLowerCase() === scopeName && titleMatch !== 'home' && titleMatch !== 'other'` 且不存在同名冲突作用域时返回 `true`，否则 `false`。

4. **三步归属（支持 1 个或多个并行子任务 + 嵌套协助子任务 + `studio-agent`）**：
   - 建立索引 `workerByDispatch = new Map(cachedWorkers.map(w => [w.dispatchId, w]))`，以及活跃子任务集合。
   - **Step 1（官方 Bot 的 `bot work list` 归属）**：
     - 遍历 `company.seats` 中 `bindingKind === 'orca-bot'` 且有 `botName` 的员工：
     - 读取 `items = cachedBotWorkByBot.get(seat.botName) ?? []`；
     - 对每条 `item`：
       - 查找对应 `w = workerByDispatch.get(item.dispatchId)`；
       - 判定活跃：`w ? w.active : (item.state === 'working' || item.state === 'unverifiable')`（若 `w` 存在且已 settled，直接跳过，避免残留）；
       - 若 `w?.coordinatedFrom` 含某 UUID 且在 `sessionOwnerIndex` 中归属于其他 `scopeKey` -> 严格拒绝；
       - 校验 `workerMatchesScope(w?.worktreeId ?? null, item.workspace, item.source?.title ?? null)` -> 不通过则跳过；
       - 归属到 `(scopeKey, seat.id)`，并记录 `ownedRunIds.set(w.runId, seat.id)`（若 `w?.runId` 存在）。
   - **Step 2（`coordinatedFrom` 直接归属，覆盖 `studio-agent` 与未登记 `bot_work` 的子任务）**：
     - 遍历所有 `w`（`w.active === true` 且未在 Step 1 归属到本 `scopeKey`）：
     - 若 `w.coordinatedFrom` 解析出的 session UUID 匹配本 `scopeKey` 中某员工 `rt.sessionId`（经 `canUseSessionForScope` 验证），且 `workerMatchesScope(w.worktreeId, null, null)` 通过 -> 归属到该员工，并记录 `ownedRunIds.set(w.runId, seat.id)`。
   - **Step 3（同 `runId` 的并行/嵌套子任务归属）**：
     - 遍历其余 `w.active === true` 且 `w.runId && ownedRunIds.has(w.runId)` 的 Worker：
     - 若 `workerMatchesScope(w.worktreeId, null, null)` 通过且其 `coordinatedFrom` 不属于其他项目 -> 自动归属到同一员工（这样程序员开 3 个并行子任务，或子任务再开 helper，全部一目了然！）。

5. **构建 `SubtaskWorkerView` 并写入 `seenSubtasksByScope`**：
   - 结合 `cachedSessions`（按 `w.sessionUuid` 匹配）补全实时 `title`、`agent`、`sessionState`；
   - 状态映射：
     - `waiting`（`等待确认`）：`item?.idle || matchedSession?.state === 'waiting' || matchedSession?.state === 'blocked'`；
     - `working`（`后台任务运行中`）：`item?.waitsOnBackground`；
     - `working`（`运行中`）：其余活跃态。
   - `activityText` 优先级：
     1. `item?.progressNote`（Orca 原生 `task-update --note`）
     2. `subtaskActivityByDispatch.get(dispatchId)`（轮询抽样得到的最新工具/步骤）
     3. `matchedSession?.lastAssistantMessage` 首行摘要（如有）
     4. `null`
   - 按 `startedAt ?? 0` 升序 + `dispatchId` 稳定排序，避免刷新时多行跳动。
   - 同步缓存到 `seenSubtasksByScope.get(scopeKey)`，确保 `readSubtaskOutput` 对当前项目的活跃及刚结束子任务均放行、对其他项目严格拦截。

### 5.4 `working()`、`pollScope()`、`buildSnapshot()`、`broadcastUpdate()` 与新 RPC
- `working(scopeKey, seatId)`：
  - 主会话在 `working` 或 `optimisticWorkingUntil > now` **或** `(resolveActiveSubtasksForScope(scopeKey).get(seatId)?.length ?? 0) > 0` 时返回 `true`。
- `pollWorkingSeats()`：
  - 凡是存在 `rt.sessionId`、`optimisticWorkingUntil` **或** `resolveActiveSubtasksForScope(key).size > 0` 的作用域均参与轮询；
  - 只要任意作用域仍有活跃子任务，`anyBusy = true`，保持 3 秒轮询不停止。
- `pollScope(scopeKey, manual)`：
  - 先计算 `subtasksBySeat = resolveActiveSubtasksForScope(scopeKey)`；
  - 若 `seatSubtasks.length > 0`：
    - `anyBusy = true`；
    - 对缺少 `progressNote` 的活跃子任务（单轮最多串行 4 个）调用 `(sessions.readWorkerSubtaskOutput ?? readWorkerSubtaskOutput)(st.dispatchId, st.sessionId)`，提取最新工具调用或最新一句文本写入 `subtaskActivityByDispatch`（若有变化置 `changed = true`）；
    - 若父会话发来新回复（例如「已启动 3 项整改子任务…」），允许正常写入 `meetingFeed` 与 `seat.lastReplyText`，但**跳过 `autoHandoffQueue`（包含显式 `[[HANDOFF:...]]` 与默认 `auto_handoff`），且不清空 `seat.pendingAutoHandoffOverride`**！
  - 等所有子任务完成（`seatSubtasks.length === 0`）后，父会话收到 `worker_done` 发出最终完工回复时，`pollScope()` 正常走完交接逻辑并清空 `pendingAutoHandoffOverride`。
- `buildSnapshot()`：
  - 每个 `LiveSeatView` 填充 `activeSubtasks` 与 `activeSubtaskCount: activeSubtasks.length`；
  - 当 `isOptimisticWorking` 为 `true` 且 `activeSubtasks.length > 0` 时：
    - `liveBubbleText = effectiveSeat.roleId === 'hr' ? \`执行人事 · ${activeSubtasks.length} 子任务\` : \`工作中 · ${activeSubtasks.length} 个子任务\``；
    - `liveActivityText` 优先拼接子任务概要（如 `子任务：${first.title}${n > 1 ? \` 等 ${n} 项\` : ''}${first.activityText ? \` · ${first.activityText}\` : ''}`）。
- `broadcastUpdate()`：
  - 将 `s.activeSubtasks?.map((t) => [t.dispatchId, t.state, t.activityText ?? ''])` 纳入 `sig` 对比，确保子任务新增/步骤变化/结束时及时推送 `studio.updated`。
- 注册 `studio.readSubtaskOutput`（并加入 `scopedRequests`）：
  - 先从当前 `resolveActiveSubtasksForScope(scopeKey)` 或 `seenSubtasksByScope.get(scopeKey)` 查找 `dispatchId`；
  - 若不在当前 `scopeKey` 中，直接返回 `{ ok: false, state: null, text: '当前项目中未找到该子任务（已按项目隔离策略拦截）', turns: [] }`；
  - 若命中，调用 `(sessions.readWorkerSubtaskOutput ?? readWorkerSubtaskOutput)(dispatchId, matched.sessionId)`，补全 `title` 与 `agent` 后返回。

---

## 6. 前端 UI 改造（`ui/office-views.js`、`ui/office-app.js`、`ui/styles.css`）

### 6.1 工作进度卡片内置紧凑子任务进程列表（`renderWorkingStrip`）
- 在会议大厅 `#slot-meeting-working` 和员工停靠栏 `#slot-dock-live` 复用的 `renderWorkingStrip(liveSeats, compact)` 中：
  - 将 `.working-card` 升级为纵向弹性布局（顶行保持与原来一模一样的 `working-card-top`：旋转指示器 + 员工名 + 活动摘要 + `看进度` / `↗ 详情`）。
  - 仅当 `ls.activeSubtasks && ls.activeSubtasks.length > 0` 时，在顶行下方渲染 `.working-subtasks` 容器：
    - 每个子任务一行 `.working-subtask-row`：
      - 缩进树形符 `↳` + 状态圆点（蓝脉动=运行中，琥珀=等待确认）
      - 引擎胶囊（如 `codex`）
      - 子任务标题（`truncate`）
      - 非 `compact` 模式下附带最新进度摘要 `· ${activityText}`（`truncate`）
      - 右侧紧凑按钮 **`看进程`**（`data-watch-subtask="${esc(st.dispatchId)}" data-watch-seat="${esc(ls.seat.id)}"`）
    - 点击整行或 `看进程` 按钮直接打开局内进度弹窗并定位到该子任务标签！
  - 空闲或无子任务时完全不渲染 `.working-subtasks`，零视觉负担。

### 6.2 局内结果/进度弹窗支持多标签查看子任务进程（`renderAnswerModal` + `office-app.js`）
- `ui` 状态新增：
  - `answerSubtaskId: null`（`null` 表示当前看主对话；非空表示当前看该 `dispatchId` 的子任务进程）
  - `answerSubtaskMeta: null`（记录当前查看子任务的 `{ dispatchId, title, agent, stateLabel }`，即使子任务刚结束也不会突然消失）
  - `answerSubtaskLoading: false`
  - `answerSubtaskState: null`
  - `answerSubtaskText: ''`
  - `answerSubtaskTurns: []`
- `openAnswerModalFor(seatId, subtaskDispatchId = null)`：
  - 支持直接切到主对话或指定子任务；
  - 切到子任务时调用 `req('studio.readSubtaskOutput', { seatId, dispatchId: subtaskDispatchId })` 并渲染 transcript turns；
  - 保留原有 `openAnswerModalFor(seatId)` 单参数调用完全兼容。
- 弹窗顶部标签栏 `.modal-subtask-tabs`（仅在 `ls.activeSubtasks?.length > 0 || ui.answerSubtaskId` 时显示）：
  - `💬 主对话`（切换回员工主对话）
  - 对每个 `st` in `ls.activeSubtasks`（以及刚结束但正在查看的 `ui.answerSubtaskMeta`）：显示 `⚙ ${st.agent ? st.agent + ' · ' : ''}${shortTitle}` + 实时状态点。
  - 在子任务标签页内：
    - 顶部展示一行紧凑状态条（状态徽章 + 完整子任务标题 + 引擎）；
    - 正文复用 `.chat-thread`（`.chat-tool-pill` 展示实时工具调用、`.chat-bubble-assistant` 展示子任务输出）；
    - 右上角 **`刷新`** 按钮刷新当前激活标签（主对话或当前子任务）；
    - 底部追问输入框保持可用（向父员工 `ls.seat.name` 发送追问或纠偏指令，placeholder 提示清晰）。

### 6.3 外科手术式局部刷新与零中断保证（`ui/office-app.js`）
- **不要**把 `activeSubtasks` 放进 `computeStructureSig()`，避免子任务进度每 3 秒更新时触发整页重绘打断输入框打字、语音或粘贴图片！
- `applySurgicalLiveUpdate()` 已经原地刷新 `#slot-meeting-working`、`#slot-dock-live`、`#slot-stage-chip`、2.5D 场景气泡和 `.seat-pill` 状态点，并在末尾调用 `bindLiveStripActions(selected)`；只需在 `bindLiveStripActions()` 中补充绑定 `[data-watch-subtask]` 点击事件即可。
- 2.5D 场景（`ui/office-scene.js`）已将 `liveStatus` 与 `liveBubbleText` 纳入重绘签名，员工头顶将自动显示蓝色旋转标 + `工作中 · N 个子任务`，无需大改 3D 渲染器。

---

## 7. 验收测试清单（`src/worker.test.ts` + 实机验证）

在保留现有 **26 项**单元测试全部通过的基础上，新增以下回归测试：

1. **并行子任务保持工作中 + 严格项目隔离**：
   - 项目 A（`proj-a`）中 `程序员`（官方 Bot）主会话已 `done`（回复「已启动 2 个并行子任务」），但存在 2 个运行中的项目 A 子任务（如 `ctx_sub_1`、`ctx_sub_2`）；
   - 验证：
     - 项目 A 快照中 `程序员` 为 `liveStatus: 'working'`、`activeSubtaskCount === 2`、`liveBubbleText` 含 `2 个子任务`、`activeSubtasks` 含标题与实时进度；
     - 项目 B（`proj-b`）快照中 `程序员` 为 `liveStatus: 'idle'`、`activeSubtaskCount === 0`，且 `busyInOtherScopes` 包含项目 A 名称（绝不泄露项目 A 子任务详情！）；
     - 来自 `Home` 聊天或项目 B 路径的子任务绝不归入项目 A。
2. **禁止子任务进行中提前误触发自动交接**：
   - `程序员` 配有 `handoffPolicy: 'auto_handoff'`、下一棒 `测试与评测`，在项目 A 派活后先发出中间回复「已启动整改子任务」同时子任务仍在运行；
   - 验证：`pollWorkingSeats()` 记录了中间回复，但**未派发**给 `测试与评测`，且 `pendingAutoHandoffOverride` 完整保留；
   - 子任务全部结束后，`程序员` 发出最终回复「整改完成」，再次轮询后正常自动交接给 `测试与评测`，且 `程序员` 在项目 A 不再卡在 `working`。
3. **子任务进程读取隔离（`studio.readSubtaskOutput`）**：
   - 在项目 A 调用 `studio.readSubtaskOutput({ dispatchId: 'ctx_sub_1' })` 成功返回子任务的 `turns` 与 `text`；
   - 在项目 B 调用 `studio.readSubtaskOutput({ dispatchId: 'ctx_sub_1' })` 被严格拦截（`ok: false`）。
4. **实机验收与编码安全**：
   - 全部源码文件严格 UTF-8 校验通过（0 个 `\uFFFD`，0 处异常省略号破坏引号/反斜杠）；
   - `node --check ui/office-views.js`、`ui/office-app.js`、`ui/office-scene.js` 全部通过；
   - `orca plugin validate`、`orca plugin check`、`orca plugin test`（原有 26 + 新增 >= 3，全通过）；
   - `orca plugin update local.company-studio --json` 确认 `approval: "kept"`；
   - 预热截图 + 最终实机截图 `verify-v16-hall.png`（1280×1420）和 `verify-v16-sidebar.png`（420）均 `settled: true`、`errors: []`，且 `orca plugin logs local.company-studio` 截图前后无新增报错。
