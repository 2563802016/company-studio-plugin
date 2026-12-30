export type HandoffPolicy = 'report_to_boss' | 'auto_handoff' | 'cc_and_handoff'
export type HairStyle = 'bob' | 'bun' | 'short' | 'ponytail' | 'spiky'
export type Accessory = 'none' | 'glasses' | 'beret' | 'headphones' | 'mic'

export type CharacterLook = {
  outfitColor: string
  chairColor: string
  hairColor: string
  hairStyle: HairStyle
  accessory: Accessory
}

export type Department = {
  id: string
  name: string
  accent: string
  rugTint: string
  order: number
  /** Number of available desks in this room. Legacy storage defaults to two. */
  capacity?: number
  /** Fixed system room (e.g. HR center) that cannot be deleted or shrunk */
  locked?: boolean
}

export type EmployeeRule = {
  id: string
  slug: string
  title: string
  content: string
  enabled: boolean
  installedBy: string
  createdAt: number
}

export type EmployeeBindingKind = 'orca-bot' | 'studio-agent'

export type EmployeeSeat = {
  id: string
  bindingKind: EmployeeBindingKind
  /** Official Orca Bot ID when bindingKind === 'orca-bot' */
  botId?: string
  /** Official Orca Bot Name when bindingKind === 'orca-bot' */
  botName?: string
  /** Workspace path for standalone studio employee OR real on-disk Bot folder */
  workspacePath?: string
  /** Active Orca workspaceId if bound */
  workspaceId?: string
  /** Active Orca Chat session handle (orca_session_id:...) for follow-up sends & reading output */
  activeSessionId?: string | null
  /** Bound code project id (optional, for PM/Dev reading code) */
  projectId?: string | null
  rules?: EmployeeRule[]
  hasUnreadReply?: boolean
  lastReplyText?: string | null
  lastReplyAt?: number | null
  lastAutoHandoffAt?: number | null
  /** Marks that legacy ~/.orca/company-studio/employees/<name> skills/rules were migrated to official Bot home */
  migratedLegacyToBot?: boolean | number
  name: string
  title: string
  roleId: string
  /** Fixed system seat (e.g. HR Steward) that cannot be removed */
  locked?: boolean
  departmentId: string
  seatIndex: number
  agent: string
  model?: string | null
  effort?: string | null
  handoffPolicy: HandoffPolicy
  nextSeatId: string | null
  soulPurpose: string
  look: CharacterLook
}

export type WorkflowStepStatus =
  | 'pending'
  | 'in_progress'
  | 'awaiting_boss'
  | 'completed'
  | 'rejected'

export type WorkflowStep = {
  id: string
  seatId: string
  employeeName: string
  departmentName: string
  title: string
  policyAtStart: HandoffPolicy
  status: WorkflowStepStatus
  startedAt?: number
  completedAt?: number
  artifactSummary?: string
  bossFeedback?: string
}

export type WorkflowRun = {
  id: string
  title: string
  objective: string
  status: 'active' | 'completed' | 'paused'
  createdAt: number
  updatedAt: number
  steps: WorkflowStep[]
}

export type CompanyState = {
  version: 1
  companyName: string
  activeProjectId?: string | null
  departments: Department[]
  seats: EmployeeSeat[]
  runs: WorkflowRun[]
  updatedAt: number
}

export type OfficialBotInfo = {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  chatCount: number
  hasHome: boolean
  homePath?: string | null
  workspaceId?: string | null
  homeChatId?: string | null
}

export type EmployeeMemoryFile = {
  name: string
  preview: string
  updatedAt: number
}

export type EmployeeMemoryData = {
  seatId: string
  seatName: string
  homeDir: string
  isOfficialBot: boolean
  memoryMd: string
  journalFiles: EmployeeMemoryFile[]
}

export type InstalledAgentModel = {
  id: string
  label: string
  description?: string
  isDefault?: boolean
  defaultEffort?: string | null
  efforts: { value: string; label: string }[]
}

export type InstalledAgentCatalog = {
  id: string
  name: string
  isDefault: boolean
  models: InstalledAgentModel[]
}

export type ProjectSummary = {
  id: string
  name: string
  path: string
  kind: 'git' | 'folder'
}

export type LiveSeatStatus = 'working' | 'replied' | 'approval' | 'done' | 'meta' | 'idle'

