// auto-model-fallback — OpenCode 2.x plugin
//
// Switches the session to another (free) model when the current one runs out
// of quota/tokens (429, free-limit, budget-limit, insufficient credits...) or
// overflows its context window. It reacts to OpenCode's retry/failure events,
// so a scheduled retry continues on the fallback model automatically.
//
// Optional config: ~/.config/opencode/auto-model-fallback.json
// {
//   "models": ["provider/free-model-a", "provider/free-model-b"],
//   "ignoreProviders": ["nvidia"],
//   "includePaid": false,
//   "maxSwitchesPerHour": 8,
//   "cooldownMinutes": 10,
//   "notify": true,
//   "autoResume": false,
//   "debug": false
// }
//
// Environment override: OC_FALLBACK_MODELS="provider/model,provider/model"
//
// Every switch/failure is appended to ~/.config/opencode/auto-model-fallback.history.jsonl
// (override with OC_FALLBACK_HISTORY). The fallback-dashboard project reads this file.
// In OpenCode, /fallback [24h|7d|30d|all] prints the same history as a chat report.

import { Plugin } from "@opencode/plugin"
import { execFile } from "node:child_process"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { FallbackHistory, type HistoryRange } from "./rpc"

type ModelRef = { providerID: string; id: string }
type Kind = "usage" | "context" | "auth"

interface FallbackConfig {
  models: string[]
  ignoreProviders: string[]
  includePaid: boolean
  includeAutoProviders: boolean
  maxSwitchesPerHour: number
  cooldownMinutes: number
  notify: boolean
  autoResume: boolean
  overflowNewSession: boolean
  debug: boolean
}

const DEFAULTS: FallbackConfig = {
  models: [],
  ignoreProviders: [],
  includePaid: false,
  includeAutoProviders: false,
  maxSwitchesPerHour: 8,
  cooldownMinutes: 10,
  notify: true,
  autoResume: false,
  overflowNewSession: false,
  debug: false,
}

const PLUGIN_ID = "auto-model-fallback"
const EVENTS = ["session.retry.scheduled", "session.step.failed", "session.compaction.failed"] as const

function unwrap(value: any): any {
  if (value && typeof value === "object" && "data" in value) return value.data
  return value
}

function refKey(model: ModelRef | undefined): string {
  if (!model) return ""
  return `${model.providerID}/${model.id}`
}

function parseRef(value: string): ModelRef | undefined {
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

function configPath(): string {
  if (process.env.OC_FALLBACK_CONFIG) return process.env.OC_FALLBACK_CONFIG
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return join(base, "opencode", "auto-model-fallback.json")
}

function historyPath(): string {
  if (process.env.OC_FALLBACK_HISTORY) return process.env.OC_FALLBACK_HISTORY
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return join(base, "opencode", "auto-model-fallback.history.jsonl")
}

// Append-only journal of every switch/failure. Best effort: never breaks a fallback.
async function logHistory(entry: Record<string, unknown>): Promise<void> {
  try {
    const path = historyPath()
    await mkdir(dirname(path), { recursive: true })
    const line = JSON.stringify({ v: 1, ts: new Date().toISOString(), ...entry })
    await appendFile(path, line + "\n", "utf8")
  } catch {
    // history is optional
  }
}

async function readHistoryEvents(): Promise<any[]> {
  try {
    const raw = await readFile(historyPath(), "utf8")
    const events: any[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line)
        if (event && typeof event.ts === "string") events.push(event)
      } catch {
        // ignore a half-written line
      }
    }
    return events.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  } catch {
    return []
  }
}

function parseHistoryRange(text: string): "24h" | "7d" | "30d" | "all" {
  const value = text.trim().toLowerCase()
  if (/\b24h\b|\b1d\b/.test(value)) return "24h"
  if (/\b30d\b/.test(value)) return "30d"
  if (/\ball\b|\btất cả\b|\btat ca\b/.test(value)) return "all"
  return "7d"
}

function historyCutoff(range: HistoryRange): number | undefined {
  const now = Date.now()
  if (range === "24h") return now - 24 * 60 * 60 * 1000
  if (range === "30d") return now - 30 * 24 * 60 * 60 * 1000
  if (range === "7d") return now - 7 * 24 * 60 * 60 * 1000
  return undefined
}

function isHistoryRange(value: unknown): value is HistoryRange {
  return value === "24h" || value === "7d" || value === "30d" || value === "all"
}

function historyStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const HISTORY_EVENT_LABELS: Record<string, string> = {
  switch: "Chuyển model",
  continuation: "Session mới",
  manual: "Thủ công",
  failure: "Thất bại",
}

const HISTORY_KIND_LABELS: Record<string, string> = {
  usage: "Hết quota",
  context: "Đầy context",
  auth: "Lỗi xác thực",
}

const HISTORY_REASON_LABELS: Record<string, string> = {
  "hourly-cap": "Vượt giới hạn/giờ",
  "no-candidate": "Không có model thay",
  "continuation-failed": "Tạo session lỗi",
  "switch-error": "Lỗi khi chuyển",
}

