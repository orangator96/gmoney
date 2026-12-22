// Replays every corpus scenario through the engine and prints a scorecard.
//   pnpm eval                 daily syncs, no user actions
//   pnpm eval --oracle        a careful user handles every suggestion each day
//   pnpm eval --every 3       sync every third day
//   pnpm eval --only gas      scenarios whose name contains "gas"
//   pnpm eval --detail        list the transaction ids behind each failure
import { allScenarios } from "@gmoney/corpus";
import { headline, replay } from "./index.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const every = Number(value("every") ?? 1);
const only = value("only");
const scenarios = allScenarios().filter((s) => !only || s.name.includes(only));

const rows = [];
let allGood = true;
for (const s of scenarios) {
  const r = await replay(s, { every, oracleUser: flag("oracle"), tailDays: 7 });
  const h = headline(r.score);
  const ok = h.missing + h.duplicated + h.merged + h.wrongAmount + h.wrongPending + h.leftovers + h.transferMissed + h.transferWrong + h.balanceOff + h.orderMissed + h.orderWrong === 0;
  allGood &&= ok;
  rows.push({ scenario: s.name, ok: ok ? "yes" : "NO", ...h });
  if (flag("detail") && !ok) {
    const sc = r.score;
    console.log(`\n${s.name}`);
    for (const [k, v] of Object.entries({ missing: sc.missing, duplicated: sc.duplicated, wrongAmount: sc.wrongAmount, wrongPending: sc.wrongPending, leftovers: sc.leftovers, wrongOrderMatches: sc.orders.wrong, transfersMissed: sc.transfers.missed, balances: sc.balanceMismatches })) {
      if (v.length) console.log(`  ${k}: ${v.join(", ")}`);
    }
  }
  r.ledger.db.close();
}
console.log(`\nSync every ${every} day(s)${flag("oracle") ? ", with a careful user handling suggestions" : ""}\n`);
console.table(rows);
console.log("transfers column: L = linked automatically, S = suggested for review, / = pairs expected");
console.log("orders column: charges matched to the store order items they paid for / how many should be");
console.log("dupSuggest column: right/wrong open duplicate suggestions");
process.exitCode = allGood ? 0 : 1;
