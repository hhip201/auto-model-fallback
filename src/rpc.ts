import { Rpc } from "@opencode/plugin/rpc"

/**
 * The contract between the server plugin (which owns the JSONL history file)
 * and the desktop panel (which renders it).
 *
 * Keep this file dependency-free: both the server and GUI import it, and the
 * GUI bundle only receives `@opencode/*` from the host.
 */
export const FallbackHistory = Rpc.define({
  id: "auto-model-fallback.history",
  methods: {
    list: {
      input: {
        type: "object",
        properties: {
          range: {
            type: "string",
            enum: ["24h", "7d", "30d", "all"],
          },
        },
        required: ["range"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          path: { type: "string" },
          generatedAt: { type: "string" },
          events: {
            type: "array",
            items: { type: "object", additionalProperties: true },
          },
        },
        required: ["path", "generatedAt", "events"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})

export type HistoryRange = "24h" | "7d" | "30d" | "all"
export type HistoryEvent = {
  v?: number
  ts: string
  event: "switch" | "continuation" | "manual" | "failure"
  sessionID?: string
  from?: string
  to?: string
  kind?: "usage" | "context" | "auth"
  reason?: string
  error?: string
  simulated?: boolean
  continuationSessionID?: string
}