export type LiveSeatView = {
  seat: EmployeeSeat
  department: Department
  liveStatus: LiveSeatStatus
  liveBubbleText: string
  liveActivityText?: string | null
  modelDisplayLabel: string
  lastOutputPreview: string | null
  lastOutputFull: string | null
  activeRuleCount: number
  installedSkills: string[]
  isOfficialBot: boolean
  hasMemory: boolean
  memoryJournalCount: number
}

export type SkillCatalogEntry = {
  slug: string
  name: string
  description: string
  source: 'company-library' | 'host-local' | 'github'
  roleTags: string[]
  sourceDir?: string
  repo?: string
  stars?: number
  rawUrl?: string
  repoUrl?: string
}

export type SkillInstallSpec = {
  slug: string
  source: 'company-library' | 'host-local' | 'github' | 'custom'
  sourceDir?: string
  rawUrl?: string
  repoUrl?: string
  repo?: string
  markdown?: string
}

export type StudioSnapshot = {
  state: CompanyState
  liveSeats: LiveSeatView[]
  officialBots: OfficialBotInfo[]
  unassignedBots: OfficialBotInfo[]
  agentCatalog: InstalledAgentCatalog[]
  projects: ProjectSummary[]
  activeWorkspaceName: string | null
  cliAvailable: boolean
  cliExecutable: string
  cliWarning: string | null
}

export type DispatchOutcome = {
  delivered: boolean
  detail: string
  sessionId?: string | null
}

export type ComposerAttachment = {
  id: string
  absPath: string
  relPath?: string | null
  name: string
  mimeType: string
  size: number
}