async function renderHistoryReport(range: "24h" | "7d" | "30d" | "all"): Promise<string> {
  const now = Date.now()
  const cutoff =
    range === "24h"
      ? now - 24 * 60 * 60 * 1000
      : range === "30d"
        ? now - 30 * 24 * 60 * 60 * 1000
        : range === "all"
          ? undefined
          : now - 7 * 24 * 60 * 60 * 1000

  const all = await readHistoryEvents()
  const events = cutoff ? all.filter((event) => Date.parse(event.ts) >= cutoff) : all
  const label = range === "24h" ? "24 giờ" : range === "30d" ? "30 ngày" : range === "all" ? "tất cả" : "7 ngày"

  if (events.length === 0) {
    return `**auto-model-fallback** — chưa có sự kiện nào trong ${label}.\nLog: \`${historyPath()}\``
  }

  const counts: Record<string, number> = { switch: 0, continuation: 0, manual: 0, failure: 0 }
  const kinds: Record<string, number> = { usage: 0, context: 0, auth: 0 }
  const targets = new Map<string, number>()
  for (const event of events) {
    if (counts[event.event] !== undefined) counts[event.event] += 1
    if (kinds[event.kind] !== undefined) kinds[event.kind] += 1
    if (event.event !== "failure" && event.to) targets.set(event.to, (targets.get(event.to) ?? 0) + 1)
  }
  const top = [...targets.entries()].sort((a, b) => b[1] - a[1])[0]

  const lines = [
    `**auto-model-fallback** — ${label} gần nhất`,
    "",
    `- Tổng: **${events.length}** sự kiện · ${counts.switch} chuyển model · ${counts.continuation} session mới · ${counts.manual} thủ công · ${counts.failure} thất bại`,
    `- Lý do: ${kinds.usage} hết quota · ${kinds.context} đầy context · ${kinds.auth} lỗi xác thực`,
    `- Model nhận nhiều nhất: ${top ? `${top[0]} (${top[1]} lần)` : "(chưa có)"}`,
    "",
    "| Thời gian | Sự kiện | Từ → Đến | Lý do |",
    "|---|---|---|---|",
  ]

  const recent = [...events].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, 10)
  for (const event of recent) {
    const stamp = historyStamp(event.ts)
    const name = HISTORY_EVENT_LABELS[event.event] ?? event.event
    const flow =
      event.event === "continuation"
        ? `${event.from ?? "?"} → session mới ${String(event.continuationSessionID ?? "?").slice(0, 12)}…`
        : event.event === "failure"
          ? `${event.from ?? "?"} → (không chuyển được)`
          : `${event.from ?? "?"} → ${event.to ?? "?"}`
    const reason =
      event.event === "failure"
        ? `${HISTORY_REASON_LABELS[event.reason] ?? event.reason ?? "Không rõ"}${event.error ? ` — ${String(event.error).replace(/\s+/g, " ").slice(0, 80)}` : ""}`
        : (HISTORY_KIND_LABELS[event.kind] ?? event.kind ?? "—")
    lines.push(`| ${stamp} | ${name}${event.simulated ? " (mô phỏng)" : ""} | ${flow} | ${reason} |`)
  }

  if (events.length > recent.length) lines.push("", `_Hiển thị ${recent.length}/${events.length} sự kiện gần nhất._`)
  lines.push("", `_Log: \`${historyPath()}\` · dùng \`/fallback 24h|7d|30d|all\` để đổi khoảng thời gian._`)
  return lines.join("\n")
}

async function loadConfig(): Promise<FallbackConfig> {
  const config: FallbackConfig = { ...DEFAULTS }
  try {
    const raw = await readFile(configPath(), "utf8")
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed.models)) config.models = parsed.models.filter((m: unknown) => typeof m === "string")
    if (Array.isArray(parsed.ignoreProviders))
      config.ignoreProviders = parsed.ignoreProviders.filter((m: unknown) => typeof m === "string")
    for (const key of ["includePaid", "notify", "autoResume", "debug", "includeAutoProviders", "overflowNewSession"] as const) {
      if (typeof parsed[key] === "boolean") config[key] = parsed[key]
    }
    if (Number.isFinite(parsed.maxSwitchesPerHour)) config.maxSwitchesPerHour = Math.max(1, parsed.maxSwitchesPerHour)
    if (Number.isFinite(parsed.cooldownMinutes)) config.cooldownMinutes = Math.max(0, parsed.cooldownMinutes)
  } catch {
    // no config file: defaults are fine
  }
  const envModels = process.env.OC_FALLBACK_MODELS
  if (envModels) {
    config.models = envModels
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean)
  }
  return config
}

function isFree(model: any): boolean {
  const cost = model?.cost
  if (!Array.isArray(cost) || cost.length === 0) return false
  return cost.every(
    (tier: any) =>
      !tier?.input &&
      !tier?.output &&
      (!tier?.cache || (!tier.cache.read && !tier.cache.write)),
  )
}

const ROUTER_OR_NON_CHAT =
  /(^|\/)(auto|router|chat)$|\/(embed|embedding|rerank|moderation|whisper|tts|audio|image|vision-only)(\/|$)/i

function usable(
  model: any,
  config: FallbackConfig,
  allowedProviders?: Set<string>,
  explicit?: Set<string>,
): boolean {
  if (!model || typeof model.providerID !== "string" || typeof model.id !== "string") return false
  if (model.enabled === false) return false
  if (model.status === "deprecated") return false
  const key = `${model.providerID}/${model.id}`
  const pinned = explicit?.has(key) === true
  if (!pinned) {
    if (config.ignoreProviders.includes(model.providerID)) return false
    if (allowedProviders && !allowedProviders.has(model.providerID)) return false
  }
  if (model.type !== undefined && model.type !== "chat") return false
  if (model.capabilities?.tools !== true) return false
  if (!pinned && ROUTER_OR_NON_CHAT.test(model.id)) return false
  if (!pinned && !config.includePaid && !isFree(model)) return false
  return true
}

