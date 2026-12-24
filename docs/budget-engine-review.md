# Adaptive, Low-Friction Budgeting Engine

> **Replaced for building.** What gets built is in `docs/specs/2026-12-24-envelopes/` and `packages/core/design/budgeting.md`. This is kept for its reasoning.
## Original Architecture and Consolidated Architecture Review

**Document status:** Working architecture baseline  
**Source discussion:** December 13, 2026  
**Purpose:** Preserve the original budget-engine direction, the subsequent architecture review, and the decisions made during the review in one document.

> **Provenance note:** This document reconstructs the original brief, *Product & Architecture Brief: Adaptive, Low-Friction Budgeting Engine*, from the available discussion record and combines it with the architecture review and later clarifications. The original brief's full verbatim PostgreSQL DDL was not available in the recovered material. Accordingly, the original-design section preserves its documented concepts and intent rather than pretending to reproduce unseen SQL. The review section distinguishes recommendations from decisions subsequently accepted.

---

# Part I — Original Product and Architecture Brief

## 1. Product vision

Build an adaptive, low-friction budgeting engine that helps a household understand and control how its money is allocated without requiring constant manual budget maintenance.

The engine should make budgeting understandable through a small number of durable concepts:

- **Accounts** represent where financial assets and liabilities exist.
- **Transactions** represent real-world financial activity.
- **Categories** describe the purpose of spending and support reporting.
- **Buckets** represent the household's budget allocations and spending capacity.
- **Cadences** define how budget targets and periods recur.
- **Vibe / pacing** communicates how the household is progressing against its plan in an accessible, timely way.

The system should support both structured budgeting and a more adaptive experience. Users should not have to become accounting experts or continually move individual transactions between arbitrary budget containers.

## 2. Product pillars

### 2.1 Low-friction budgeting

The system should reduce the amount of routine maintenance required to keep a budget useful. It should make sensible defaults, reuse established household behavior, and present the few decisions that genuinely require user input.

### 2.2 Buckets as the budgeting primitive

Buckets are the primary budgeting construct. They represent the household's intended allocation of money for purposes such as:

- recurring bills and obligations;
- ordinary variable spending;
- savings goals and planned purchases;
- reserves and emergency funds;
- irregular or annual expenses.

A bucket has a purpose, a balance or allocation state, and potentially a target and cadence. The user should be able to understand what money is intended for and how much capacity remains.

### 2.3 Categories as spending classification

Categories classify what a transaction was for. They support transaction organization, reports, trends, and analysis.

Categories and buckets are related, but they are not interchangeable concepts: category is descriptive; bucket is budgetary.

### 2.4 Cadence-aware targets

Budget expectations may recur on different schedules. The architecture should support a cadence associated with a bucket or target, rather than assuming every budget item is monthly.

Examples include monthly bills, weekly or biweekly spending, annual expenses, and items without a fixed recurring period.

### 2.5 Vibe / pacing

Vibe is the user-facing pacing or safe-to-spend experience. It should translate budget and cash-flow information into a clear indication of how the household is doing, rather than requiring the user to inspect every bucket and transaction.

Vibe is a presentation and analytical layer over the underlying budget model, not a replacement for the model's accounting semantics.

### 2.6 Account roles

Accounts have roles that help the application understand their purpose in the household's finances. Examples include operating, reserve, investment, debt, and asset-oriented accounts.

An account's role should help determine how its transactions and balances participate in budgeting and reporting.

### 2.7 Transactions and splits

Transactions represent imported or manually entered financial activity. A transaction may be classified as a single category or split into multiple parts when the purchase contains more than one spending purpose.

The transaction model must preserve the relationship between the original transaction and its component splits.

## 3. Core domain concepts

### 3.1 Account

An account represents a financial account or balance source, such as checking, savings, credit card, brokerage, loan, or other asset/liability.

The account model should support:

- account identity and display metadata;
- account role;
- institution/provider association where applicable;
- account type and normal balance semantics;
- inclusion or exclusion from budget calculations;
- active/archived lifecycle;
- transaction association.

### 3.2 Transaction

A transaction is the household's record of financial activity.

Core concepts include:

- transaction date and, where available, posted date;
- amount and currency;
- description supplied by the financial institution or entered by the user;
- associated account;
- payee/merchant interpretation;
- category assignment;
- optional split detail;
- transfer identification;
- memo and review/approval state;
- provider identity and import metadata.

Imported source facts and user interpretation should be distinguishable so that a later import does not overwrite user decisions.

