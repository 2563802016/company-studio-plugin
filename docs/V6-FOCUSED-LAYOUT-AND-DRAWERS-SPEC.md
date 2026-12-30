# AI 公司工作室 V6 — 一屏聚焦布局改造方案（零外层滚动条 + 紧凑舞台 + 运行条贴近对话框 + 次要管理收进右侧抽屉）

> 目标：
> 1. **一屏看全、消灭多余滚动条**：在常规桌面窗口（如 `1280×900`）和 420px 侧边栏下，整页采用 `100vh` 视口锁定 Flex 布局——从顶部 2.5D 员工隔间到最底部的完整派活对话框**一屏全看见、零外层页面滚动条**，仅中间的消息流 / 员工结果区内部按需滚动；
> 2. **运行条位置合理不遮挡**：把**蓝色运行中进度条**移到对话框上方（`@全员` 点名栏上方）且留足间距，绝不遮盖最新消息；
> 3. **压低 2.5D 舞台占比**：让顶部 2.5D 办公室小图更紧凑矮小，同时完整展示全部隔间与员工头顶状态；
> 4. **次要功能收纳进侧边抽屉**：彻底移除页面底部的「隔间与活工位」「团队状态总览」「单员工配置」大块区域，改为右上角按钮一键呼出的右侧滑出抽屉，让主屏幕 100% 聚焦核心沟通与决策。

---

## 1. 四项核心改造需求与设计明细

### 1.0 一屏看全 & 零外层滚动条架构（Viewport-Locked Flex Shell）

- **核心问题**：原先 `.studio-shell` 随内容无限撑高，导致同时出现“整页外层滚动条 + 会议消息流内层滚动条”双滚动条，用户永远要上下拖动才能在「2.5D 隔间」与「底部聊天框」之间切换。
- **改造方案（`ui/styles.css` + `ui/office-app.js`）**：
  1. 当处于核心工作视图（大厅 `ui.tab === 'office'` 或侧边栏 `MODE === 'sidebar'`）且未展开大舞台（`!ui.stageExpanded`）时，给 `#studio-shell` 加上 `.office-locked` 类：
     - `height: 100vh; max-height: 100vh; overflow: hidden;`
     - `display: flex; flex-direction: column; padding: 8px 14px 10px; gap: 8px;`（侧边栏 `padding: 7px 9px 8px; gap: 6px;`）
     - 仅在极端矮屏（`@media (max-height: 620px)`）或切换到 `工作树` / `制度官` Tab、或主动点开 `⤢ 展开舞台` 时自动恢复外层滚动，避免内容被压扁。
  2. **精确纵向 Flex 空间分配**（以常见 `1280×900` 桌面窗为例）：
     - `#slot-topbar`：`flex: 0 0 auto;`（紧凑高度 ~42px）
     - `#slot-toast`：改为轻浮层定位（`position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 90; max-width: min(640px, calc(100vw - 32px));`）——**空时 0 像素、弹出时不挤动一屏布局且永远在视口顶部清晰可见！**
     - `#slot-office-stage` 按下方内容弹性伸缩，桌面高度下限 205px，具体参数见 1.2 节。
     - `#slot-main-content`：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden;`
     - `.command-dock`：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 7px; overflow: hidden;`
     - `.seat-pill-row`：`flex: 0 0 auto;`（收紧为单行横向可滚/紧凑排布；**移除主栏里的 `＋ 添加员工` 按钮**——招人/添加员工统一收口在「制度官」Tab，同时把原先折到第二行的 `＋ Bot:xxx` 未入座官方 Bot 按钮收进「👥 团队」抽屉顶部，主栏只保留 `🏛️ 会议大厅` + 在岗员工胶囊，极其清爽且**净省 36px 高度**！）
     - **会议大厅 `.meeting-room-card`**：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; padding: 10px 13px 11px; gap: 7px;`
       - 顶栏 `.meeting-room-head` 与筛选栏 `.meeting-filters` 适当紧凑（合并或压紧内边距，合计约 `62px`）；
       - **`.meeting-feed-wrap`**：`flex: 1 1 auto; min-height: var(--feed-min, 110px); overflow: hidden; display: flex; flex-direction: column;`
       - **`.meeting-feed`**：`flex: 1 1 auto; min-height: 0; max-height: none; overflow-y: auto; padding: 4px 4px 14px;` ← **唯一主滚动条，自动吃满剩余全部中间空间！**
       - `#slot-meeting-working`：`flex: 0 0 auto; max-height: 132px; overflow-y: auto;`（空时 `display: none`，非空时自然压缩 `.meeting-feed`，绝不挤走聊天框）
       - `#meeting-mention-bar`：`flex: 0 0 auto;`（单行横向紧凑排布，必要时水平微滚不折多行）
       - `.composer-box`：`flex: 0 0 auto;`（**完整露出底部整个输入框与工具栏按钮，100% 不裁切！**）
     - **单个员工页 `#slot-dock-live` + `.composer-box`**：
       - `#slot-dock-live`：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 7px; overflow: hidden;`
       - `#slot-employee-result`：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden;` → `.employee-result-card`（`flex: 1; min-height: 0; display: flex; flex-direction: column;`）→ `.employee-result-body`（`flex: 1; min-height: 0; max-height: none; overflow-y: auto;`）← **唯一主滚动条！**（用户手动点 `收起 ▴` 时 `#slot-employee-result` 自动退为 `flex: 0 0 auto`）
       - `#slot-dock-alerts`：`flex: 0 0 auto; max-height: 140px; overflow-y: auto;`（蓝色运行条贴在输入框上方）
       - `.composer-box`：`flex: 0 0 auto;`（**始终稳稳钉在底部完整可见！**）
  - **侧边栏模式（`420×932`）同步生效**：同样无外层滚动条，2.5D 小图 `flex: 0 4 250px; min-height: 165px; max-height: 260px;`，消息流 / 结果区自适应填满中间，聊天框底部完整可见！

