# AGENTS.md

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `ZhangEnHao/zhihu-studio`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root plus `docs/adr/`. See `docs/agents/domain.md`.

## Rules and what enforces them

Only rules a check cannot express live here. Every row names the thing that fails when the rule is broken.

| Rule | Enforced by |
|---|---|
| Per-run state is read at use time, never captured in a per-process object (engine client, supervisor, log bus) | `src/tests/integration-run-metrics-twice.test.ts` — three consecutive runs, each must report non-zero `metrics.calls` |
| Log lines are durable while a task runs, not held in a write buffer | `src/tests/unit-logbus-flush.test.ts` — asserts the file is readable right after `append` |
| Tests run only through `pnpm test`, which rebuilds first | `package.json` — `test` runs `scripts/build.mjs` before `node --test`; `build` prunes compiled tests with no source file |
| Pacing lives in the engine pack, not the host | `packs/zhihu-spyder/pacer.py` owns every sleep; the host has no sleep between engine calls |
