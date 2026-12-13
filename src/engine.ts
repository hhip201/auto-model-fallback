import type { Locale } from "./report"

export type ModelRef = { providerID: string; id: string }
export type Kind = "usage" | "context" | "auth"

export interface FallbackConfig {
  models: string[]
  ignoreProviders: string[]
  includePaid: boolean
  includeAutoProviders: boolean
  maxSwitchesPerHour: number
  cooldownMinutes: number
  notify: boolean
  autoResume: boolean
  overflowNewSession: boolean
  locale: Locale
  debug: boolean
}

export const DEFAULTS: FallbackConfig = {
  models: [],
  ignoreProviders: [],
  includePaid: false,
  includeAutoProviders: false,
  maxSwitchesPerHour: 8,
  cooldownMinutes: 10,
  notify: true,
  autoResume: false,
  overflowNewSession: false,
  locale: "en",
  debug: false,
}

export function refKey(model: ModelRef | undefined): string {
  if (!model) return ""
  return `${model.providerID}/${model.id}`
}

export function parseRef(value: string): ModelRef | undefined {
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

export function isFree(model: any): boolean {
  const cost = model?.cost
  if (!Array.isArray(cost) || cost.length === 0) return false
  return cost.every(
    (tier: any) => !tier?.input && !tier?.output && (!tier?.cache || (!tier.cache.read && !tier.cache.write)),
  )
}

const ROUTER_OR_NON_CHAT =
  /(^|\/)(auto|router|chat)$|\/(embed|embedding|rerank|moderation|whisper|tts|audio|image|vision-only)(\/|$)/i

export function usable(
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

export function classify(error: any): Kind | undefined {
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

export type Candidate = {
  model: ModelRef
  key: string
  explicit: number
  sameProvider: number
  context: number
  name: string
}

/**
 * Filter and rank fallback candidates. Pure: callers pass the model list,
 * provider allow-list and cooldowns they already loaded.
 */
export function rankCandidates(
  models: any[],
  current: ModelRef | undefined,
  kind: Kind,
  config: FallbackConfig,
  allowed: Set<string> | undefined,
  cooldowns: ReadonlyMap<string, number>,
  now: number,
): Candidate[] {
  const explicit = config.models.map(parseRef).filter((m): m is ModelRef => m !== undefined)
  const explicitIndex = new Map(explicit.map((m, i) => [`${m.providerID}/${m.id}`, i]))
  const explicitSet = new Set(explicitIndex.keys())
  const currentKey = refKey(current)
  const currentModel = models.find((m) => refKey(m) === currentKey)
  const currentContext = Number(currentModel?.limit?.context ?? 0)

  return models
    .filter((m) => usable(m, config, allowed, explicitSet))
    .filter((m) => refKey(m) !== currentKey)
    .filter((m) => (cooldowns.get(refKey(m)) ?? 0) <= now)
    .filter((m) =>
      kind === "context" && currentContext > 0 ? Number(m?.limit?.context ?? 0) > currentContext : true,
    )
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
}

export function pickModel(
  models: any[],
  current: ModelRef | undefined,
  kind: Kind,
  config: FallbackConfig,
  allowed: Set<string> | undefined,
  cooldowns: ReadonlyMap<string, number>,
  now: number,
): ModelRef | undefined {
  let candidates = rankCandidates(models, current, kind, config, allowed, cooldowns, now)
  if (kind === "context" && candidates.length === 0) {
    // No larger window available: fall back to any usable free model.
    candidates = rankCandidates(models, current, "usage", config, allowed, cooldowns, now)
  }
  return candidates[0]?.model
}

export function hasBiggerContext(
  models: any[],
  current: ModelRef | undefined,
  config: FallbackConfig,
  allowed: Set<string> | undefined,
  cooldowns: ReadonlyMap<string, number>,
  now: number,
): boolean {
  if (!current) return false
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
      (cooldowns.get(refKey(m)) ?? 0) <= now &&
      Number(m?.limit?.context ?? 0) > size,
  )
}
