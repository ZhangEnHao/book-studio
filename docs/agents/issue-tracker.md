# Issue tracker

Repo: `ZhangEnHao/zhihu-studio`. Run `gh` from the repo root; it infers the remote.

Rules that no check can express:

- File issues only into the user's own repo. Never into `mattpocock/skills`. In a fork, run `gh repo view --json nameWithOwner` before the first `create` and confirm with the user if it is not their repo.
- Prefer GitHub native sub-issues and dependencies over text pointers. Fall back to `Part of #<n>` and `Blocked by: #<n>` when unavailable. A ticket is unblocked only when every blocker is closed.
- PRs are not a request surface for this repo.

`gh` flags differ across versions. Read `gh help issue`, `gh help issue edit`, and `gh help api` at use time instead of copying recipes from here.
