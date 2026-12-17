/**
 * Integration tests for the smart-router-setup-tiers tool.
 * Mocks `pi --list-models` (child_process) and the TypeSafe SDK.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() =>
  vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: (err: unknown, out: { stdout: string }) => void) => {
    cb(null, { stdout: LIST_TABLE });
  }),
);

const systemOneMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({ execFile: execFileMock }));
vi.mock("@typesafe-ai/sdk", () => ({
  TypeSafeClient: class {
    systemOne = systemOneMock;
  },
}));
// Keep tests hermetic: never read the developer's real ~/.pi AA cache.
vi.mock("../src/aa-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/aa-client.js")>();
  return {
    ...actual,
    getAaBenchmarks: vi.fn(async () => aaBenchmarksMock ?? null),
  };
});

/** Set to exercise AA-enriched paths (latency gate, task-cost, balanced re-home). */
let aaBenchmarksMock: Awaited<ReturnType<typeof import("../src/aa-client.js").getAaBenchmarks>> = null;

import { registerTools } from "../src/tools.js";

const LIST_TABLE = [
  "provider  model          context  max-out  thinking  images",
  "hyper     a-flash        1.0M     64K      no        no",
  "hyper     b-plus         256K     64K      no        yes",
  "hyper     c-pro          1.0M     384K     yes       no",
].join("\n");

/** Minimal fake ExtensionAPI that captures registered tools. */
function fakePi() {
  const tools: any[] = [];
  return {
    tools,
    registerTool: (def: any) => tools.push(def),
  } as any;
}

function tierAnswer(choice: string, confidence: number, probabilities: Record<string, number>) {
  return { type: "choice", choice, confidence, probabilities };
}

/** Default Jev answers: cheap/fast→a-flash, balanced→b-plus, powerful→c-pro. */
function defaultAnswers() {
  return {
    cheap: tierAnswer("hyper_a_flash", 0.9, { hyper_a_flash: 0.9, hyper_b_plus: 0.1 }),
    fast: tierAnswer("hyper_a_flash", 0.7, { hyper_a_flash: 0.7, hyper_b_plus: 0.2 }),
    balanced: tierAnswer("hyper_b_plus", 0.85, { hyper_b_plus: 0.85, hyper_a_flash: 0.1 }),
    powerful: tierAnswer("hyper_c_pro", 0.95, { hyper_c_pro: 0.95 }),
  };
}

function getTool() {
  const pi = fakePi();
  registerTools(pi);
  const tool = pi.tools.find((t: any) => t.name === "smart-router-setup-tiers");
  if (!tool) throw new Error("smart-router-setup-tiers not registered");
  return tool;
}

/** Get the mocked TypeSafeClient's systemOne as seen through the tool. */
function primeJev(answers: Record<string, unknown>) {
  systemOneMock.mockResolvedValue({ answers, usage: { input_tokens: 100, output_tokens: 20 } });
}

/**
 * Stub `pi --list-models <provider>` for two disjoint provider catalogs.
 * `rowsByProvider[id]` is the list of catalog lines for that provider; the
 * header row is added so the per-provider format stays consistent. When
 * supplied, `onProvider` runs synchronously per call with the resolved
 * provider id — useful for tests that flip a Jev answer set when the catalog
 * switches.
 */
function stubDualProviderCatalog(
  rowsByProvider: Record<string, string[]>,
  fallbackProvider: string,
  onProvider?: (provider: string) => void,
): void {
  execFileMock.mockImplementation(
    (_cmd, args, _opts, cb) => {
      const provider = args.find((a) => a !== "--list-models") ?? fallbackProvider;
      onProvider?.(provider);
      const rows = [
        "provider  model  context  max-out  thinking  images",
        ...(rowsByProvider[provider] ?? []),
      ];
      cb(null, { stdout: rows.join("\n") });
    },
  );
}

const NOOP_SIGNAL = new AbortController().signal;

