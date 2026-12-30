# AI 公司工作室 V5.3.1 — 发送按钮“无反应/卡顿/提示不可见”根因排查与彻底修复方案

> 问题现象：用户在会议大厅（或员工停靠栏）输入消息点击发送按钮 `↑` 后，界面看似毫无反应（无提示、无发送态、消息半天不出现，甚至输入框被清空后卡住）。

---

## 1. 排查出的 6 个真实根因

1. **错误与状态提示滚出视口外（最直接的“点完没反应”错觉）**：
   - `#slot-toast` 位于整个页面最顶部（2.5D 舞台上方）。用户在会议大厅往下滚动到聊天框位置时，`#slot-toast` 已完全滚出屏幕上方；
   - 未选 `@员工`、空内容、图片保存中或接口报错时，`setBanner(...)` 渲染在屏幕外，聊天框原地没有任何红字、抖动或状态变化，点击 `↑` 肉眼看起来完全没反应。
2. **`@员工` 解析过严（中文标点与无空格直连匹配失败）**：
   - `extractMentionedSeatIds()`（`ui/office-views.js`）与 `studio.meetingSend`（`src/worker.ts`）使用 `/@([^\s@，。！？,!?]+)/g` 精确匹配完整 token；
   - 当用户输入或语音拼出 `@程序员：你好`、`@程序员:你好`、`@程序员、帮我看下` 或 `@程序员那我问你`（无空格紧跟中文正文）时，整个短语被当成一个 token，无法命中 `程序员`，`seatIds` 为空导致被拦截，又因提示在屏幕外，表现为“点发送完全没用”。
3. **点击发送与 `focusout` / `pendingFullRender` 竞态吞点击**：
   - 后台推送 `studio.updated` 置位 `pendingFullRender = true` 时，用户从 `<textarea>` 移到发送按钮点击，`mousedown` 先触发 `<textarea>` 失焦（`focusout`），若 `renderDynamic()` 重建 DOM 会吞掉 `click`；
   - 发送按钮缺少 `onmousedown = e => e.preventDefault()` 保护，且 `isUserInteractingWithForm()` 未将“正在发送”与“输入框存在未发送草稿”纳入防重绘保护。
4. **DOM 值与草稿状态可能失步 + 缺少 `try/catch` 导致静默失败且丢稿**：
   - 四个发送入口（会议室 `send()`、单员工 `dispatchFromDock()`、安人事 `sendDockHr()`、局内追问 `sendFollowup()`）仅读 `ui.*Draft` 未兜底读取 `<textarea>.value`；
   - 发送前就清空了 `ui.*Draft` 却没有 `try/catch`，一旦 RPC 抛错，错误变成未捕获 Promise 拒绝且用户刚写的话永久丢失；也没有发送中锁（`sending`）防止重复点击或展示按钮加载态。
5. **发送 RPC 被后端全量 `refreshCliData(true)` 同步拖慢**：
   - `studio.meetingSend`、`studio.dispatchTask`、`studio.delegateToSteward`、`studio.meetingForward`、`studio.handoffOutput` 派发后同步调用 `await broadcastUpdate(true, scopeKey)`，触发全量 `refreshCliData(true)`——连带重跑 `worktree ps`、`bot list`、`agent installed`、`agent models`、`agent list`、`worker-list` 以及因刚设置 `recentDispatchUntil` 而**串行遍历全部 8 个官方 Bot 的 `bot work list`**；
   - 导致发送按钮点击后 RPC 长时间阻塞，老板消息与“工作中”卡片迟迟不出来。
6. **3 秒轮询同样重复调用慢速元数据接口**：
   - `pollWorkingSeats()` 每次都调 `refreshCliData(true)`，每 3 秒重复执行 `agent installed` / `agent models` 与全员 `bot work list`，拖慢并发队列并抢占派活通道。

---

## 2. 彻底修复方案

### 2.1 强化 `@员工` 识别算法（前后端保持完全一致）
- 在 `ui/office-views.js`（`extractMentionedSeatIds`）与 `src/worker.ts`（`studio.meetingSend`）同步升级解析逻辑：
  1. 除原有空白与中英文标点分词（补充支持 `：:、；;()（）[]【】` 作为分隔符）外；
  2. 对每个 `@...` 片段，先按 `@全员` / `@all`（支持紧跟标点或中文如 `@全员请同步`）匹配，再按公司员工姓名**长度降序**进行大小写不敏感的**前缀匹配**（避免短名误截长名）：
     - 例：`@程序员那我问你`、`@程序员：看一下`、`@程序员, 查下`、`@ui设计师 改一下` 全部精准命中对应员工；
     - 避免误匹配邮箱（要求 `@` 位于行首或前面为空白/标点，且前缀匹配不切开纯英文单词，例如 `@devfoo` 仅当存在名为 `devfoo` 时命中，若员工名是纯英文 `dev` 则后面须为空白/标点/非 ASCII 中文）。
- 导出 `extractMeetingMentionTargets`（或在 `src/worker.ts` 导出供单元测试直接验证）。