### 3.3 Transaction split

A split decomposes one parent transaction into multiple component amounts. Each split represents part of the original transaction and can carry its own category and descriptive details.

A split model must enforce that the sum of its component amounts equals the parent transaction amount, subject to the application's sign and rounding conventions.

The parent transaction must not also be counted as an additional expense when its splits are used for classification or budget calculations.

### 3.4 Category

A category describes the nature or purpose of a transaction. Categories may be organized hierarchically, such as a group and a leaf category.

Examples:

- Auto & Transport → Auto Repair
- Housing → Utilities
- Food → Groceries
- Health → Pharmacy

Categories support classification and reporting. They should not be overloaded to represent reserve accounts, funding sources, or transfers between budget allocations.

### 3.5 Bucket

A bucket represents a budget allocation. It answers a different question from a category:

- Category: What was the money spent on?
- Bucket: Which budget allocation is intended to fund that spending?

Buckets may have targets, cadences, rollover behavior, and balances. Some buckets represent spending envelopes; others may represent reserves or planned allocations.

### 3.6 Cadence and budget period

A cadence describes how a target or budget period repeats. The design should not hard-code every bucket to a monthly schedule.

Potential cadence types include:

- weekly;
- biweekly;
- monthly;
- annual;
- no fixed recurring cadence.

A recurring cadence needs a well-defined anchor or schedule so that period boundaries are deterministic.

### 3.7 Vibe / pacing

Vibe summarizes the household's budget position and pace. It should use the budget engine's authoritative calculations and present an accessible interpretation of the result.

It should not silently alter transaction classification or bucket accounting.

## 4. Original conceptual relationships

The original design's central relationship is that transactions are classified, and the budget engine uses those classifications and bucket definitions to understand household spending against allocations.

The original brief included the following major areas in its notional PostgreSQL schema:

- accounts and account roles;
- transactions and transaction splits;
- categories and category hierarchy;
- buckets;
- cadence/period configuration;
- Vibe/pacing-related configuration or derived information;
- relationships connecting transactions, categories, and budget allocations.

The precise original table and column definitions are not reproduced here because the verbatim DDL was not present in the recovered source material. The review below describes the recommended refinements to those domain boundaries.

---

# Part II — Consolidated Architecture Review

## 1. Executive assessment

The original product direction is sound: buckets are the central budgeting concept, categories describe spending, transactions preserve real-world financial activity, and Vibe provides an accessible pacing layer.

The main architectural risk is allowing these concepts to collapse into one another. In particular, financial transactions and budget allocations are different kinds of facts. The system should not make a single transaction/category/bucket structure carry both responsibilities.

The recommended architecture preserves the product's conceptual simplicity while making the underlying accounting behavior explicit, auditable, and deterministic.

## 2. Categories and buckets: keep the model simple

A category describes what a transaction was for. A bucket describes which budget allocation is intended to fund that spending.

The recommended rule is:

- Each category maps to exactly one default bucket.
- A transaction that contains multiple kinds of spending is represented by transaction splits.
- Each split has its own category.
- Each split's category determines the bucket through the category-to-bucket mapping.
- Avoid a many-to-many category/bucket relationship.
- Avoid routine per-transaction bucket overrides.

A many-to-many mapping would introduce complexity throughout transaction editing, categorization, reporting, and the user experience without a corresponding benefit.

### 2.1 Splits handle mixed-purpose purchases

If a purchase contains groceries and household supplies, the transaction is split into the appropriate component amounts. Each split receives its own category, and each category maps to its default bucket.

The split amounts must sum to the parent transaction amount. The parent must not be double-counted.

### 2.2 Bucket changes are allocation changes, not recategorization

If the user wants a purchase to be funded from a different budget allocation, the normal operation should be to move allocation between buckets—not to change the transaction's category or assign an ad hoc bucket override to the transaction.

This keeps the meaning of the transaction stable and makes the budget adjustment explicit.

## 3. Emergency funds are reserves, not spending categories

An Emergency Fund is a funding reserve, not a spending category.

Example:

1. A car repair occurs.
2. The expense is categorized as Auto Repair.
3. Auto Repair maps to the Car Fund bucket.
4. If Car Fund does not have enough allocated money, the user transfers allocation from Emergency Fund to Car Fund.
5. The repair is recorded normally and charged against Car Fund.

The movement from Emergency Fund to Car Fund is not a purchase, expense, or bank-account transfer. It is a movement of budget allocation.

