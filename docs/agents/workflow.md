# How work gets done

This applies to everyone working on the repo with Claude, in any app. A "thread" is one session doing one job.

Sonnet writes the code and draws routine mockups. Opus coordinates, makes architecture and design decisions (new layouts
included), takes escalations, and reviews risky changes. The point is to plan and check with the strongest model while the cheaper one does the typing, without paying
for context a job doesn't need.

## Pick the lane by size

| Job | How |
| --- | --- |
| Small fix or tweak in one module | Sonnet, from a short checklist. No spec |
| Several small fixes in the same module | One Sonnet thread, one branch, one pull request, one review. Then it's done |
| Large work | A new thread. A big feature is split into separate threads, each starting from the spec |
| A fix in another module | A new thread: the old one's history is no use there |
| An urgent fix | Its own thread and pull request, without waiting for a batch |
| An addition to an existing screen | Sonnet, from a checklist, copying the patterns already in the app. No mockup |
| A new screen or flow | Mockup first (Opus for a new layout, else Sonnet), the user approves it, Sonnet builds it (below) |
| Crosses modules | Opus splits it: core first, then the screen against the finished interface |
| How rows are matched or synced, or the database schema; an area marked Opus in [modules.md](modules.md) that needs design; or the user asks for a spec or plan | Spec pipeline (below) |

Before starting something that is bigger than it sounds, say so in one line ("this looks like a spec: it adds a table and
touches import") and offer the spec or the backlog. The user decides; if they say to just do it, use a checklist and the
usual checks.

**A batch** stays small: about 5 fixes or 300 changed lines, whichever comes first. Past about 400 lines reviews get less
careful. A fix that touches money, sign-in or the database gets its own pull request, or at most a couple of small companions. Don't leave
finished work unmerged at the end of a session.

Where one thread coordinates others, they message it only when done, stuck or needing a decision: progress notes cost
both sides context.

## The checklist Sonnet gets

- What the user asked for, in their words, and what they should see when it's done. Never copy their words into the repo,
  a commit or a pull request.
- The module, the files to start from and the pattern to copy.
- What must not change (the interface, a behavior next to it).
- The tests to add and run.

A fresh thread should need the root `CLAUDE.md`, one module's `CLAUDE.md`, the feature design that lists for the job and the code it's
changing, and nothing else.

## When Sonnet stops

Stop and ask for Opus, instead of guessing, for any of the reasons in the root `CLAUDE.md` ("Stay inside your module").
Hand over what you tried, what you ruled out and the failing test, so nobody starts over. An agent or a
thread reports back to whoever started it; working alone, switch the session to Opus or start a fresh one with those notes. When Opus has the answer, Sonnet makes the change.

## Mockups

- New screens and flows start as a board in `docs/mockups/` (rules in its README), approved by the user before any code.
  Sonnet draws routine ones; Opus draws new layouts and settles design decisions. Changing a mockup is much cheaper than changing finished code.
- Each board comes with a few notes: which existing components to reuse; the empty, loading and error states; how it
  works on a phone; which data it uses.
- When it's built, Sonnet takes screenshots and compares them with the board, the reviewer checks them too, and the user
  gets them with the result.

## Spec pipeline

`spec-writer` (Opus) → `implementer` (Sonnet) → `reviewer-tester`. Keep specs short and give each agent only the files it
needs. `/run-backlog` does this for the next items in `BACKLOG.md` (2 by default), one after another, at most one open at
a time.

Specs live in `docs/specs/<YYYY-MM-DD>-<short-slug>/` (`spec.md`, `tasks.md`) and stay there as the archive. Read one only when
working on that feature.

`ROADMAP.md` is for people outside the project: high level, no personal setup, no internal detail. `BACKLOG.md` holds
only the current phase.
