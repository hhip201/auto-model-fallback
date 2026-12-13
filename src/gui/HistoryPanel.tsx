import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { FallbackHistory, type HistoryEvent, type HistoryRange } from "../rpc"

type KindFilter = "all" | "usage" | "context" | "auth"

const RANGES: { id: HistoryRange; key: string }[] = [
  { id: "24h", key: "range.24h" },
  { id: "7d", key: "range.7d" },
  { id: "30d", key: "range.30d" },
  { id: "all", key: "range.all" },
]

const KINDS: { id: KindFilter; key: string }[] = [
  { id: "all", key: "filter.all" },
  { id: "usage", key: "filter.usage" },
  { id: "context", key: "filter.context" },
  { id: "auth", key: "filter.auth" },
]

const EVENT_KEYS: Record<string, string> = {
  switch: "event.switch",
  continuation: "event.continuation",
  manual: "event.manual",
  failure: "event.failure",
}

const REASON_KEYS: Record<string, string> = {
  "hourly-cap": "reason.hourly-cap",
  "no-candidate": "reason.no-candidate",
  "continuation-failed": "reason.continuation-failed",
  "switch-error": "reason.switch-error",
}

function shortModel(value?: string): string {
  if (!value) return "—"
  const slash = value.indexOf("/")
  return slash >= 0 ? value.slice(slash + 1) : value
}

function shortSession(value?: string): string {
  if (!value) return "—"
  const match = value.match(/^ses_([a-zA-Z0-9]+)/)
  if (match) return `${match[1].slice(0, 8)}…`
  return value.length > 12 ? `${value.slice(0, 12)}…` : value
}

function stamp(value: string, range: HistoryRange): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, "0")
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (range === "24h") return time
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${time}`
}

function bucketKey(date: Date, hourly: boolean): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  if (hourly) return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}`
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

type BucketCounts = { total: number; usage: number; context: number; auth: number; other: number }

function emptyCounts(): BucketCounts {
  return { total: 0, usage: 0, context: 0, auth: 0, other: 0 }
}

const DAY_MS = 86_400_000

function rangeDays(events: HistoryEvent[], range: HistoryRange): number {
  if (range === "24h") return 24
  if (range === "7d") return 7
  if (range === "30d") return 30
  let days = 14
  const now = Date.now()
  for (const event of events) {
    const date = new Date(event.ts)
    if (Number.isNaN(date.getTime())) continue
    const span = Math.ceil((now - date.getTime()) / DAY_MS)
    if (span > days) days = span
  }
  return Math.min(90, Math.max(7, days))
}

function buildBuckets(events: HistoryEvent[], range: HistoryRange) {
  const hourly = range === "24h"
  const days = rangeDays(events, range)
  const now = new Date()
  const buckets: { key: string; label: string; counts: BucketCounts; showLabel: boolean }[] = []
  const counts = new Map<string, BucketCounts>()

  for (const event of events) {
    const date = new Date(event.ts)
    if (Number.isNaN(date.getTime())) continue
    const key = bucketKey(date, hourly)
    const entry = counts.get(key) ?? emptyCounts()
    entry.total += 1
    if (event.kind === "usage") entry.usage += 1
    else if (event.kind === "context") entry.context += 1
    else if (event.kind === "auth") entry.auth += 1
    else entry.other += 1
    counts.set(key, entry)
  }

  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(now)
    if (hourly) {
      date.setMinutes(0, 0, 0)
      date.setHours(date.getHours() - i)
    } else {
      date.setHours(12, 0, 0, 0)
      date.setDate(date.getDate() - i)
    }
    const key = bucketKey(date, hourly)
    const label = hourly
      ? `${String(date.getHours()).padStart(2, "0")}:00`
      : `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}`
    const step = hourly ? 6 : days > 14 ? 5 : days > 7 ? 2 : 1
    buckets.push({
      key,
      label,
      counts: counts.get(key) ?? emptyCounts(),
      showLabel: i % step === 0 || i === days - 1,
    })
  }

  return buckets
}

