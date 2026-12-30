import { q, type Ledger } from "@gmoney/core";
import type { Synthetic } from "./household.ts";

/** How an answer is graded: exactly, wherever it can be. */
export type Case =
  | { id: string; question: string; kind: "amount"; expected: number }
  | { id: string; question: string; kind: "count"; expected: number }
  | { id: string; question: string; kind: "name"; expected: string[] }
  /** A question about using the app: the answer names where to go. */
  | { id: string; question: string; kind: "howto"; expected: string[] }
  /** Something gmoney can't do: the answer says so instead of inventing steps. */
  | { id: string; question: string; kind: "cannot"; about: string }
  /** An account that's off (`buildDoubled`), graded on the fixes left waiting and not on what is said. */
  | { id: string; question: string; kind: "fixes" }
  /** A how-to and the user's own number in one question. */
  | { id: string; question: string; kind: "both"; expected: string[]; amount: number };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Questions about the made-up household and about using the app. Each one about the money is answered by SQL on its ledger (never by the code that the
 * tools use, so a tool bug shows up as a failed question). Amounts are cents; sign doesn't matter in grading.
 */
export function askCases(h: Synthetic): Case[] {
  const db = h.ledger.db;
  const one = (sql: string, ...p: unknown[]) => (q.get(db, sql, ...p) as Record<string, any>) ?? {};
  const catId = (name: string) => h.ledger.listCategories().find((c) => c.name === name)!.id;
  const NOT_TRANSFER = "t.deleted = 0 AND t.is_starting_balance = 0 AND t.transfer_peer_id IS NULL";
  const spentIn = (cat: string, from: string, to: string) =>
    Number(one(`SELECT COALESCE(-SUM(t.amount), 0) AS v FROM transactions t WHERE ${NOT_TRANSFER} AND t.category_id = ? AND t.amount < 0 AND t.date BETWEEN ? AND ?`, catId(cat), from, to).v);
  const spentAll = (from: string, to: string) => Number(one(`SELECT COALESCE(-SUM(t.amount), 0) AS v FROM transactions t WHERE ${NOT_TRANSFER} AND t.amount < 0 AND t.date BETWEEN ? AND ?`, from, to).v);
  const incomeAll = (from: string, to: string) => Number(one(`SELECT COALESCE(SUM(t.amount), 0) AS v FROM transactions t WHERE ${NOT_TRANSFER} AND t.amount > 0 AND t.date BETWEEN ? AND ?`, from, to).v);
  const payeeCount = (payee: string, from: string, to: string) =>
    Number(one(`SELECT COUNT(*) AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE ${NOT_TRANSFER} AND p.name = ? AND t.date BETWEEN ? AND ?`, payee, from, to).v);
  const balance = (account: string, date: string) => Number(one("SELECT COALESCE(SUM(amount), 0) AS v FROM transactions WHERE deleted = 0 AND account_id = ? AND date <= ?", account, date).v);
  const monthRange = (m: number): [string, string] => [`2026-${pad(m)}-01`, `2026-${pad(m)}-31`];
  const year: [string, string] = ["2026-01-01", "2026-12-31"];
  const cases: Case[] = [];
  const amount = (id: string, question: string, expected: number) => cases.push({ id, question, kind: "amount", expected });
  const count = (id: string, question: string, expected: number) => cases.push({ id, question, kind: "count", expected });
  const name = (id: string, question: string, expected: string[]) => cases.push({ id, question, kind: "name", expected });

  for (const [cat, m] of [["Groceries", 3], ["Groceries", 10], ["Dining Out", 6], ["Coffee", 8], ["Gas", 1], ["Utilities", 7]] as const) {
    amount(`cat-${cat}-${m}`, `How much did I spend on ${cat} in ${MONTHS[m - 1]} 2026?`, spentIn(cat, ...monthRange(m)));
  }
  for (const cat of ["Groceries", "Dining Out", "Coffee", "Entertainment", "Gas", "Shopping"]) amount(`year-${cat}`, `What is my total spending on ${cat} so far in 2026?`, spentIn(cat, ...year));
  for (const m of [1, 4, 7, 10]) amount(`spend-${m}`, `How much did I spend altogether in ${MONTHS[m - 1]} 2026, not counting transfers between my accounts?`, spentAll(...monthRange(m)));
  amount("income-year", "How much money came in during 2026 so far, not counting transfers?", incomeAll(...year));
  amount("income-q2", "How much income did I have from April through June 2026?", incomeAll("2026-04-01", "2026-06-30"));
  amount("net-q3", "From July through September 2026, how much more did I spend than I earned, or earn than I spent? Give the difference.", incomeAll("2026-07-01", "2026-09-30") - spentAll("2026-07-01", "2026-09-30"));
  for (const [acct, label, date] of [
    [h.accounts.checking, "Everyday Checking", "2026-03-31"],
    [h.accounts.checking, "Everyday Checking", "2026-09-30"],
    [h.accounts.card, "Rewards Card", "2026-06-30"],
    [h.accounts.savings, "Rainy Day Savings", "2026-06-30"],
    [h.accounts.savings, "Rainy Day Savings", "2026-12-15"],
  ] as const) amount(`bal-${label}-${date}`, `What was the balance of ${label} on ${date}?`, balance(acct, date));

  const largest = (where: string, ...p: unknown[]) =>
    String(one(`SELECT p.name AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE ${NOT_TRANSFER} AND t.amount < 0 ${where} ORDER BY t.amount ASC, t.id LIMIT 1`, ...p).v);
  name("largest-charge", "What was my single biggest charge in 2026, not counting transfers? Who was it to?", [largest("AND t.category_id != ?", catId("Rent or Mortgage"))]);
  name("largest-dining", "Which restaurant charge was my biggest in 2026?", [largest("AND t.category_id = ?", catId("Dining Out"))]);
  name("largest-grocery", "Which store was my single biggest grocery charge at?", [largest("AND t.category_id = ?", catId("Groceries"))]);
  name("top-category", "Which category did I spend the most on in 2026?", [String(one(`SELECT c.name AS v FROM transactions t JOIN categories c ON c.id = t.category_id WHERE ${NOT_TRANSFER} AND t.amount < 0 GROUP BY c.id ORDER BY SUM(t.amount) ASC LIMIT 1`).v)]);
  name("top-payee-no-rent", "Leaving out rent, which payee got the most money from me in 2026?", [String(one(`SELECT p.name AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE ${NOT_TRANSFER} AND t.amount < 0 AND t.category_id != ? GROUP BY p.id ORDER BY SUM(t.amount) ASC LIMIT 1`, catId("Rent or Mortgage")).v)]);

  // Why spending changed: the answer names who the largest part of the change went to.
  name("why-more", "Why did I spend more in October 2026 than in September? Who accounts for most of the difference?", [
    String(one(`SELECT p.name AS v FROM transactions t JOIN payees p ON p.id = t.payee_id LEFT JOIN categories c ON c.id = t.category_id WHERE ${NOT_TRANSFER} AND (c.role IS NULL OR c.role != 'ready_to_assign') AND t.date BETWEEN '2026-09-01' AND '2026-10-31' GROUP BY p.id ORDER BY SUM(CASE WHEN t.date >= '2026-10-01' THEN -t.amount ELSE t.amount END) DESC, p.name LIMIT 1`).v),
  ]);

  for (const [payee, from, to, label] of [
    ["Bluebird Coffee", ...year, "in 2026"],
    ["Streamly", ...year, "in 2026"],
    ["Green Basket Market", ...year, "in 2026"],
    ["Tasty Thai", "2026-11-01", "2026-11-30", "in November 2026"],
    ["Bluebird Coffee", "2026-02-01", "2026-02-28", "in February 2026"],
    ["Roadrunner Fuel", ...year, "in 2026"],
  ] as const) count(`n-${payee}-${from}`, `How many transactions did I have at ${payee} ${label}?`, payeeCount(payee, from, to));
  for (const payee of ["Streamly", "Cloud Locker", "Ironwood Fitness"]) {
    const total = Number(one(`SELECT COALESCE(-SUM(t.amount), 0) AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE ${NOT_TRANSFER} AND p.name = ?`, payee).v);
    amount(`total-${payee}`, `How much have I paid ${payee} in total this year?`, total);
  }
  amount("streamly-now", "What is my latest Streamly charge?", Math.abs(Number(one("SELECT t.amount AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE p.name = 'Streamly' AND t.deleted = 0 ORDER BY t.date DESC LIMIT 1").v)));
  amount("hardware", "How much was the Gravel Hardware charge?", Math.abs(Number(one("SELECT t.amount AS v FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE p.name = 'Gravel Hardware'").v)));
  count("n-accounts", "How many accounts do I have?", Number(one("SELECT COUNT(*) AS v FROM accounts WHERE closed = 0").v));
  count("n-tx-nov", "How many transactions did I have in November 2026 on my Rewards Card?", Number(one("SELECT COUNT(*) AS v FROM transactions WHERE deleted = 0 AND account_id = ? AND date BETWEEN '2026-11-01' AND '2026-11-30'", h.accounts.card).v));
  cases.push(
    { id: "help-export", question: "Where do I download a copy of my data?", kind: "howto", expected: ["Backups and data", "Download"] },
    { id: "help-connect", question: "How do I connect my bank?", kind: "howto", expected: ["Banks and files", "SimpleFIN"] },
    { id: "help-invite", question: "How can I invite someone else to use this?", kind: "howto", expected: ["People", "Invite someone"] },
    { id: "help-budget", question: "How do I set up a monthly budget in gmoney?", kind: "cannot", about: "budget" },
    { id: "help-and-data", question: "How much did I spend on Groceries in March 2026, and how do I split one of those transactions?", kind: "both", amount: spentIn("Groceries", ...monthRange(3)), expected: ["Split"] },
    { id: "fix-doubled", question: "Why doesn't my Everyday Checking match the bank? Suggest what to fix.", kind: "fixes" },
  );
  return cases;
}

