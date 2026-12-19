# ADR-001: Retire the `fast` routing tier

**Status:** Accepted

## Context

The cheap model is sufficient for everyday tasks. A separate tier for routine work adds complexity, and provider-specific latency data is not consistently available. The initial change mapped `fast` classifications to `cheap` but still offered and configured four tiers.

## Decision

- Offer only `cheap` (`cheap-code` in generated configurations), `balanced`, and `powerful` in classifiers, tier setup, and defaults. Routine work belongs to `cheap`. Keep the old default upper bound for routine work (`0.35`), now under `cheapMax`.
- Treat a stored `routes.fast` entry as legacy configuration, not as a selectable tier. At load time, map references to the configured cheap route (including aliases), or reuse the old model and its route options as `cheap-code` if no cheap route exists. Fold the legacy heuristic range into `cheapMax`, including configs that specify `simpleMax` without defining `routes.fast`. Do not rewrite files on load.
- Approved tier setup writes the three supported routes and updates references to the previous cheap route to the approved `cheap-code` route. If a legacy `fast` route exists, its references are also updated. New classifier requests never offer `fast`; an unexpected classifier result is handled like any unsupported tier.

## Consequences

Existing users can upgrade without editing their files or having their configured cheap model overwritten at startup. Legacy rules, defaults, and fallbacks that target `fast` can use a different backend after the upgrade. Other routing priorities and compatibility checks stay the same.
