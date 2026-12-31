import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertLocalPath } from './skill-hunter'
import type { ComposerAttachment, WorkspaceFileItem } from './protocol'

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.vite',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.idea',
  '.vs'
])

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'video/mp4': '.mp4'
}

function fileExistsSync(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function subsequenceScore(haystack: string, needle: string): number {
  let hi = 0
  let ni = 0
  let streak = 0
  let score = 0
  while (hi < haystack.length && ni < needle.length) {
    if (haystack[hi] === needle[ni]) {
      streak += 1
      score += 2 + streak
      ni += 1
    } else {
      streak = 0
    }
    hi += 1
  }
  return ni === needle.length ? score : 0
}

function scoreFileMatch(relPath: string, name: string, isDir: boolean, queryLower: string): number {
  if (!queryLower) {
    const depth = relPath.split('/').length
    return 100 - depth * 12 + (isDir ? 4 : 0)
  }
  const nameLower = name.toLowerCase()
  const pathLower = relPath.toLowerCase()

  if (nameLower === queryLower) return 220
  if (nameLower.startsWith(queryLower)) return 180 - Math.min(40, nameLower.length)
  if (pathLower === queryLower) return 175
  if (nameLower.includes(queryLower)) return 145 - Math.min(40, nameLower.length)
  if (pathLower.includes(queryLower)) return 115 - Math.min(45, pathLower.length)
  const sub = subsequenceScore(pathLower, queryLower)
  if (sub > 0) return Math.min(90, 25 + sub)
  return 0
}

export async function searchWorkspaceFiles(
  rootDir: string | null | undefined,
  query: string,
  limit = 26
): Promise<{ rootPath: string | null; files: WorkspaceFileItem[] }> {
  if (!rootDir) {
    return { rootPath: null, files: [] }
  }
  const absRoot = path.resolve(rootDir)
  try {
    const info = await stat(absRoot)
    if (!info.isDirectory()) return { rootPath: null, files: [] }
  } catch {
    return { rootPath: null, files: [] }
  }

  const queryLower = query.trim().replace(/\\/g, '/').toLowerCase()
  const maxEntries = queryLower ? 3500 : 280
  const maxDepth = queryLower ? 7 : 2

  const queue: { dir: string; relPrefix: string; depth: number }[] = [
    { dir: absRoot, relPrefix: '', depth: 0 }
  ]
  const collected: { item: WorkspaceFileItem; score: number }[] = []
  let scanned = 0

  while (queue.length > 0 && scanned < maxEntries) {
    const cur = queue.shift()!
    let entries
    try {
      entries = await readdir(cur.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (scanned >= maxEntries) break
      const name = ent.name
      if (ent.isDirectory() && SKIP_DIRS.has(name)) continue
      if (cur.relPrefix === '.orca' && name === 'studio-attachments') continue
      if (name === '.DS_Store' || name === 'Thumbs.db') continue

      const relPath = cur.relPrefix ? `${cur.relPrefix}/${name}` : name
      const isDir = ent.isDirectory()
      scanned += 1

      const score = scoreFileMatch(relPath, name, isDir, queryLower)
      if (score > 0) {
        collected.push({ item: { path: relPath, name, isDir }, score })
      }
      if (isDir && cur.depth + 1 < maxDepth) {
        queue.push({ dir: path.join(cur.dir, name), relPrefix: relPath, depth: cur.depth + 1 })
      }
    }
  }

  collected.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.item.isDir !== b.item.isDir) return a.item.isDir ? 1 : -1
    return a.item.path.localeCompare(b.item.path)
  })

  return {
    rootPath: absRoot,
    files: collected.slice(0, limit).map((c) => c.item)
  }
}

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024

type AttachmentInput = {
  dataBase64: string
  expectedSize?: number
  mimeType: string
  fileName?: string
  workspaceRoot?: string | null
}

function isImage(att: Pick<ComposerAttachment, 'kind' | 'mimeType' | 'name'>) {
  if (att.kind) return att.kind === 'image'
  return /^image\//i.test(att.mimeType) || /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico|tiff?|heic|heif)$/i.test(att.name)
}

