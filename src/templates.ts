import type { CharacterLook, Department, HandoffPolicy } from './protocol'

export type BundledSkillSpec = {
  slug: string
  name: string
  description: string
  roleTags: string[]
  markdown: string
}

export type RoleTemplate = {
  roleId: string
  defaultName: string
  title: string
  defaultDepartmentId: string
  defaultHandoffPolicy: HandoffPolicy
  defaultNextRoleId: string | null
  starterCore: boolean
  look: CharacterLook
  recommendedSkills: string[]
  soulPurpose: string
}

export const DEFAULT_DEPARTMENTS: readonly Department[] = [
  { id: 'product', name: '产品策略部', accent: '#c98a3b', rugTint: '#f7ead6', order: 0 },
  { id: 'design', name: 'UI 视觉部', accent: '#c7688a', rugTint: '#f8e6ec', order: 1 },
  { id: 'engineering', name: '研发工程部', accent: '#4d8bc9', rugTint: '#e6f0fa', order: 2 },
  { id: 'media', name: '新媒体剪辑部', accent: '#8f6ac9', rugTint: '#efe8fa', order: 3 },
  { id: 'growth', name: '增长运营部', accent: '#d97a48', rugTint: '#f9ece2', order: 4 },
  { id: 'hr', name: '人事行政部', accent: '#3d9970', rugTint: '#e5f5ec', order: 5 }
]

export const LOOK_PRESETS: readonly CharacterLook[] = [
  { outfitColor: '#7cb5ec', chairColor: '#74a8dc', hairColor: '#2e2c2f', hairStyle: 'bob', accessory: 'glasses' },
  { outfitColor: '#f2a2ba', chairColor: '#e895ae', hairColor: '#7a4b2a', hairStyle: 'bun', accessory: 'beret' },
  { outfitColor: '#6b9be0', chairColor: '#5c8bd0', hairColor: '#252830', hairStyle: 'short', accessory: 'headphones' },
  { outfitColor: '#b592e3', chairColor: '#a682d6', hairColor: '#4a3560', hairStyle: 'ponytail', accessory: 'none' },
  { outfitColor: '#6ec49e', chairColor: '#5eb58f', hairColor: '#4f3a2c', hairStyle: 'bun', accessory: 'none' },
  { outfitColor: '#8d929c', chairColor: '#7d828c', hairColor: '#262426', hairStyle: 'spiky', accessory: 'glasses' },
  { outfitColor: '#f0a672', chairColor: '#e09662', hairColor: '#3a2b22', hairStyle: 'short', accessory: 'mic' },
  { outfitColor: '#6cc0d9', chairColor: '#5cb0c9', hairColor: '#2c3a47', hairStyle: 'bob', accessory: 'none' }
]