This distinction is important both in the domain model and in the user experience. The user should not have to create an artificial “Emergency Fund” spending category to make the numbers work.

## 4. Maintain separate financial and bucket-allocation ledgers

Financial transactions and budget allocations are related, but they are not the same ledger.

### 4.1 Financial transaction ledger

The financial transaction ledger records what happened in the real world:

- purchases;
- deposits and income;
- payments;
- refunds;
- account-to-account transfers;
- other imported or manually recorded account activity.

It is authoritative for actual account activity.

### 4.2 Bucket-allocation ledger

Maintain a separate, auditable ledger for bucket balances and allocations.

It should represent events such as:

- opening balance;
- new allocation/funding;
- transfer into a bucket;
- transfer out of a bucket;
- spending attributed to a bucket;
- refund or reimbursement;
- explicit adjustment;
- reversal or correction.

A bucket-to-bucket transfer should create paired allocation entries—one out of the source bucket and one into the destination bucket—linked by a common transfer identifier.

A bucket transfer must not:

- change a financial account balance;
- create a financial transaction;
- appear as household spending;
- affect category spending reports.

Spending entries in the allocation ledger should be traceable to the originating financial transaction or transaction split.

### 4.3 Why two ledgers are necessary

The application must answer two separate questions:

1. What happened to the household's actual money? — financial transaction ledger.
2. How has the household allocated its budget? — bucket-allocation ledger.

Do not make one transaction table represent both realities.

## 5. Bucket funding, targets, periods, and rollover

The original `funding_source` concept appears to combine dimensions that should be separated.

At minimum, distinguish:

- **Target/allocation method:** fixed target, percentage, residual, or no target.
- **Funding behavior:** whether the bucket represents an actually funded envelope or a planning-only target.

A target is not necessarily money that has been funded. The interface and calculations must not imply that an unfunded planning target is available to spend.

### 5.1 Explicit periods

A budget period should have deterministic boundaries and enough information to explain its result:

- cadence;
- anchor or schedule;
- start and end dates;
- target for the period;
- opening allocation;
- funding during the period;
- spending;
- closing balance.

Support only cadences the product can explain and calculate correctly. Weekly, biweekly, monthly, annual, and no-fixed-period are reasonable candidates.

Biweekly must have a defined anchor. It must not be assumed to mean the same thing as a user's pay schedule.

### 5.2 Rollover is a policy, not merely a boolean

Potential rollover policies include:

- no rollover;
- unlimited rollover;
- capped positive rollover;
- positive-only rollover;
- carry a deficit forward.

The chosen policy should be explicit and testable.

Changing a bucket's target, cadence, or rollover policy must not rewrite the meaning of historical periods. Preserve historical results and make configuration changes effective according to a defined boundary.

## 6. Vibe / Safe-to-Spend must be deterministic

Treat Vibe or Safe-to-Spend as an analytical/pacing capability, not as another bucket type and not as an AI decision.

Its calculation should be deterministic, explainable, and testable. It may consider:

- available cash;
- expected income;
- fixed commitments;
- funded allocations;
- discretionary spending;
- historical patterns;
- planned exceptional purchases.

Keep the calculation separate from any optional AI-generated explanation.

Do not automatically classify every unusual transaction as a one-off or exclude it from spending analysis. Distinguish ordinary lifestyle spending, planned exceptional spending, capital purchases, transfers, investments, and reimbursements. Statistical outlier detection must not silently change transaction meaning.

## 7. Account roles and budget scope are separate dimensions

The account model should distinguish what an account is from whether it participates in the household budget.

Preserve useful account roles, such as:

- operating;
- reserve;
- investment;
- debt;
- asset.

Define budget scope separately, for example:

- on-budget;
- tracking-only.

Validate combinations so they remain understandable.

Examples:

- Checking and savings accounts are generally on-budget.
- Credit cards are liabilities but normally participate in the budget.
- Brokerage and investment accounts are generally tracking-only.
- Internal investment trades and reinvested dividends are not household spending.
- A transfer from checking to a tracking-only brokerage account is a transfer across the budget boundary, not an expense.

If private and shared household accounts are supported, model visibility explicitly (for example private, shared, or shared-balance-only) and enforce it in domain queries and aggregates, not only in the UI.

## 8. Transfers must be first-class domain behavior

Transfer detection and pairing should be explicit.

A simple `transfer_pair_id` may not be enough to represent:

- partial matches;
- split transfers;
- reversals;
- transfers whose two sides arrive at different times;
- transfers across the on-budget/tracking-only boundary.

