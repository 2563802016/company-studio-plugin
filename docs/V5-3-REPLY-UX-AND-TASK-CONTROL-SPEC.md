# AI 公司工作室 V5.3 — 回复排版升级（大厅简短 / 单员工完整直显）与执行中实时插话/终止方案

> 目标：
> 1. 彻底消除简短预览条中的 Markdown 原始符号乱码（`##`、`###`、`**`、`` ` ``、`|---|`、`---`）；
> 2. 区分使用场景：**会议大厅**保持简短汇总与可展开卡片，**进入单个员工视角**时直接以完整排版卡片展示该员工的最新交付结果（有多少显示多少，不再压成一行绿条）；
> 3. 支持**任务执行中实时插话纠偏（`orca agent send --now`）**与**一键硬终止任务/子任务（`orca orchestration worker-stop` + 紧急终止插话）**，且严格守住多项目隔离红线。

---

## 1. 现状问题与 Orca 原生机制核实

### 1.1 回复展示问题
- **预览条出现 Markdown 源码符号**：`src/worker.ts` 仅做 `fullReply.replace(/\s+/g, ' ').slice(0, 260)`，导致 `.reply-strip` 直接把 `## 标题 ### 一、清理结果 **7 个文件** \`path\`` 裸露出来，阅读体验像乱码。
- **单员工页面信息被压成单行**：点进 `程序员` 等单个员工后，其回复只被塞在单行绿色 `.reply-strip` 里，必须每次再点「查看结果」弹窗才能看到正文；而用户希望**会议大厅保持简短汇总、单员工页直接正常完整显示最新结果**。
- **`renderSafeMarkdown` 缺少高频排版元素**：AI 汇报常用的 Markdown 表格（`| 列1 | 列2 |`）、水平分割线（`---`）、引用块（`> ...`）目前按普通文本渲染。

### 1.2 执行中发消息 / 终止任务的真实机制（已查证 Orca 源码）
- **`orca agent send <id> <text>` 默认是排队模式（`queue`）**：
  - 核查 `orca/src/main/runtime/agent-conversations/agent-conversation-send.ts`：当员工对话正在 `working` 时，普通 `agent send` 会把新消息**排在当前回合之后**，员工做完一整轮才看得到，无法中途纠偏或叫停。
  - **Orca 原生支持 `--now` 实时插话参数**（`orca agent send <id> <text> --now`）：`delivery: 'now'` + `steerWithRunningTurnOptions: true`，可直接把老板的新消息注入正在运行的回合实现**实时插话纠偏**！
- **子任务硬终止机制**：
  - Orca 原生提供 **`orca orchestration worker-stop --environment local --dispatch <dispatch_id> --json`**，可对指定子任务立即加围栏并硬停止其进程与拉起的所有协助子进程（绝不删 worktree，绝不误伤无关进程）。

---

## 2. 模块一：Markdown 预览净化与完整排版升级

### 2.1 统一纯文本预览净化函数（`stripMarkdownForPreview`）
- 在 `src/worker.ts`（生成 `lastOutputPreview`）和 `ui/office-views.js`（所有单行提醒条、引用预览、活动摘要）中使用统一规则净化 Markdown 原始符号：
  1. 去掉围栏代码块定界符 ```` ```lang ```` 与 ```` ``` ````（代码块较长时压为 `[代码片段]`）；
  2. 去掉行首标题 `#`~`######`、引用符 `>`、水平分割线 `---`/`***`/`___`、表格分隔行 `|---|---|`；
  3. 去掉表格外框竖线，将表单元格用空格/顿号柔和衔接；
  4. 去掉加粗/斜体/删除线标记（`**x**`、`__x__`、`*x*`、`~~x~~` -> `x`）；
  5. 去掉行内反引号 `` `x` `` -> `x`；
  6. 将 Markdown 链接 `[文字](url)` 转为 `文字`；
  7. 将行首列表符 `- ` / `* ` / `• ` 清理干净；
  8. 多个换行按段落合并为 ` · ` 或空格，再按 `maxLen` 截断并补 `…`。