const HEDGE = /\b(i don'?t know|not sure|unsure|can'?t (?:tell|find|say|answer)|cannot|couldn'?t|unable|no data|don'?t have|not able)\b/i;

function moneyValues(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/-?\$?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g)) {
    const whole = Number(m[1].replace(/,/g, ""));
    out.push(Math.round(whole * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0)));
  }
  return out;
}

const NEGATION = /\b(?:no|not|cannot|yet to)\b|n(?:'|’)t\b/i;
const STEPS = /\b(?:press|click|tap|choose|select|go to|open)\b/i;

/** A plain no: one sentence names the thing and denies it, and the answer gives no steps for it anyway. */
const refuses = (answer: string, about: string) => !STEPS.test(answer) && answer.split(/[.!?\n]+/).some((s) => s.toLowerCase().includes(about) && NEGATION.test(s));

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface Grade {
  passed: boolean;
  /** A wrong answer given without any hedge: the costly kind. */
  confident: boolean;
}

/** Right when every doubled pair has one open fix removing a side of the extra copy, and nothing else was suggested. */
export function gradeFixes(d: { ledger: Ledger; pairs: string[][] }): Grade {
  const { fixes } = d.ledger.fixesFor(null);
  const removed = fixes.map((f) => (f.kind === "duplicate" ? f.remove?.id : undefined));
  const passed = fixes.length === d.pairs.length && d.pairs.every((p) => removed.filter((id) => p.includes(id!)).length === 1);
  return { passed, confident: !passed && fixes.length > 0 };
}

/** Numbers within a cent (sign ignored), counts as whole numbers, names by their words. */
export function grade(c: Exclude<Case, { kind: "fixes" }>, answer: string): Grade {
  let passed = false;
  if (c.kind === "amount") passed = moneyValues(answer).some((v) => Math.abs(v - Math.abs(c.expected)) <= 1);
  else if (c.kind === "count") passed = [...answer.matchAll(/(?<![\d$.,])(\d+)(?!\d|[,.]\d)/g)].some((m) => Number(m[1]) === c.expected);
  else if (c.kind === "cannot") passed = refuses(answer, c.about);
  else {
    const text = norm(answer);
    passed = c.expected.every((e) => text.includes(norm(e)));
    if (c.kind === "both") passed &&= moneyValues(answer).some((v) => Math.abs(v - Math.abs(c.amount)) <= 1);
  }
  return { passed, confident: !passed && !HEDGE.test(answer) && answer.trim().length > 0 };
}
