# AI 公司工作室插件 v3.0.0 — 极简交互重构与 HR 规则委托规格文档

> **目标读者**：GPT (Codex) 实现工程师\
> **目标插件目录**：`.`\
> **可视化 UI 风格参考原型**：`company-studio-v3-minimalist.html`（请先阅读该原型，像素级对齐它的视觉气质、极简文案密度与交互节奏）

---

## 一、v3.0.0 重构核心目标（解决用户明确提出的 6 个痛点）

1. **极简高审美 UI（大幅减少文字，告别简朴表单堆砌）**
   - 彻底移除旧版主界面里所有带编号的长标题（`1. 专属 Agent 与模型切换（选完自动保存生效）` 等）、括号解释文字、底部冗余的「部门玻璃隔间编排」卡片墙与右侧超长 6 段式表单。
   - 整体视觉遵循「暖奶油极简工作室（Warm Minimalist Studio）」：大量留白、柔和表面层次、细边框 `rgba(138,123,107,0.16)`、圆角胶囊与悬浮抽屉/弹窗。
   - **主界面不展示任何模型名称**：2.5D 小人气泡、底部员工头像药丸、工作树节点中均**隐藏** `Gemini Neon · High`、`GPT-6.3-Astra` 等技术型号字样，避免视觉噪音。模型切换（Agent / Model / Effort）统一收进极简右侧滑出抽屉（点 `⚙` 打开）。

2. **顶部最显眼位置增加「全局项目切换器」**
   - 在顶栏左侧品牌旁放置醒目的胶囊式项目切换按钮（`● work ▾`），下拉列出当前 Orca 中所有可用项目（`projects`）。
   - 切换顶部项目后持久化到 `CompanyState.activeProjectId`；办公室中所有员工默认围绕当前顶部选中的项目开展工作（若单个员工在 `⚙` 抽屉中显式指定了覆盖项目，则优先使用员工自身设置，默认继承全局项目）。

3. **全程在「房间内（局内）」闭环操作，绝对不自动跳转工作区窗口！**
   - **关键修复**：`launchStudioChatViaCli` 中**默认不传 `--focus`**（`focus: false`）！`orca agent launch --surface chat` 在不带 `--focus` 时会在后台静默启动/派活，**绝不抢占或切换用户当前的 2.5D 办公室标签页**。
   - 用户在底部悬浮指挥条输入任务并发送后：
     - 留在当前房间内，2.5D 小人进入「思考中…」打字动画，顶部状态芯片更新为 `处理中`。
     - 后端（Worker）在有活跃派活任务时，通过 `agent.status.changed` 事件 + 轻量状态轮询（有 `working` 员工时每 3 秒检查一次 `orca agent list`，无忙碌员工时自动停止轮询，绝不空转），一旦检测到该员工会话进入 `done` 且有新回复，自动拉取最新回复摘要并通过 `orca.panels.post('studio.updated', snapshot)` 推送给前端。
     - 前端对应小人气泡立即亮起柔和绿色边框与 **`已回复 · 点看`** 提示，底部指挥条浮出单行回复预览胶囊。

4. **局内「回答详情弹窗」+ 显式「↗ 前往详情」导航按钮**
   - 点击小人「已回复」气泡或底部回复预览胶囊，在房间内居中弹出精美的 **局内回答弹窗（In-Room Answer Modal）**：
     - 展示员工头像、姓名、部门、当前项目与**轻量 Markdown 渲染后的完整回答正文**（支持标题、列表、代码块、行内代码、加粗，严禁直接拼接未转义的危险 HTML，做好 XSS 转义后再做安全 Markdown 渲染）。
     - 底部内置 **「在弹窗内继续追问」输入框**（同样静默留在局内发送！）以及 **「交给下一棒（如 苏视觉）→」** / **「批准放行」** 快捷按钮。
     - 右上角提供显式的 **「↗ 前往详情」导航按钮**：仅当用户主动点击此按钮时，才调用 `studio.openEmployeeChat` 跳转到 Orca 对应的工作区 / 原对话窗查看完整工具调用与文件改动详情！

