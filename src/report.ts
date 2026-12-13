import type { HistoryEvent, HistoryRange } from "./rpc"

export type Locale = "en" | "vi"

export function isHistoryRange(value: unknown): value is HistoryRange {
  return value === "24h" || value === "7d" || value === "30d" || value === "all"
}

export function parseHistoryRange(text: string): HistoryRange {
  const value = text.trim().toLowerCase()
  if (/\b24h\b|\b1d\b/.test(value)) return "24h"
  if (/\b30d\b/.test(value)) return "30d"
  if (/\ball\b|tất cả|tat ca/.test(value)) return "all"
  return "7d"
}

export function historyCutoff(range: HistoryRange): number | undefined {
  const now = Date.now()
  if (range === "24h") return now - 24 * 60 * 60 * 1000
  if (range === "7d") return now - 7 * 24 * 60 * 60 * 1000
  if (range === "30d") return now - 30 * 24 * 60 * 60 * 1000
  return undefined
}

function historyStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

type ReportText = {
  labels: Record<string, string>
  kinds: Record<string, string>
  reasons: Record<string, string>
  range: (value: HistoryRange) => string
  empty: (label: string) => string
  title: (label: string) => string
  totals: (total: number, counts: Record<string, number>) => string
  reasonsLine: (kinds: Record<string, number>) => string
  top: (top?: [string, number]) => string
  table: [string, string]
  newSession: (id: string) => string
  notSwitched: string
  simulated: string
  more: (shown: number, total: number) => string
  footer: (path: string) => string
}

const REPORT_TEXT: Record<Locale, ReportText> = {
  en: {
    labels: { switch: "Switch", continuation: "New session", manual: "Manual", failure: "Failed" },
    kinds: { usage: "Quota", context: "Context", auth: "Auth" },
    reasons: {
      "hourly-cap": "Hourly cap reached",
      "no-candidate": "No model available",
      "continuation-failed": "Could not create session",
      "switch-error": "Could not switch",
    },
    range: (value) =>
      value === "24h" ? "24 hours" : value === "30d" ? "30 days" : value === "all" ? "all time" : "7 days",
    empty: (label) => `**auto-model-fallback** — no events in ${label}.`,
    title: (label) => `**auto-model-fallback** — last ${label}`,
    totals: (total, counts) =>
      `- Total: **${total}** events · ${counts.switch} switches · ${counts.continuation} new sessions · ` +
      `${counts.manual} manual · ${counts.failure} failed`,
    reasonsLine: (kinds) => `- Reasons: ${kinds.usage} quota · ${kinds.context} context · ${kinds.auth} auth`,
    top: (top) => `- Top receiver: ${top ? `${top[0]} (${top[1]}×)` : "(none yet)"}`,
    table: ["| Time | Event | From → To | Reason |", "|---|---|---|---|"],
    newSession: (id) => `new session ${id}…`,
    notSwitched: "(not switched)",
    simulated: "simulated",
    more: (shown, total) => `_Showing the ${shown} most recent of ${total} events._`,
    footer: (path) => `_Log: \`${path}\` · use \`/fallback 24h|7d|30d|all\` to change the range._`,
  },
  vi: {
    labels: { switch: "Chuyển model", continuation: "Session mới", manual: "Thủ công", failure: "Thất bại" },
    kinds: { usage: "Hết quota", context: "Đầy context", auth: "Lỗi xác thực" },
    reasons: {
      "hourly-cap": "Vượt giới hạn/giờ",
      "no-candidate": "Không có model thay",
      "continuation-failed": "Tạo session lỗi",
      "switch-error": "Lỗi khi chuyển",
    },
    range: (value) =>
      value === "24h" ? "24 giờ" : value === "30d" ? "30 ngày" : value === "all" ? "tất cả" : "7 ngày",
    empty: (label) => `**auto-model-fallback** — chưa có sự kiện nào trong ${label}.`,
    title: (label) => `**auto-model-fallback** — ${label} gần nhất`,
    totals: (total, counts) =>
      `- Tổng: **${total}** sự kiện · ${counts.switch} chuyển model · ${counts.continuation} session mới · ` +
      `${counts.manual} thủ công · ${counts.failure} thất bại`,
    reasonsLine: (kinds) =>
      `- Lý do: ${kinds.usage} hết quota · ${kinds.context} đầy context · ${kinds.auth} lỗi xác thực`,
    top: (top) => `- Model nhận nhiều nhất: ${top ? `${top[0]} (${top[1]} lần)` : "(chưa có)"}`,
    table: ["| Thời gian | Sự kiện | Từ → Đến | Lý do |", "|---|---|---|---|"],
    newSession: (id) => `session mới ${id}…`,
    notSwitched: "(không chuyển được)",
    simulated: "mô phỏng",
    more: (shown, total) => `_Hiển thị ${shown}/${total} sự kiện gần nhất._`,
    footer: (path) => `_Log: \`${path}\` · dùng \`/fallback 24h|7d|30d|all\` để đổi khoảng thời gian._`,
  },
}

/**
 * Render the `/fallback` chat report. Pure: callers pass the events already read
 * from disk, so this can be tested without a session or a history file.
 */
export function renderHistoryReport(
  range: HistoryRange,
  locale: Locale,
  events: HistoryEvent[],
  logPath: string,
): string {
  const text = REPORT_TEXT[locale] ?? REPORT_TEXT.en
  const label = text.range(range)

  if (events.length === 0) return `${text.empty(label)}\nLog: \`${logPath}\``

  const counts: Record<string, number> = { switch: 0, continuation: 0, manual: 0, failure: 0 }
  const kinds: Record<string, number> = { usage: 0, context: 0, auth: 0 }
  const targets = new Map<string, number>()
  for (const event of events) {
    if (counts[event.event] !== undefined) counts[event.event] += 1
    const kind = event.kind
    if (kind && kinds[kind] !== undefined) kinds[kind] += 1
    if (event.event !== "failure" && event.to) targets.set(event.to, (targets.get(event.to) ?? 0) + 1)
  }
  const top = [...targets.entries()].sort((a, b) => b[1] - a[1])[0]

  const lines = [
    text.title(label),
    "",
    text.totals(events.length, counts),
    text.reasonsLine(kinds),
    text.top(top),
    "",
    ...text.table,
  ]

  const recent = [...events].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, 10)
  for (const event of recent) {
    const stamp = historyStamp(event.ts)
    const name = text.labels[event.event] ?? event.event
    const flow =
      event.event === "continuation"
        ? `${event.from ?? "?"} → ${text.newSession(String(event.continuationSessionID ?? "?").slice(0, 12))}`
        : event.event === "failure"
          ? `${event.from ?? "?"} → ${text.notSwitched}`
          : `${event.from ?? "?"} → ${event.to ?? "?"}`
    const reason =
      event.event === "failure"
        ? `${event.reason ? (text.reasons[event.reason] ?? event.reason) : "—"}${
            event.error ? ` — ${String(event.error).replace(/\s+/g, " ").slice(0, 80)}` : ""
          }`
        : event.kind
          ? (text.kinds[event.kind] ?? event.kind)
          : "—"
    lines.push(`| ${stamp} | ${name}${event.simulated ? ` (${text.simulated})` : ""} | ${flow} | ${reason} |`)
  }

  if (events.length > recent.length) lines.push("", text.more(recent.length, events.length))
  lines.push("", text.footer(logPath))
  return lines.join("\n")
}
