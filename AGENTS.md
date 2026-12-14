# AGENTS.md

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `ZhangEnHao/zhihu-studio`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root plus `docs/adr/`. See `docs/agents/domain.md`.

### Before you start

Read `docs/agents/handoff.md` first: what is done, what is not, and what the user must do next.
Changing anything user-facing: read `docs/product/ui-principles.md` first.

## Rules and what enforces them

Only rules a check cannot express live here. Every row names the thing that fails when the rule is broken.

| Rule | Enforced by |
|---|---|
| Per-run state is read at use time, never captured in a per-process object (engine client, supervisor, log bus) | `src/tests/integration-run-metrics-twice.test.ts` — three consecutive runs, each must report non-zero `metrics.calls` |
| Log lines are durable while a task runs, not held in a write buffer | `src/tests/unit-logbus-flush.test.ts` — asserts the file is readable right after `append` |
| Tests run only through `pnpm test`, which rebuilds first | `package.json` — `test` runs `scripts/build.mjs` before `node --test`; `build` prunes compiled tests with no source file |
| Every wait between requests goes through the pacer, in **both** drivers | `pnpm run check:pacing` — fails on any `time.sleep` in `packs/` without an inline `# pacing-ok: <reason>` |
| Settings screen puts the single required action first and keeps jargon off the first screen | `src/tests/unit-ui-smoke.test.ts` — "设置页：先登录再谈设置" asserts card order, banned words, collapsed advanced fields |
| Settings reach the engine at process start, so changing them must restart the engine | `EngineSupervisor.restart()` called from `importCookieFromBrowser()`; `src/tests/integration-cookie-import.test.ts` covers the non-clobber half |

## Reporting to the user

The user is not a programmer and has been burned by agents claiming success before verifying.

| Rule | Enforced by |
|---|---|
| Never say "fixed" without naming the evidence (a failing-then-passing test, a log line, a measured number) | Nothing automated: `docs/agents/handoff.md` records which claims have real evidence and which do not |
| When a change touches one of two parallel paths (HTTP driver vs browser driver, package root vs `vendor/`), name both and say which was changed | `pnpm run check:pacing` catches the sleep case; the rest is review |
| Before committing, check `git status` for another session's in-flight work and keep it out of the commit | Review step; recorded in `docs/agents/handoff.md` |
