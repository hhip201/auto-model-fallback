// Pure handoff helpers.
//
// Everything here is independent of the OpenCode runtime: it takes plain data
// (messages, file context, session metadata) and returns strings. That keeps the
// continuation document testable without mocking `ctx`.

/** Cap a string and mark the cut, so the model knows content was removed. */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…(truncated)` : text
}

/** Pull readable text out of OpenCode's nested message content shapes. */
export function collectText(value: unknown, out: string[], depth = 0): void {
  if (!value || depth > 4) return
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, out, depth + 1)
    return
  }
  if (typeof value !== "object") return
  const record = value as { text?: unknown; content?: unknown }
  if (typeof record.text === "string" && record.text.trim()) out.push(record.text.trim())
  if (Array.isArray(record.content)) collectText(record.content, out, depth + 1)
}

export interface TranscriptOptions {
  maxChars?: number
  maxMessages?: number
  maxLine?: number
}

/**
 * Render the tail of a conversation as `role: text` lines.
 *
 * Long transcripts keep their tail (the most recent work), not their head.
 */
export function formatTranscript(messages: unknown, options: TranscriptOptions = {}): string {
  const { maxChars = 12_000, maxMessages = 40, maxLine = 800 } = options
  if (!Array.isArray(messages)) return "(transcript unavailable)"

  const lines: string[] = []
  for (const message of messages.slice(-maxMessages)) {
    const entry = message as { role?: unknown; type?: unknown; content?: unknown } | undefined
    const role = String(entry?.role ?? entry?.type ?? "message")
    const texts: string[] = []
    collectText(entry?.content, texts)
    if (texts.length === 0) continue
    const text = texts.join("\n").replace(/\s+/g, " ").slice(0, maxLine)
    if (text) lines.push(`${role}: ${text}`)
  }

  const joined = lines.join("\n")
  if (!joined) return "(no transcript text)"
  return joined.length > maxChars ? `…${joined.slice(-maxChars)}` : joined
}

export interface HandoffDocumentInput {
  sessionID: string
  title: string
  directory: string
  createdAt: string
  fileContext: string
  transcript: string
}

/** The markdown document written to `.opencode/session-handoff.md`. */
export function composeHandoffDocument(input: HandoffDocumentInput): string {
  return [
    `# Session handoff`,
    ``,
    `- From session: ${input.sessionID}`,
    `- Original title: ${input.title}`,
    `- Created: ${input.createdAt}`,
    `- Project: ${input.directory}`,
    ``,
    `## Project notes and repository state`,
    ``,
    input.fileContext || "(no NOTES.md, AGENTS.md, or git information found)",
    ``,
    `## Tail of the previous conversation`,
    ``,
    input.transcript,
    ``,
  ].join("\n")
}

export interface ContinuationPromptInput {
  sessionID: string
  title: string
  handoffPath: string
  document: string
  documentMaxChars?: number
}

/** The first message the continuation session receives. */
export function composeContinuationPrompt(input: ContinuationPromptInput): string {
  const documentMaxChars = input.documentMaxChars ?? 20_000
  return (
    `Continuing from session ${input.sessionID} (${input.title}), which reached its context limit.\n\n` +
    `Handoff document: ${input.handoffPath}\n\n` +
    `${truncate(input.document, documentMaxChars)}\n\n` +
    `Continue the task from where it stopped. Do not repeat work that is already done; ` +
    `check the repository state before acting.`
  )
}