### 1.1 蓝色「工作中 / 子任务」运行条移到对话框上方（留足间距、绝不遮挡最新消息）

#### A. 会议大厅（`renderMeetingDock` in `ui/office-views.js`）
调整 `.meeting-room-card` 内部 DOM 顺序（全部为正常文档流 Flex 布局，**严禁 `position: absolute` 覆盖消息列表**）：
1. `.meeting-room-head`（会议室标题、核心计数、`站会同步 / 全部已读 / 同步汇报`）
2. `.meeting-filters`（筛选胶囊、按员工筛选、搜索框）
3. `.meeting-feed-wrap`（`#slot-meeting-feed` 汇报消息流 + `↓ 回到最新` 浮标）
4. **`#slot-meeting-working.meeting-working-strip`** ← **从顶部移至此处：紧贴消息流下方、`#meeting-mention-bar`（`@全员` 点名栏）上方！**
5. `#meeting-mention-bar.meeting-mention-bar`（`@全员 @安人事 @产品 ...`）
6. `.meeting-quote-banner`（有引用时显示）
7. `.composer-box`（多行派活输入框）

**间距与防遮挡铁律**：
- `.meeting-feed` 增加底部呼吸留白：`padding: 4px 4px 14px;`（保证最后一条汇报卡片的底部动作条与下边界之间始终有清晰间距）。
- `.meeting-working-strip`：
  - 空时 `display: none`（0 占位）；
  - 非空时 `margin: 4px 0 2px;`、`padding-top: 8px;`、`border-top: 1px dashed var(--line);`（与上方最新消息形成明确视觉分隔，绝不粘连或遮挡！）；
  - 限制最大高度 `max-height: 132px; overflow-y: auto;`（即使同时 3~4 位员工开多个并行子任务，也不会把消息流或输入框顶出屏幕）。
- **自动贴底联动（`ui/office-app.js` `applySurgicalLiveUpdate`）**：
  - 当 `#slot-meeting-working` 内容发生变化（例如从空变为出现蓝色运行条，或新增子任务行导致运行条增高）且 `ui.meetingPinnedBottom === true` 时，更新完 `#slot-meeting-working` 后**立即调用 `scrollMeetingFeedToBottom(false)`**，确保最新一条消息完整停留在可视区底部，绝不会被挤出半截！