export async function saveComposerAttachment(input: AttachmentInput): Promise<ComposerAttachment> {
  const mimeType = input.mimeType?.trim().toLowerCase() || 'application/octet-stream'
  const name = input.fileName?.trim() || ''
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name) ||
      /^(con|prn|aux|nul|com[0-9¹²³]+|lpt[0-9¹²³]+)\s*(\.|$)/i.test(name)) {
    throw new Error('文件名无效，请重命名后再添加')
  }
  const suffix = name.match(/\.[a-z0-9]{1,10}$/i)?.[0]
  const ext = suffix?.toLowerCase() || (Object.hasOwn(MIME_TO_EXT, mimeType) ? MIME_TO_EXT[mimeType] : '.bin')
  const base = suffix ? name.slice(0, -suffix.length) : name
  const safeBase = base.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file'
  const bytes = Buffer.from(input.dataBase64.replace(/^data:[^,]*;base64,/i, ''), 'base64')
  if (!bytes.length) throw new Error('文件内容为空')
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('单个文件不能超过 16 MB')
  if (input.expectedSize != null && bytes.length !== input.expectedSize) throw new Error('文件传输不完整，请重新添加')
  if (!input.workspaceRoot) throw new Error('未找到项目工作区，无法保存附件')

  const root = path.resolve(input.workspaceRoot)
  const baseDir = await assertLocalPath(root, '.orca', 'studio-attachments')
  await mkdir(baseDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const rand = Math.random().toString(36).slice(2, 10)
  const finalName = `${stamp}-${rand}-${safeBase}${ext}`
  const absPath = path.join(baseDir, finalName)
  await writeFile(absPath, bytes, { flag: 'wx' })
  return {
    id: `att_${Date.now().toString(36)}_${rand}`,
    absPath,
    relPath: path.relative(root, absPath).replace(/\\/g, '/'),
    name: name || finalName,
    mimeType,
    kind: isImage({ name: name || finalName, mimeType }) ? 'image' : 'file',
    size: bytes.length
  }
}

export function saveImageAttachment(input: AttachmentInput) {
  return saveComposerAttachment(input)
}

export function attachmentOnlyPrompt(files: readonly ComposerAttachment[] = []) {
  if (!files.length) return ''
  return files.every(isImage) ? '请查看附带的图片并按要求推进处理' : '请查看附带的文件并按要求处理'
}

export function attachmentPromptLines(files: readonly ComposerAttachment[] = []) {
  if (!files.length) return []
  return [
    '',
    files.every(isImage)
      ? '## 附带图片附件（请直接使用读取/看图工具查看以下文件）'
      : '## 附带文件附件（请直接使用读取工具查看以下文件）',
    ...files.map((att) => `- ${formatFileMentionPath(att.absPath)} （${att.name} · ${att.size} B · 路径：${att.absPath}）`)
  ]
}

export function formatFileMentionPath(filePath: string): string {
  if (!/[\s@"']/.test(filePath)) {
    return `@${filePath}`
  }
  return `@"${filePath.replace(/"/g, '\\"')}"`
}

// ---------------------------------------------------------------------------
// Orca-Native Local Voice Capture (Windows winmm) + transcribe-cpp (SenseVoice)
// ---------------------------------------------------------------------------

type TranscribeModule = {
  initialize: () => Promise<void>
  TranscribeModel: {
    load: (modelPath: string) => Promise<{
      createSession: (opts?: { nThreads?: number }) => {
        run: (
          pcm: Float32Array,
          opts?: { timestamps?: string; language?: string }
        ) => Promise<{ text: string }>
        dispose: () => void
      }
      dispose: () => void
    }>
  }
}

type CachedSttEngine = {
  modelLabel: string
  model: { dispose: () => void }
  session: {
    run: (
      pcm: Float32Array,
      opts?: { timestamps?: string; language?: string }
    ) => Promise<{ text: string }>
    dispose: () => void
  }
}

function findOrcaTranscribeCppEntry(): string | null {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    candidates.push(
      path.join(localAppData, 'Programs', 'orca', 'resources', 'node_modules', 'transcribe-cpp', 'dist', 'index.js'),
      path.join(localAppData, 'Programs', 'Orca', 'resources', 'node_modules', 'transcribe-cpp', 'dist', 'index.js')
    )
    const execDir = path.dirname(process.execPath)
    candidates.push(
      path.join(execDir, 'resources', 'node_modules', 'transcribe-cpp', 'dist', 'index.js'),
      path.resolve(execDir, '..', 'node_modules', 'transcribe-cpp', 'dist', 'index.js')
    )
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Orca.app/Contents/Resources/node_modules/transcribe-cpp/dist/index.js'
    )
  }
  const envDir = process.env.ORCA_SPEECH_RECOGNIZER_DIR
  if (envDir) {
    candidates.unshift(path.join(envDir, 'transcribe-cpp', 'dist', 'index.js'))
  }
  for (const cand of candidates) {
    if (fileExistsSync(cand)) return cand
  }
  return null
}

