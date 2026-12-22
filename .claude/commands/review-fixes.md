---
description: Review a branch of small fixes to one module in a pull request, then merge it to main
argument-hint: "[branch, default the current one]"
---

A batch is several small fixes to the same module on one branch (`docs/agents/workflow.md`). Review the branch
$ARGUMENTS, or the current one if none was given. The steps, the model lines and the GitHub commands are in
`docs/agents/pull-requests.md`; follow it. `gh pr` doesn't work in cloud sessions.

1. `git fetch origin main <branch>` and list what's in it: `git log --oneline origin/main..<branch>`. If nothing, say so
   and stop. If the fixes touch more than one module, say so and suggest how to split them.
2. Merge `origin/main` into the branch and run `pnpm typecheck`. If a conflict can't be resolved with confidence, stop and
   report it.
3. Find the branch's open pull request, or open one, with one line per fix (what was asked) in the body.
4. Run the `reviewer-tester` agent on `git diff origin/main...<branch>`, with each fix's request as what
   to check against and the pull request number. Post its report.
5. On FAIL, fix what it lists, push, and check the fixes as step 5 of `docs/agents/pull-requests.md` says. If you're
   stuck, stop and report, leaving it open.
6. On PASS, fill in the reviewer line and merge, listing the fixes in the commit message. Report what shipped, one line each.
