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
  ruleScope?: 'global' | 'project'
}

export type EmployeeBindingKind = 'orca-bot' | 'studio-agent'

export type EmployeeSeat = {
  id: string
  bindingKind: EmployeeBindingKind
  /** Official Orca Bot ID when bindingKind === 'orca-bot' */
  botId?: string
  /** Official Orca Bot Name when bindingKind === 'orca-bot' */
  botName?: string
  botHomePath?: string | null
  botFolderWorkspaceId?: string | null
  /** Standalone employee home, also read during V1 migration. */
  workspacePath?: string
  /** Active Orca workspaceId if bound */
  workspaceId?: string
  /** Active Orca Chat session handle (orca_session_id:...) for follow-up sends & reading output */
  activeSessionId?: string | null
  /** Deprecated V1 field. Never used for routing. */
  projectId?: string | null
  rules?: EmployeeRule[]
  hasUnreadReply?: boolean
  lastReplyText?: string | null
  lastReplyAt?: number | null
  lastAutoHandoffAt?: number | null
  pendingAutoHandoffOverride?: boolean | null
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

export type ProjectScopeMeta = {
  scopeKey: string
  projectId: string | null
  workspaceId: string | null
  workspaceName: string
  workspacePath: string
  kind?: 'git' | 'folder' | 'worktree' | 'unknown'
}

export type ScopeHint = {
  scopeKey?: string | null
  projectId?: string | null
  workspaceId?: string | null
  workspaceName?: string | null
  workspace?: string | null
  workspacePath?: string | null
}

export type ScopedSeatRuntime = {
  sessionId: string | null
  sessionCreatedAt?: number | null
  lastReplyText: string | null
  lastReplyAt: number | null
  hasUnreadReply: boolean
  lastAutoHandoffAt: number | null
  pendingAutoHandoffOverride: boolean | null
  stopRequested?: boolean
  stopRequestDelivered?: boolean
  activeHandoffFromSeatId?: string | null
  lastDispatchedAt?: number | null
}

export type ActiveHandoffLink = {
  fromSeatId: string
  toSeatId: string
  policy: HandoffPolicy
}

export type ProjectScopeState = {
  meta: ProjectScopeMeta
  meetingFeed: MeetingMessage[]
  runs: WorkflowRun[]
  seatRuntime: Record<string, ScopedSeatRuntime>
  seatRules?: Record<string, EmployeeRule[]>
  updatedAt: number
}

export type ScopeSummary = {
  scopeKey: string
  projectId: string | null
  workspaceId: string | null
  workspaceName: string
  workspacePath: string
  unreadCount: number
  workingCount: number
  messageCount: number
  pathMissing?: boolean
}

export type ScopeInput = {
  scopeKey?: string | null
  scopeHint?: ScopeHint | null
  followFocusedWorkspace?: boolean
}

export type CompanyState = {
  version: 1 | 2
  companyRevision?: number
  scopes?: Record<string, ProjectScopeState>
  lastHrDispatchScopeKey?: string | null
  companyName: string
  activeProjectId?: string | null
  departments: Department[]
  seats: EmployeeSeat[]
  runs: WorkflowRun[]
  meetingFeed?: MeetingMessage[]
  updatedAt: number
}

export type MeetingMessageKind = 'boss' | 'employee_report' | 'handoff' | 'system'

export type MeetingMessage = {
  scopeKey?: string | null
  id: string
  kind: MeetingMessageKind
  durationMs?: number | null
  source?: 'meeting' | 'direct'
  createdAt: number
  seatId?: string | null
  authorName: string
  authorTitle?: string
  authorColor?: string
  departmentName?: string
  isOfficialBot?: boolean
  modelLabel?: string
  targetSeatIds?: string[]
  targetNames?: string[]
  autoHandoff?: boolean | null
  content: string
  dedupKey?: string
  quoteMessageId?: string | null
  quoteAuthorName?: string | null
  quotePreview?: string | null
  attachments?: Pick<ComposerAttachment, 'name' | 'absPath' | 'kind'>[]
  unread?: boolean
  decisionState?: 'pending' | 'replied' | 'forwarded' | 'acknowledged' | 'rejected'
  projectName?: string | null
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
  scopeKey?: string | null
  projectName?: string | null
  projectMemoryPath?: string | null
  projectMemoryMd?: string
  suspectedGlobalLeakLines?: string[]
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

export type LiveSeatView = {
  stopRequested?: boolean
  stopRequestDelivered?: boolean
  activeSubtasks?: SubtaskWorkerView[]
  activeSubtaskCount?: number
  busyInOtherScopes?: string[]
  hasProjectMemory?: boolean
  scopedSessionId?: string | null
  scopedSessionShortId?: string | null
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

export type InstalledSkillDetail = {
  ok: boolean
  seatId: string
  seatName: string
  slug: string
  name: string
  description: string
  homeDir: string
  skillDir: string
  skillMdPath: string
  markdown: string
  extraFiles: string[]
  updatedAt: number | null
  error?: string | null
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
  scopeKey: string
  activeScope: ProjectScopeMeta
  scopes: ScopeSummary[]
  activeHandoffs?: ActiveHandoffLink[]
  companyRevision: number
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
  meetingUnreadCount: number
}

export type DispatchOutcome = {
  steered?: boolean
  delivered: boolean
  detail: string
  sessionId?: string | null
}

export type ComposerAttachment = {
  kind?: 'image' | 'file'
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
    'studio.resolveScope': { input: ScopeInput | undefined; output: ProjectScopeMeta }
    'studio.snapshot': { input: (ScopeInput & { refreshCli?: boolean }) | undefined; output: StudioSnapshot }
    'studio.openHall': { input: { scopeKey?: string | null; projectId?: string | null; workspaceId?: string | null } | undefined; output: { opened: boolean; message: string } }
    'studio.saveCompanyName': { input: { scopeKey?: string | null; companyName: string }; output: StudioSnapshot }
    'studio.setActiveProject': { input: { scopeKey?: string | null; projectId: string | null }; output: StudioSnapshot }
    'studio.updateDepartment': {
      input: { scopeKey?: string | null; departmentId: string; name?: string; capacity?: number; accent?: string; rugTint?: string }
      output: StudioSnapshot
    }
    'studio.removeDeskSlot': {
      input: { scopeKey?: string | null; departmentId: string; slotIndex: number; deleteIfLast?: boolean }
      output: StudioSnapshot
    }
    'studio.deleteDepartment': {
      input: { scopeKey?: string | null; departmentId: string; mode?: 'evacuate' | 'removeSeats' }
      output: StudioSnapshot
    }
    'studio.moveSeat': {
      input: { scopeKey?: string | null; seatId: string; targetDepartmentId: string; targetSlotIndex?: number }
      output: StudioSnapshot
    }
    'studio.delegateToSteward': {
      input: {
        scopeKey?: string | null
        targetSeatId?: string | null
        instruction: string
        mode?: 'quick_rule' | 'general'
        ruleScope?: 'project' | 'global'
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
    'studio.moveRuleScope': {
      input: { scopeKey?: string | null; seatId: string; ruleId: string; targetScope: 'project' | 'global' }
      output: StudioSnapshot
    }
    'studio.searchGithubSkills': {
      input: { scopeKey?: string | null; query: string }
      output: { skills: SkillCatalogEntry[]; warning?: string | null }
    }
    'studio.toggleRule': {
      input: { scopeKey?: string | null; seatId: string; ruleId: string; enabled: boolean }
      output: StudioSnapshot
    }
    'studio.removeRule': {
      input: { scopeKey?: string | null; seatId: string; ruleId: string }
      output: StudioSnapshot
    }
    'studio.stopSubtask': {
      input: { scopeKey?: string | null; seatId?: string | null; dispatchId: string }
      output: { ok: boolean; stopped: boolean; message: string; snapshot: StudioSnapshot }
    }
    'studio.stopEmployeeWork': {
      input: { scopeKey?: string | null; seatId: string }
      output: { ok: boolean; stoppedSubtasks: number; steeredParent: boolean; requiresManualStop?: boolean; alreadyRequested?: boolean; message: string; snapshot: StudioSnapshot }
    }
    'studio.markReplyRead': { input: { scopeKey?: string | null; seatId: string }; output: StudioSnapshot }
    'studio.meetingSend': {
      input: { scopeKey?: string | null; prompt: string; targetSeatIds?: string[]; broadcastAll?: boolean; autoHandoff?: boolean | null; quoteMessageId?: string | null; newSession?: boolean; attachments?: ComposerAttachment[] }
      output: { delivered: boolean; detail: string; deliveredSeatIds: string[]; failedSeatIds: string[]; snapshot: StudioSnapshot }
    }
    'studio.meetingForward': {
      input: { scopeKey?: string | null; messageId?: string; fromSeatId: string; toSeatId: string; note?: string; summary?: string }
      output: { outcome: DispatchOutcome; snapshot: StudioSnapshot }
    }
    'studio.meetingMarkRead': {
      input: { scopeKey?: string | null; messageId?: string; seatId?: string; all?: boolean }
      output: StudioSnapshot
    }
    'studio.meetingSyncReports': {
      input: { scopeKey?: string | null } | undefined
      output: { addedCount: number; snapshot: StudioSnapshot }
    }
    'studio.addDepartment': {
      input: { scopeKey?: string | null; name: string; accent: string; rugTint: string }
      output: StudioSnapshot
    }
    'studio.assignBot': {
      input: { scopeKey?: string | null; botId: string; departmentId?: string; roleId?: string }
      output: StudioSnapshot
    }
    'studio.hireEmployee': {
      input: {
        scopeKey?: string | null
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
        scopeKey?: string | null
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
      input: { scopeKey?: string | null; seatId: string; targetDepartmentId: string }
      output: { snapshot: StudioSnapshot; moved: boolean; message: string }
    }
    'studio.removeSeat': {
      input: { scopeKey?: string | null; seatId: string }
      output: StudioSnapshot
    }
    'studio.setEmployeeModel': {
      input: { scopeKey?: string | null; seatId: string; agent: string; model?: string | null; effort?: string | null }
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.dispatchTask': {
      input: {
        scopeKey?: string | null
        seatId: string
        prompt: string
        taskTitle?: string
        autoHandoff?: boolean | null
        newSession?: boolean
        focusWindow?: boolean
        attachments?: ComposerAttachment[]
      }
      output: { outcome: DispatchOutcome; snapshot: StudioSnapshot }
    }
    'studio.searchWorkspaceFiles': {
      input: { scopeKey?: string | null; seatId?: string; query: string }
      output: { rootPath: string | null; files: WorkspaceFileItem[] }
    }
    'studio.stageAttachmentChunk': {
      input: { scopeKey: string; uploadId?: string; offset: number; dataBase64: string }
      output: { uploadId: string }
    }
    'studio.saveAttachment': {
      input: { scopeKey?: string | null; seatId?: string; dataBase64: string; mimeType: string; fileName?: string; uploadId?: string; size?: number }
      output: ComposerAttachment
    }
    'studio.voiceStart': {
      input: { scopeKey?: string | null; seatId?: string } | undefined
      output: { ok: boolean; recordingId?: string; modelLabel?: string; error?: string }
    }
    'studio.voiceStop': {
      input: { scopeKey?: string | null; recordingId?: string; cancel?: boolean } | undefined
      output: { ok: boolean; text: string; durationMs?: number; modelLabel?: string; error?: string }
    }
    'studio.handoffOutput': {
      input: { scopeKey?: string | null; fromSeatId: string; summary: string }
      output: { outcome: DispatchOutcome; snapshot: StudioSnapshot }
    }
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
    'studio.readEmployeeOutput': {
      input: { scopeKey?: string | null; seatId: string }
      output: {
        ok: boolean
        state: string | null
        text: string
        turns?: { role: 'user' | 'assistant' | 'tool'; text: string }[]
      }
    }
    'studio.openEmployeeChat': {
      input: { scopeKey?: string | null; seatId: string }
      output: { opened: boolean; message: string }
    }
    'studio.createRun': {
      input: { scopeKey?: string | null; title: string; objective: string; startSeatId?: string; seatIds?: string[] }
      output: { snapshot: StudioSnapshot; runId: string; outcome: DispatchOutcome }
    }
    'studio.advanceStep': {
      input: {
        scopeKey?: string | null
        runId: string
        stepId: string
        action: 'complete' | 'approve_and_handoff' | 'reject'
        artifactSummary?: string
        bossFeedback?: string
      }
      output: { snapshot: StudioSnapshot; outcome: DispatchOutcome | null; message: string }
    }
    'studio.searchSkills': {
      input: { scopeKey?: string | null; query?: string }
      output: { skills: SkillCatalogEntry[] }
    }
    'studio.installSkills': {
      input: { scopeKey?: string | null; seatId: string; skills: SkillInstallSpec[] }
      output: { installed: string[]; skipped: string[]; snapshot: StudioSnapshot }
    }
    'studio.readInstalledSkill': {
      input: { scopeKey?: string | null; seatId: string; slug: string }
      output: InstalledSkillDetail
    }
    'studio.removeSkill': {
      input: { scopeKey?: string | null; seatId: string; slug: string }
      output: { removed: boolean; snapshot: StudioSnapshot }
    }
    'studio.bindSeatToOfficialBot': {
      input: { scopeKey?: string | null; seatId: string; botId: string }
      output: { snapshot: StudioSnapshot; message: string }
    }
    'studio.proposeOfficialBots': {
      input: { scopeKey?: string | null; seatIds?: string[]; proposerBotName?: string; openProposerChat?: boolean } | undefined
      output: {
        snapshot: StudioSnapshot
        delivered: boolean
        proposerBotName: string | null
        count: number
        message: string
      }
    }
    'studio.syncOfficialBots': {
      input: { scopeKey?: string | null } | undefined
      output: { snapshot: StudioSnapshot; linked: string[]; message: string }
    }
    'studio.readEmployeeMemory': {
      input: { scopeKey?: string | null; seatId: string }
      output: EmployeeMemoryData
    }
    'studio.saveEmployeeMemory': {
      input: { scopeKey?: string | null; seatId: string; target?: 'project' | 'global'; memoryMd: string }
      output: { ok: boolean; snapshot: StudioSnapshot; message: string }
    }
    'studio.moveMemoryLeaksToProject': {
      input: { scopeKey?: string | null; seatId: string }
      output: { movedCount: number; memory: EmployeeMemoryData; snapshot: StudioSnapshot; message: string }
    }
    'studio.resetScopeSessions': {
      input: { scopeKey?: string | null } | undefined
      output: { resetCount: number; snapshot: StudioSnapshot; message: string }
    }
    'studio.pruneMissingScopes': {
      input: { scopeKey?: string | null } | undefined
      output: { removedCount: number; removedNames: string[]; snapshot: StudioSnapshot; message: string }
    }
  }

  interface PluginPanelEvents {
    'studio.updated': StudioSnapshot
  }
}