5. **「老板告诉人事 → 人事给员工安装规则」机制（HR Rule Delegation）**
   - 为每位员工增加持久化规则列表 `rules: EmployeeRule[]`（存储于 `EmployeeSeat.rules`，同时真实落盘到 `<employeeHome>/rules/<slug>.md` 并自动刷新 `<employeeHome>/SOUL.md` 与 `<employeeHome>/AGENTS.md` 中的规则索引段）。
   - **两种入口、同一条真实链路**：
     1. 底部指挥条的 **`📜 规则 (N)`** 按钮 → 弹出「委托安人事 · 配置员工规则」局内弹窗。
     2. 顶部 **`人事`** 标签页 → 极简双栏面板（左侧「告诉安人事给员工装规则」，右侧「招聘新员工 / 装配 Skills」）。
   - **执行逻辑 (`studio.delegateRuleToHr`)**：
     - 老板输入自然语言要求（例如：「给林产品加一条规则：写任何 PRD 前必须先检查当前项目的接口字段，且输出必须附带验收清单」）。
     - Worker 立即将规则解析为结构化 `EmployeeRule`（自动提炼 12~16 字极简标题 + 完整规则正文 + `installedBy: '安人事'` + `enabled: true`），写入目标员工的 `rules/<slug>.md` 并更新其 `SOUL.md` 规则清单，同时在**下次向该员工派活时自动把所有 `enabled === true` 的规则注入到派活 Prompt 的「## 必须遵守的岗位规则」区块中**！
     - 若公司里存在 HR 员工（`roleId === 'hr'`）且用户勾选「同时让安人事深度润色/补充技能」，还可选择性地静默向安人事派发一条规则归档记录（默认快速即时落盘生效，不阻塞老板等待）。
     - 规则支持在局内弹窗随时 **启用/暂停开关**（`studio.toggleRule`）和 **删除**（`studio.removeRule`）。

6. **右侧边栏 (`ui/sidebar.html`) 同步升级为同一套极简设计**
   - 保持 2.5D 迷你办公室常驻不重建 DOM、顶部紧凑项目切换胶囊、极简头像条、局内派活输入框、点击已回复气泡打开局内回答弹窗，以及 `⚙` 配置抽屉。

---

## 二、数据结构与协议变更 (`src/protocol.ts`)

请将 `orca-plugin.json` 版本升至 `"3.0.0"`，并在 `src/protocol.ts` 中新增/调整以下类型（向后兼容旧版 `storage.json`，旧数据缺失 `activeProjectId` 或 `rules` 时自动补默认值）：

```ts
export type EmployeeRule = {
  id: string
  slug: string
  title: string
  content: string
  enabled: boolean
  installedBy: string // 默认 '安人事'
  createdAt: number
}

// EmployeeSeat 新增字段（均可选以兼容旧 storage.json）:
export type EmployeeSeat = {
  // ...保留既有字段...
  rules?: EmployeeRule[]
  /** 记录最近一次派活后是否已有未读新回复 */
  hasUnreadReply?: boolean
  lastReplyText?: string | null
  lastReplyAt?: number | null
}

// CompanyState 新增字段:
export type CompanyState = {
  version: 1
  companyName: string
  /** 顶部醒目项目切换器选中的全局项目 ID（null 表示跟随 Orca 当前工作区） */
  activeProjectId?: string | null
  departments: Department[]
  seats: EmployeeSeat[]
  runs: WorkflowRun[]
  updatedAt: number
}

// LiveSeatView 新增/精简字段:
export type LiveSeatView = {
  seat: EmployeeSeat
  department: Department
  liveStatus: LiveSeatStatus // 'working' | 'replied' | 'approval' | 'done' | 'meta' | 'idle'
  liveBubbleText: string     // 极简 2~8 字状态文案，例如 '待命' | '思考中…' | '已回复 · 点看' | '待审批'
  modelDisplayLabel: string  // 仅在 ⚙ 配置抽屉使用，主界面不渲染
  lastOutputPreview: string | null
  lastOutputFull: string | null
  activeRuleCount: number
  installedSkills: string[]
}
```

### 新增 / 变更的 `PluginRequests` 接口

