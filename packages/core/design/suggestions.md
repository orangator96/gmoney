# core: suggestions (proposals)

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## Rules and traps

**Look-alike payees and proposals**
- An import that creates a payee close to an existing one writes a `payee_merge` proposal (`lookalike.ts`, no model). `mergePayees`
  is one undoable action.
- Assistants write only through `proposer` and the internal `proposeSuggestions`, into `proposals`, never a user-owned field.
  Approving the row accepts what's proposed (`approve` applies an open split first); choosing otherwise supersedes it. A rule idea has
  no transaction and is accepted through `acceptProposal`.
- `applyChanges` (`bulk-edit.ts`) is the one undoable action behind Ask Glen's bulk changes.

**Suggestion caps** (`overLimit`, `PROPOSAL_LIMITS`): an assistant's are per origin, per household and per day. gmoney's own
features (origin `feature`) have one larger cap on open ones, no daily cap, and don't count toward the household's, since
a first run over waiting rows is large. Anything that lists open suggestions has to hold the sum of both caps.