### 2.2 前端发送按钮 100% 响应、零丢稿、就地清晰反馈（`ui/office-views.js`、`ui/office-app.js`、`ui/styles.css`）
1. **四个发送入口统一加固**（会议室 `meeting`、单员工 `dock`、安人事 `hr`、追问弹窗 `followup`）：
   - 读取发送文本时**优先同步实时 DOM 值**：`const liveVal = ta ? ta.value : ui.*Draft`，杜绝 IME/语音/粘贴与状态失步；
   - 发送按钮全部绑定 `onmousedown = (e) => e.preventDefault()`，防止点击按钮瞬间先触发 `textarea` 失焦与 `focusout` 重绘；
   - `isUserInteractingWithForm()` 增加保护：只要 `ui.sendingTarget` 非空，或任一输入框草稿非空（`ui.meetingDraft.trim()` / `ui.taskDraft.trim()` / `ui.ruleDraft.trim()` / `ui.followupDraft.trim()`），后台结构变化一律延迟到发送完毕后再全量重绘，**绝不在用户打字或点击发送时销毁按钮**！
   - 增加发送态 `ui.sendingTarget`（`'meeting' | 'dock' | 'hr' | 'followup' | null`）与就地错误提示 `ui.composerError`（`{ target, message } | null`）：
     - 点击发送时若未输入内容：在对应聊天框工具栏内展示简洁红字提示（如「请输入要发送的内容」），不静默吞掉；
     - 会议室未选 `@员工` 时：在聊天框右侧 `#meeting-target-hint` 立即高亮红色提示「请先点选上方 @员工」，并轻微高亮 `@员工` 点名栏（同时不清空用户输入！）；
     - 合法发送时：立刻进入发送中状态（禁用当前发送按钮并显示旋转圈 `spin-ring`，提示 `发送中…`），用 `try / catch / finally` 包裹 `req(...)`：
       - **成功**：清空草稿与附件，立刻用返回的 `snapshot` 更新界面并滚到最新消息；
       - **失败或异常**：**完整保留用户原草稿与附件（不丢字！）**，在聊天框就地和悬浮 Toast 显示明确错误原因。
2. **Toast 提示条改为视口顶部悬浮可见（`ui/styles.css`）**：
   - 将 `#slot-toast` 设为 `position: sticky; top: 8px; z-index: 65;`（有内容时悬浮在视口顶部，无论页面滚到多下面都能一眼看到提示或报错！），空时高度为 0 不占任何空间。

### 2.3 后端秒级响应派活 + 轻量化 3 秒轮询（`src/worker.ts`）
1. **派活 RPC 立即返回，不再同步阻塞在全量 CLI 刷新**：
   - 在 `studio.meetingSend`、`studio.dispatchTask`、`studio.delegateToSteward`、`studio.meetingForward`、`studio.handoffOutput` 中：
     - 落盘老板消息与 `recordDelivery`（已写入 `optimisticWorkingUntil` 与 `activeTaskNoteBySeat`）后，直接调用 **`await broadcastUpdate(false, scopeKey)`**（0 额外慢速 CLI 阻塞，立刻把老板消息和员工“工作中”状态推送给前端！）；
     - 同步触发一次轻量非阻塞后台轮询（`ensureWorkingPoll(90000)`），在后台同步真实 CLI 状态。
2. **分层刷新 `refreshCliData(mode: 'live' | 'full' | boolean)`**：
   - 保留向后兼容：`refreshCliData(false)`（按 TTL）、`refreshCliData(true)`（仅强刷轻量实时态：会话 + Worker + 相关 Bot 工作项；而慢速目录 `worktrees / officialBots / agentCatalog` 按 **60 秒缓存 TTL**，仅在首次启动、手动点 `↻ 刷新`、或 `syncOfficialBots / assignBot / bindSeatToOfficialBot / proposeOfficialBots` 时传 `'full'` 强刷！）；
   - 在 `refreshSubtasks()` 中记录 `recentlyDispatchedBots: Map<string, number>`（每个刚派活的官方 Bot 独立 90 秒窗口）：
     - 若 `workers.some(w => w.active)` 为 `false` 且仅有 1 位刚派活的官方 Bot（如 `程序员`），**只查这 1 位 Bot 的 `bot work list`**，不再串行扫描其余 7 位空闲 Bot！

---

## 3. 验收测试清单（`src/worker.test.ts` + 实机验证）

在保留现有 **37 项**单元测试全部通过的基础上，新增以下回归测试：

1. **增强 `@员工` 解析测试**：
   - 验证 `@程序员：帮我查一下`、`@程序员:看一下`、`@程序员、测试`、`@程序员那我问你`、`@全员请同步` 均能正确命中对应目标员工，且不会误伤邮箱（如 `user@example.com`）或错误截断英文长名。
2. **会议室与单员工发送不再阻塞在慢速元数据刷新**：
   - 统计 `studio.meetingSend` 与 `studio.dispatchTask` 调用期间的 CLI 调用次数：验证不会重新触发 `fetchAgentCatalog`、不会扫描无关的其余 7 个官方 Bot 的 `fetchBotWorkList`，且立即返回带老板消息与员工 `working` 状态的快照。
3. **无目标/派发失败兜底与草稿安全**：
   - 验证未命中任何 `@员工` 时返回清晰的 `delivered: false` 与提示文案且不污染 `meetingFeed`。
4. **实机与编码验收**：
   - 严格 UTF-8 校验（0 `\uFFFD`、0 乱码）+ `node --check` 三份 UI 脚本 + TypeScript + `validate` + `check` + `test`（37 + 新增 >= 3 全通过）；
   - `orca plugin update local.company-studio --json` 确认 `approval: "kept"`；
   - 预热后截取 `verify-v18-hall.png`（1280×1420）和 `verify-v18-sidebar.png`（420×932），目检通过（`settled: true`、`errors: []`），插件日志 `0` 新增错误。