| 方法名 | 入参 | 出参 | 说明 |
| --- | --- | --- | --- |
| `studio.setActiveProject` | `{ projectId: string \| null }` | `StudioSnapshot` | 切换顶部全局协同项目并持久化 |
| `studio.delegateRuleToHr` | `{ targetSeatId: string; instruction: string; title?: string }` | `{ snapshot: StudioSnapshot; rule: EmployeeRule; message: string }` | 老板把规则需求交给安人事：生成规则文件写入 `rules/<slug>.md`、更新 `SOUL.md` 并立即启用 |
| `studio.toggleRule` | `{ seatId: string; ruleId: string; enabled: boolean }` | `StudioSnapshot` | 启用/暂停某条员工规则并同步重写 `SOUL.md` |
| `studio.removeRule` | `{ seatId: string; ruleId: string }` | `StudioSnapshot` | 删除某条员工规则并清理磁盘文件 |
| `studio.markReplyRead` | `{ seatId: string }` | `StudioSnapshot` | 用户打开局内回答弹窗查看后清除未读红点/高亮 |
| `studio.dispatchTask` | `{ seatId: string; prompt: string; taskTitle?: string; newSession?: boolean; focusWindow?: boolean }` | `{ outcome: DispatchOutcome; snapshot: StudioSnapshot }` | **核心：`focusWindow` 默认 `false`！严禁自动跳走窗口！** |
| `studio.openEmployeeChat` | `{ seatId: string }` | `{ opened: boolean; message: string }` | 仅由用户点击弹窗右上角「↗ 前往详情」主动触发，跳转至对应工作区/对话窗 |

---

## 三、后端改造要点 (`src/orca-cli-bridge.ts`, `src/skill-hunter.ts`, `src/worker.ts`)

### 1. `src/orca-cli-bridge.ts` — 彻底杜绝派活自动跳转窗口
- 修改 `launchStudioChatViaCli`：
  - 将 `focus` 默认值从 `true` 改为 **`false`**：只有 `if (input.focus === true)` 才追加 `--focus`！
  - 确保不传 `--focus` 时，Orca 会在后台创建/启动该 Chat 会话并返回 `outcome.handle`（`orca_session_id:...`），用户画面完全停留在「2.5D 公司大厅」。
- 新增/增强 `openSessionInOrca(sessionId)` 或保留 `openEmployeeChat` 逻辑：
  - 对于官方 Bot：`orca bot chats open <chatId>`。
  - 对于工作室员工：先优先通过 `orca.host.call('workspace.open', { workspaceId })` 切换到其所属项目工作区（若 CLI 支持打开指定会话，一并尝试聚焦；若不支持则切至工作区并提示会话标题）。
- 确保 `readAgentSessionOutput(sessionId)` 返回完整最新一轮助手回复（`--limit 12`），不仅限于前 280 字，以便局内弹窗完整展示。

### 2. `src/skill-hunter.ts` — 规则落盘与 `SOUL.md` 同步
- 新增函数：
  - `writeEmployeeRuleFile(homeDir: string, rule: EmployeeRule): Promise<void>` → 写入 `<homeDir>/rules/<rule.slug>.md`（含 YAML frontmatter `title / installedBy / enabled` 与规则正文）。
  - `removeEmployeeRuleFile(homeDir: string, slug: string): Promise<void>` → 删除 `<homeDir>/rules/<slug>.md`。
  - 更新 `ensureEmployeeHomeFiles(homeDir, seat)`：将所有 `enabled === true` 的 `seat.rules` 渲染成 `## 岗位专属规则（由安人事配置）` 章节写入 `SOUL.md`，保证 Agent 读取目录文件时也能看到最新规则。

### 3. `src/worker.ts` — 全局项目解析、静默派活与回复自动回传
- **项目解析优先级**（`resolveWorktreeSelectorForSeat`）：
  1. 员工单独覆盖的 `seat.projectId`（如果设置）
  2. 顶部全局切换器选中的 `state.activeProjectId`
  3. 当前 Orca 焦点工作区 / 第一个本地工作区
- **Prompt 规则注入**（`buildDispatchPrompt`）：
  - 若 `seat.rules` 中存在启用的规则，在 `## 本次任务要求` 之前明确插入：
    ```markdown
    ## 必须严格遵守的岗位规则（由安人事安装）
    1. 【规则标题】规则详细说明
    ...
    ```
- **后台回复自动回传（局内体验核心！）**：
  - 维护一个轻量 `workingPollTimer`：当有任意员工处于 `working` 或刚派活 2 分钟内，每 `3000ms` 轮询一次 `fetchRunningAgentSessions()`；若发现某员工 `activeSessionId` 从 `working` 变为 `done`，立即调用 `readAgentSessionOutput(seat.activeSessionId)` 将完整回答写入 `seat.lastReplyText`、设置 `seat.hasUnreadReply = true`、`seat.lastReplyAt = Date.now()`，保存到 storage 并 `orca.panels.post('studio.updated', snapshot)`！
  - 当所有员工都不再处于 `working` 时，自动 `clearInterval` 停止轮询，零后台开销；同时在 `deactivate()` 中清理 timer。