async function findOrcaLocalSpeechModel(): Promise<{ modelPath: string; modelLabel: string } | null> {
  const userDataDir =
    process.env.ORCA_USER_DATA_PATH ||
    (process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'orca')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'orca')
        : path.join(os.homedir(), '.config', 'orca'))
  const modelsRoot = path.join(userDataDir, 'speech-models')

  let subdirs: string[] = []
  try {
    const ents = await readdir(modelsRoot, { withFileTypes: true })
    subdirs = ents.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return null
  }

  // Prefer SenseVoice / Qwen3-ASR / Whisper / Parakeet (never pick VAD-only silero-vad)
  const priorityOrder = (name: string): number => {
    const low = name.toLowerCase()
    if (low.includes('vad')) return -1
    if (low.includes('sense-voice') || low.includes('sensevoice')) return 100
    if (low.includes('qwen3-asr')) return 90
    if (low.includes('whisper')) return 80
    if (low.includes('parakeet')) return 70
    return 50
  }

  const ranked = subdirs
    .map((dir) => ({ dir, prio: priorityOrder(dir) }))
    .filter((x) => x.prio > 0)
    .sort((a, b) => b.prio - a.prio)

  for (const { dir } of ranked) {
    const fullDir = path.join(modelsRoot, dir)
    try {
      const files = await readdir(fullDir)
      const gguf = files.find((f) => f.toLowerCase().endsWith('.gguf'))
      if (gguf) {
        const label = dir.includes('sense-voice')
          ? 'SenseVoice 本地语音'
          : dir.includes('whisper')
            ? 'Whisper 本地语音'
            : dir.includes('parakeet')
              ? 'Parakeet 本地语音'
              : dir
        return { modelPath: path.join(fullDir, gguf), modelLabel: label }
      }
    } catch {
      continue
    }
  }
  return null
}

export function decodeWavToFloat32_16k(wav: Buffer): { samples: Float32Array; rms: number; durationMs: number } {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('录音文件格式异常')
  }
  let channels = 1
  let sampleRate = 16000
  let bitsPerSample = 16
  let dataStart = -1
  let dataSize = 0

  let off = 12
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4)
    const sz = wav.readUInt32LE(off + 4)
    const chunkDataStart = off + 8
    if (id === 'fmt ' && chunkDataStart + 16 <= wav.length) {
      channels = wav.readUInt16LE(chunkDataStart + 2) || 1
      sampleRate = wav.readUInt32LE(chunkDataStart + 4) || 16000
      bitsPerSample = wav.readUInt16LE(chunkDataStart + 14) || 16
    } else if (id === 'data') {
      dataStart = chunkDataStart
      dataSize = Math.min(sz, wav.length - chunkDataStart)
      break
    }
    off = chunkDataStart + sz + (sz % 2)
  }

  if (dataStart < 0 || dataSize <= 0) {
    return { samples: new Float32Array(0), rms: 0, durationMs: 0 }
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8)
  const frameSize = bytesPerSample * channels
  const frameCount = Math.floor(dataSize / frameSize)
  const mono = new Float32Array(frameCount)
  let sumSq = 0

  for (let i = 0; i < frameCount; i += 1) {
    let acc = 0
    for (let ch = 0; ch < channels; ch += 1) {
      const pos = dataStart + i * frameSize + ch * bytesPerSample
      if (bitsPerSample === 16) {
        acc += wav.readInt16LE(pos) / 32768
      } else if (bitsPerSample === 8) {
        acc += (wav.readUInt8(pos) - 128) / 128
      }
    }
    const v = acc / channels
    mono[i] = v
    sumSq += v * v
  }

  const rms = frameCount > 0 ? Math.sqrt(sumSq / frameCount) : 0
  const durationMs = Math.round((frameCount / sampleRate) * 1000)

  if (sampleRate === 16000) {
    return { samples: mono, rms, durationMs }
  }

  const targetLen = Math.max(1, Math.round((frameCount * 16000) / sampleRate))
  const resampled = new Float32Array(targetLen)
  const ratio = frameCount / targetLen
  for (let i = 0; i < targetLen; i += 1) {
    const srcIdx = i * ratio
    const lo = Math.floor(srcIdx)
    const hi = Math.min(frameCount - 1, lo + 1)
    const frac = srcIdx - lo
    resampled[i] = mono[lo] * (1 - frac) + mono[hi] * frac
  }
  return { samples: resampled, rms, durationMs }
}