#### B. 单个员工页面（`renderDockLiveFeedback` in `ui/office-views.js`）
与会议大厅保持 100% 一致的阅读直觉（**上方看结果 → 中间看正在运行条 → 下方发消息**）：
- 调换 `#slot-dock-live` 内两个插槽的顺序：
  1. `#slot-employee-result`（当前选中员工的完整 Markdown 最新结果卡片）
  2. `#slot-dock-alerts`（蓝色运行中进度条 + 子任务行 + 其他同事未读单行提醒，位于 `.composer-box` 正上方，留有清晰 `gap: 8px`！）
- 保持原有外科手术式签名比对（`lastDockSig`）：`#slot-employee-result` 与 `#slot-dock-alerts` 独立比对、互不打断滚动阅读或划词复制！

---

### 1.2 顶部 2.5D 办公室舞台：保留原版样式结构 + 高度弹性自适应（内容少保持原高、内容多自动让位、不低于最小高度）

- **绝不改动原版 2.5D 办公室房间结构与风格（`ui/office-scene.js`）**：
  - 完整保留原版温馨 **3 列 × 2 行斜 45° 等距房间**、原视角（`theta = 0.24`）、原家具/地毯/气泡样式，**严禁改成横排一长条或缩小简版**！
  - 修复按钮防拖拽抢占 Bug：在 `.orbit-controls`、`.stage-top-left`、`.stage-top-right` 上添加 `data-office-ui="1"`，并在 `office-scene.js` `pointerdown` 中忽略 `[data-office-ui], button, input, select`，确保 `＋` / `－` 缩放、`↺` / `↻` 旋转、`⤢` 展开与鼠标滚轮缩放（`0.55x ~ 2.2x`）**100% 灵敏可用**，且窗口尺寸变化绝不重置用户当前的缩放比例！
- **弹性自适应高度（Flex 挤压机制）**：
  - **大厅模式（`.office-locked`）**：
    - `#slot-office-stage`：`flex: 0 4 380px; min-height: 205px; max-height: 400px; display: flex; flex-direction: column;`（内部 `.stage-card` 与 `.office-viewport` 使用 `flex: 1; min-height: 0; height: auto;` 随外框弹性变化，通过 `ResizeObserver` 平滑重绘原版 2.5D 房间！）；
    - `#slot-main-content`：`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden;`；
    - **自适应效果**：
      - 当下方内容较少（如无运行条、筛选「待我处理」为空、或选中刚入职/简短回复的员工）时，顶部 2.5D 舞台保持**原本舒适的大高度（~360–380px）**，下方内容与聊天框一屏看全；
      - 当下方内容变多往上挤（如出现多条汇报、蓝色工作中/子任务条、引用条、图片缩略图、长文本结果卡）时，顶部 2.5D 舞台自动向上优雅让位变矮，但**牢牢守住最小高度底线 `205px`**（绝不压扁），超过最小高度后由中间 `.meeting-feed` / `.employee-result-body` 内部滚动，底部完整聊天框始终 100% 可见、外层 0 滚动条！
    - 点击舞台右下角 `⤢` / `⤡` 按钮（`ui.stageExpanded`）仍可随时手动锁定回完整 `390px` 欣赏大舞台。
  - **420px 侧边栏模式（`.sidebar-mode.office-locked`）**：
    - 同理：`#slot-office-stage` 使用 `flex: 0 4 250px; min-height: 165px; max-height: 260px;`——内容少保持原高 ~250px，内容多自动压到最小 `165px`，外层 0 滚动条、底部聊天框完整露出！

---

### 1.3 移除底部次要区域，统一收纳为右上角按钮一键呼出的右侧滑出抽屉

