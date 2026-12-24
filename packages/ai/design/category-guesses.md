# ai: category guesses from a model

How it works now. Overview of the module: [../DESIGN.md](../DESIGN.md).

## How it works

Category guesses from a model (`docs/specs/2026-12-23-model-category-guesses/`): for rows no built-in way could answer, a model the person
picked proposes a category. It follows Ask Glen's provider and model unless given its own, consent stays per feature, and
rows alike are asked as one question. The answers are ordinary proposals from the origin `feature`, with caps of their
own. Migration 27 adds `ai_asked`, so a row the model had no answer for isn't paid for at every sync.

## Decided against

| Idea | Why not |
|---|---|
| Copying Ask Glen's model when category guesses are switched on | The two would drift apart as soon as one is changed; following looks it up at each call. |
| One permission for Ask Glen and category guesses | They send different data at different times, one of them by itself. |
| A confidence limit for a model's category guess | Models state confidence badly; "none" does the job with no setting. |
| A model checking or replacing built-in guesses | Those come from the person's own choices, are free and stay at home. |