export type WorkspaceFileItem = {
  path: string
  name: string
  isDir: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'studio.snapshot': { input: { refreshCli?: boolean } | undefined; output: StudioSnapshot }
    'studio.openHall': { input: undefined; output: { opened: boolean; message: string } }
    'studio.saveCompanyName': { input: { companyName: string }; output: StudioSnapshot }
    'studio.setActiveProject': { input: { projectId: string | null }; output: StudioSnapshot }
    'studio.updateDepartment': {
      input: { departmentId: string; name?: string; capacity?: number; accent?: string; rugTint?: string }
      output: StudioSnapshot
    }
    'studio.removeDeskSlot': {
      input: { departmentId: string; slotIndex: number; deleteIfLast?: boolean }
      output: StudioSnapshot
    }
    'studio.deleteDepartment': {
      input: { departmentId: string; mode?: 'evacuate' | 'removeSeats' }
      output: StudioSnapshot
    }
    'studio.moveSeat': {
      input: { seatId: string; targetDepartmentId: string; targetSlotIndex?: number }
      output: StudioSnapshot
    }
    'studio.delegateRuleToHr': {
      input: { targetSeatId: string; instruction: string; title?: string }
      output: { snapshot: StudioSnapshot; rule: EmployeeRule; message: string }
    }
    'studio.delegateToSteward': {
      input: {
        targetSeatId?: string | null
        instruction: string
        mode?: 'auto_hunt' | 'quick_rule' | 'general'
        newSession?: boolean
        attachments?: ComposerAttachment[]
      }
      output: {
        snapshot: StudioSnapshot
        outcome: DispatchOutcome
        candidates?: SkillCatalogEntry[]
        message: string
      }
    }
    'studio.searchGithubSkills': {
      input: { query: string }
      output: { skills: SkillCatalogEntry[]; warning?: string | null }
    }
    'studio.toggleRule': {
      input: { seatId: string; ruleId: string; enabled: boolean }
      output: StudioSnapshot
    }
    'studio.removeRule': {
      input: { seatId: string; ruleId: string }
      output: StudioSnapshot
    }
    'studio.markReplyRead': { input: { seatId: string }; output: StudioSnapshot }
    'studio.addDepartment': {
      input: { name: string; accent: string; rugTint: string }
      output: StudioSnapshot
    }
    'studio.initStarterCompany': {
      input: {
        agent: string
        model?: string | null
        effort?: string | null
        projectId?: string | null
        smartRoleModels?: boolean
      }
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.assignBot': {
      input: { botId: string; departmentId?: string; roleId?: string }
      output: StudioSnapshot
    }
    'studio.hireEmployee': {
      input: {
        name: string
        title: string
        roleId: string
        departmentId: string
        agent: string
        model?: string | null
        effort?: string | null
        projectId?: string | null
        handoffPolicy: HandoffPolicy
        nextSeatId: string | null
        soulPurpose: string
        look: CharacterLook
        skills: SkillInstallSpec[]
      }
      output: { snapshot: StudioSnapshot; seatId: string; message: string }
    }
    'studio.updateSeat': {
      input: {
        seatId: string
        patch: Partial<
          Pick<
            EmployeeSeat,
            | 'name'
            | 'title'
            | 'departmentId'
            | 'seatIndex'
            | 'projectId'
            | 'handoffPolicy'
            | 'nextSeatId'
            | 'soulPurpose'
            | 'look'
          >
        >
      }
      output: StudioSnapshot
    }
    'studio.moveDepartment': {
      input: { seatId: string; targetDepartmentId: string }
      output: { snapshot: StudioSnapshot; moved: boolean; message: string }
    }
    'studio.removeSeat': {
      input: { seatId: string }
      output: StudioSnapshot
    }
    'studio.setEmployeeModel': {
      input: { seatId: string; agent: string; model?: string | null; effort?: string | null }
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.applySmartModels': {
      input: undefined
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.dispatchTask': {
      input: {
        seatId: string
        prompt: string
        taskTitle?: string
        newSession?: boolean
        focusWindow?: boolean
        attachments?: ComposerAttachment[]
      }
      output: { outcome: DispatchOutcome; snapshot: StudioSnapshot }
    }
    'studio.searchWorkspaceFiles': {
      input: { seatId?: string; query: string }
      output: { rootPath: string | null; files: WorkspaceFileItem[] }
    }
    'studio.saveAttachment': {
      input: { seatId?: string; dataBase64: string; mimeType: string; fileName?: string }
      output: ComposerAttachment
    }
    'studio.voiceStart': {
      input: { seatId?: string } | undefined
      output: { ok: boolean; recordingId?: string; modelLabel?: string; error?: string }
    }
    'studio.voiceStop': {
      input: { recordingId?: string; cancel?: boolean } | undefined
      output: { ok: boolean; text: string; durationMs?: number; modelLabel?: string; error?: string }
    }
    'studio.handoffOutput': {
      input: { fromSeatId: string; summary: string }
      output: { outcome: DispatchOutcome; snapshot: StudioSnapshot }
    }
    'studio.readEmployeeOutput': {
      input: { seatId: string }
      output: {
        ok: boolean
        state: string | null
        text: string
        turns?: { role: 'user' | 'assistant' | 'tool'; text: string }[]
      }
    }
    'studio.openEmployeeChat': {
      input: { seatId: string }
      output: { opened: boolean; message: string }
    }
    'studio.createRun': {
      input: { title: string; objective: string; startSeatId?: string; seatIds?: string[] }
      output: { snapshot: StudioSnapshot; runId: string; outcome: DispatchOutcome }
    }
    'studio.advanceStep': {
      input: {
        runId: string
        stepId: string
        action: 'complete' | 'approve_and_handoff' | 'reject'
        artifactSummary?: string
        bossFeedback?: string
      }
      output: { snapshot: StudioSnapshot; outcome: DispatchOutcome | null; message: string }
    }
    'studio.searchSkills': {
      input: { query?: string }
      output: { skills: SkillCatalogEntry[] }
    }
    'studio.installSkills': {
      input: { seatId: string; skills: SkillInstallSpec[] }
      output: { installed: string[]; skipped: string[]; snapshot: StudioSnapshot }
    }
    'studio.removeSkill': {
      input: { seatId: string; slug: string }
      output: { removed: boolean; snapshot: StudioSnapshot }
    }
    'studio.bindSeatToOfficialBot': {
      input: { seatId: string; botId: string }
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.proposeOfficialBots': {
      input: { seatIds?: string[]; proposerBotName?: string; openProposerChat?: boolean } | undefined
      output: {
        snapshot: StudioSnapshot
        delivered: boolean
        proposerBotName: string | null
        count: number
        message: string
      }
    }
    'studio.syncOfficialBots': {
      input: undefined
      output: { snapshot: StudioSnapshot; linked: string[]; message: string }
    }
    'studio.readEmployeeMemory': {
      input: { seatId: string }
      output: EmployeeMemoryData
    }
    'studio.saveEmployeeMemory': {
      input: { seatId: string; memoryMd: string }
      output: { ok: boolean; snapshot: StudioSnapshot; message: string }
    }
  }

  interface PluginPanelEvents {
    'studio.updated': StudioSnapshot
  }
}
