import assert from "node:assert/strict"
import test from "node:test"
import {
  collectText,
  composeContinuationPrompt,
  composeHandoffDocument,
  formatTranscript,
  truncate,
} from "../src/handoff"

test("truncate keeps short text and marks long text", () => {
  assert.equal(truncate("hello", 10), "hello")
  const cut = truncate("a".repeat(20), 5)
  assert.ok(cut.startsWith("aaaaa"))
  assert.ok(cut.includes("…(truncated)"))
})

test("collectText walks nested content arrays", () => {
  const out: string[] = []
  collectText(
    [
      { text: "first" },
      { content: [{ text: "second" }, { text: "third" }] },
      { text: "   " },
      { other: true },
    ],
    out,
  )
  assert.deepEqual(out, ["first", "second", "third"])
})

test("collectText stops at depth 4", () => {
  const deep = { content: [{ content: [{ content: [{ content: [{ content: [{ text: "too deep" }] }] }] }] }] }
  const out: string[] = []
  collectText(deep, out)
  assert.deepEqual(out, [])
})

test("formatTranscript reports unavailability for non-arrays", () => {
  assert.equal(formatTranscript(undefined), "(transcript unavailable)")
  assert.equal(formatTranscript("nope"), "(transcript unavailable)")
  assert.equal(formatTranscript([]), "(no transcript text)")
})

test("formatTranscript renders role lines and skips empty messages", () => {
  const messages = [
    { role: "user", content: [{ text: "hello\nworld" }] },
    { role: "assistant", content: [] },
    { role: "assistant", content: [{ text: "hi" }] },
  ]
  assert.equal(formatTranscript(messages), "user: hello world\nassistant: hi")
})

test("formatTranscript caps each line", () => {
  const messages = [{ role: "user", content: [{ text: "x".repeat(50) }] }]
  const line = formatTranscript(messages, { maxLine: 10 })
  assert.equal(line, `user: ${"x".repeat(10)}`)
})

test("formatTranscript keeps the most recent messages", () => {
  const messages = Array.from({ length: 5 }, (_, i) => ({
    role: "user",
    content: [{ text: `m${i}` }],
  }))
  assert.equal(formatTranscript(messages, { maxMessages: 2 }), "user: m3\nuser: m4")
})

test("formatTranscript keeps the tail when the whole text is too long", () => {
  const messages = [
    { role: "user", content: [{ text: "old".repeat(10) }] },
    { role: "user", content: [{ text: "newest" }] },
  ]
  const text = formatTranscript(messages, { maxChars: 10 })
  assert.ok(text.startsWith("…"))
  assert.ok(text.endsWith("newest"))
  assert.equal(text.length, 11)
})

test("composeHandoffDocument includes metadata and sections", () => {
  const doc = composeHandoffDocument({
    sessionID: "ses_123",
    title: "Fix the parser",
    directory: "/work/project",
    createdAt: "2026-01-02T03:04:05.000Z",
    fileContext: "### NOTES.md\nremember this",
    transcript: "user: hi",
  })
  assert.ok(doc.startsWith("# Session handoff"))
  assert.ok(doc.includes("- From session: ses_123"))
  assert.ok(doc.includes("- Original title: Fix the parser"))
  assert.ok(doc.includes("- Created: 2026-01-02T03:04:05.000Z"))
  assert.ok(doc.includes("- Project: /work/project"))
  assert.ok(doc.includes("### NOTES.md\nremember this"))
  assert.ok(doc.includes("## Tail of the previous conversation"))
  assert.ok(doc.trimEnd().endsWith("user: hi"))
})

test("composeHandoffDocument explains missing file context", () => {
  const doc = composeHandoffDocument({
    sessionID: "s",
    title: "t",
    directory: "d",
    createdAt: "c",
    fileContext: "",
    transcript: "(no transcript text)",
  })
  assert.ok(doc.includes("(no NOTES.md, AGENTS.md, or git information found)"))
})

test("composeContinuationPrompt references the session, handoff and next steps", () => {
  const prompt = composeContinuationPrompt({
    sessionID: "ses_1",
    title: "Big task",
    handoffPath: "/proj/.opencode/session-handoff.md",
    document: "# Session handoff\n- From session: ses_1",
  })
  assert.ok(prompt.startsWith("Continuing from session ses_1 (Big task)"))
  assert.ok(prompt.includes("Handoff document: /proj/.opencode/session-handoff.md"))
  assert.ok(prompt.includes("# Session handoff"))
  assert.ok(prompt.includes("Continue the task from where it stopped."))
})

test("composeContinuationPrompt truncates an oversized document", () => {
  const prompt = composeContinuationPrompt({
    sessionID: "ses_1",
    title: "t",
    handoffPath: "p",
    document: "d".repeat(100),
    documentMaxChars: 10,
  })
  assert.ok(prompt.includes(`${"d".repeat(10)}\n…(truncated)`))
  assert.ok(!prompt.includes("d".repeat(11)))
})
