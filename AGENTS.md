# AGENTS.md

Goal: one click produces a book. The user is not a programmer. Judge a change by whether a real run gets faster or easier.

Read before work:

- `docs/agents/handoff.md` — facts not derivable from code or tests.
- `docs/product/ui-principles.md` — before any user-facing change.
- `docs/agents/issue-tracker.md` — only when creating or reading tickets.

Issues live in `ZhangEnHao/zhihu-studio`. Never file into `mattpocock/skills`. If a `GLOSSARY.md` exists, use its terms; if a decision contradicts `docs/adr/`, say so explicitly.

Rules that no check can express:

- Say "fixed" only with evidence: a failing-then-passing test, a log line, or a measured number. Failure mode: claiming success after a build that never ran the user's data.
- When a change touches one of two parallel paths (HTTP vs browser driver, package root vs `vendor/`), name both and say which changed. Failure mode: fixing pacing in one driver while the user runs the other.
- Before committing, read `git status` and keep another session's work out. Failure mode: committing someone else's in-flight edits.
- Commit each completed change before the final reply; one change request, one commit. Failure mode: leaving verified work in the working tree and making the user ask why it was not committed.