#### A. 主界面底部彻底做减法
- 在 `ui/office-app.js` 的 `renderDynamic()` 中：
  - **大厅模式（`MODE === 'hall'`）**：主内容区仅渲染 `renderCommandDock(snap, selected, ui, false)`，**彻底移除底部 `renderBottomWorkspace(...)`**（不再在页面底部堆砌「隔间与活工位」「团队状态总览」「员工配置表单」）；
  - **侧边栏模式（`MODE === 'sidebar'`）**：主内容区仅渲染 `renderCommandDock(snap, selected, ui, true)`，**移除底部 `renderSidebarQuickRouting(...)`**（流转配置统一在员工设置抽屉中管理）；
  - 同步清理不再使用的旧底部渲染/绑定死代码（`renderBottomWorkspace`、`renderSidebarQuickRouting`、`bindBottomEmployeeConsoleEvents` 及 `.bottom-workspace` 等无用样式），保持代码精简干净。

#### B. 三大次要功能统一收口到一个右上角「管理」按钮呼出的右侧滑出抽屉（`ui.activeDrawer`: `'team' | 'cubicles' | 'settings' | null`）

1. **顶部栏右侧极简入口（`renderTopBar`）**：
   - **大厅模式右上角**（极致克制，不堆砌多个次要按钮）：
     - 仅保留 **1 个统一入口按钮 `☰ 管理`**（`#btn-open-manage`，点击打开右侧滑出抽屉，默认进入 `团队` 页签；若当前选中具体员工可默认进入或随手切到 `配置` 页签；抽屉顶部内置清爽的三段切换 **`团队 | 隔间 | 配置`**，一键切换全部次要管理功能，无需在主界面顶部摆一堆按钮！）+ **`↻`** 刷新按钮（`#btn-refresh`）。
     - 在单员工聊天框工具栏右下角保留一个紧凑 `⚙` 图标按钮（`#btn-open-settings`，直接打开抽屉的 `配置` 页签）；点击 2.5D 隔间名继续直接打开抽屉的 `隔间` 页签。
   - **侧边栏模式右上角**：
     - 仅保留 `管理`（`#btn-open-manage`）、`大厅`（`#btn-open-hall`）、`↻`（`#btn-refresh`）。
   - **核心办公间零次要按钮**：主界面里绝不出现 `＋ 添加员工`、`＋ Bot:xxx`、底部隔间卡、底部团队卡或底部配置表单——首页只呈现核心功能（2.5D 办公室 + 员工切换 + 会议室/单员工对话与运行条）。

2. **新增抽屉 1：`renderTeamDrawer(snap, selected)`（`ui.activeDrawer === 'team'`，「团队与工作状态」）**：
   - 复用 `.drawer-backdrop` / `.drawer-panel`（宽 `390px`），右侧滑出：
   - 顶部标题 `团队与工作状态` + 关闭按钮 `×`；
   - KPI 概览三格：`在岗员工` / `工作中`（含活跃子任务数）/ `待处理汇报`；
   - 员工状态清单（复用清晰的 `.team-overview-row` 风格）：每位员工展示头像、姓名、`BOT` 徽标、部门与岗位、技能/规则数、下一棒流向 `→ xxx`、实时状态点与文案（如 `工作中 · 2 个子任务` / `已回复 · 点看` / `待命`）；
   - 点击员工行：选中该员工并关闭抽屉直达其对话；每行右侧附一个小 **`⚙`** 按钮（`data-drawer-config-seat`），点一下直接切到该员工的 **`settings` 抽屉**！
   - 抽屉底部附快捷按钮：`去制度官招人 →`、`去隔间管理 →`；
   - 若存在尚未入座的官方 Bot（`snap.unassignedBots`），在「👥 团队」抽屉顶部以紧凑胶囊列出 **`＋ 拉入官方 Bot：xxx`**（从而把主界面员工栏收成干净的一行，且移除主栏的 `＋ 添加员工` 按钮，新增员工统一在「制度官」页完成！）。

3. **增强抽屉 2：`renderCubiclesDrawer(snap, ui)`（`ui.activeDrawer === 'cubicles'`，「隔间与活工位」）**：
   - 完整保留并强化现有隔间抽屉功能：顶部新增隔间输入框 + `＋ 新增`、每个隔间内联改名、工位容量 `－ / ＋`、删隔间 `×`、员工筹码点击选中/拖拽换座/移出工位 `×`、空位 `＋` 招人 / 删工位 `×`。
   - 补齐点击员工筹码直接选中该员工（`data-select-seat`）并高亮当前选中筹码的交互，确保与原底部面板 100% 功能等价。