- **极简气泡文案**（`liveBubbleText`）：
  - `working` → `'思考中…'`
  - `replied`（有 `hasUnreadReply`）→ `'已回复 · 点看'`
  - `approval` → `'待审批'`
  - `done`（有 `lastReplyText` 且已读）→ `'已完成 · 点看'`
  - `hr` 空闲 → `'随时配规则'`
  - 其他空闲 → `'待命'`
  - **严格保持 2~6 个汉字，绝不输出冗长句子！**

---

## 四、前端极简 UI 改造要点 (`ui/styles.css`, `ui/office-scene.js`, `ui/office-views.js`, `ui/office-app.js`)

请直接参照原型 `company-studio-v3-minimalist.html` 的视觉设计与交互细节实现，并特别注意以下硬性要求：

1. **顶栏（单行极简）**：
   - 左：`[AI]` 品牌标 + 公司名 + 分隔线 + **醒目项目切换胶囊（`● work ▾`）**，点击下拉可一键切换 Orca 中所有项目（调用 `studio.setActiveProject`）。
   - 中：3 项极简胶囊分段切换 `办公室 | 工作树 | 人事`。
   - 右：`＋ 隔间` + `刷新` 图标按钮（无冗余文字标签）。
2. **2.5D 奶油大平层舞台 (`ui/office-scene.js`)**：
   - 保留已验证通过的 Three.js 等轴视角、暖橡木地板、L 形浅奶油墙面、低矮磨砂玻璃 2 工位隔间、前景淡蓝沙发与奶油地毯、动态行数 `frustumH` 自动适配视野。
   - **气泡极简净化**：彻底删除 `.model-chip`！每个小人气泡只展示 `[状态点] 姓名` + 极简 2~6 字状态（`待命` / `思考中…` / `已回复 · 点看`）。
   - **点击小人气泡交互**：
     - 始终选中该员工；
     - 若该员工已有回复（`replied` / `done` 且有 `lastOutputFull` 或 `lastOutputPreview`），**直接弹出局内「回答详情弹窗」**！
   - 顶部只留左上角一个极简状态胶囊（如 `● 6 在岗 · 1 已回复`），右上角仅在有流转连线时留一个极简小图标按钮（演示交接），右下角保留 `↺ ↻ ＋ －` 四个小圆按钮；**删除左下角长串黑色文字提示条**！
   - 空工位只渲染干净的 22px 圆形虚线 `＋` 按钮。
3. **底部悬浮指挥条（取代旧版左右双栏大表单墙）**：
   - **第 1 行**：极简员工头像药丸横排（圆形色块首字 + 姓名 + 状态点，**绝对不显示模型名/部门名/策略文字**）；若正式版有未落座 Bot，在末尾显示极简 `+ Bot名` 胶囊。
   - **第 2 行（按需出现）**：当选中员工有回复时，显示清爽淡绿的单行预览条 `💬 林产品已回复：摘要…`，带 **`查看回答`** 和 **`交给XX →`** 按钮，整条可点击打开局内回答弹窗。
   - **第 3 行**：单行悬浮派活输入栏 `给 林产品 派活…` + 右侧 **`📜 规则 (N)`** + **`⚙`** + 圆形发送 **`↑`**（注意 `Enter` 需判断 `!e.isComposing` 兼容中文输入法）。
   - **零表单堆积**：旧版主页面下方那一整排「部门玻璃隔间编排」卡片和 6 段式大表单**全部移除**！首次空公司（0 位员工）时，仅展示一张干净极简的欢迎引导卡（一个主按钮「✨ 一键组建 6 人公司团队」+ 未落座官方 Bot 快捷胶囊）。
4. **局内三大弹窗 / 抽屉（全部采用原生 DOM + 顺滑过渡，不跳转页面）**：
   - **局内回答详情弹窗（Answer Modal）**：
     - 头部：头像 + 姓名 + 部门与项目 + **显式「↗ 前往详情」导航按钮**（点击才调用 `studio.openEmployeeChat` 跳转）+ `×`。
     - 主体：轻量安全 Markdown 渲染员工完整回答（自动调用 `studio.readEmployeeOutput` 获取最新完整文本并标记已读 `studio.markReplyRead`）。
     - 底部：局内追问输入框 + 发送按钮 + 「交给下一棒 →」按钮。
   - **委托安人事配置规则弹窗（HR Rule Modal）**：
     - 上方：自然语言输入框（`告诉安人事要给「林产品」加什么规则…`）+ `交由安人事安装 →` 按钮（调用 `studio.delegateRuleToHr`）。
     - 下方：该员工当前规则列表，每条带 `启用/暂停` 切换和 `×` 删除按钮。
   - **右侧滑出员工配置抽屉（Settings Drawer，点击 `⚙` 打开）**：
     - 仅在此抽屉内展示和修改：**Agent / 模型 / 思考强度（选完自动保存）**、所属玻璃隔间、完工去向（`汇报老板 / 直交下一人 / 抄送直交`）、下游交接对象、已装 Skills 快捷卸载、2.5D 发型/配饰、移出工位、以及底部「↗ 前往原对话」按钮。