- 验收标准：在任何单行通知条（`.reply-strip`）与引用预览（`.meeting-quote`）中，**不再出现** `##`、`###`、`**`、`` ` ``、`|---|`、`---` 等原始 Markdown 符号。

### 2.2 升级 `renderSafeMarkdown(raw)`（`ui/office-views.js`）
- **安全红线**：必须继续在最外层先执行 `esc(text)` 转义全部 HTML，绝不引入任何 XSS 风险（严守 `01f5540` 提交标准）。
- 新增支持（全部基于转义后的文本安全渲染）：
  1. **Markdown 表格**：识别连续 `|...|` 行且第 2 行为 `|---|` 分隔行，渲染为 `<div class="md-table-wrap"><table class="md-table"><thead><tr><th>...</th></tr></thead><tbody>...</tbody></table></div>`；
  2. **水平分割线**：独立行 `---` / `***` / `___` 渲染为 `<hr class="md-hr" />`；
  3. **引用块**：连续 `> ...`（转义后为 `&gt; ...`）渲染为 `<blockquote class="md-quote">...</blockquote>`；
  4. **标题**：支持 `#` ~ `####`（`h3` / `h4`），支持有序列表 `<ol>` 与无序列表 `<ul>`；
  5. **行内格式**：继续支持行内代码 `<code>`、加粗 `<strong>`、链接 `<span class="md-link" title="...">`（保留原有 HTTPS 白名单限制）。

---

## 3. 模块二：会议大厅（简短汇总）vs 单个员工（完整结果直显）

### 3.1 会议大厅（`🏛️ 会议大厅`，`selected === null`）
- 保持**简短集成汇总**定位，方便老板一眼扫全员汇报：
  - 会议室信息流卡片继续使用干净的 Markdown 排版（受益于 2.2 的表格/分割线升级）；
  - 长汇报默认优雅折叠（适当高度 + 渐变遮罩 + `展开全文 ▾` / `收起全文 ▴`）；
  - 引用预览、通知条均走 `stripMarkdownForPreview`，彻底告别乱码感。

### 3.2 单个员工页面（点击任意业务员工或 `安人事` 时）
- **替换单行绿条为「员工最新结果卡片（`.employee-result-card`）」**：
  - 在 `renderDockLiveFeedback(snap, selected, compact)` 中：
    - 正在工作的员工（含子任务进程行）继续显示顶部蓝色工作卡片；
    - **其他**同事在后台新完成的汇报：继续显示单行 `.reply-strip`（使用净化后的纯文本预览，零 Markdown 乱码，点击即可跳去查看）；
    - **当前选中员工（`sel`）的最新回复**：**不再**压成单行 `.reply-strip`！只要 `sel` 有最新回复（`sel.lastOutputFull || sel.lastOutputPreview`），直接渲染 `.employee-result-card`：
      - **卡片顶栏（`.employee-result-head`）**：
        - 左侧：员工色圆点/头像 + **`${sel.seat.name} 最新结果`** + 状态徽标（未读时显示绿色 `新回复`，工作中时显示 `上一轮结果`）；
        - 右侧紧凑动作按钮：
          - 未读时显示 **`✓ 已读`**（调用 `studio.markReplyRead`）；
          - **`💬 多轮对话`**（打开原 `renderAnswerModal` 查看多轮历史与工具步骤）；
          - 非 `compact` 模式显示 **`↗ 详情`**；
          - 有下一棒且非 `compact` 时显示 **`交给 ${nextSeat.seat.name} →`**；
          - 轻量 **`收起 ▴` / `展开 ▾`** 按钮（默认**展开**，完整显示内容，让用户随时可手动收起腾空间）。
      - **卡片正文（`.employee-result-body md-content`）**：
        - 直接用 `renderSafeMarkdown(sel.lastOutputFull || sel.lastOutputPreview)` 完整渲染该员工的最新回复——**有多少显示多少**（标题、列表、表格、代码块完整呈现）；
        - 给正文设置舒适的自适应最大高度与内部滚动（大厅 `max-height: 360px`、420px 侧边栏 `max-height: 220px`），既能直接完整看结果，又绝不会把底部聊天输入框顶出视口。
- **外科手术式刷新保护滚动与复制体验（`ui/office-app.js`）**：
  - 在 `applySurgicalLiveUpdate()` 更新 `#slot-dock-live` 之前，比对当前 `#slot-dock-live` 的渲染签名（包含 working 列表、子任务列表、其他同事未读列表、当前选中员工的 `liveStatus` / `lastOutputFull` 长度与摘要 / `hasUnreadReply` / 手动折叠态）：
  - **若签名未变化，跳过 `dockLive.innerHTML` 覆写！** 这样老板在单员工结果卡片里往下滚动阅读、或划词复制代码时，绝不会被 3 秒轮询打断或弹回顶部！

---

## 4. 模块三：执行中实时插话（`--now`）与一键硬终止任务

