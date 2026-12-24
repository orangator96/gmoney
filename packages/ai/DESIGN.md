# ai design

What this module is and why. Its interface and traps: [CLAUDE.md](CLAUDE.md). What all modules share: [docs/DESIGN.md](../../docs/DESIGN.md).

Model adapters, the one runner every model call goes through, and Ask Glen. Ask Glen reads the ledger only through the MCP tools, and nothing here does more than suggest.

| Feature design | Covers |
|---|---|
| [design/foundation.md](design/foundation.md) | providers, consent, limits, the settings section and hardware check |
| [design/ask-glen.md](design/ask-glen.md) | the chat, its tools, evals and ratings |
| [design/category-guesses.md](design/category-guesses.md) | guessing categories with a model |