5. **工作树 & 人事视图极简重构**：
   - **工作树**：极简立项卡片（项目名 + 目标 + 起点 + 串联预览 + 启动按钮）+ 清爽流水线卡片（每个节点支持点看局内回答、批准放行、打回修改）。
   - **人事**：清爽 2 栏卡片——左栏「📜 告诉安人事 · 给员工配规则与技能」，右栏「➕ 招聘新员工入驻隔间」（保留模型选择与技能检索，但大幅精简说明文案）。
6. **严禁回归的稳定性守则**：
   - 所有 Worker 返回值使用 `JSON.parse(JSON.stringify(...))` 确保严格 JSON 序列化（杜绝 `answered with a non-JSON value`）。
   - 保持 `mountOrUpdateScene` 的 `sceneCtrl.vp !== vp` 检查以及壳层 DOM 复用，绝不在每次刷新时销毁重建 Three.js WebGL 上下文。
   - `boot()` 先 `await req('studio.snapshot', { refreshCli: false })` 完成首次渲染后再调用 `orca.document.session()`。

---

## 五、验收测试与交付标准

GPT 工程师完成后必须逐项执行并全部通过：

1. 更新 `src/worker.test.ts`（保持 `process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI = '1'`，**绝不触发真实 Agent 对话**），新增单元测试覆盖：
   - `studio.setActiveProject` 切换与持久化；
   - `studio.delegateRuleToHr` 创建规则、落盘 `rules/<slug>.md` 与写入 `SOUL.md`、`studio.toggleRule` 开关、`studio.removeRule` 删除；
   - `buildDispatchPrompt` 正确注入已启用规则并跳过已暂停规则；
   - `launchStudioChatViaCli` 默认不传 `--focus`。
2. 依次运行以下命令并确认全部 exit 0：
   ```powershell
   orca plugin validate . --json
   orca plugin check . --json
   orca plugin test . --json
   orca plugin update local.company-studio --json
   ```
3. 使用 `orca plugin shot` 分别截图验证：
   - 全屏 2.5D 大厅（`--editor ./templates/default.company-studio.json --width 1280`）
   - 右侧边栏面板（`--panel studio-sidebar --width 420`）
   - 确认 `orca plugin logs local.company-studio --json` 无新增错误日志，确认画面极简少字、顶部项目切换器醒目、主界面无模型名称噪音。

---

## 六、用户最新追加硬性需求：底部彻底极简 + 「活工位」+ 可删除工位与隔间

用户在审阅旧版底部截图后明确追加以下要求，**必须在 v3.0.0 中一并高质量落地**：

### 1. 底部与抽屉彻底去文字冗余（极简零废话）
- **完全移除**旧版大厅底部左右双栏（左栏「部门玻璃隔间编排（每间 2 工位）」大卡片墙 + 右栏带编号的 6 段式长表单）。
- 所有弹窗与 `⚙` / `隔间` 抽屉中的字段标题严格控制在 **2~4 个汉字**（如：`引擎`、`模型`、`思考`、`隔间`、`项目`、`交接`、`技能`、`外观`），**严禁出现编号前缀（`1.` `2.`）与括号解释长句**（如 `（选完自动保存生效）`、`（每间 2 工位）`、`（单员工独立配置）`、`（拉起真实 Orca 对话并开工）`）。

