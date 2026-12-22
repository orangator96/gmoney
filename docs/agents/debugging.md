# Fixing a bug

Read this only when working on a bug. Sonnet starts; Opus steps in when the cause isn't clear.

1. **Reproduce it first.** Write a test that fails because of the bug. If you can't, report what you tried instead of
   changing code on a hunch.
2. **Find the cause, then fix it.** Say in one sentence why the bug happens before editing anything. Fix the general
   rule, never one bank, file or row.
3. **Two failed attempts, then hand over.** A fresh Opus thread gets the failing test and what was ruled out, so it
   doesn't start over. Once it finds the cause, Sonnet makes the fix.
4. **Keep the test,** so the bug can't come back unnoticed.

**Straight to Opus:** wrong balances, lost or duplicated data, sign-in problems, bugs that come and go, and anything that
spans several modules.

**Where to start.** A module's own tests show which side of an interface is wrong: check what goes in and what comes out
before reading its insides.

- A matching or review problem on real data: a debug bundle (`packages/fileimport/CLAUDE.md`), opened as a household.
- A problem on a running server: [images-and-deploy.md](images-and-deploy.md).
- A bank that behaves oddly over several days: `gmoney simplefin compare` on the saved syncs.

**What helps from the user:** what they did, what they expected, and a screenshot. Ask for what's missing once.
