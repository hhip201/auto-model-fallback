import assert from "node:assert/strict"
import test from "node:test"
import { historyCutoff, parseHistoryRange, renderHistoryReport } from "../src/report"
import type { HistoryEvent } from "../src/rpc"

const now = Date.now()
const iso = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

const events: HistoryEvent[] = [
  { ts: iso(300), event: "switch", sessionID: "ses_abc123456789", from: "p/a-free", to: "p/b-free", kind: "usage" },
  { ts: iso(200), event: "switch", sessionID: "ses_def123456789", from: "p/b-free", to: "p/c-free", kind: "context" },
  {
    ts: iso(100),
    event: "continuation",
    sessionID: "ses_aaa123456789",
    from: "p/c-free",
    continuationSessionID: "ses_bbb123456789",
    kind: "context",
  },
  { ts: iso(50), event: "failure", sessionID: "ses_aaa123456789", from: "p/c-free", kind: "usage", reason: "hourly-cap" },
  {
    ts: iso(10),
    event: "manual",
    sessionID: "ses_aaa123456789",
    from: "p/c-free",
    to: "p/a-free",
    kind: "auth",
    simulated: true,
  },
]

test("English report summarises counts, flows and simulated events", () => {
  const report = renderHistoryReport("24h", "en", events, "C:/log.jsonl")
  assert.ok(report.startsWith("**auto-model-fallback** — last 24 hours"))
  assert.ok(report.includes("**5** events"))
  assert.ok(report.includes("2 switches"))
  assert.ok(report.includes("1 new sessions"))
  assert.ok(report.includes("2 quota"))
  assert.ok(report.includes("2 context"))
  assert.ok(report.includes("1 auth"))
  assert.ok(report.includes("Top receiver"))
  assert.ok(report.includes("(simulated)"))
  assert.ok(report.includes("new session ses_bbb1234"))
  assert.ok(report.includes("(not switched)"))
  assert.ok(report.includes("Hourly cap reached"))
  assert.ok(report.includes("/fallback 24h|7d|30d|all"))
})

test("Vietnamese report keeps its labels", () => {
  const report = renderHistoryReport("all", "vi", events, "C:/log.jsonl")
  assert.ok(report.startsWith("**auto-model-fallback** — tất cả gần nhất"))
  assert.ok(report.includes("**5** sự kiện"))
  assert.ok(report.includes("2 chuyển model"))
  assert.ok(report.includes("2 hết quota"))
  assert.ok(report.includes("(mô phỏng)"))
  assert.ok(report.includes("session mới ses_bbb1234"))
  assert.ok(report.includes("(không chuyển được)"))
  assert.ok(report.includes("Vượt giới hạn/giờ"))
})

test("empty range points at the log file", () => {
  const report = renderHistoryReport("7d", "en", [], "C:/log.jsonl")
  assert.ok(report.includes("no events in 7 days"))
  assert.ok(report.includes("C:/log.jsonl"))
})

test("range parser accepts the documented forms", () => {
  assert.equal(parseHistoryRange("24h"), "24h")
  assert.equal(parseHistoryRange("1d"), "24h")
  assert.equal(parseHistoryRange("30d"), "30d")
  assert.equal(parseHistoryRange("ALL"), "all")
  assert.equal(parseHistoryRange("tất cả"), "all")
  assert.equal(parseHistoryRange(""), "7d")
  assert.equal(parseHistoryRange("7d"), "7d")
})

test("cutoffs are ordered and 'all' has none", () => {
  const day = historyCutoff("24h")
  const week = historyCutoff("7d")
  const month = historyCutoff("30d")
  assert.ok(day !== undefined && week !== undefined && month !== undefined)
  assert.ok(day > week && week > month)
  assert.equal(historyCutoff("all"), undefined)
})
