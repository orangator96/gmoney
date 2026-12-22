---
description: Build the next unchecked items in BACKLOG.md through the spec → implement → review pipeline
argument-hint: "[number of items, default 2]"
---

Work through the unchecked items (`- [ ]`) in `BACKLOG.md`, top to bottom. Do $ARGUMENTS items if a number was given,
otherwise 2. For GitHub, use the REST commands in `docs/agents/pull-requests.md` (`gh api ...`); `gh pr` doesn't work in cloud sessions.

For each item:

0. Start from the latest `main` (`git fetch origin`, `git checkout main`, `git pull --rebase`) and create the item's
   branch, `feature/<short-slug>`.
1. Run the `spec-writer` agent with the item's text. It returns a folder `docs/specs/<YYYY-MM-DD>-<short-slug>/`.
2. Run the `implementer` agent with that folder.
3. Check the item off in `BACKLOG.md` (`- [x]`), commit everything on the branch with a message that names the item and the spec
   folder (ending with the attribution lines this session uses), push, and open a pull request into `main` as
   `docs/agents/pull-requests.md` says, with the spec folder linked. Not a draft: the REST API can't take one out of draft.
   Keep its number.
4. Run the `reviewer-tester` agent with that folder and the pull request number, reviewing
   `git diff origin/main...HEAD`. Post its report on the pull request.
5. On FAIL: give the report to the `implementer` agent, commit the fixes, push, and check them
   as step 5 of `docs/agents/pull-requests.md` says. A failing check counts as a FAIL. If Sonnet is stuck and Opus can't
   unblock it, stop: leave the pull request open (unmerged), don't start
   the next item, and report the reviewer's last findings.
6. On PASS: fill in the reviewer line and merge as `docs/agents/pull-requests.md` says. Then move to the next item.

Finish with one line per item: merged (with the pull request) or stopped (with why).