function classify(error: any): Kind | undefined {
  if (!error || typeof error !== "object") return undefined
  const status = Number(error.status)
  const type = String(error.type || "")
  const text = `${type} ${String(error.message || "")} ${String(error.response?.body || "")}`.toLowerCase()

  if (
    /context.{0,30}(length|limit|window)|too many tokens|maximum context|prompt is too long|token limit|exceeds.{0,30}context|string_above_max_length|context_overflow/.test(
      text,
    )
  ) {
    return "context"
  }
  if (
    status === 401 ||
    status === 403 ||
    /authentication|unauthorized|forbidden|invalid api key|no api key|missing api key|no credential|not configured|api key not valid/.test(
      text,
    )
  ) {
    return "auth"
  }
  if (
    status === 429 ||
    /rate.?limit|quota|insufficient|credit|balance|usage.?limit|free.?limit|budget.?limit|too many requests|limit exceeded|exceeded.{0,20}limit|payment required|billing/.test(
      text,
    )
  ) {
    return "usage"
  }
  return undefined
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const config = await loadConfig()
    const cooldownUntil = new Map<string, number>()
    const switchTimes = new Map<string, number[]>()
    const lastNotice = new Map<string, number>()
    const busy = new Set<string>()
    const lastSelection = new Map<string, { from: string; to: string; kind: Kind; at: number }>()
    const lastContinuation = new Map<string, string>()

    // The desktop panel lives in another process, so it asks the server for the
    // history file through this RPC instead of reading the disk itself.
    await ctx.rpc.register(FallbackHistory, {
      list: async (input) => {
        const requested = (input as { range?: unknown }).range
        const range = isHistoryRange(requested) ? requested : "7d"
        const cutoff = historyCutoff(range)
        const all = await readHistoryEvents()
        const events = cutoff ? all.filter((event) => Date.parse(event.ts) >= cutoff) : all
        return {
          path: historyPath(),
          generatedAt: new Date().toISOString(),
          events,
        }
      },
    })

    async function notify(sessionID: string, text: string) {
      if (!config.notify) return
      const now = Date.now()
      try {
        await ctx.session.synthetic({ sessionID, text })
        lastNotice.set(sessionID, now)
      } catch {
        // session may have been removed; never break the agent loop
      }
    }

    async function notifyOncePerMinute(sessionID: string, text: string) {
      const now = Date.now()
      if (now - (lastNotice.get(sessionID) ?? 0) < 60_000) return
      await notify(sessionID, text)
    }

    async function listModels(): Promise<any[]> {
      try {
        const models = unwrap(await ctx.model.list())
        return Array.isArray(models) ? models : []
      } catch {
        return []
      }
    }

    async function listProviders(): Promise<{ id: string; activation: string }[]> {
      try {
        const list = unwrap(await ctx.provider.list())
        if (!Array.isArray(list)) return []
        return list
          .map((p: any) => ({ id: p?.id ?? p?.info?.id, activation: p?.activation ?? p?.info?.activation }))
          .filter((p) => typeof p.id === "string")
      } catch {
        return []
      }
    }

    async function allowedProviders(): Promise<Set<string> | undefined> {
      const providers = await listProviders()
      if (providers.length === 0) return undefined // cannot tell: do not filter
      const allowed = new Set<string>()
      for (const provider of providers) {
        if (provider.activation === "enabled") allowed.add(provider.id)
        else if (config.includeAutoProviders && provider.activation === "auto") allowed.add(provider.id)
      }
      return allowed.size > 0 ? allowed : undefined
    }

    function recentSwitchCount(sessionID: string): number {
      const now = Date.now()
      const times = (switchTimes.get(sessionID) ?? []).filter((t) => now - t < 3_600_000)
      switchTimes.set(sessionID, times)
      return times.length
    }

    async function chooseNext(current: ModelRef | undefined, kind: Kind): Promise<ModelRef | undefined> {
      const models = await listModels()
      const now = Date.now()
      const explicit = config.models
        .map(parseRef)
        .filter((m): m is ModelRef => m !== undefined)

      const explicitIndex = new Map(explicit.map((m, i) => [`${m.providerID}/${m.id}`, i]))
      const explicitSet = new Set(explicitIndex.keys())
      const currentKey = refKey(current)
      const currentModel = models.find((m) => refKey(m) === currentKey)
      const currentContext = Number(currentModel?.limit?.context ?? 0)
      const allowed = await allowedProviders()

      const candidates = models
        .filter((m) => usable(m, config, allowed, explicitSet))
        .filter((m) => refKey(m) !== currentKey)
        .filter((m) => (cooldownUntil.get(refKey(m)) ?? 0) <= now)
        .filter((m) => (kind === "context" && currentContext > 0 ? Number(m?.limit?.context ?? 0) > currentContext : true))
        .map((m) => {
          const key = refKey(m)
          const context = Number(m?.limit?.context ?? 0)
          return {
            model: { providerID: m.providerID, id: m.id } as ModelRef,
            key,
            explicit: explicitIndex.has(key) ? explicitIndex.get(key)! : Number.MAX_SAFE_INTEGER,
            sameProvider: m.providerID === current?.providerID ? 1 : 0,
            context,
            name: String(m?.name ?? key),
          }
        })
        .sort((a, b) => {
          if (a.explicit !== b.explicit) return a.explicit - b.explicit
          // For context overflow the bigger window wins regardless of provider.
          if (kind === "context" && a.context !== b.context) return b.context - a.context
          // Auth failures are usually provider-wide, so move to another provider first.
          if (kind === "auth" && a.sameProvider !== b.sameProvider) return a.sameProvider - b.sameProvider
          // Otherwise stay on the current provider first: it is known to be authenticated.
          if (a.sameProvider !== b.sameProvider) return b.sameProvider - a.sameProvider
          if (a.context !== b.context) return b.context - a.context
          return a.name.localeCompare(b.name)
        })

      if (kind === "context" && candidates.length === 0) {
        // No larger window available: fall back to any usable free model.
        return chooseNext(current, "usage")
      }
      return candidates[0]?.model
    }

    async function hasBiggerContext(current: ModelRef | undefined): Promise<boolean> {
      if (!current) return false
      const models = await listModels()
      const allowed = await allowedProviders()
      const pinned = new Set(
        config.models
          .map(parseRef)
          .filter((m): m is ModelRef => m !== undefined)
          .map((m) => `${m.providerID}/${m.id}`),
      )
      const currentModel = models.find((m) => refKey(m) === refKey(current))
      const size = Number(currentModel?.limit?.context ?? 0)
      if (!size) return false
      return models.some(
        (m) =>
          refKey(m) !== refKey(current) &&
          usable(m, config, allowed, pinned) &&
          Number(m?.limit?.context ?? 0) > size,
      )
    }

    function collectText(value: any, out: string[], depth = 0) {
      if (!value || depth > 4) return
      if (Array.isArray(value)) {
        for (const item of value) collectText(item, out, depth + 1)
        return
      }
      if (typeof value !== "object") return
      if (typeof value.text === "string" && value.text.trim()) out.push(value.text.trim())
      if (Array.isArray(value.content)) collectText(value.content, out, depth + 1)
    }

    async function buildHandoff(sessionID: string, maxChars = 12_000): Promise<string> {
      try {
        const messages = unwrap(await ctx.session.context({ sessionID }))
        if (!Array.isArray(messages)) return "(transcript unavailable)"
        const lines: string[] = []
        for (const message of messages.slice(-40)) {
          const role = String(message?.role ?? message?.type ?? "message")
          const texts: string[] = []
          collectText(message?.content, texts)
          if (texts.length === 0) continue
          const text = texts.join("\n").replace(/\s+/g, " ").slice(0, 800)
          if (text) lines.push(`${role}: ${text}`)
        }
        const joined = lines.join("\n")
        return joined.length > maxChars ? `…${joined.slice(-maxChars)}` : joined || "(no transcript text)"
      } catch {
        return "(transcript unavailable)"
      }
    }

    function git(cwd: string, args: string[], timeoutMs = 5_000): Promise<string> {
      return new Promise((resolve) => {
        execFile(
          "git",
          args,
          { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 },
          (error, stdout) => resolve(error ? "" : String(stdout).trim()),
        )
      })
    }

    function truncate(text: string, max: number): string {
      return text.length > max ? `${text.slice(0, max)}\n…(truncated)` : text
    }

    async function fileExists(path: string): Promise<boolean> {
      try {
        await readFile(path)
        return true
      } catch {
        return false
      }
    }

    async function projectDirFor(sessionID: string): Promise<string> {
      try {
        const info = unwrap(await ctx.session.get({ sessionID }))
        const directory = info?.location?.directory
        if (typeof directory === "string" && directory) {
          const subpath = typeof info?.subpath === "string" ? info.subpath : ""
          return subpath ? join(directory, subpath) : directory
        }
      } catch {
        // fall through to the plugin location
      }
      return ctx.location.directory
    }

    async function buildFileContext(directory: string): Promise<{ text: string; files: string[] }> {
      const found: string[] = []
      const sections: string[] = []
      for (const name of ["NOTES.md", "AGENTS.md"]) {
        try {
          const raw = await readFile(join(directory, name), "utf8")
          if (!raw.trim()) continue
          found.push(name)
          sections.push(`### ${name}\n${truncate(raw.trim(), 8_000)}`)
        } catch {
          // file absent
        }
      }
      const [log, status] = await Promise.all([
        git(directory, ["log", "-5", "--oneline"]),
        git(directory, ["status", "--short"]),
      ])
      if (log) sections.push(`### git log -5\n${truncate(log, 2_000)}`)
      if (status) sections.push(`### git status --short\n${truncate(status, 2_000)}`)
      return { text: sections.join("\n\n"), files: found }
    }

    async function prepareContinuation(
      sessionID: string,
      current: ModelRef | undefined,
      next: ModelRef | undefined,
      options?: { directory?: string; handoffPath?: string },
    ): Promise<{ newID: string; handoffPath: string; doc: string } | undefined> {
      const info = unwrap(await ctx.session.get({ sessionID }))
      const directory = options?.directory ?? (await projectDirFor(sessionID))
      const title = `${String(info?.title ?? "session")} (continued)`
      const files = await buildFileContext(directory)
      const transcript = await buildHandoff(sessionID, 6_000)

      const handoffDoc = [
        `# Session handoff`,
        ``,
        `- From session: ${sessionID}`,
        `- Original title: ${String(info?.title ?? "untitled")}`,
        `- Created: ${new Date().toISOString()}`,
        `- Project: ${directory}`,
        ``,
        `## Project notes and repository state`,
        ``,
        files.text || "(no NOTES.md, AGENTS.md, or git information found)",
        ``,
        `## Tail of the previous conversation`,
        ``,
        transcript,
        ``,
      ].join("\n")

      const handoffPath = options?.handoffPath ?? join(directory, ".opencode", "session-handoff.md")
      try {
        await mkdir(dirname(handoffPath), { recursive: true })
        await writeFile(handoffPath, handoffDoc, "utf8")
      } catch {
        // read-only project: the handoff is still passed inline
      }

      // Carry the session's permission rules over; the continuation must not gain
      // capabilities the old session did not have (or lose ones it had).
      const permissions = Array.isArray(info?.permissions) && info.permissions.length > 0 ? info.permissions : undefined

      let created: any
      try {
        created = unwrap(
          await ctx.session.create({
            title,
            agent: info?.agent,
            model: next ?? current,
            location: info?.location,
            permissions,
          }),
        )
      } catch {
        // location not accepted: create at the server's default location
        created = unwrap(
          await ctx.session.create({ title, agent: info?.agent, model: next ?? current, permissions }),
        )
      }
      const newID: string | undefined = created?.id
      if (!newID) return undefined
      return { newID, handoffPath, doc: handoffDoc }
    }

    async function startContinuationSession(
      sessionID: string,
      current: ModelRef | undefined,
      next: ModelRef | undefined,
    ): Promise<string | undefined> {
      const info = unwrap(await ctx.session.get({ sessionID }))
      const prepared = await prepareContinuation(sessionID, current, next)
      if (!prepared) return undefined

      await ctx.session.prompt({
        sessionID: prepared.newID,
        text:
          `Continuing from session ${sessionID} (${String(info?.title ?? "untitled")}), which reached its context limit.\n\n` +
          `Handoff document: ${prepared.handoffPath}\n\n` +
          `${truncate(prepared.doc, 20_000)}\n\n` +
          `Continue the task from where it stopped. Do not repeat work that is already done; ` +
          `check the repository state before acting.`,
      })
      lastContinuation.set(sessionID, prepared.newID)
      return prepared.newID
    }

    async function handle(event: any, options?: { skipNewSession?: boolean; simulated?: boolean }) {
      const data = unwrap(event?.data ?? event)
      const sessionID: string | undefined = data?.sessionID
      if (!sessionID) return

      const kind = classify(data?.error)
      if (!kind) return
      if (busy.has(sessionID)) return
      busy.add(sessionID)
      const simulated = options?.simulated === true

      let current: ModelRef | undefined
      try {
        try {
          const session: any = unwrap(await ctx.session.get({ sessionID }))
          current = session?.model
        } catch {
          current = undefined
        }

        if (recentSwitchCount(sessionID) >= config.maxSwitchesPerHour) {
          await logHistory({
            event: "failure",
            reason: "hourly-cap",
            sessionID,
            from: refKey(current) || null,
            kind,
            simulated,
          })
          await notifyOncePerMinute(
            sessionID,
            `[${PLUGIN_ID}] Every fallback model was tried within the last hour. Add more free models to ` +
              `${configPath()} or raise "maxSwitchesPerHour".`,
          )
          return
        }

        if (kind === "context" && config.overflowNewSession && !options?.skipNewSession) {
          const bigger = await hasBiggerContext(current)
          if (!bigger) {
            try {
              const newID = await startContinuationSession(sessionID, current, current)
              if (!newID) {
                await logHistory({
                  event: "failure",
                  reason: "continuation-failed",
                  sessionID,
                  from: refKey(current) || null,
                  kind,
                  simulated,
                })
                await notifyOncePerMinute(
                  sessionID,
                  `[${PLUGIN_ID}] Context window is full and no larger model is available; ` +
                    `could not start a continuation session.`,
                )
                return
              }
              switchTimes.set(sessionID, [...(switchTimes.get(sessionID) ?? []), Date.now()])
              await logHistory({
                event: "continuation",
                sessionID,
                from: refKey(current) || null,
                to: refKey(current) || null,
                continuationSessionID: newID,
                kind,
                simulated,
              })
              await notify(
                sessionID,
                `[${PLUGIN_ID}] Context window is full and no larger model is left; ` +
                  `continued the task in a new session: ${newID}.`,
              )
              return
            } catch (error: any) {
              await logHistory({
                event: "failure",
                reason: "continuation-failed",
                sessionID,
                from: refKey(current) || null,
                kind,
                error: String(error?.message ?? error),
                simulated,
              })
              await notifyOncePerMinute(
                sessionID,
                `[${PLUGIN_ID}] Failed to start a continuation session: ${String(error?.message ?? error)}`,
              )
              return
            }
          }
        }

        const next = await chooseNext(current, kind)
        if (!next) {
          await logHistory({
            event: "failure",
            reason: "no-candidate",
            sessionID,
            from: refKey(current) || null,
            kind,
            simulated,
          })
          await notifyOncePerMinute(
            sessionID,
            `[${PLUGIN_ID}] No free model with tool support is available to take over (kind: ${kind}). ` +
              `Check providers or set "includePaid": true in ${configPath()}.`,
          )
          return
        }

        await ctx.session.switchModel({ sessionID, model: { providerID: next.providerID, id: next.id } })

        const from = refKey(current) || "(unknown)"
        const to = refKey(next)
        if (current) cooldownUntil.set(from, Date.now() + config.cooldownMinutes * 60_000)
        switchTimes.set(sessionID, [...(switchTimes.get(sessionID) ?? []), Date.now()])
        lastSelection.set(sessionID, { from, to, kind, at: Date.now() })
        await logHistory({ event: "switch", sessionID, from, to, kind, simulated })

        await notify(
          sessionID,
          `[${PLUGIN_ID}] ${
            kind === "context"
              ? "Context window overflow"
              : kind === "auth"
                ? "Provider authentication failed"
                : "Usage limit reached"
          }: switched ${from} → ${to}.`,
        )

        if (config.autoResume && kind === "usage" && event?.type === "session.step.failed") {
          try {
            await ctx.session.prompt({
              sessionID,
              text: `Continue where you left off. The previous model (${from}) hit a usage limit, so ${to} is now active.`,
            })
          } catch {
            // session busy or already finished; a manual message will continue it
          }
        }
      } catch (error: any) {
        await logHistory({
          event: "failure",
          reason: "switch-error",
          sessionID,
          from: refKey(current) || null,
          kind,
          error: String(error?.message ?? error),
          simulated,
        })
        if (config.debug) {
          await notifyOncePerMinute(
            sessionID,
            `[${PLUGIN_ID}] Failed to switch model: ${String(error?.message ?? error)}`,
          )
        }
      } finally {
        busy.delete(sessionID)
      }
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: [...EVENTS], signal: controller.signal })) {
          await handle(event)
        }
      } catch {
        // aborted on unload
      }
    })()

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "model_fallback_status",
        description:
          "Show the auto-model-fallback configuration, candidate free models, cooldowns and the last switch per session.",
        input: { type: "object", properties: {}, additionalProperties: false },
        execute: async (_input: unknown, toolCtx: { sessionID: string }) => {
          const models = await listModels()
          const now = Date.now()
          const providers = await listProviders()
          const allowed = await allowedProviders()
          const pinned = new Set(
            config.models
              .map(parseRef)
              .filter((m): m is ModelRef => m !== undefined)
              .map((m) => `${m.providerID}/${m.id}`),
          )
          const candidates = models
            .filter((m) => usable(m, config, allowed, pinned))
            .filter((m) => (cooldownUntil.get(refKey(m)) ?? 0) <= now)
            .map((m) => `${refKey(m)} (ctx=${m?.limit?.context ?? "?"})`)
          const sessionID = toolCtx.sessionID
          const last = lastSelection.get(sessionID)
          let current: ModelRef | undefined
          try {
            current = unwrap(await ctx.session.get({ sessionID }))?.model
          } catch {
            current = undefined
          }
          const lines = [
            `${PLUGIN_ID} v1`,
            `current session model: ${refKey(current) || "(unknown)"}`,
            `config: ${configPath()}`,
            `history: ${historyPath()}`,
            `includePaid=${config.includePaid} includeAutoProviders=${config.includeAutoProviders} maxSwitchesPerHour=${config.maxSwitchesPerHour} cooldownMinutes=${config.cooldownMinutes} autoResume=${config.autoResume} overflowNewSession=${config.overflowNewSession}`,
            `providers: ${providers.length ? providers.map((p) => `${p.id}=${p.activation}`).join(", ") : "(none reported)"}`,
            `eligible providers: ${allowed ? [...allowed].join(", ") : "(no filter)"}`,
            `explicit priority: ${config.models.length ? config.models.join(", ") : "(auto)"}`,
            `ignored providers: ${config.ignoreProviders.length ? config.ignoreProviders.join(", ") : "(none)"}`,
            `candidates now: ${candidates.length}`,
            ...candidates.slice(0, 10).map((c) => `- ${c}`),
            `switches this session (last hour): ${recentSwitchCount(sessionID)}`,
            `last switch: ${last ? `${last.from} → ${last.to} (${last.kind}) at ${new Date(last.at).toISOString()}` : "(none)"}`,
          ]
          return { content: lines.join("\n") }
        },
      })

      editor.add({
        name: "model_fallback_switch",
        description:
          "Manually switch this session to the next fallback model (dry run by default). Useful before hitting a limit.",
        input: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["usage", "context"], description: "Why the switch is happening." },
            dryRun: { type: "boolean", description: "Only report the planned switch (default true)." },
            model: {
              type: "string",
              description: 'Explicit target model as "provider/model-id". Overrides the ranking.',
            },
          },
          additionalProperties: false,
        },
        execute: async (input: any, toolCtx: { sessionID: string }) => {
          const sessionID = toolCtx.sessionID
          const kind: Kind = input?.kind === "context" ? "context" : "usage"
          const dryRun = input?.dryRun !== false
          let current: ModelRef | undefined
          try {
            current = unwrap(await ctx.session.get({ sessionID }))?.model
          } catch {
            current = undefined
          }
          let next: ModelRef | undefined
          if (typeof input?.model === "string" && input.model.trim()) {
            const wanted = parseRef(input.model.trim())
            if (!wanted) {
              return { content: `Could not parse "${input.model}". Use the "providerID/modelID" form.` }
            }
            const available = (await listModels()).find((m) => refKey(m) === refKey(wanted))
            if (!available) {
              return { content: `Model ${refKey(wanted)} is not available on this server. See model_fallback_status.` }
            }
            next = { providerID: available.providerID, id: available.id }
          } else {
            next = await chooseNext(current, kind)
          }
          if (!next) {
            return { content: `No eligible free model to switch to (kind=${kind}). See model_fallback_status.` }
          }
          const from = refKey(current) || "(unknown)"
          const to = refKey(next)
          if (dryRun) {
            return { content: `Dry run: would switch ${from} → ${to}. Call again with {"dryRun": false} to apply.` }
          }
          await ctx.session.switchModel({ sessionID, model: { providerID: next.providerID, id: next.id } })
          if (current) cooldownUntil.set(from, Date.now() + config.cooldownMinutes * 60_000)
          switchTimes.set(sessionID, [...(switchTimes.get(sessionID) ?? []), Date.now()])
          lastSelection.set(sessionID, { from, to, kind, at: Date.now() })
          await logHistory({ event: "manual", sessionID, from, to, kind })
          await notify(sessionID, `[${PLUGIN_ID}] Manual switch: ${from} → ${to}.`)
          return { content: `Switched ${from} → ${to}.` }
        },
      })

      editor.add({
        name: "model_fallback_simulate",
        description:
          "End-to-end self-test of the fallback pipeline on a temporary session: injects a synthetic usage/context/auth error through the same handler the real events use, reports the switch, then deletes the session. With newSession=true it runs the real continuation branch: the temporary session starts on the given model, no larger free window exists, so the plugin creates and prompts a continuation session (both are removed afterwards). Never touches your own session.",
        input: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["usage", "context", "auth"],
              description: "Error kind to simulate (default usage).",
            },
            model: {
              type: "string",
              description:
                'Optional start model as "provider/model-id". Defaults to the caller model.',
            },
            newSession: {
              type: "boolean",
              description:
                "Run the real continuation branch instead of a switch. Use a start model whose context window no other free model exceeds, otherwise the engine simply switches.",
            },
          },
          additionalProperties: false,
        },
        execute: async (input: any, toolCtx: { sessionID: string }) => {
          const kind: Kind =
            input?.kind === "context" ? "context" : input?.kind === "auth" ? "auth" : "usage"
          const wantNewSession = input?.newSession === true
          const lines: string[] = []
          let sessionID: string | undefined
          let continuationID: string | undefined
          let beforeKey: string | undefined
          let handoffPath: string | undefined
          let handoffBackup: string | undefined
          let hadHandoff = false
          try {
            const created = unwrap(
              await ctx.session.create({ title: `[${PLUGIN_ID} test] ${new Date().toISOString()}` }),
            )
            sessionID = created?.id
            if (!sessionID) return { content: "Could not create a temporary session; is the server healthy?" }

            const requested = typeof input?.model === "string" ? parseRef(input.model) : undefined
            let startModel: ModelRef | undefined = requested
            if (!startModel) {
              try {
                startModel = unwrap(await ctx.session.get({ sessionID: toolCtx.sessionID }))?.model
              } catch {
                startModel = undefined
              }
            }
            if (startModel) {
              await ctx.session.switchModel({
                sessionID,
                model: { providerID: startModel.providerID, id: startModel.id },
              })
            }
            const before = unwrap(await ctx.session.get({ sessionID }))?.model
            beforeKey = refKey(before) || undefined
            lines.push(`session: ${sessionID}`)
            lines.push(`kind: ${kind}  newSession: ${wantNewSession}`)
            lines.push(`start model: ${refKey(before) || "(server default)"}`)

            if (wantNewSession) {
              const directory = await projectDirFor(sessionID)
              handoffPath = join(directory, ".opencode", "session-handoff.md")
              try {
                handoffBackup = await readFile(handoffPath, "utf8")
                hadHandoff = true
              } catch {
                hadHandoff = false
              }
            }

            const fake =
              kind === "context"
                ? {
                    type: "provider.invalid-request",
                    status: 400,
                    message: "This model's maximum context length is 262144 tokens, however you requested too many.",
                  }
                : kind === "auth"
                  ? { type: "provider.authentication", status: 401, message: "Invalid API key for this provider." }
                  : { type: "provider.free-limit", status: 429, message: "Free usage limit reached for this model." }

            await handle(
              { type: "session.retry.scheduled", data: { sessionID, error: fake } },
              { skipNewSession: !wantNewSession, simulated: true },
            )

            if (wantNewSession) {
              // startContinuationSession resolves when the prompt is enqueued.
              await new Promise((resolve) => setTimeout(resolve, 3_000))
              continuationID = lastContinuation.get(sessionID)
              lines.push(`continuation: ${continuationID ?? "(none created)"}`)
              if (continuationID) {
                try {
                  const info = unwrap(await ctx.session.get({ sessionID: continuationID }))
                  lines.push(`continuation title: ${String(info?.title ?? "?")}`)
                  lines.push(`continuation model: ${refKey(info?.model) || "?"}`)
                  const messages = unwrap(await ctx.session.context({ sessionID: continuationID }))
                  const list: any[] = Array.isArray(messages) ? messages : []
                  lines.push(`continuation messages: ${list.length}`)
                  const allText = list
                    .map((message: any) => {
                      const parts: any[] = Array.isArray(message?.parts) ? message.parts : []
                      return [
                        typeof message?.text === "string" ? message.text : "",
                        ...parts.map((part: any) => (typeof part?.text === "string" ? part.text : "")),
                      ].join("\n")
                    })
                    .join("\n")
                  lines.push(`handoff delivered: ${/Continuing from session|Session handoff/.test(allText)}`)
                  lines.push(`handoff file written: ${handoffPath ? await fileExists(handoffPath) : "?"}`)
                } catch (error: any) {
                  lines.push(`continuation inspection failed: ${String(error?.message ?? error)}`)
                }
              }
            } else {
              const after = unwrap(await ctx.session.get({ sessionID }))?.model
              lines.push(`after: ${refKey(after) || "(unknown)"}`)
              lines.push(`switched: ${refKey(before) !== refKey(after)}`)
            }
            lines.push(`expected detection: ${String(classify(fake))}`)
            return { content: lines.join("\n") }
          } finally {
            // The simulation must not put real models on cooldown.
            if (beforeKey) cooldownUntil.delete(beforeKey)
            if (continuationID) {
              try {
                await ctx.session.remove({ sessionID: continuationID })
              } catch {
                // best effort cleanup
              }
            }
            if (sessionID) {
              lastContinuation.delete(sessionID)
              switchTimes.delete(sessionID)
              lastSelection.delete(sessionID)
              try {
                await ctx.session.remove({ sessionID })
              } catch {
                // best effort cleanup
              }
            }
            if (handoffPath) {
              try {
                if (hadHandoff && handoffBackup !== undefined) {
                  await writeFile(handoffPath, handoffBackup, "utf8")
                } else {
                  await rm(handoffPath, { force: true })
                }
              } catch {
                // best effort cleanup
              }
            }
          }
        },
      })

      editor.add({
        name: "model_fallback_handoff_preview",
        description:
          "Preview the handoff a continuation session would receive for this session: NOTES.md, AGENTS.md, git log/status, and the transcript tail. Creates no session and writes no file.",
        input: { type: "object", properties: {}, additionalProperties: false },
        execute: async (_input: unknown, toolCtx: { sessionID: string }) => {
          const directory = await projectDirFor(toolCtx.sessionID)
          const files = await buildFileContext(directory)
          const transcript = await buildHandoff(toolCtx.sessionID, 2_000)
          const text = [
            `project: ${directory}`,
            `files found: ${files.files.length ? files.files.join(", ") : "(none)"}`,
            "",
            files.text || "(no NOTES.md, AGENTS.md, or git information found)",
            "",
            "## transcript tail",
            transcript,
          ].join("\n")
          return { content: truncate(text, 5_000) }
        },
      })

      editor.add({
        name: "model_fallback_continuation_test",
        description:
          "Self-test of the continuation path: creates a temporary source session and a temporary NOTES.md, builds the file-aware handoff, creates the continuation session, checks the title, model and handoff content, then deletes both sessions and the temp files. Sends no model prompt and touches nothing in your project.",
        input: { type: "object", properties: {}, additionalProperties: false },
        execute: async (_input: unknown, toolCtx: { sessionID: string }) => {
          const results: Array<[string, boolean]> = []
          let sourceID: string | undefined
          let newID: string | undefined
          let tempDir: string | undefined
          try {
            tempDir = await mkdtemp(join(tmpdir(), "amf-handoff-"))
            const sentinel = `sentinel-${Date.now()}`
            await writeFile(join(tempDir, "NOTES.md"), `# Test notes\n\n- ${sentinel}\n`, "utf8")

            const callerModel: ModelRef | undefined = unwrap(
              await ctx.session.get({ sessionID: toolCtx.sessionID }),
            )?.model
            const rule = { action: "bash", resource: "*", effect: "deny" as const }
            const created = unwrap(
              await ctx.session.create({
                title: "amf continuation test source",
                model: callerModel,
                permissions: [rule],
              }),
            )
            sourceID = created?.id
            results.push(["source session created", Boolean(sourceID)])
            if (!sourceID) throw new Error("could not create the source session")
            const sourceInfo = unwrap(await ctx.session.get({ sessionID: sourceID }))
            results.push([
              "source has test permission",
              Array.isArray(sourceInfo?.permissions) &&
                sourceInfo.permissions.some(
                  (p: any) => p.action === rule.action && p.resource === rule.resource && p.effect === rule.effect,
                ),
            ])

            // No handoffPath: exercise the default .opencode/session-handoff.md location.
            const prepared = await prepareContinuation(sourceID, callerModel, callerModel, {
              directory: tempDir,
            })
            if (!prepared) throw new Error("prepareContinuation did not return a result")
            newID = prepared.newID
            results.push(["continuation session created", Boolean(newID)])
            if (!newID) throw new Error("prepareContinuation did not return a session")

            const info = unwrap(await ctx.session.get({ sessionID: newID }))
            const title = String(info?.title ?? "")
            results.push(["title ends with (continued)", title.endsWith("(continued)")])
            const actual = info?.model ? `${info.model.providerID}/${info.model.id}` : ""
            const expected = callerModel ? `${callerModel.providerID}/${callerModel.id}` : ""
            results.push(["model carried over", !expected || actual === expected])
            results.push([
              "permissions carried over",
              Array.isArray(info?.permissions) &&
                info.permissions.some(
                  (p: any) => p.action === rule.action && p.resource === rule.resource && p.effect === rule.effect,
                ),
            ])

            const handoffPath = prepared.handoffPath
            results.push([
              "handoff written under .opencode/",
              handoffPath === join(tempDir, ".opencode", "session-handoff.md"),
            ])
            const written = await readFile(handoffPath, "utf8")
            results.push(["handoff file written", written.length > 0])
            results.push([
              "NOTES.md included",
              written.includes("### NOTES.md") && written.includes(sentinel),
            ])
            results.push([
              "transcript section present",
              written.includes("## Tail of the previous conversation"),
            ])
            results.push(["project path recorded", written.includes(tempDir)])

            return {
              content: [
                results.every(([, ok]) => ok) ? "PASS" : "FAIL",
                ...results.map(([name, ok]) => `${ok ? "ok  " : "FAIL"} ${name}`),
                "",
                `source: ${sourceID}`,
                `continuation: ${newID}`,
                `temp project: ${tempDir}`,
              ].join("\n"),
            }
          } catch (error: any) {
            return {
              content: [
                "FAIL",
                ...results.map(([name, ok]) => `${ok ? "ok  " : "FAIL"} ${name}`),
                `error: ${String(error?.message ?? error)}`,
              ].join("\n"),
            }
          } finally {
            if (newID) {
              try {
                await ctx.session.remove({ sessionID: newID })
              } catch {
                // best effort cleanup
              }
            }
            if (sourceID) {
              try {
                await ctx.session.remove({ sessionID: sourceID })
              } catch {
                // best effort cleanup
              }
            }
            if (tempDir) {
              try {
                await rm(tempDir, { recursive: true, force: true })
              } catch {
                // best effort cleanup
              }
            }
          }
        },
      })

      // Live overflow test: forces a real context error from the provider and
      // lets the plugin's own event handler react, instead of calling it directly.
      editor.add({
        name: "model_fallback_overflow_test",
        description:
          "Live end-to-end overflow test: creates a temporary session on a 200k-context free model, sends a prompt that exceeds it, and reports whether the real provider/compaction error was detected and the session was switched automatically. Deletes the temporary session and clears the test cooldown afterwards. Costs $0 (free models) but sends ~300k tokens.",
        input: {
          type: "object",
          properties: {
            chars: {
              type: "number",
              description: "Filler size in characters; each CJK char is roughly one token (default 300000).",
            },
            model: {
              type: "string",
              description:
                'Model to fill, as "provider/model-id". Defaults to the first entry of `models` in the config.',
            },
          },
          additionalProperties: false,
        },
        execute: async (input: any, _toolCtx: { sessionID: string }) => {
          const target = String(input?.model ?? config.models[0] ?? "")
          if (!target) {
            throw new Error("pass `model`, or set `models` in the auto-model-fallback config")
          }
          const chars = Math.min(Math.max(Number(input?.chars ?? 300_000) || 300_000, 10_000), 1_000_000)
          const started = Date.now()
          const lines: string[] = []
          let sessionID: string | undefined
          let detected: string | undefined
          let promptError = ""
          let settled = "pending"

          const describe = (message: any): string => {
            const role = String(message?.role ?? message?.info?.role ?? "?")
            const keys = Object.keys(message ?? {}).join(",")
            const parts: any[] = Array.isArray(message?.parts)
              ? message.parts
              : Array.isArray(message?.content)
                ? message.content
                : []
            const partInfo = parts.slice(0, 4).map((part: any) => {
              const text = typeof part?.text === "string" ? part.text.length : -1
              return `${String(part?.type ?? "?")}(keys=${Object.keys(part ?? {}).join("|")};text=${text})`
            })
            const text = parts
              .filter((part: any) => typeof part?.text === "string")
              .map((part: any) => part.text as string)
              .join(" ")
            const preview = text.slice(0, 160).replace(/\s+/g, " ")
            return `${role} keys=[${keys}] parts=${parts.length} ${partInfo.join(" ")}${preview ? ` | ${preview}` : ""}`
          }

          try {
            const created = unwrap(
              await ctx.session.create({ title: `[amf overflow test] ${new Date().toISOString()}` }),
            )
            sessionID = created?.id
            if (!sessionID) throw new Error("could not create the temporary session")
            const model = parseRef(target)
            if (!model) throw new Error(`bad target model ${target}`)
            await ctx.session.switchModel({ sessionID, model })

            const beforeInfo = unwrap(await ctx.session.get({ sessionID }))
            const before = refKey(beforeInfo?.model)
            const inputBefore = Number(beforeInfo?.tokens?.input ?? 0)
            lines.push(`session: ${sessionID}`)
            lines.push(`model before: ${before}`)
            lines.push(`filler: ${chars} chars (~${Math.round(chars / 1000)}k tokens)`)

            // Fire and detach: prompt() may resolve on enqueue, so completion must be polled.
            void ctx.session
              .prompt({ sessionID, text: "的".repeat(chars) })
              .then(() => {
                settled = "resolved"
              })
              .catch((error: any) => {
                settled = "rejected"
                promptError = String(error?.message ?? error)
                detected = classify(error)
              })

            let after = before
            let lastInfo: any
            let finished = false
            const startIdle = Number(beforeInfo?.time?.idle ?? 0)
            const deadline = Date.now() + 90_000
            while (Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 2_000))
              try {
                lastInfo = unwrap(await ctx.session.get({ sessionID }))
              } catch {
                lastInfo = undefined
              }
              if (!lastInfo) {
                after = "(session gone)"
                break
              }
              after = refKey(lastInfo?.model)
              if (after !== before) break
              const idle = Number(lastInfo?.time?.idle ?? 0)
              const busy = Number(lastInfo?.time?.busy ?? 0)
              const inputNow = Number(lastInfo?.tokens?.input ?? 0)
              if (inputNow > 0 || (idle > startIdle && idle >= busy)) {
                finished = true
                break
              }
            }
            lines.push(`turn finished: ${finished}`)

            lines.push(`prompt settled: ${settled}`)
            if (promptError) lines.push(`error: ${truncate(promptError.replace(/\s+/g, " "), 400)}`)
            if (detected) lines.push(`detected: ${detected}`)
            lines.push(`model after: ${after}`)
            lines.push(`switched: ${after !== before && after !== "(session gone)"}`)
            lines.push(`detection: ${detected ?? (after !== before ? "implicit (event path)" : "none")}`)

            try {
              lastInfo = lastInfo ?? unwrap(await ctx.session.get({ sessionID }))
              const inputAfter = Number(lastInfo?.tokens?.input ?? 0)
              lines.push(`tokens.input: ${inputBefore} → ${inputAfter} (+${inputAfter - inputBefore})`)
              lines.push(`tokens: ${JSON.stringify(lastInfo?.tokens ?? null)}`)
              lines.push(`outcome field: ${String(lastInfo?.outcome ?? "?")}`)
            } catch {
              // ignore
            }

            try {
              const messages = unwrap(await ctx.session.context({ sessionID }))
              const list: any[] = Array.isArray(messages) ? messages : []
              lines.push(`messages: ${list.length}`)
              for (const message of list.slice(-3)) lines.push(`  ${describe(message)}`)
            } catch {
              lines.push("messages: (unavailable)")
            }
          } catch (error: any) {
            lines.push(`FAILED: ${String(error?.message ?? error)}`)
          } finally {
            if (sessionID) {
              try {
                await ctx.session.remove({ sessionID })
              } catch {
                // best effort cleanup
              }
              switchTimes.delete(sessionID)
              lastSelection.delete(sessionID)
            }
            // A real switch legitimately cools the old model down; tests must not.
            cooldownUntil.delete(target)
            lines.push(`cooldown cleared for ${target}`)
            lines.push(`elapsed: ${Date.now() - started} ms`)
          }
          return { content: lines.join("\n") }
        },
      })
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: "fallback",
        description:
          "Show auto-model-fallback history in chat. Usage: /fallback [24h|7d|30d|all] (default 7d).",
        execute: async (input) => {
          const range = parseHistoryRange(input?.prompt?.text ?? "")
          const report = await renderHistoryReport(range)
          await ctx.session.synthetic({
            sessionID: input.sessionID,
            text: report,
            description: "auto-model-fallback history",
            resume: false,
          })
        },
      })
    })

    return () => controller.abort()
  },
})
