# pi Smart Router

A [Pi coding-agent](https://github.com/earendil-works/pi-coding-agent) extension that registers a **virtual model**, `pi-smart-router/auto`, via pi's virtual-model API. Each prompt is classified once per turn and routed through a **four-tier** resolver to the best configured **backend model**; pi streams from the backend natively.

Requires **pi ≥ v0.99.0** (virtual models, `pi.registerVirtualModel`).

Classification and execution are separate concerns: the selected backend LLM performs the actual work, while the tier is chosen by a **classifier** — the recommended setup uses [TypeSafe Jev](#typesafe-jev-setup) (or any one-shot LLM); without it, a built-in keyword heuristic (English-oriented, no semantic understanding) picks the tier. The `fast` backend is **not** used as a judge unless you explicitly configure it as the classifier.

```
pi -e ./src/index.ts
# then: /model pi-smart-router/auto
```

> **Note:** The default configuration, examples, and testing have only used the `opencode-go` provider. Other providers *may* work but are untested. Session attribution headers for opencode providers are injected natively by pi core.

## The four tiers (recommended policy)

All routes use pi's built-in `opencode-go` provider (auth: `OPENCODE_API_KEY`, `pi auth opencode-go`, or `/login opencode-go`). Pi's footer shows the routed backend natively: `auto • high → <provider>/<model> • level`.

| Tier | Route | Backend | Intent |
|---|---|---|---|
| cheap | `cheap-code` | `<provider>/<cheap-model>` | Obvious, low-risk mechanical work: greetings, renames, formatting, imports, boilerplate, simple CRUD, typos, and test scaffolds. Score-driven via `cheapMax` (0.18) plus explicit mechanical-task rules, in heuristic mode. **Not local** — models listed in the example config are hosted. |
| fast | `fast` | `<provider>/<fast-model>` | The routine coding workhorse: factual questions, straightforward features and bug fixes, and ordinary one-line or multi-file implementation when the solution is clear. File count or tool usage alone does not require a higher tier. |
| balanced | `balanced` | `<provider>/<balanced-model>` | Work requiring meaningful judgment: ambiguous requirements, code review, tradeoff analysis, design discussion, or debugging where the cause or safe fix is unclear. |
| powerful | `powerful` | `<provider>/<powerful-model>` | Genuinely difficult or high-risk work only: architecture/system design, root-cause or concurrency investigations, security threat modeling, difficult algorithms, formal reasoning, hard performance bottlenecks, and cross-cutting refactors. |

## Install

### Try it for one session

Run the extension directly without installing it:

```sh
pi -e /path/to/pi-smart-router/src/index.ts
```

### Install globally for your user

Install the package into Pi's global settings (the default; do not use `-l`):

```sh
pi install /path/to/pi-smart-router
```

For this repository, from its parent directory:

```sh
pi install ./pi-smart-router
```

Verify the installation:

```sh
pi list
pi --list-models | grep pi-smart-router
```

After installation, start Pi normally. You no longer need `-e`:

```sh
pi
```

If your `~/.pi/agent/settings.json` contains an `enabledModels` allowlist, add the router explicitly or it will be hidden from the model selector:

```json
{
  "enabledModels": [
    "pi-smart-router/auto",
    "<provider>/<fast-model>",
    "<provider>/<cheap-model>",
    "<provider>/<balanced-model>",
    "<provider>/<powerful-model>"
  ]
}
```

Use `pi install -l /path/to/pi-smart-router` only for a project-local installation. Global installs are recorded in `~/.pi/agent/settings.json`; project-local installs are recorded in `.pi/settings.json`.

The extension loads as plain TypeScript (Pi loads extensions via jiti) - no build step. `zod` is a runtime dependency; TypeScript and Vitest are only needed for development.

> **Note:** `pi-smart-router/auto` is a native pi virtual model: it is never contacted and declares no context limits — pi tracks and compacts against the **dispatched backend model's** limits (per physical model, per `/session` cost accounting).

### Isolated Herdr subagents

When Herdr Subagents requests provider extensions, the router supplies its installed entry point so isolated children can register `pi-smart-router/auto` even with extension discovery disabled. This also loads the router's tools in those children. Reload the parent Pi session after updating the extension.

### Selecting the router model

```sh
pi                                    # then in the TUI: /model pi-smart-router/auto
pi --model pi-smart-router/auto       # or straight from the shell
pi -e ./src/index.ts --model pi-smart-router/auto   # when running from the repository
```

## Configuration files

Two-file layout:

| File | Purpose |
|---|---|
| `~/.pi/agent/models.json` or `<project>/.pi/models.json` | Standard Pi backend providers/models (untouched; the `opencode-go` catalog is built into pi) |
| `~/.pi/agent/pi-smart-router.json` | Global routing config |
| `<project>/.pi/pi-smart-router.json` | Project routing config (**only loaded when the project is trusted**) |

**Precedence:** project config (if trusted and present) > global config > built-in defaults. A config file that exists replaces the lower-priority one entirely (no deep merge).

Built-in defaults (used when no config file exists) mirror the recommended policy: `fast` → `<provider>/<fast-model>`, `cheap-code` → `<provider>/<cheap-model>`, `balanced` → `<provider>/<balanced-model>`, `powerful` → `<provider>/<powerful-model>`; defaultRoute `balanced`; fallbacks `["fast", "cheap-code"]`.

Routes are only resolved when actually selected - backends that don't exist or aren't configured do **not** break the extension; they're skipped and the fallback chain takes over. But **invalid config files fail loudly on load** (see [Troubleshooting](#troubleshooting)).

## Config schema (pi-smart-router.json)

```jsonc
{
  "version": 1,                       // required, must be 1
  "defaultRoute": "balanced",         // required; must exist in routes
  "routes": {
    "<name>": {
      "model": "provider/modelId",    // required, must contain "/"
      "reasoning": "preserve",        // optional: preserve|off|low|medium|high
      "maxTokens": 32000,             // optional output cap (must fit the model)
    }
  },
  "classifier": {
    "weights": {                      // complexity score weights (0-1)
      "promptTokens": 0.1,
      "contextTokens": 0.05,          // deliberately low: long sessions must not
                                      // inflate later prompts into the powerful tier
      "codeLikelihood": 0.25,
      "reasoningLikelihood": 0.35,
      "keywordSignal": 0.15,
      "toolSignal": 0.1,
      "imageSignal": 0                // kept at 0; image support is enforced by
                                      // capability checks, not the complexity score
    },
    "thresholds": {                   // used in heuristic mode (no classifier model)
      "cheapMax": 0.18,                // score <= cheapMax  -> cheap tier (cheap/cheap-code/low-cost/economy)
      "simpleMax": 0.35,               // <= simpleMax       -> fast tier (fast/simple/...)
      "mediumMax": 0.8                // <= mediumMax       -> balanced tier; above -> powerful tier
    },
    "maxPromptTokens": 4000,          // prompt analysis truncation limit
    "maxContextTokens": 100000,       // context analysis limit
    "model": "typesafe-ai/jev",      // recommended: per-turn classifier; omit to fall back to the keyword heuristic
    "timeoutMs": 1500                 // aborts the classifier call; see "Classifier" below
  },
  "rules": [                          // optional, evaluated by priority (desc)
    {
      "id": "hard-debugging",         // required, unique
      "priority": 100,
      "match": {                      // all specified conditions must hold
        "anyKeywords": ["root cause", "race condition"],  // any of these (escaped literal phrases)
        "allKeywords": ["memory", "leak"],                // all of these
        "minPromptTokens": 10,
        "minComplexity": 0.5,
        "code": true,               // prompt looks code-related
        "reasoningRequired": true,  // prompt looks reasoning-heavy
        "hasTools": true,           // tools attached to the context
        "hasImages": true           // images in the context
      },
      "route": "powerful"           // must exist in routes
    }
  ],
  "fallbacks": ["fast", "cheap-code"],  // tried in order after defaultRoute; NEVER include "powerful"
}
```

User keywords in rules are matched as **escaped literal phrases** (case-insensitive, whitespace-flexible); no arbitrary regex from config is evaluated.

## Routing decision order

For each new user turn (tool-call continuations and retries reuse the turn's backend — see below):

1. **Explicit rules** — heuristic mode only. Highest `priority` first. A matching rule is used only if its route resolves to an available + compatible backend; otherwise evaluation continues. With a classifier configured and available, rules are **skipped entirely** (the verdict decides); they apply again when the classifier fails.
2. **Complexity thresholds — heuristic mode only** (cheap → legacy fast → balanced → powerful): score ≤ `cheapMax` (default `0.18`) → route named `cheap`/`cheap-code`/`low-cost`/`economy`; ≤ `simpleMax` (default `0.35`) → the legacy `fast` classification is resolved through the cheap tier aliases; ≤ `mediumMax` → `balanced`/...; above `mediumMax` → `powerful`/.... Alias matching is exact-name first, then name-segment match (e.g. `my-cheap-code-route` matches the cheap tier, but `fastest` does not match `fast`). If the tier route doesn't exist or is unavailable, fall through to `defaultRoute`. With a classifier configured this step is skipped entirely: the classifier's verdict replaces the tier, except legacy `fast` is resolved through the cheap tier aliases (and a transient classifier failure goes to `defaultRoute`, never a heuristic tier) — see below.
3. **`defaultRoute`**.
4. **`fallbacks`**, in order.
5. **Any available route** (declaration order).
6. If nothing is available: routing error `NO_FALLBACK_AVAILABLE`.

**Continuations and retries** (pi's virtual-model contract, not re-classification):

- Tool-call continuations dispatch to the model that handled the turn (`request.previous`), keeping prompt caches and thinking signatures valid.
- Automatic retries after a failed request stick to the failed model for transient errors; on a context-overflow or provider-overload signature the router advances through `defaultRoute`/`fallbacks` skipping the failed model.

**Compatibility checks** before a route is accepted:

- images in context require the backend model to list `"image"` in `input` (all four opencode-go models support images)
- estimated context tokens must fit `contextWindow * 0.8` (opencode-go models offer ~1M context, so this rarely binds)
- explicit `reasoning` (`low|medium|high`) requires `model.reasoning`
- route `maxTokens` must not exceed `model.maxTokens`
- the model/provider must exist and have configured auth

## Classifier (recommended: LLM / TypeSafe Jev)

Keyword thresholds are fast and free but blind to meaning — and English-only —
so semantically equal prompts can land on opposite sides of a tier boundary.
**Configure a classifier** (`classifier.model`) and it classifies **every** new
turn; its verdict is final (any tier, including `powerful`) and configured
rules do **not** apply — rules drive routing only in heuristic mode (no
classifier configured or available) or when the classifier fails to return a
verdict. Without it the
router falls back to the heuristic score: deterministic, no API key needed,
but keyword-based and English-oriented.

Two backends:

- `typesafe-ai/...` ref (e.g. `typesafe-ai/jev`) — served by the
  `@typesafe-ai/sdk` directly, one System One **Choice** call per new turn.
  Requires `TYPESAFE_API_KEY` in the environment (see
  [setup](#typesafe-jev-setup)); without it the classifier is unavailable and
  the heuristic thresholds apply instead.
- any other `provider/modelId` — a one-shot LLM call
  (`maxTokens: 4`, `temperature: 0`).

The classifier sees the four-tier rubric, a bounded recent transcript
(~2000 tokens, untrusted input), and the heuristic's own signals. Transient
failures (timeout, stream error, unparseable answer) route through
`defaultRoute`/fallbacks — never a heuristic tier. `pi-smart-router/*` refs
are rejected at config load so the router can never classify into itself.

The heuristic fallback is computed from the prompt and context: estimated
tokens, code/reasoning keyword likelihoods (English keyword lists), tool and
image presence, combined with configurable weights. Harness-injected skill
bodies are stripped before scoring — and in the classifier transcript replaced
by a `[skill invoked: <name>]` marker — so a SKILL.md cannot inflate the score
or saturate the classifier's bounded budget.

```jsonc
{
  "classifier": {
    "model": "typesafe-ai/jev",   // omit to use heuristic thresholds only
    "timeoutMs": 1500
  }
}
```

### Why route with Jev

The score thresholds are fast, free, and blind to meaning — semantically equal
prompts land on opposite sides of a boundary ("could you review my changes?"
vs. "analyze this diff"). Jev is a judgment model, not a chat model:

- **Semantic tier choice.** It reads a bounded transcript plus the user request
  and returns one of `cheap`/`fast`/`balanced`/`powerful` with a probability —
  fixing boundary misrouting that keywords cannot.
- **Sub-second and cheap.** No multi-step reasoning; tool-call continuations
  reuse the cached decision.
- **Verdict is final, any tier.** It may promote *or* demote, including to
  `powerful` — which is otherwise hard to reach.
- **Data note.** Each classified turn sends the bounded transcript (not the
  full conversation, not files) to TypeSafe, and usage is billed to your
  TypeSafe account. Omit `classifier.model` to stay fully local.

### TypeSafe Jev setup

1. Create a key at [console.typesafe.ai](https://console.typesafe.ai) and export
   it **in the environment that runs Pi** (do not paste it into config files):

   ```sh
   export TYPESAFE_API_KEY="..."   # ~/.zshrc / ~/.bashrc, or a launcher
   ```

2. Configure the router to use it (global `~/.pi/agent/pi-smart-router.json` or a
   trusted project `.pi/pi-smart-router.json`):

   ```jsonc
   { "classifier": { "model": "typesafe-ai/jev-latest", "timeoutMs": 1500 } }
   ```

3. Start Pi and confirm the classifier ran: the footer shows
   `… · classifier` (plus `· <ms>/<in>i/<out>o` once the backend reports
   stats). If you instead see `threshold` in the footer, the router did not
   find a usable key and fell back to heuristics.

   Use the explicit `typesafe-ai/jev-latest` model reference. The shorter
   `typesafe-ai/jev` alias may be rejected by TypeSafe as an unknown model;
   when classification fails, the router may show `· default` instead of
   `· classifier`. After changing the global router config, restart Pi so it
   reloads the configuration.

> **`/typesafe login` is not enough for the router.** The
> [`pi-typesafe`](https://github.com/DevMortimer/pi-typesafe) extension (`pi
> install npm:pi-typesafe`) stores its key in `~/.pi/agent/pi-typesafe/auth.json`
> and is only needed for its own `typesafe_evaluate` tool. The router always
> reads `TYPESAFE_API_KEY` from the environment. Set both if you want the tool
> *and* Jev routing. To enable the `typesafe_evaluate` tool by default in every
> new session (no `/typesafe enable` prompt), export `PI_TYPESAFE_ENABLED=1` in
> your shell.

### Artificial Analysis benchmarks

The tier classifier can enrich candidate descriptions with real-world benchmark
metrics (intelligence index, output speed, latency) from
[Artificial Analysis](https://artificialanalysis.ai/). When available, these
metrics are appended to each model's description string and the tier-weighting
(intelligence vs. speed per tier) is included in the Jev instructions, giving
the classifier richer signals to distinguish similarly-priced models.

1. Create a key at [artificialanalysis.ai](https://artificialanalysis.ai) and
   export it **in the environment that runs Pi** (do not paste it into config
   files):

   ```sh
   export AA_API_KEY="..."   # ~/.zshrc / ~/.bashrc, or a launcher
   ```

2. **That's it.** The classifier uses the key automatically. There is no
   config-file change — AA integration is entirely environment-driven, unlike
   TypeSafe which requires both the env var and `classifier.model`.

3. Verification is indirect — run `smart-router-setup-tiers` with the key
   set and inspect the candidate descriptions in the `state` / `criteria`
   for `(intelligence 0.95, speed 120.5 tok/s, TTFT 0.2s)` columns.

**Key is optional.** On a machine that has never fetched, no `AA_API_KEY`
means the classifier behaves exactly as before — no errors, no benchmark
columns. Benchmark data is cached locally in
`~/.pi/agent/aa-benchmarks-cache.json` with a 7-day TTL. When a refresh fails
(network, expired key, rate limit), the stale cache is still used, so
enrichment degrades rather than disappears. A cached file is also read when the
key is unset: `AA_API_KEY` gates *fetching*, not reading the local cache.

- **Force a refresh:** delete `~/.pi/agent/aa-benchmarks-cache.json` (the next
  classification refetches).
- **Disable entirely:** unset `AA_API_KEY` **and** delete the cache file. No
  config change is needed.

What the classifier does with the data:

- **Candidate columns** — each match adds an `(intelligence …, speed …, TTFT …)`
  suffix to the candidate description plus a `task-cost` index, the blended
  registry price divided by a solve-probability derived from AA's coding
  intelligence score. Task-cost is a *price-per-solved-unit index*, not dollars
  per task — only its ordering is meaningful.
- **Optional fast-tier latency gate** — set `requireLatencyData: true` to drop
  models with no measured AA throughput/latency when AA data exists. This is
  disabled by default because the AA Free endpoint may omit performance metrics;
  the gate is skipped entirely offline.
- **Repeated tier picks** — each tier keeps Jev's independent choice, so the
  same model may intentionally be assigned to multiple tiers when it best fits
  more than one rubric. Capability filters still apply independently per tier.

Data from these benchmarks is used under the terms of the Artificial Analysis
data license.

### Multi-provider classification

When `smart-router-setup-tiers` receives more than one provider, each provider's
catalog is classified independently (its own Jev call) and the highest-confidence
pick per tier wins; when confidences tie, the provider listed earlier in the
caller's `providers[]` array wins. The response includes `perProviderResults` —
every provider's per-tier table — so you can see which provider won each tier and
what the losers proposed. Single-provider requests behave exactly as before (one
Jev call, no `perProviderResults`). Cost: one Jev call per provider instead of
one combined call, and Jev never compares candidates across providers directly.

## Route visibility in Pi's UI

- **Footer** - pi's native virtual-model footer shows the routed backend next to the selection, e.g. `auto • high → <provider>/<model> • medium`, and `/session` lists cost per physical model. Additionally, a compact footer status shows the routing tier: `⚡ fast`, `🪙 cheap-code · rule:typos`, `💎 powerful · classifier`, or `⚡ fast · retry-fallback` when a retry switched backends. It briefly shows `… classifying` while the classifier runs, and is cleared on session shutdown.
- **No transcript noise** - route decisions are intentionally *not* appended to the transcript.

> **Note:** The extension's former verbose footer status line (backend model, classifier stats) was removed in favor of pi's native footer; the compact tier line above is all that remains. The `emoji` route field is no longer part of the schema; legacy configs carrying it still load (the field is silently ignored).

## Troubleshooting

- **`400 MissingSessionID: Request is missing x-opencode-session`** - Console Go (opencode-go) requires a session header to route requests efficiently. Pi core injects session attribution headers for opencode/opencode-go providers natively (and has since v0.99); update pi if you see this error.
- **`No credentials configured for provider 'opencode-go'`** - auth missing. Run `pi auth opencode-go`, set `OPENCODE_API_KEY`, or use `/login opencode-go`.
- **`Model not found in registry: provider/modelId`** — the route references a model Pi doesn't know. Check spelling (model IDs are exact and lowercase) and run `pi --list-models <provider>` to see the catalog.
- **`No compatible backend model available for any configured route`** - every route failed the availability/compatibility checks (missing auth, model missing, context window too small for the current conversation, etc.).
- **Config error at startup** - pi-smart-router.json is invalid (bad JSON, unknown route reference, duplicate rule id, malformed `provider/modelId`, wrong `version`). Fix the file; the message names the offending path.
- **AA_API_KEY is set but no AA data appears** — the AA API call may have failed (network issue, expired key, rate limit). Check logs; the classifier silently falls back to today's behavior. Cache (if present) is used as a stale fallback; force a refresh by deleting `~/.pi/agent/aa-benchmarks-cache.json`.
- **The powerful model shows up more than expected** — check your `mediumMax` (default 0.80) and your rules; the policy deliberately keeps the powerful model rare and out of the fallback chain.

## Limitations

- Token counts are **heuristics** (`chars/4`, images ≈ 512 tokens); treat thresholds as approximate.
- `reasoning: "off"` cannot force-disable thinking on providers that always think; it only avoids requesting reasoning. `preserve` keeps the session's thinking level.
- Backend availability is evaluated when the decision is made. Mid-turn failures surface as stream errors; the next automatic **retry** re-enters the router, which switches backends on overflow/overload signatures (see [Routing decision order](#routing-decision-order)).
- The router does not evaluate answer quality or test outcomes after a turn starts.
- Artificial Analysis benchmark data can be up to 7 days old (cache TTL). Not every model in the Pi registry has an AA match — unmatched models get no benchmark columns. Benchmark scores are third-party estimates and may not reflect every provider's specific hosting configuration.

## Development

Node 22 or newer is required (`engines.node`). `.nvmrc` pins the version CI and development use — run `nvm use` to match it.

```sh
nvm use            # or any Node >=22
npm install
npx tsc --noEmit   # typecheck (resolves pi packages via tsconfig paths)
npx vitest run     # unit tests (classifier, route resolver, config, stream contract)
```

The typecheck/tests resolve `@earendil-works/pi-ai` / `@earendil-works/pi-coding-agent` from the devDependency install in `node_modules/` (same on CI — see `.github/workflows/test.yml`); override with `PI_PACKAGE_DIR` to test against a different pi install.