export const BUNDLED_COMPANY_SKILLS: readonly BundledSkillSpec[] = [
  {
    slug: 'prd-authoring',
    name: '产品 PRD 与验收规范',
    description: '编写结构化 PRD：业务目标、用户故事、核心流程图、边界条件、数据埋点与验收清单。',
    roleTags: ['pm', 'product'],
    markdown: `---
name: prd-authoring
description: 编写结构化 PRD 文档，包含业务目标、用户场景、核心交互流程、边界条件与可量化验收标准。
---

# 产品 PRD 与验收规范

1. 先结合现有代码库梳理当前业务逻辑与数据结构，不凭空编造字段。
2. 输出完整 PRD：背景目标、用户角色与核心路径、功能清单（P0/P1）、异常状态、验收清单。
3. 明确列出需要 UI 设计稿的页面清单与需要研发改造的模块清单，方便下游直接开工。
`
  },
  {
    slug: 'codebase-business-audit',
    name: '代码业务逻辑梳理',
    description: '从真实源码中反向提取核心状态机、数据模型、接口契约与功能影响面。',
    roleTags: ['pm', 'dev', 'qa'],
    markdown: `---
name: codebase-business-audit
description: 在规划需求或评审改动前，快速读取代码库提炼真实业务规则、接口边界与回归风险点。
---

# 代码业务逻辑梳理

1. 优先定位入口路由、状态管理、数据模型与核心服务文件，只引用真实存在的路径与符号。
2. 用「当前行为 → 改造目标 → 潜在影响模块」三段式总结，避免遗漏兼容逻辑。
`
  },
  {
    slug: 'ui-design-system',
    name: 'UI 视觉设计与组件规范',
    description: '产出配色、字阶、圆角、阴影、交互态与组件清单，保证视觉审美与开发可落地性。',
    roleTags: ['ui', 'design'],
    markdown: `---
name: ui-design-system
description: 基于产品 PRD 制定高审美 UI 视觉方案、设计令牌（Design Tokens）、页面布局与组件交互态规范。
---

# UI 视觉设计与组件规范

1. 明确视觉气质关键词、主色/辅色/语义色、字体层级、间距与圆角规范。
2. 逐屏定义默认态、Hover、选中、加载中、空态、错误态，并提供可直接落地的 HTML/Tailwind 预览。
`
  },
  {
    slug: 'interactive-prototype',
    name: '高保真交互原型输出',
    description: '输出单文件 HTML/CSS/SVG 可交互高保真原型，供老板审阅与研发直接参考。',
    roleTags: ['ui', 'pm'],
    markdown: `---
name: interactive-prototype
description: 快速制作可点击的静态 HTML 高保真交互原型，用于方案评审与视觉确认。
---

# 高保真交互原型输出

1. 原型使用清晰美观的排版与真实示例文案，禁止大段占位符。
2. 关键交互按钮应可点击切换状态，方便老板直观体验流程。
`
  },
  {
    slug: 'fullstack-architecture',
    name: '资深全栈架构与编码',
    description: '严格遵循代码库规范，完成高内聚模块化实现、边界处理与类型安全校验。',
    roleTags: ['dev', 'engineering'],
    markdown: `---
name: fullstack-architecture
description: 理解 PRD 与 UI 规范，完成模块化架构设计、代码实现、类型检查与构建验证。
---

# 资深全栈架构与编码

1. 先完整阅读 PRD、UI 方案与相关源码，保持增量改动、不破坏既有核心逻辑。
2. 单文件保持结构清晰与类型严格，完成后执行 lint / typecheck / build 并汇报改动清单。
`
  },
  {
    slug: 'code-review-rigor',
    name: '工程质量自审清单',
    description: '交付前逐项排查竞态、内存泄漏、异常兜底、安全边界与跨平台兼容问题。',
    roleTags: ['dev', 'qa'],
    markdown: `---
name: code-review-rigor
description: 在代码提交或交接测试前执行系统化的工程质量与安全自查。
---

# 工程质量自审清单

1. 检查异步取消、重复点击防抖、资源释放、错误提示与持久化兼容性。
2. 给出清晰的改动文件列表与可复现验证步骤。
`
  },
  {
    slug: 'qa-acceptance-plan',
    name: '测试验收与回归清单',
    description: '输出功能验收矩阵、边界异常用例与缺陷复现报告，把关上线质量。',
    roleTags: ['qa', 'engineering'],
    markdown: `---
name: qa-acceptance-plan
description: 基于 PRD 和代码改动编写可执行的测试验收清单，并验证核心路径与边界场景。
---

# 测试验收与回归清单

1. 覆盖主流程、异常输入、权限边界、状态刷新持久化与窗口缩放表现。
2. 每个缺陷附带「复现步骤 / 预期结果 / 实际结果 / 严重级别」。
`
  },
  {
    slug: 'short-video-script',
    name: '短视频分镜与爆款脚本',
    description: '将产品卖点转化为前 3 秒强钩子、逐秒分镜、口播文案、字幕与 BGM 节奏表。',
    roleTags: ['video', 'media', 'growth'],
    markdown: `---
name: short-video-script
description: 为产品宣发与功能演示编写短视频脚本、逐秒分镜表、字幕与口播稿。
---

# 短视频分镜与爆款脚本

1. 前 3 秒给出强视觉冲突或核心痛点钩子，中间快速展示真实操作画面，结尾给出行动号召。
2. 按「时间段 | 画面内容 | 字幕/花字 | 口播 | 音效节奏」表格输出，方便直接剪辑。
`
  },
  {
    slug: 'ffmpeg-video-editing',
    name: '视频自动化剪辑与成片发布',
    description: '使用 FFmpeg / 字幕合成 / 封面排版完成录屏粗剪、加字幕、转场导出与发布素材整理。',
    roleTags: ['video', 'media'],
    markdown: `---
name: ffmpeg-video-editing
description: 协助执行素材剪辑、字幕烧录、画幅适配（16:9 / 9:16）、封面与多平台发布清单整理。
---

# 视频自动化剪辑与成片发布

1. 统一素材分辨率与帧率，保留清晰的产品 UI 画面与节奏紧凑的转场。
2. 输出成片文件、封面文案、标题标签与适配抖音 / B 站 / 小红书的发布说明。
`
  },
  {
    slug: 'growth-content-ops',
    name: '社媒运营与转化文案',
    description: '撰写小红书、抖音、公众号多平台发布文案、话题标签、评论区互动与数据复盘模板。',
    roleTags: ['growth', 'media'],
    markdown: `---
name: growth-content-ops
description: 根据产品亮点与视频素材生成多平台社媒发布矩阵文案与增长转化策略。
---

# 社媒运营与转化文案

1. 为不同平台定制标题风格、首图卖点、正文结构与高互动置顶评论。
2. 明确发布排期与关键指标（完播率、点赞收藏、私信转化）。
`
  },
  {
    slug: 'hr-skill-hunter',
    name: 'HR 岗位设计与技能猎手',
    description: '根据老板的新岗位需求设计职责 SOUL.md、推荐最佳模型并匹配或编写专属 Skills。',
    roleTags: ['hr'],
    markdown: `---
name: hr-skill-hunter
description: 充当公司虚拟 HR，负责新岗位拆解、技能检索匹配、专属 SKILL.md 编写与团队编制建议。
---

# HR 岗位设计与技能猎手

1. 明确新岗位的核心产出、上下游交接对象与完工汇报策略。
2. 优先从公司技能库和本机已有技能中挑选最契合的 Skills，缺失时编写结构化 SKILL.md。
`
  }
]

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    roleId: 'pm',
    defaultName: '林产品',
    title: '资深产品经理',
    defaultDepartmentId: 'product',
    defaultHandoffPolicy: 'report_to_boss',
    defaultNextRoleId: 'ui',
    starterCore: true,
    look: LOOK_PRESETS[0],
    recommendedSkills: ['prd-authoring', 'codebase-business-audit'],
    soulPurpose:
      '你是公司的资深产品经理，既懂用户需求又读得懂代码业务逻辑。接到老板目标后先盘点现状代码，输出清晰 PRD 与验收标准，并明确给 UI 和研发的交付清单。'
  },
  {
    roleId: 'ui',
    defaultName: '苏视觉',
    title: '主视觉 UI 设计师',
    defaultDepartmentId: 'design',
    defaultHandoffPolicy: 'auto_handoff',
    defaultNextRoleId: 'dev',
    starterCore: true,
    look: LOOK_PRESETS[1],
    recommendedSkills: ['ui-design-system', 'interactive-prototype'],
    soulPurpose:
      '你是公司的主视觉 UI 设计师，擅长温暖高级的现代界面设计。你会深入理解产品 PRD，产出高审美视觉方案、设计令牌与交互原型，并清晰交接给研发落地。'
  },
  {
    roleId: 'dev',
    defaultName: '陈架构',
    title: '首席全栈程序员',
    defaultDepartmentId: 'engineering',
    defaultHandoffPolicy: 'auto_handoff',
    defaultNextRoleId: 'qa',
    starterCore: true,
    look: LOOK_PRESETS[2],
    recommendedSkills: ['fullstack-architecture', 'code-review-rigor', 'codebase-business-audit'],
    soulPurpose:
      '你是公司极其厉害的首席全栈程序员。你完整理解产品需求与 UI 规范，编写高内聚、零类型错误、可维护的高质量代码，交付前完成构建与自测验证。'
  },
  {
    roleId: 'qa',
    defaultName: '周质量',
    title: 'QA 验收专家',
    defaultDepartmentId: 'engineering',
    defaultHandoffPolicy: 'report_to_boss',
    defaultNextRoleId: 'video',
    starterCore: true,
    look: LOOK_PRESETS[5],
    recommendedSkills: ['qa-acceptance-plan', 'code-review-rigor'],
    soulPurpose:
      '你是公司的 QA 验收专家，严格对照 PRD 检查研发交付的每一处功能与边界异常，给出验收报告或清晰可复现的返工建议。'
  },
  {
    roleId: 'video',
    defaultName: '陆剪辑',
    title: '短视频剪辑与发布',
    defaultDepartmentId: 'media',
    defaultHandoffPolicy: 'report_to_boss',
    defaultNextRoleId: null,
    starterCore: true,
    look: LOOK_PRESETS[3],
    recommendedSkills: ['short-video-script', 'ffmpeg-video-editing'],
    soulPurpose:
      '你是公司的新媒体短视频剪辑与发布负责人。根据产品新功能与视觉素材产出爆款分镜脚本、字幕剪辑成片与多平台发布文案，成片完成后向老板汇报审核。'
  },
  {
    roleId: 'hr',
    defaultName: '安人事',
    title: '人事与技能猎手',
    defaultDepartmentId: 'hr',
    defaultHandoffPolicy: 'report_to_boss',
    defaultNextRoleId: null,
    starterCore: true,
    look: LOOK_PRESETS[4],
    recommendedSkills: ['hr-skill-hunter'],
    soulPurpose:
      '你是公司的虚拟 HR 总监。负责按老板需求设计新岗位、招募 AI 员工、推荐模型配置、搜寻并安装最合适的 Skills。'
  },
  {
    roleId: 'growth',
    defaultName: '小橙运营',
    title: '社媒与增长运营',
    defaultDepartmentId: 'growth',
    defaultHandoffPolicy: 'cc_and_handoff',
    defaultNextRoleId: 'video',
    starterCore: false,
    look: LOOK_PRESETS[6],
    recommendedSkills: ['growth-content-ops', 'short-video-script'],
    soulPurpose:
      '你是公司的社媒与增长运营，负责热点选题、小红书/抖音/公众号分发文案、评论区互动与内容转化复盘。'
  }
]

export function findRoleTemplate(roleId: string): RoleTemplate | undefined {
  return ROLE_TEMPLATES.find((r) => r.roleId === roleId)
}

export function findBundledSkill(slug: string): BundledSkillSpec | undefined {
  return BUNDLED_COMPANY_SKILLS.find((s) => s.slug === slug)
}
