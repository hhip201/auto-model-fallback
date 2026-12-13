import assert from "node:assert/strict"
import test from "node:test"
import {
  DEFAULTS,
  classify,
  hasBiggerContext,
  isFree,
  parseRef,
  pickModel,
  refKey,
  usable,
  type FallbackConfig,
} from "../src/engine"

const config = (over: Partial<FallbackConfig> = {}): FallbackConfig => ({ ...DEFAULTS, ...over })

let seq = 0
const model = (over: Record<string, any> = {}) => {
  seq += 1
  return {
    providerID: "free",
    id: `model-${seq}`,
    name: `Model ${seq}`,
    type: "chat",
    capabilities: { tools: true },
    limit: { context: 128_000 },
    cost: [{ input: 0, output: 0 }],
    ...over,
  }
}

const choice = (
  models: any[],
  current: { providerID: string; id: string } | undefined,
  kind: "usage" | "context" | "auth",
  cfg: FallbackConfig = config(),
  cooldowns: ReadonlyMap<string, number> = new Map(),
  now = 1_000_000,
) => refKey(pickModel(models, current, kind, cfg, undefined, cooldowns, now))

test("classify recognises usage, context and auth failures", () => {
  assert.equal(classify({ status: 429 }), "usage")
  assert.equal(classify({ message: "Quota exceeded for this account" }), "usage")
  assert.equal(classify({ status: 402, message: "payment required" }), "usage")
  assert.equal(classify({ type: "rate_limit_error" }), "usage")

  assert.equal(classify({ message: "This model's maximum context length is 128000 tokens" }), "context")
  assert.equal(classify({ response: { body: "string_above_max_length" } }), "context")

  assert.equal(classify({ status: 401 }), "auth")
  assert.equal(classify({ message: "No API key configured" }), "auth")
  assert.equal(classify({ status: 403, message: "Forbidden" }), "auth")

  assert.equal(classify({ status: 500, message: "boom" }), undefined)
  assert.equal(classify(null), undefined)
  assert.equal(classify("quota exceeded"), undefined)
})

test("refKey and parseRef round-trip provider/model, keeping extra slashes", () => {
  assert.equal(refKey({ providerID: "p", id: "m" }), "p/m")
  assert.equal(refKey(undefined), "")
  assert.deepEqual(parseRef("p/m"), { providerID: "p", id: "m" })
  assert.deepEqual(parseRef("openrouter/a/b"), { providerID: "openrouter", id: "a/b" })
  assert.equal(parseRef("m"), undefined)
  assert.equal(parseRef("/m"), undefined)
  assert.equal(parseRef("p/"), undefined)
})

test("isFree requires explicit zero pricing, including cache tiers", () => {
  assert.equal(isFree(model()), true)
  assert.equal(isFree(model({ cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] })), true)
  assert.equal(isFree(model({ cost: [{ input: 1, output: 0 }] })), false)
  assert.equal(isFree(model({ cost: [{ input: 0, output: 0, cache: { read: 1, write: 0 } }] })), false)
  assert.equal(isFree(model({ cost: [] })), false)
  assert.equal(isFree(model({ cost: undefined })), false)
})

test("usable keeps chat models with tool support and no cost", () => {
  const cfg = config()
  assert.equal(usable(model(), cfg), true)
  assert.equal(usable(model({ enabled: false }), cfg), false)
  assert.equal(usable(model({ status: "deprecated" }), cfg), false)
  assert.equal(usable(model({ type: "image" }), cfg), false)
  assert.equal(usable(model({ capabilities: {} }), cfg), false)
  assert.equal(usable(model({ id: "auto" }), cfg), false)
  assert.equal(usable(model({ id: "router" }), cfg), false)
  assert.equal(usable(model({ id: "openai/embed" }), cfg), false)
  assert.equal(usable(model({ cost: [{ input: 2, output: 1 }] }), cfg), false)
  assert.equal(usable({ providerID: "p" }, cfg), false)
})

test("usable honours provider filters and paid opt-in", () => {
  const free = model({ providerID: "free" })
  assert.equal(usable(free, config({ ignoreProviders: ["free"] })), false)
  assert.equal(usable(free, config(), new Set(["other"])), false)
  assert.equal(usable(free, config(), new Set(["free"])), true)

  const paid = model({ providerID: "paid", id: "smart", cost: [{ input: 5, output: 5 }] })
  assert.equal(usable(paid, config()), false)
  assert.equal(usable(paid, config({ includePaid: true })), true)
})