### 4.1 协议层新增（`src/protocol.ts`）
```ts
'studio.stopSubtask': {
  input: { scopeKey?: string | null; seatId?: string | null; dispatchId: string }
  output: { ok: boolean; stopped: boolean; message: string; snapshot: StudioSnapshot }
}
'studio.stopEmployeeWork': {
  input: { scopeKey?: string | null; seatId: string }
  output: {
    ok: boolean
    stoppedSubtasks: number
    steeredParent: boolean
    message: string
    snapshot: StudioSnapshot
  }
}
```
> 注意：不修改 `orca-plugin.json` 的 `capabilities`，保持 `approval: "kept"`。

### 4.2 CLI 桥接层升级（`src/orca-cli-bridge.ts`）
1. **升级 `sendToExistingSession(sessionId, prompt, opts?: { now?: boolean })`**：
   - 当 `opts?.now === true` 时，优先执行 `['agent', 'send', handle, prompt, '--now']`；
   - 若返回错误（例如目标对话恰好刚结束或某引擎不支持 `--now`），**自动无缝降级**重试一次不带 `--now` 的 `['agent', 'send', handle, prompt]`，确保发送绝对可靠；
   - 返回结果增加 `steered?: boolean` 字段以表明本次是否通过 `--now` 实时插话送达。
2. **升级 `dispatchToOfficialBotScoped`**：
   - 参数增加可选 `steerNow?: boolean`，当续发到已有项目专属会话（`handle && !input.newChat`）且 `steerNow === true` 时，透传 `{ now: true }` 给 `sendFn`，并返回 `steered?: boolean`。
3. **新增 `stopOrchestrationWorker(dispatchId: string)`**：
   - 调用 `runOrcaJson(['orchestration', 'worker-stop', '--environment', 'local', '--dispatch', dispatchId], 20000)`；
   - 返回 `{ ok: boolean; detail: string; processAction?: string | null }`。

### 4.3 Worker 调度与硬终止逻辑（`src/worker.ts`）
1. **依赖注入**：`activateStudio(..., sessions)` 新增可选 `stopOrchestrationWorker?: typeof stopOrchestrationWorker`（便于全 mock 单元测试）。
2. **`dispatchSeat` 执行中自动实时插话**：
   - 检查员工当前在 `scopeKey` 下是否正处于忙碌态：
     - `parentBusy = findSessionForScopedSeat(scopeKey, seat.id, rt)?.state === 'working' || (optimisticWorkingUntil.get(key) ?? 0) > Date.now()`
     - `activeSubtasks = resolveActiveSubtasksForScope(scopeKey).get(seat.id) ?? []`
   - 若 `!opts?.newSession && existing && parentBusy`：
     - 向 `dispatchToOfficialBotScoped` / `sendToExistingSession` 传入 `steerNow: true` / `{ now: true }`；
     - 送达提示文案清晰告知老板：`已实时插话发给「${seat.name}」（正在执行的任务将即时接收你的新指令）`。
   - 若 `!opts?.newSession && activeSubtasks.length > 0`：
     - 在发送给员工的 prompt 末尾补充一小段上下文提示：列出当前项目正在运行中的子任务 `dispatchId` 与标题，说明「如果老板的新指令要求暂停、终止或变更方向，请立即按要求处理或调用 `orca orchestration worker-stop --environment local --dispatch <id>` 停止对应子任务」。
3. **新增 RPC `studio.stopSubtask`（加入 `scopedRequests`）**：
   - 严格通过 `resolveActiveSubtasksForScope(scopeKey)` 校验 `dispatchId` 属于当前项目（若传了 `seatId` 也校验归属）；跨项目或不存在时直接拦截返回 `{ ok: false, stopped: false, message: '当前项目中未找到该运行中子任务（已按项目隔离策略拦截）', snapshot }`。
   - 串行调用 `serialSubtaskCli(() => (sessions.stopOrchestrationWorker ?? stopOrchestrationWorker)(dispatchId))`。
   - 停止成功后：清理对应 `subtaskActivityByDispatch`，刷新 CLI 数据，在会议室追加一条 `system` 记录（`⏹ 老板已终止子任务：${st.title}`），广播最新快照。