async function run(params: Record<string, unknown>) {
  const tool = getTool();
  return tool.execute("t1", params, NOOP_SIGNAL, vi.fn(), {
    modelRegistry: {
      find: (p: string, m: string): any =>
        ({ "hyper/a-flash": { cost: { input: 0.1, output: 0.4 } } } as Record<string, unknown>)[`${p}/${m}`],
    },
    cwd: "/tmp",
  });
}

beforeEach(() => {
  execFileMock.mockClear();
  systemOneMock.mockReset();
});

describe("smart-router-catalog", () => {
  it("retains its independent minimum context filter", async () => {
    const pi = fakePi();
    registerTools(pi);
    const catalog = pi.tools.find((t: any) => t.name === "smart-router-catalog");
    const { details } = await catalog.execute("t1", { providers: ["hyper"], minContext: 500_000 }, NOOP_SIGNAL, vi.fn(), {});
    expect(details.models.map((model: any) => model.model).sort()).toEqual(["a-flash", "c-pro"]);
  });
});

describe("smart-router-setup-tiers", () => {
  it("returns assignments, routes, and warnings in one pass", async () => {
    primeJev(defaultAnswers());
    const { details } = await run({ providers: ["hyper"] });

    expect(details.assignments).toHaveLength(4);
    const byTier = Object.fromEntries(details.assignments.map((a: any) => [a.tier, a]));
    expect(byTier.cheap.model).toBe("hyper/a-flash");
    expect(byTier.powerful.model).toBe("hyper/c-pro");
    // The same model may intentionally serve multiple tiers when Jev selects
    // it independently; setup no longer forces artificial uniqueness.
    expect(byTier.fast.collisionResolved).toBe(false);
    expect(byTier.fast.model).toBe("hyper/a-flash");
    // Routes payload is ready for update-routes
    expect(details.routes["cheap-code"]).toEqual({
      model: "hyper/a-flash",
      reasoning: "preserve",
    });
    expect(details.routes.powerful).toEqual({
      model: "hyper/c-pro",
      reasoning: "high",
    });
    expect(Array.isArray(details.warnings)).toBe(true);
  });

  it("makes exactly one Jev call for all four tiers", async () => {
    primeJev(defaultAnswers());
    await run({ providers: ["hyper"] });
    expect(systemOneMock).toHaveBeenCalledTimes(1);
    const req = systemOneMock.mock.calls[0][0];
    expect(Object.keys(req.questions).sort()).toEqual(["balanced", "cheap", "fast", "powerful"]);
  });

  it("applies per-tier filters: models failing a tier's pool never reach its criteria", async () => {
    primeJev(defaultAnswers());
    await run({ providers: ["hyper"] });
    const req = systemOneMock.mock.calls[0][0];
    // powerful requires thinking → only c-pro qualifies
    expect(Object.keys(req.questions.powerful.criteria)).toEqual(["hyper_c_pro"]);
    // cheap has no thinking or image requirements.
    expect(Object.keys(req.questions.cheap.criteria).sort()).toEqual(["hyper_a_flash", "hyper_b_plus", "hyper_c_pro"]);
  });

  it("passes low-context models to every eligible tier's classifier criteria", async () => {
    execFileMock.mockImplementationOnce((_c, _a, _o, cb) => cb(null, { stdout: [
      "provider  model  context  max-out  thinking  images",
      "hyper  tiny  32K  8K  yes  yes",
    ].join("\n") }));
    const answer = tierAnswer("hyper_tiny", 0.9, { hyper_tiny: 0.9 });
    primeJev({ cheap: answer, fast: answer, balanced: answer, powerful: answer });
    await run({ providers: ["hyper"] });
    const questions = systemOneMock.mock.calls[0][0].questions;
    for (const tier of ["cheap", "fast", "balanced", "powerful"]) {
      expect(Object.keys(questions[tier].criteria)).toContain("hyper_tiny");
    }
  });

  it("does not expose minContext in tier overrides", () => {
    const tiers = getTool().parameters.properties.tierOverrides.properties;
    for (const tier of ["cheap", "fast", "balanced", "powerful"]) {
      expect(tiers[tier].properties).not.toHaveProperty("minContext");
    }
  });

  it("honors tierOverrides", async () => {
    primeJev(defaultAnswers());
    await run({
      providers: ["hyper"],
      tierOverrides: { balanced: { requireImages: false } },
    });
    const req = systemOneMock.mock.calls[0][0];
    const keys = Object.keys(req.questions.balanced.criteria).sort();
    expect(keys).toContain("hyper_c_pro"); // now eligible (images not required)
  });

  it("excludes models before classification", async () => {
    primeJev(defaultAnswers());
    await run({ providers: ["hyper"], excludeModels: ["c-pro"] });
    const req = systemOneMock.mock.calls[0][0];
    // powerful's pool is empty after exclusion → no question sent for it
    // (a Choice question requires at least one criterion).
    expect(req.questions.powerful).toBeUndefined();
    expect(req.questions.cheap).toBeDefined();
  });

  it("warns about empty pools and unfilled tiers", async () => {
    primeJev(defaultAnswers());
    const { details } = await run({ providers: ["hyper"], excludeModels: ["c-pro"] });
    expect(details.warnings.some((w: string) => w.includes("powerful"))).toBe(true);
    expect(details.routes.powerful).toBeUndefined();
  });

  it("warns on low Jev confidence without re-running", async () => {
    const answers = defaultAnswers();
    answers.balanced = tierAnswer("hyper_b_plus", 0.4, { hyper_b_plus: 0.4 });
    primeJev(answers);
    const { details } = await run({ providers: ["hyper"] });
    expect(details.warnings.some((w: string) => w.includes("low Jev confidence"))).toBe(true);
    // Still single pass — no second Jev call.
    expect(systemOneMock).toHaveBeenCalledTimes(1);
    // The low-confidence pick is still proposed as-is.
    expect(details.routes.balanced.model).toBe("hyper/b-plus");
  });

  it("preserves repeated picks across tiers even with AA enrichment", async () => {
    // AA reports latency for a-flash and pricing for a-flash only (via the
    // registry). Multiple tiers intentionally pick a-flash; those picks remain
    // independent instead of being re-homed.
    aaBenchmarksMock = {
      timestamp: Date.now(),
      data: [
        { modelId: "aflash", intelligenceIndex: 40, codingIndex: 80, speedTokensPerSec: 300, ttftSeconds: 0.2 },
        { modelId: "bplus", intelligenceIndex: 50, codingIndex: 70, speedTokensPerSec: 200, ttftSeconds: 0.3 },
      ],
    };
    const answers = {
      // fast beats balanced for a-flash (0.8 > 0.7) → balanced is the loser.
      cheap: tierAnswer("hyper_a_flash", 0.95, { hyper_a_flash: 0.95 }),
      fast: tierAnswer("hyper_a_flash", 0.8, { hyper_a_flash: 0.8, hyper_b_plus: 0.12, hyper_d_general: 0.04 }),
      balanced: tierAnswer("hyper_a_flash", 0.7, { hyper_a_flash: 0.7, hyper_b_plus: 0.1, hyper_d_general: 0.08 }),
      powerful: tierAnswer("hyper_c_pro", 0.95, { hyper_c_pro: 0.95 }),
    };
    primeJev(answers);

    // Richer one-off catalog: a-flash (featured), d-general (featured balanced
    // runner-up), plus the standard fixture models.
    execFileMock.mockImplementationOnce((_c, _a, _o, cb) =>
      cb(null, { stdout: [
        "provider  model          context  max-out  thinking  images",
        "hyper     a-flash        1.0M     64K      no        no",
        "hyper     b-plus         256K     64K      no        yes",
        "hyper     c-pro          1.0M     384K     yes       no",
        "hyper     d-general      1.0M     128K     yes       yes",
      ].join("\n") }),
    );
    aaBenchmarksMock = {
      timestamp: Date.now(),
      data: [
        { modelId: "dgeneral", intelligenceIndex: 60, codingIndex: 72, speedTokensPerSec: 150, ttftSeconds: 0.6 },
        { modelId: "bplus", intelligenceIndex: 50, codingIndex: 70, speedTokensPerSec: 200, ttftSeconds: 0.3 },
        { modelId: "aflash", intelligenceIndex: 40, codingIndex: 80, speedTokensPerSec: 300, ttftSeconds: 0.2 },
      ],
    };

    const { details } = await run({ providers: ["hyper"] });
    aaBenchmarksMock = null;
    const byTier = Object.fromEntries(details.assignments.map((a: any) => [a.tier, a]));
    expect(byTier.cheap.model).toBe("hyper/a-flash");
    expect(byTier.fast.model).toBe("hyper/a-flash");
    expect(byTier.balanced.model).toBe("hyper/a-flash");
    expect(byTier.powerful.model).toBe("hyper/c-pro");
    expect(byTier.fast.collisionResolved).toBe(false);
    expect(byTier.balanced.collisionResolved).toBe(false);
    expect(byTier.balanced.confidence).toBeCloseTo(0.7);
  });

  it("throws when no models are found", async () => {
    execFileMock.mockImplementationOnce((_c: string, _a: string[], _o: unknown, cb: (e: unknown, out: { stdout: string }) => void) =>
      cb(null, { stdout: "provider  model  context  max-out  thinking  images" }),
    );
    await expect(run({ providers: ["empty-provider"] })).rejects.toThrow(/No models found/);
  });

  it("classifies each provider separately and picks the highest-confidence winner per tier", async () => {
    // Two providers with disjoint catalogs and per-provider Jev calls.
    // Provider A wins cheap and balanced; provider B wins fast and powerful.
    // The flat `assignments` array should surface winners per tier; the
    // `perProviderResults` should expose both providers' classifications.
    let currentProvider = "provider-a";
    stubDualProviderCatalog(
      {
        "provider-a": [
          "provider-a    x      256K     64K      no        no",
          "provider-a    y      256K     64K      no        no",
          "provider-a    z      256K     64K      no        yes",
          "provider-a    w      512K     384K     yes       no",
        ],
        "provider-b": [
          "provider-b    x      256K     64K      no        no",
          "provider-b    y      256K     64K      no        no",
          "provider-b    z      256K     64K      no        yes",
          "provider-b    w      512K     384K     yes       no",
        ],
      },
      "provider-a",
      (p) => { currentProvider = p; },
    );
    systemOneMock.mockImplementation(async () => ({
      answers: {
        cheap: tierAnswer(
          currentProvider === "provider-a" ? "provider_a_x" : "provider_b_x",
          0.9, {},
        ),
        fast: tierAnswer(
          currentProvider === "provider-a" ? "provider_a_y" : "provider_b_y",
          currentProvider === "provider-a" ? 0.2 : 0.8,
          {},
        ),
        balanced: tierAnswer(
          currentProvider === "provider-a" ? "provider_a_z" : "provider_b_z",
          currentProvider === "provider-a" ? 0.85 : 0.7,
          {},
        ),
        powerful: tierAnswer(
          currentProvider === "provider-a" ? "provider_a_w" : "provider_b_w",
          currentProvider === "provider-a" ? 0.4 : 0.95,
          {},
        ),
      },
      usage: { input_tokens: 100, output_tokens: 20 },
    }));

    const { details } = await run({ providers: ["provider-a", "provider-b"] });

    // Jev was called once per provider — two calls total.
    expect(systemOneMock).toHaveBeenCalledTimes(2);

    // perProviderResults: one block per provider, four tier entries each.
    expect(details.perProviderResults).toBeDefined();
    expect(details.perProviderResults).toHaveLength(2);

    // flat assignments reflects max-confidence winner per tier.
    const byTier = Object.fromEntries(details.assignments.map((a: any) => [a.tier, a]));
    expect(byTier.cheap.model).toBe("provider-a/x");
    expect(byTier.fast.model).toBe("provider-b/y");
    expect(byTier.balanced.model).toBe("provider-a/z");
    expect(byTier.powerful.model).toBe("provider-b/w");

    // routes payload mirrors the flat assignments.
    expect(details.routes["cheap-code"].model).toBe("provider-a/x");
    expect(details.routes.fast.model).toBe("provider-b/y");
    expect(details.routes.balanced.model).toBe("provider-a/z");
    expect(details.routes.powerful.model).toBe("provider-b/w");
  });

  it("uses providers[] insertion order as tiebreak when confidences are equal", async () => {
    // Both providers score at the same confidence per tier. The provider
    // listed first in `providers[]` wins — listed order is the only tiebreak.
    let currentProvider = "alpha";
    stubDualProviderCatalog(
      {
        alpha: [
          "alpha     x      256K     64K      no        no",
          "alpha     y      256K     64K      no        no",
          "alpha     z      256K     64K      no        yes",
          "alpha     w      512K     384K     yes       no",
        ],
        beta: [
          "beta      x      256K     64K      no        no",
          "beta      y      256K     64K      no        no",
          "beta      z      256K     64K      no        yes",
          "beta      w      512K     384K     yes       no",
        ],
      },
      "alpha",
      (p) => { currentProvider = p; },
    );
    systemOneMock.mockImplementation(async () => ({
      answers: {
        cheap: tierAnswer(currentProvider === "alpha" ? "alpha_x" : "beta_x", 0.7, {}),
        fast: tierAnswer(currentProvider === "alpha" ? "alpha_y" : "beta_y", 0.7, {}),
        balanced: tierAnswer(currentProvider === "alpha" ? "alpha_z" : "beta_z", 0.7, {}),
        powerful: tierAnswer(currentProvider === "alpha" ? "alpha_w" : "beta_w", 0.7, {}),
      },
      usage: { input_tokens: 100, output_tokens: 20 },
    }));

    const { details } = await run({ providers: ["alpha", "beta"] });

    const byTier = Object.fromEntries(details.assignments.map((a: any) => [a.tier, a]));
    expect(byTier.cheap.model).toBe("alpha/x");
    expect(byTier.fast.model).toBe("alpha/y");
    expect(byTier.balanced.model).toBe("alpha/z");
    expect(byTier.powerful.model).toBe("alpha/w");
  });

  it("flips winners when providers[] order is reversed (alpha < beta alphabetically but listed second)", async () => {
    // Same providers and same confidences as the previous test; listing beta
    // first flips every tier winner to beta despite alphabetical still
    // preferring alpha. Proves listed order is the tiebreak contract.
    let currentProvider = "alpha";
    stubDualProviderCatalog(
      {
        alpha: [
          "alpha     x      256K     64K      no        no",
          "alpha     y      256K     64K      no        no",
          "alpha     z      256K     64K      no        yes",
          "alpha     w      512K     384K     yes       no",
        ],
        beta: [
          "beta      x      256K     64K      no        no",
          "beta      y      256K     64K      no        no",
          "beta      z      256K     64K      no        yes",
          "beta      w      512K     384K     yes       no",
        ],
      },
      "alpha",
      (p) => { currentProvider = p; },
    );
    systemOneMock.mockImplementation(async () => ({
      answers: {
        cheap: tierAnswer(currentProvider === "alpha" ? "alpha_x" : "beta_x", 0.7, {}),
        fast: tierAnswer(currentProvider === "alpha" ? "alpha_y" : "beta_y", 0.7, {}),
        balanced: tierAnswer(currentProvider === "alpha" ? "alpha_z" : "beta_z", 0.7, {}),
        powerful: tierAnswer(currentProvider === "alpha" ? "alpha_w" : "beta_w", 0.7, {}),
      },
      usage: { input_tokens: 100, output_tokens: 20 },
    }));

    const { details } = await run({ providers: ["beta", "alpha"] });

    const byTier = Object.fromEntries(details.assignments.map((a: any) => [a.tier, a]));
    expect(byTier.cheap.model).toBe("beta/x");
    expect(byTier.fast.model).toBe("beta/y");
    expect(byTier.balanced.model).toBe("beta/z");
    expect(byTier.powerful.model).toBe("beta/w");
  });
});