Credit-card purchases should normally be categorized as spending when the purchase occurs. Paying the credit-card bill is a liability payment/transfer, not a second expense.

The same principle applies to transfers between accounts owned by the household.

## 9. Import, reconciliation, and transaction lifecycle

A reliable transaction lifecycle is a prerequisite for correct budgeting.

The import architecture should account for:

- stable provider transaction identifiers and account/provider identity;
- import timestamps and source metadata;
- deduplication and changed-transaction detection;
- pending-to-posted reconciliation without duplicate transactions;
- provider-side deletions, reversals, and corrections;
- refunds and partial refunds;
- distinct transaction date and posted date;
- a defined date for cash-flow and budget-period attribution;
- a clear policy for whether pending transactions affect available budget.

Keep provider-owned imported facts separate from user-owned interpretation. Import refreshes must not overwrite user corrections.

## 10. Classification, review, and allocation are distinct states

Do not collapse classification result, user review state, and budget allocation state into a single `approved` flag.

The user experience should support:

- new transactions appearing promptly;
- high-confidence suggestions being prefilled but remaining visibly unreviewed until accepted;
- low-confidence or ambiguous transactions being easy to correct;
- explicit, reversible bulk approval;
- allocation state being tracked independently from classification and review.

AI or statistical classification is optional. Deterministic matching against approved household history and user rules should be the baseline. More sophisticated classification should be justified by measured improvements.

## 11. Payees and aliases

Payee identity should be modeled separately from raw bank descriptions and transaction category.

A canonical payee can have multiple aliases or observed description forms. Matching and cleanup should preserve the original provider description while allowing the user-facing payee name to be normalized.

The system should support:

- canonical payees;
- aliases/normalized merchant strings;
- deterministic matching rules;
- user correction and review;
- provenance for learned or inferred mappings.

Do not assume that merchant identity determines category. The same merchant can represent different spending purposes.

## 12. Historical integrity and deletion behavior

Avoid cascading deletion of financial history when a user removes an account, category, bucket, or payee from active use.

Recommendations:

- prefer archive/soft-delete or restrictive deletion rules for accounts and classification/budget configuration;
- retain enough historical information to understand old transactions and budget periods;
- make category reassignment an explicit migration of affected transactions;
- do not let deleting a configuration row silently delete or corrupt financial history;
- keep audit/event history consistent with lifecycle decisions.

Historical meaning must survive configuration changes.

## 13. Deterministic calculations and testability

Budget calculations should be pure, deterministic domain logic wherever possible.

Prioritize tests for:

1. Category-to-default-bucket mapping.
2. Split amounts summing to parent transaction amounts.
3. No double-counting of parent transactions and splits.
4. Bucket transfers changing allocation balances but not financial balances or spending totals.
5. Spending allocation entries reconciling to categorized transaction amounts/splits.
6. Period boundary and cadence calculations.
7. Rollover policy behavior.
8. Historical stability after target/cadence/rollover changes.
9. Pending-to-posted reconciliation.
10. Refunds, reversals, and transfer handling.
11. Credit-card purchase and payment behavior.
12. On-budget versus tracking-only account behavior.

AI may explain results, but it should not be responsible for calculating authoritative balances or pacing.

---

# Part III — Revised Architectural Direction

## 1. Conceptual flow

```text
Financial Data Sources
  └── Provider adapters / manual entry
      └── Import, deduplication, reconciliation
          └── Financial transaction records
              ├── Raw provider facts
              └── User-owned interpretation
                  ├── Payee resolution and aliases
                  ├── Category classification
                  ├── Transaction splits
                  └── Transfer detection / pairing
                      └── Financial Transaction Ledger
                          ├── Account balances and cash flow
                          ├── Category reporting
                          └── Category → one default Bucket
                              └── Bucket Allocation Ledger
                                  ├── Opening balances
                                  ├── Funding / allocation
                                  ├── Bucket-to-bucket transfers
                                  ├── Spending / refunds / adjustments
                                  └── Period and rollover calculations
                                      └── Budget analytics
                                          └── Vibe / Safe-to-Spend
```

## 2. Responsibility boundaries