test("usable lets pinned models bypass filters and paid exclusion", () => {
  const paid = model({ providerID: "paid", id: "smart", cost: [{ input: 5, output: 5 }] })
  const pinned = new Set(["paid/smart"])
  assert.equal(usable(paid, config(), new Set<string>(), pinned), true)
  assert.equal(usable(paid, config({ ignoreProviders: ["paid"] }), undefined, pinned), true)
  assert.equal(usable(paid, config(), undefined, new Set(["other/model"])), false)
})

test("pinned order decides the fallback", () => {
  const a = model({ providerID: "p1", id: "a" })
  const b = model({ providerID: "p1", id: "b" })
  const cfg = config({ models: ["p1/b", "p1/a"] })
  assert.equal(choice([a, b], undefined, "usage", cfg), "p1/b")
})

test("the current model and cooling-down models are skipped", () => {
  const a = model({ providerID: "p1", id: "a" })
  const b = model({ providerID: "p1", id: "b" })
  const cfg = config({ models: ["p1/a", "p1/b"] })
  const now = 1_000_000
  const current = { providerID: "p1", id: "a" }

  assert.equal(choice([a, b], current, "usage", cfg, new Map(), now), "p1/b")
  assert.equal(choice([a, b], undefined, "usage", cfg, new Map([["p1/a", now + 1]]), now), "p1/b")
  assert.equal(
    choice([a, b], undefined, "usage", cfg, new Map([["p1/a", now + 1], ["p1/b", now + 1]]), now),
    "",
  )
})

test("usage failures stay on the current provider, auth failures leave it", () => {
  const same = model({ providerID: "p1", id: "same", limit: { context: 8_000 } })
  const other = model({ providerID: "p2", id: "other", limit: { context: 400_000 } })
  const current = { providerID: "p1", id: "current" }

  assert.equal(choice([same, other], current, "usage"), "p1/same")
  assert.equal(choice([same, other], current, "auth"), "p2/other")
})

test("context overflow prefers the largest usable window", () => {
  const currentModel = model({ providerID: "p1", id: "current", limit: { context: 128_000 } })
  const small = model({ providerID: "p1", id: "small", limit: { context: 64_000 } })
  const large = model({ providerID: "p2", id: "large", limit: { context: 1_000_000 } })
  const current = { providerID: "p1", id: "current" }

  assert.equal(choice([currentModel, small, large], current, "context"), "p2/large")
  // No bigger window left: fall back to a normal usage pick instead of stopping.
  assert.equal(choice([currentModel, small], current, "context"), "p1/small")
})

test("paid models are excluded unless includePaid is set", () => {
  const free = model({ providerID: "p1", id: "free" })
  const paid = model({ providerID: "p1", id: "paid", cost: [{ input: 1, output: 1 }] })

  assert.equal(choice([free, paid], undefined, "usage"), "p1/free")
  assert.equal(choice([paid], undefined, "usage"), "")
  assert.equal(choice([paid], undefined, "usage", config({ includePaid: true })), "p1/paid")
})

test("hasBiggerContext only reports usable, larger windows", () => {
  const current = model({ providerID: "p", id: "cur", limit: { context: 100_000 } })
  const bigger = model({ providerID: "q", id: "big", limit: { context: 200_000 } })
  const ref = { providerID: "p", id: "cur" }
  const now = 1_000_000

  assert.equal(hasBiggerContext([current, bigger], ref, config(), undefined, new Map(), now), true)
  assert.equal(hasBiggerContext([current], ref, config(), undefined, new Map(), now), false)
  assert.equal(hasBiggerContext([current, bigger], undefined, config(), undefined, new Map(), now), false)
  // A cooling-down window must not trigger a pointless switch...
  assert.equal(
    hasBiggerContext([current, bigger], ref, config(), undefined, new Map([["q/big", now + 1]]), now),
    false,
  )
  // ...but it becomes eligible again once the cooldown expires.
  assert.equal(
    hasBiggerContext([current, bigger], ref, config(), undefined, new Map([["q/big", now]]), now),
    true,
  )

  const paidBigger = model({
    providerID: "q",
    id: "paid-big",
    limit: { context: 200_000 },
    cost: [{ input: 1, output: 1 }],
  })
  assert.equal(hasBiggerContext([current, paidBigger], ref, config(), undefined, new Map(), now), false)
})