### 2. 「活工位」：工位数量可灵活增减、员工可自由换座、支持删除工位与删除隔间
- **打破写死 2 工位**：`Department.capacity` 改为灵活可变（支持 `1 ~ 6` 个工位，默认 `2`，兼容旧 `storage.json`）。
- **新增 / 增强后端 RPC（`src/protocol.ts` & `src/worker.ts`）**：
  - `studio.updateDepartment`: `{ departmentId: string; name?: string; capacity?: number; accent?: string; rugTint?: string }`
    - 允许重命名隔间，以及随时增减工位数量（`1 ~ 6`）。当减少工位（删空工位）时，下限为该隔间当前已坐人数（至少 `1`，若需清空整间则可直接删除隔间）；重排该隔间内残留员工的 `slotIndex` 为连续 `0..n-1`，避免孤儿索引。
  - `studio.removeDeskSlot`: `{ departmentId: string; slotIndex: number }`
    - 删除指定空工位：如果该工位无人且隔间 `capacity > 1`，直接将 `capacity - 1` 并重排 `slotIndex`；如果该工位是隔间最后一个空工位（`capacity === 1` 且无人），可由前端或参数 `deleteIfLast: true` 直接删掉该空隔间；如果该工位有人，先移出该工位员工，再视 `shrinkCapacity` 决定是否同时缩减工位数。
  - `studio.deleteDepartment`: `{ departmentId: string; mode?: 'evacuate' | 'removeSeats' }`
    - 支持**彻底删除整个部门隔间**！
    - 若隔间为空：直接删除；
    - 若隔间内有员工：默认 `mode: 'evacuate'` 自动尝试将员工迁移到其他有空位的隔间（或无空位时由 `removeSeats` 一并移出工位），绝不卡死阻止删除；即便删到只剩 1 个或 0 个隔间，2.5D 舞台与 UI 也能正常渲染不崩溃。
  - `studio.moveSeat`: `{ seatId: string; targetDepartmentId: string; targetSlotIndex?: number }`
    - **活工位换座/搬家**：将任意员工移动到目标隔间的空工位；若目标 `targetSlotIndex` 上已有另一名员工，直接**互换两人位置（departmentId & slotIndex）**！

### 3. 2.5D 舞台与极简「隔间抽屉」交互（让工位真正活起来）
- **2.5D 玻璃隔间物理尺寸随工位数实时变化 (`ui/office-scene.js`)**：
  - `capacity = 1` → 单人独立小办公室（1 套桌椅电脑）
  - `capacity = 2` → 经典双人玻璃隔间（2 套并排）
  - `capacity = 3 ~ 4` → 宽敞 2×2 协作隔间（3~4 套桌椅电脑）
  - `capacity = 5 ~ 6` → 大型 3×2 团队隔间（5~6 套桌椅电脑）
  - 增减工位或删隔间后，3D 场景中的桌子、椅子、显示器与磨砂玻璃墙实时增减并自动适配相机视野。
- **2.5D 舞台空工位「活菜单」**：
  - 点击 2.5D 场景里任意空工位 `＋` 按钮，弹出极简悬浮微菜单（3 项以内，零废话）：
    - `招人入座`（打开极简招人弹窗落座此位）
    - `调人过来`（选择已有员工一键调到此工位）
    - `删此工位`（隔间工位 > 1 时直接减 1 个工位；若为该隔间最后 1 个空位，显示 `删此隔间`）
- **顶栏「隔间」管理抽屉（极简紧凑，支持拖拽换座 & 增删工位/隔间）**：
  - 点击顶栏 `隔间` 按钮，右侧滑出极简抽屉：
    - 顶部：`隔间管理` + `+ 新隔间`
    - 每个隔间一张紧凑卡片：名称（可点改名）+ `－ N ＋` 工位数步进器 + 垃圾桶/× `删隔间` 按钮；
    - 卡片内紧凑列出每个工位芯片：有人显示 `[色点] 姓名`（支持 **HTML5 Drag & Drop** 拖到任意其他隔间或工位直接搬家/互换座位，并带小 `×` 移出）；空位显示 `+`（点 `+` 招人，带小 `×` 直接删掉这个空工位）。
- **2.5D 活状态动效**：
  - `working` 员工高频打字 + 显示器屏幕发出温暖呼吸光；
  - `replied` 员工轻快晃动 + 工位桌面绿光脉动；
  - `idle` 员工自然呼吸 + 偶尔轻微左右环顾，画面充满生命力。

### 4. 追加单测要求 (`src/worker.test.ts`)
- 新增单测覆盖：`studio.updateDepartment`（改名与扩/缩工位 `capacity` 1~6）、`studio.removeDeskSlot`（删空工位与重排 slotIndex）、`studio.deleteDepartment`（删空隔间与含员工隔间迁移/清理）、`studio.moveSeat`（跨隔间移动与双人互换工位）。