| Concern | Authoritative responsibility |
|---|---|
| Actual financial activity | Financial transaction ledger |
| Imported source facts | Provider/import layer |
| Payee identity | Payee and alias model |
| Spending purpose | Category and transaction split |
| Default budget destination | Category-to-bucket mapping |
| Budget funding and balances | Bucket-allocation ledger |
| Budget schedule | Cadence and period model |
| Carry-forward behavior | Explicit rollover policy |
| Household pacing | Deterministic Vibe/Safe-to-Spend calculation |
| AI assistance | Optional suggestions/explanations; not authoritative accounting |

## 3. Core invariants

1. A category describes spending; a bucket describes a budget allocation.
2. Each category maps to one default bucket.
3. Splits represent multiple spending purposes within one transaction.
4. Split amounts reconcile to the parent transaction amount.
5. The parent transaction is not double-counted when splits are used.
6. Emergency Fund is a reserve bucket, not a spending category.
7. Bucket-to-bucket transfers move allocation, not actual money.
8. Bucket transfers are not expenses and do not change bank balances.
9. Spending is recorded once in the financial ledger and attributed to a bucket through the allocation model.
10. Targets and funded balances are not interchangeable.
11. Cadence and period boundaries are deterministic.
12. Rollover policy is explicit.
13. Historical period results survive later configuration changes.
14. Account role and budget scope are separate concepts.
15. Provider facts and user interpretation remain distinguishable.
16. Classification, review, and allocation states remain separate.
17. Vibe is a deterministic calculation, not an AI-generated accounting result.
18. Historical financial and budget records are not destroyed by routine configuration deletion.

---

# Part IV — Decisions and Remaining Questions

## 1. Decisions established in the discussion

| Topic | Decision |
|---|---|
| Category-to-bucket relationship | One default bucket per category |
| Categories mapped to multiple buckets | Rejected as unnecessary complexity |
| Mixed-purpose purchases | Use transaction splits |
| Per-transaction bucket overrides | Avoid as a normal workflow |
| Emergency Fund | Reserve/funding bucket, not a spending category |
| Moving money between budget purposes | Explicit bucket allocation transfer |
| Bucket transfer semantics | Not a bank transfer, not spending, and does not affect account balances |
| Financial versus budget accounting | Separate financial transaction and bucket-allocation ledgers |
| AI role in accounting | AI must not be authoritative for financial or budget calculations |

## 2. Questions that still need explicit product decisions

1. Which cadence types are required for the first release?
2. What is the exact anchor model for weekly and biweekly periods?
3. Which rollover policies are required initially?
4. Are bucket targets always funded envelopes, or can they also be planning-only targets?
5. How should pending transactions affect available budget?
6. Which transaction date controls budget-period attribution?
7. How should refunds and partial refunds affect prior-period and current-period bucket balances?
8. What is the precise behavior when a category's default bucket changes?
9. What historical snapshotting is required when bucket cadence, target, or rollover policy changes?
10. Which account roles and budget-scope combinations are supported?
11. What visibility modes are required for private/shared household accounts?
12. What inputs and explanatory breakdowns should Vibe expose?

---

# Part V — Recommended Implementation Sequence

1. **Confirm domain semantics.** Finalize category-to-bucket mapping, split invariants, reserve behavior, and transfer semantics.
2. **Define the two ledgers.** Specify the financial transaction model and bucket-allocation event model, including reversals and reconciliation.
3. **Define periods and rollover.** Establish cadence anchors, period boundaries, target/funding distinctions, and rollover policies before building dependent UI.
4. **Harden transaction lifecycle.** Confirm import identity, deduplication, pending/posted reconciliation, refunds, transfers, and preservation of user edits.
5. **Implement deterministic budget calculations.** Build pure functions for bucket balances, period results, rollover, and spending attribution.
6. **Implement Vibe.** Derive pacing from authoritative budget and cash-flow calculations; keep explanatory language separate from calculation.
7. **Add optional classification assistance.** Use deterministic payee/category matching first and introduce statistical or AI assistance only where it materially improves user effort or accuracy.

---

# Part VI — Architectural Recommendation

Preserve the original product vision: buckets are the user's budgeting model, categories explain spending, and Vibe makes the budget understandable without constant maintenance.

The key architectural refinement is to avoid treating the bucket as a property that can be freely attached to each transaction. Instead:

- classify the spending through categories;
- let splits represent multiple spending purposes;
- map each category to one default bucket;
- move budget allocation between buckets when the household's funding priorities change;
- maintain bucket balances in a separate allocation ledger;
- derive Vibe from deterministic, explainable budget calculations.

This gives the user a simpler interaction model while providing the engine with the accounting structure needed for correct balances, reporting, reconciliation, and historical integrity.