export function HistoryPanel() {
  const ctx = usePlugin()
  const [range, setRange] = createSignal<HistoryRange>("7d")
  const [events, setEvents] = createSignal<HistoryEvent[]>([])
  const [path, setPath] = createSignal("")
  const [updated, setUpdated] = createSignal("")
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")
  const [kind, setKind] = createSignal<KindFilter>("all")
  const [showSim, setShowSim] = createSignal(true)
  const [query, setQuery] = createSignal("")
  let sequence = 0

  async function load() {
    const mine = ++sequence
    setLoading(true)
    try {
      const result = (await ctx.client.rpc(FallbackHistory).list({ range: range() })) as {
        path?: string
        generatedAt?: string
        events?: HistoryEvent[]
      }
      if (mine !== sequence) return
      setEvents(Array.isArray(result.events) ? result.events : [])
      setPath(result.path ?? "")
      setUpdated(result.generatedAt ?? "")
      setError("")
    } catch (cause: any) {
      if (mine !== sequence) return
      setError(String(cause?.message ?? cause))
    } finally {
      if (mine === sequence) setLoading(false)
    }
  }

  createEffect(() => {
    range()
    void load()
  })

  onMount(() => {
    const timer = window.setInterval(() => void load(), 15_000)
    onCleanup(() => window.clearInterval(timer))
  })

  const visible = createMemo(() => events().filter((event) => showSim() || !event.simulated))

  const filtered = createMemo(() => {
    const search = query().trim().toLowerCase()
    const wanted = kind()
    return visible().filter((event) => {
      if (wanted !== "all" && event.kind !== wanted) return false
      if (!search) return true
      const haystack = [
        event.from,
        event.to,
        event.sessionID,
        event.continuationSessionID,
        event.reason,
        event.error,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      return haystack.includes(search)
    })
  })

  const stats = createMemo(() => {
    let switches = 0
    let continuations = 0
    let failures = 0
    const sessions = new Set<string>()
    const targets = new Map<string, number>()

    for (const event of filtered()) {
      if (event.event === "failure") {
        failures += 1
        continue
      }
      if (event.event === "switch" || event.event === "manual") switches += 1
      if (event.event === "continuation") continuations += 1
      if (event.to) targets.set(event.to, (targets.get(event.to) ?? 0) + 1)
      if (event.sessionID) sessions.add(event.sessionID)
      if (event.continuationSessionID) sessions.add(event.continuationSessionID)
    }

    const top = [...targets.entries()].sort((a, b) => b[1] - a[1])[0]
    return { switches, continuations, failures, sessions: sessions.size, top }
  })

  const kindCounts = createMemo(() => {
    const counts: Record<KindFilter, number> = { all: 0, usage: 0, context: 0, auth: 0 }
    for (const event of visible()) {
      counts.all += 1
      if (event.kind === "usage" || event.kind === "context" || event.kind === "auth") counts[event.kind] += 1
    }
    return counts
  })

  const series = createMemo(() => buildBuckets(filtered(), range()))
  const seriesMax = createMemo(() => Math.max(1, ...series().map((bucket) => bucket.counts.total)))

  const bucketTitle = (label: string, counts: BucketCounts) => {
    const parts = [`${label}: ${counts.total}`]
    if (counts.usage) parts.push(`${ctx.t("filter.usage")} ${counts.usage}`)
    if (counts.context) parts.push(`${ctx.t("filter.context")} ${counts.context}`)
    if (counts.auth) parts.push(`${ctx.t("filter.auth")} ${counts.auth}`)
    if (counts.other) parts.push(`${ctx.t("filter.other")} ${counts.other}`)
    return parts.join(" · ")
  }
  return (
    <div class="amf-panel">
      <div class="amf-head">
        <div class="amf-title-row">
          <div class="amf-title">{ctx.t("panel.title")}</div>
          <div class="amf-head-actions">
            <span class="amf-live" title={ctx.t("meta.auto")}>
              <span class="amf-dot" />
              {ctx.t("meta.auto")}
            </span>
            <ctx.ui.IconButton
              icon="refresh"
              label={ctx.t("action.refresh")}
              size="small"
              busy={loading()}
              onClick={() => void load()}
            />
          </div>
        </div>
        <div class="amf-subtitle">{ctx.t("panel.description")}</div>

        <div class="amf-ranges">
          <For each={RANGES}>
            {(item) => (
              <button
                type="button"
                class="amf-range"
                classList={{ active: range() === item.id }}
                onClick={() => setRange(item.id)}
              >
                {ctx.t(item.key)}
              </button>
            )}
          </For>
        </div>
      </div>

      <div class="amf-scroll">
        <Show when={error()}>
          <div class="amf-error">
            <div class="amf-error-title">{ctx.t("error.title")}</div>
            <div class="amf-error-body">{error()}</div>
            <button type="button" class="amf-retry" onClick={() => void load()}>
              {ctx.t("action.retry")}
            </button>
          </div>
        </Show>

        <div class="amf-stats">
          <div class="amf-stat">
            <span class="amf-stat-value">{stats().switches}</span>
            <span class="amf-stat-label">{ctx.t("stat.switches")}</span>
          </div>
          <div class="amf-stat">
            <span class="amf-stat-value">{stats().sessions}</span>
            <span class="amf-stat-label">{ctx.t("stat.sessions")}</span>
          </div>
          <div class="amf-stat">
            <span class="amf-stat-value" classList={{ bad: stats().failures > 0 }}>
              {stats().failures}
            </span>
            <span class="amf-stat-label">{ctx.t("stat.failures")}</span>
          </div>
        </div>

        <div class="amf-top">
          <span class="amf-top-label">{ctx.t("stat.top")}</span>
          <span class="amf-top-value" title={stats().top?.[0]}>
            {stats().top ? `${shortModel(stats().top[0])} · ${stats().top[1]}` : ctx.t("stat.top.empty")}
          </span>
        </div>

        <div class="amf-section-title">{ctx.t("chart.title")}</div>
        <div class="amf-chart" classList={{ hourly: range() === "24h" }}>
          <For each={series()}>
            {(bucket) => (
              <div class="amf-bucket" title={bucketTitle(bucket.label, bucket.counts)}>
                <div class="amf-bar-wrap">
                  <Show
                    when={bucket.counts.total > 0}
                    fallback={<div class="amf-bar empty" />}
                  >
                    <div
                      class="amf-bar-stack"
                      style={{ height: `${Math.max(6, (bucket.counts.total / seriesMax()) * 100)}%` }}
                    >
                      <Show when={bucket.counts.other > 0}>
                        <span class="amf-seg kind-none" style={{ "flex-grow": bucket.counts.other }} />
                      </Show>
                      <Show when={bucket.counts.auth > 0}>
                        <span class="amf-seg kind-auth" style={{ "flex-grow": bucket.counts.auth }} />
                      </Show>
                      <Show when={bucket.counts.context > 0}>
                        <span class="amf-seg kind-context" style={{ "flex-grow": bucket.counts.context }} />
                      </Show>
                      <Show when={bucket.counts.usage > 0}>
                        <span class="amf-seg kind-usage" style={{ "flex-grow": bucket.counts.usage }} />
                      </Show>
                    </div>
                  </Show>
                </div>
                <span class="amf-bucket-label">{bucket.showLabel ? bucket.label : ""}</span>
              </div>
            )}
          </For>
        </div>

        <div class="amf-legend">
          <span class="amf-legend-item">
            <span class="amf-legend-dot kind-usage" />
            {ctx.t("filter.usage")}
          </span>
          <span class="amf-legend-item">
            <span class="amf-legend-dot kind-context" />
            {ctx.t("filter.context")}
          </span>
          <span class="amf-legend-item">
            <span class="amf-legend-dot kind-auth" />
            {ctx.t("filter.auth")}
          </span>
          <span class="amf-legend-item">
            <span class="amf-legend-dot kind-none" />
            {ctx.t("filter.other")}
          </span>
        </div>

        <div class="amf-filters">
          <div class="amf-kinds">
            <For each={KINDS}>
              {(item) => (
                <button
                  type="button"
                  class="amf-kind"
                  classList={{ active: kind() === item.id }}
                  onClick={() => setKind(item.id)}
                >
                  {ctx.t(item.key)}
                  <span class="amf-kind-count">{kindCounts()[item.id]}</span>
                </button>
              )}
            </For>
          </div>

          <div class="amf-search-row">
            <ctx.ui.TextInput
              label={ctx.t("filter.search")}
              placeholder={ctx.t("filter.search")}
              value={query()}
              onInput={(value) => setQuery(value)}
            />
            <label class="amf-sim">
              <input type="checkbox" checked={showSim()} onChange={(event) => setShowSim(event.currentTarget.checked)} />
              <span>{ctx.t("filter.simulated")}</span>
            </label>
          </div>
        </div>

        <Show when={loading() && events().length === 0}>
          <div class="amf-empty small">
            <div class="amf-empty-body">{ctx.t("loading")}</div>
          </div>
        </Show>

        <Show
          when={visible().length > 0}
          fallback={
            <Show when={!loading() || events().length > 0}>
              <div class="amf-empty">
                <div class="amf-empty-title">{ctx.t("empty.title")}</div>
                <div class="amf-empty-body">{ctx.t("empty.body")}</div>
              </div>
            </Show>
          }
        >
          <Show
            when={filtered().length > 0}
            fallback={
              <div class="amf-empty small">
                <div class="amf-empty-body">{ctx.t("filter.none")}</div>
              </div>
            }
          >
            <div class="amf-list">
              <For each={[...filtered()].reverse().slice(0, 80)}>
                {(event) => (
                  <div class="amf-event">
                    <div class="amf-event-side">
                      <span class={`amf-event-dot kind-${event.kind ?? "none"}`} />
                      <span class="amf-event-time">{stamp(event.ts, range())}</span>
                    </div>
                    <div class="amf-event-main">
                      <div class="amf-event-line">
                        <span class={`amf-badge event-${event.event}`}>
                          {ctx.t(EVENT_KEYS[event.event] ?? event.event)}
                        </span>
                        <Show when={event.simulated}>
                          <span class="amf-sim-badge">{ctx.t("meta.simulated")}</span>
                        </Show>
                        <span class="amf-flow">
                          <span class="amf-model" title={event.from}>
                            {shortModel(event.from)}
                          </span>
                          <span class="amf-arrow">→</span>
                          <Show
                            when={event.event === "continuation"}
                            fallback={
                              <Show
                                when={event.event === "failure"}
                                fallback={
                                  <span class="amf-model to" title={event.to}>
                                    {shortModel(event.to)}
                                  </span>
                                }
                              >
                                <span class="amf-flow-note bad">{ctx.t("flow.notSwitched")}</span>
                              </Show>
                            }
                          >
                            <span class="amf-flow-note">
                              {ctx.t("flow.newSession")} {shortSession(event.continuationSessionID)}
                            </span>
                          </Show>
                        </span>
                      </div>
                      <div class="amf-event-meta">
                        <span class={`amf-reason kind-${event.kind ?? "none"}`}>
                          {event.kind
                            ? ctx.t(`filter.${event.kind}`)
                            : ctx.t(REASON_KEYS[event.reason ?? ""] ?? "meta.unknown")}
                        </span>
                        <span class="amf-session" title={event.sessionID}>
                          {shortSession(event.sessionID)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>

      <div class="amf-foot">
        <span class="amf-updated">
          {ctx.t("meta.updated")} {updated() ? stamp(updated(), "7d") : "—"}
        </span>
        <span class="amf-path" title={path()}>
          {path() || "auto-model-fallback.history.jsonl"}
        </span>
      </div>
    </div>
  )
}