function cleanSttText(raw: string, rms: number): string {
  const cleaned = raw
    .replace(/<\|[^|>]+?\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  // Pure punctuation hallucinated from dead silence
  if (!cleaned || (rms < 0.004 && /^[。，、,.!?！？\s…·-]+$/.test(cleaned))) {
    return ''
  }
  return cleaned
}

const WINMM_RECORDER_PS = `
param([string]$OutWav)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class StudioWinMm {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string command, StringBuilder buffer, int bufferSize, IntPtr hwndCallback);
  [DllImport("winmm.dll")]
  public static extern int waveInGetNumDevs();
}
'@
if ([StudioWinMm]::waveInGetNumDevs() -le 0) {
  [Console]::Error.WriteLine("NO_MIC")
  exit 2
}
$sb = New-Object System.Text.StringBuilder 256
$r1 = [StudioWinMm]::mciSendString("open new Type waveaudio Alias studiorec", $sb, 256, [IntPtr]::Zero)
if ($r1 -ne 0) { [Console]::Error.WriteLine("MCI_OPEN_$r1"); exit 3 }
[void][StudioWinMm]::mciSendString("set studiorec time format ms bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2", $sb, 256, [IntPtr]::Zero)
$r3 = [StudioWinMm]::mciSendString("record studiorec", $sb, 256, [IntPtr]::Zero)
if ($r3 -ne 0) {
  [void][StudioWinMm]::mciSendString("close studiorec", $sb, 256, [IntPtr]::Zero)
  [Console]::Error.WriteLine("MCI_REC_$r3")
  exit 4
}
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
$cmd = [Console]::In.ReadLine()
if ($cmd -eq "CANCEL") {
  [void][StudioWinMm]::mciSendString("close studiorec", $sb, 256, [IntPtr]::Zero)
  [Console]::Out.WriteLine("CANCELLED")
  [Console]::Out.Flush()
  exit 0
}
$r4 = [StudioWinMm]::mciSendString("save studiorec \`"$OutWav\`"", $sb, 256, [IntPtr]::Zero)
[void][StudioWinMm]::mciSendString("close studiorec", $sb, 256, [IntPtr]::Zero)
if ($r4 -ne 0) { [Console]::Error.WriteLine("MCI_SAVE_$r4"); exit 5 }
[Console]::Out.WriteLine("SAVED")
[Console]::Out.Flush()
`

type ActiveRecording = {
  proc: ChildProcess
  wavPath: string
  startedAt: number
  modelLabel: string
  autoStopTimer: ReturnType<typeof setTimeout>
}

export class StudioVoiceManager {
  private active: ActiveRecording | null = null
  private cachedEngine: CachedSttEngine | null = null
  private engineLoading: Promise<CachedSttEngine> | null = null

  private async ensureSttEngine(): Promise<CachedSttEngine> {
    if (this.cachedEngine) return this.cachedEngine
    if (this.engineLoading) return this.engineLoading

    this.engineLoading = (async () => {
      const entry = findOrcaTranscribeCppEntry()
      if (!entry) {
        throw new Error('未检测到 Orca 本地语音引擎 (transcribe-cpp)')
      }
      const modelInfo = await findOrcaLocalSpeechModel()
      if (!modelInfo) {
        throw new Error('请先在 Orca 设置 → 语音中下载本地语音模型（如 SenseVoice）')
      }
      const mod = (await import(pathToFileURL(entry).href)) as unknown as TranscribeModule
      await mod.initialize()
      const model = await mod.TranscribeModel.load(modelInfo.modelPath)
      const threads = Math.max(2, Math.min(6, Math.floor((os.cpus()?.length || 4) / 2)))
      const session = model.createSession({ nThreads: threads })
      const engine: CachedSttEngine = {
        modelLabel: modelInfo.modelLabel,
        model,
        session
      }
      this.cachedEngine = engine
      return engine
    })().finally(() => {
      this.engineLoading = null
    })

    return this.engineLoading
  }

  async startRecording(): Promise<{
    ok: boolean
    recordingId?: string
    modelLabel?: string
    error?: string
  }> {
    if (process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI === '1') {
      return { ok: true, recordingId: 'mock_rec', modelLabel: 'SenseVoice 测试模式' }
    }
    if (process.platform !== 'win32') {
      return { ok: false, error: '当前内置录音仅支持 Windows 桌面端' }
    }

    // Cancel any stale recording first
    if (this.active) {
      await this.stopRecording(true)
    }

    const modelInfo = await findOrcaLocalSpeechModel()
    if (!modelInfo || !findOrcaTranscribeCppEntry()) {
      return {
        ok: false,
        error: '未找到本地语音模型，请先在 Orca 设置 → 语音中启用 SenseVoice 模型'
      }
    }

    // Warm up STT model in background while user speaks so transcription finishes almost instantly!
    void this.ensureSttEngine().catch(() => {})

    const id = `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    const tmpDir = path.join(os.tmpdir(), 'orca-company-studio-voice')
    await mkdir(tmpDir, { recursive: true })
    const scriptPath = path.join(tmpDir, 'winmm-record.ps1')
    const wavPath = path.join(tmpDir, `${id}.wav`)
    await writeFile(scriptPath, WINMM_RECORDER_PS, 'utf8')

    return new Promise((resolve) => {
      let settled = false
      let stderrBuf = ''
      const proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-OutWav', wavPath],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      )

      const finishStart = (res: { ok: boolean; recordingId?: string; modelLabel?: string; error?: string }) => {
        if (settled) return
        settled = true
        clearTimeout(readyTimeout)
        resolve(res)
      }

      const readyTimeout = setTimeout(() => {
        try {
          proc.kill()
        } catch {
          // ignore
        }
        finishStart({ ok: false, error: '启动麦克风超时，请检查 Windows 麦克风权限' })
      }, 6000)

      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8')
      })

      proc.stdout?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8')
        if (line.includes('READY') && !settled) {
          const autoStopTimer = setTimeout(() => {
            void this.stopRecording(true)
          }, 120_000)
          this.active = {
            proc,
            wavPath,
            startedAt: Date.now(),
            modelLabel: modelInfo.modelLabel,
            autoStopTimer
          }
          finishStart({ ok: true, recordingId: id, modelLabel: modelInfo.modelLabel })
        }
      })

      proc.on('exit', (code) => {
        if (!settled) {
          const msg = stderrBuf.includes('NO_MIC')
            ? '未检测到可用麦克风设备'
            : `麦克风启动失败 (code ${code ?? -1})：${stderrBuf.trim().slice(0, 100)}`
          finishStart({ ok: false, error: msg })
        }
      })

      proc.on('error', (err) => {
        finishStart({ ok: false, error: `麦克风进程异常：${err.message}` })
      })
    })
  }

  async stopRecording(cancel = false): Promise<{
    ok: boolean
    text: string
    durationMs?: number
    modelLabel?: string
    error?: string
  }> {
    if (process.env.ORCA_COMPANY_STUDIO_DISABLE_CLI === '1') {
      return { ok: true, text: cancel ? '' : '语音测试转写结果', durationMs: 800 }
    }
    const rec = this.active
    this.active = null
    if (!rec) {
      return { ok: false, text: '', error: '当前未在录音中' }
    }
    clearTimeout(rec.autoStopTimer)

    const elapsedMs = Date.now() - rec.startedAt

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(killTimer)
        resolve()
      }
      const killTimer = setTimeout(() => {
        try {
          rec.proc.kill()
        } catch {
          // ignore
        }
        resolve()
      }, 4500)
      rec.proc.once('exit', done)
      try {
        rec.proc.stdin?.write(cancel ? 'CANCEL\n' : 'STOP\n')
        rec.proc.stdin?.end()
      } catch {
        done()
      }
    })

    if (cancel) {
      await rm(rec.wavPath, { force: true }).catch(() => {})
      return { ok: true, text: '', durationMs: elapsedMs, modelLabel: rec.modelLabel }
    }

    try {
      const wavBuf = await readFile(rec.wavPath)
      const { samples, rms, durationMs } = decodeWavToFloat32_16k(wavBuf)
      if (samples.length < 1600) {
        return { ok: true, text: '', durationMs, modelLabel: rec.modelLabel, error: '录音时间太短，请按住多说几个字' }
      }
      const engine = await this.ensureSttEngine()
      const res = await engine.session.run(samples, { timestamps: 'none' })
      const text = cleanSttText(res.text || '', rms)
      return {
        ok: true,
        text,
        durationMs,
        modelLabel: engine.modelLabel,
        ...(text ? {} : { error: '未识别到清晰语音，请靠近麦克风重试' })
      }
    } catch (err) {
      return {
        ok: false,
        text: '',
        durationMs: elapsedMs,
        modelLabel: rec.modelLabel,
        error: `本地语音转写失败：${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      await rm(rec.wavPath, { force: true }).catch(() => {})
    }
  }

  dispose(): void {
    if (this.active) {
      clearTimeout(this.active.autoStopTimer)
      try {
        this.active.proc.kill()
      } catch {
        // ignore
      }
      void rm(this.active.wavPath, { force: true }).catch(() => {})
      this.active = null
    }
    if (this.cachedEngine) {
      try {
        this.cachedEngine.session.dispose()
      } catch {
        // ignore
      }
      try {
        this.cachedEngine.model.dispose()
      } catch {
        // ignore
      }
      this.cachedEngine = null
    }
  }
}