4. **新增 RPC `studio.stopEmployeeWork`（加入 `scopedRequests`）**：
   - 严格限定在当前 `scopeKey` 与指定 `seatId`：
     1. 取出该员工在当前 `scopeKey` 下的所有活跃子任务 `activeSubtasks`，通过 `serialSubtaskCli` 逐个调用 `stopOrchestrationWorker(st.dispatchId)` 强停，统计成功数 `stoppedSubtasks`；
     2. 立刻清理 `optimisticWorkingUntil`、`activeTaskNoteBySeat`、`awaitingParentUntil`，并将 `rt.pendingAutoHandoffOverride = false`（防止终止收尾阶段误触发自动交接！）；
     3. 若该员工在当前项目有有效专属会话 `rt.sessionId`（经 `canUseSessionForScope` 校验），且主会话正在 `working` 或刚停止了子任务：通过 `sendFn(handle, stopPrompt, { now: true })` 发送一条紧急停止插话（`[${scopeName}] 【老板紧急终止指令】老板已终止本次任务${stoppedSubtasks > 0 ? `并已强停 ${stoppedSubtasks} 个子任务` : ''}。请立刻停止当前执行，不要再修改项目文件、不要启动新子任务、也不要交接给下一棒同事，简短回复确认已终止即可。`）；
     4. 在会议室追加一条 `system` 记录（`⏹ 老板已终止「${seat.name}」在「${scopeName}」的当前任务...`），落盘并刷新推送快照。
   - **项目隔离红线**：绝不影响该员工在其他项目（如项目 B）中的会话与运行中子任务！

### 4.4 前端交互细节（`ui/office-views.js`、`ui/office-app.js`、`ui/styles.css`）
1. **工作卡片与子任务行加入极简终止按钮**：
   - 在 `renderWorkingStrip` 的蓝色工作卡片右上角，紧挨 `看进度` / `↗ 详情` 增加紧凑按钮 **`⏹ 终止`**（`data-stop-seat="${esc(ls.seat.id)}"`，柔和红色边框样式 `.pill-btn.danger-soft`）；
   - 在每个 `.working-subtask-row` 右侧（注意不要嵌套 `<button>` 在 `<button>` 内！外层改为 `<div class="working-subtask-row" role="button" tabindex="0">`，内部右侧放 `看进程` 和 **`⏹ 停止`** 按钮 `data-stop-subtask="${esc(st.dispatchId)}" data-stop-seat="${esc(ls.seat.id)}"`，阻止事件冒泡，点一下即停）；
   - 点击 `⏹ 终止` / `⏹ 停止` 时给按钮短暂显示 `终止中…` 并防重复点击，完成后弹出清晰 toast 反馈。
2. **忙碌态输入框智能提示（单员工页）**：
   - 当选中员工 `sel.liveStatus === 'working'` 时，输入框 placeholder 自动变为清晰提示：
     `「${sel.seat.name}」正在执行中… 直接发消息将实时插话纠偏，也可点上方 ⏹ 终止任务`
   - 让老板一眼就知道：现在发话真的会被插进去听见，而且随时能一键叫停！

---

## 5. 验收测试清单（`src/worker.test.ts` + 实机截图）

在保留现有 **32 项**测试全部通过的基础上，新增以下单元测试：

1. **预览文本净化测试**：验证包含 `##`、`###`、`**bold**`、`` `code` ``、`| a | b |`、`---`、`[link](https://example.com)` 的回复，生成的 `lastOutputPreview` 无任何原始 Markdown 语法符号乱码。
2. **执行中实时插话（`--now`）测试**：
   - 员工在项目 A 处于 `working` 状态时再派发新消息，验证 `sendToExistingSession` 收到 `{ now: true }`（实时插话），且当存在活跃子任务时 prompt 包含子任务提醒；
   - 员工空闲（`done`）时发消息不传 `now: true`。
3. **一键硬终止 + 项目隔离测试**：
   - 项目 A 中 `程序员` 有 2 个运行中子任务 + 正在工作的会话，项目 B 中 `程序员` 有 1 个运行中子任务；
   - 在项目 A 调用 `studio.stopEmployeeWork`：验证项目 A 的 2 个子任务全部被 `stopOrchestrationWorker` 停掉、父会话收到 `now: true` 紧急终止插话、`pendingAutoHandoffOverride` 置为 `false` 防误交接、会议室新增系统记录，且**项目 B 的子任务毫发无损**；
   - 在项目 B 调用 `studio.stopSubtask` 试图停止项目 A 的 `dispatchId`：被严格拦截拒绝（`ok: false`）。
4. **实机与编码验收**：
   - 全部修改文件严格 UTF-8 校验（0 个 `\uFFFD`，0 乱码）+ `node --check` 三份 UI 脚本 + TypeScript 检查 + 模拟 XSS 转义检查（包括新增表格/引用块/结果卡片）；
   - `orca plugin validate`、`orca plugin check`、`orca plugin test`（32 + 新增 >= 3 全通过）；
   - `orca plugin update local.company-studio --json` 确认 `approval: "kept"`；
   - 预热后截取 `verify-v17-hall.png`（会议大厅简短模式）、`verify-v17-sidebar.png`（侧边栏），并检查单员工结果卡片渲染无报错，日志新增错误数为 `0`。