4. **增强抽屉 3：`renderSettingsDrawer(snap, selected)`（`ui.activeDrawer === 'settings'`，「员工配置与外观」）**：
   - 把原本只在底部员工控制台里的核心功能全部无损并入此抽屉，保证 **0 功能丢失**：
     - 顶部身份区：头像、姓名、岗位、`✓ 官方 Bot` / `待转 Bot` 徽标、当前项目会话标签 `#xxxxxx`；
     - 若尚未绑定官方 Bot：展示 **`✦ 转为左侧官方 Bot`** 按钮 + **`绑定已有官方 Bot`** 下拉框；
     - 姓名 / 岗位输入框（非固定人事）；
     - 引擎 / 模型 / 思考强度选择器；
     - 所属隔间 + `🔒 跟随当前隔离项目` 只读标识；
     - 完工流转策略三段切换（`汇报老板` / `直交下一棒` / `抄送并直交`）+ 下一棒下拉 + **`交给 <下一棒> →`** 快捷按钮；
     - 岗位职责（`soulPurpose` `<textarea>`，失焦自动保存）；
     - 已装技能列表（可点 `×` 卸载）+ 快捷按钮 **`＋ 技能`** / **`＋ 规则`**；
     - 外观配置（发型、配饰、色系圆点）；
     - 抽屉底栏：`🧠 记忆`、`↗ 原对话`、`移出工位`（固定人事显示 `去淘 GitHub 技能 →` 与 `固定独立岗位`）。

---

## 2. 验收清单

1. **一屏看全 & 零外层滚动条视觉核验（核心目标！）**：
   - 在 **真实桌面高度 `1280×900`** 实机截图 `verify-v19-hall.png` 中：
     - **整页外层 0 滚动条**（右侧无外层页面滚动条，从顶部栏、2.5D 办公室所有隔间与 8 位员工气泡、员工胶囊单行栏、公司会议室、汇报内容、到最底部的 `@全员` 点名栏与**完整派活输入框及发送按钮**，一屏完整展示、零裁切！）；
     - 仅 `.meeting-feed` 内部有单一清爽滚动条；
     - 页面底部**完全没有**「隔间与活工位」和「团队状态总览」大卡片；
     - 右上角显示「☰ 管理」和「↻」，点击「☰ 管理」可切换团队、隔间，选中员工后还可进入配置页签。
   - 在 `420×932` 实机截图 `verify-v19-sidebar.png` 中同样一屏看全、零外层滚动条、无溢出、无底部冗余。
2. **运行条位置与不遮挡核验**：
   - 在单元测试或模拟 DOM 测试中验证：
     - `renderMeetingDock` 渲染结果中 `#slot-meeting-feed` 位于 `#slot-meeting-working` **之前**，`#slot-meeting-working` 位于 `#meeting-mention-bar` **之前**；
     - `renderDockLiveFeedback` 渲染结果中 `#slot-employee-result` 位于 `#slot-dock-alerts` **之前**；
     - 渲染 `renderTeamDrawer`、`renderCubiclesDrawer`、`renderSettingsDrawer` 均包含完整转义（`esc()`）与全部操作入口（包括未入座 Bot 拉入按钮）。
3. **工程与安全门禁**：
   - 严禁修改 `orca-plugin.json` `capabilities`（保持 `approval: "kept"`）；
   - 严格 UTF-8 校验（0 `\uFFFD`、0 乱码）+ `node --check` 三份 UI 脚本 + TypeScript 检查；
   - `orca plugin validate`、`orca plugin check`、`orca plugin test`（现有 43 项 + 新增布局/抽屉回归测试全通过）；
   - `orca plugin update local.company-studio --json` 确认 `approval: "kept"`；
   - 预热后截取 `verify-v19-hall.png`（`--width 1280 --height 900`）和 `verify-v19-sidebar.png`（`--width 420 --height 932`），视觉检查通过（`settled: true`、`errors: []`），插件日志新增 `0` 条错误。
