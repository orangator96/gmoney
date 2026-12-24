import { useEffect, useState } from "react";
import { OWED } from "./AddAccountDialog.tsx";
import { api, money, parseMoney, type Account, type StatementCheck as Answer } from "./api.ts";
import { BAD_DATE, parseDay, showDate } from "./dates.ts";
import { DateField } from "./DateField.tsx";
import { Heading, Line } from "./reconcileParts.tsx";
import { Button } from "./ui/button.tsx";

/**
 * Whether an account's transactions add up to a paper or PDF statement: its ending date and balance are typed in. The
 * server answers; nothing is saved or changed. A card or loan is typed and shown as what is owed, without a minus.
 */
export function StatementCheck(p: { account: Account; open: (id: string) => void; heading: boolean }) {
  const owed = OWED.has(p.account.type);
  const [day, setDay] = useState("");
  const [balance, setBalance] = useState("");
  const [asked, setAsked] = useState<{ date: string; balance: number } | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A sync or an undo hands over a new account object, so the question is put again.
  useEffect(() => {
    if (!asked) return;
    let stale = false;
    api.statementCheck(p.account.id, asked.date, asked.balance).then(
      (a) => !stale && (setAnswer(a), setError(null)),
      (e) => !stale && (setAnswer(null), setError((e as Error).message)),
    );
    return () => {
      stale = true;
    };
  }, [asked, p.account]);

  const typed = (set: (v: string) => void) => (v: string) => {
    set(v);
    setAsked(null);
    setAnswer(null);
    setError(null);
  };
  // The date box writes its day out in full whenever it is left, which is no edit: only another day is.
  const typedDay = (v: string) => (day && parseDay(v) === parseDay(day) && parseDay(v) ? setDay(v) : typed(setDay)(v));
  const balanceName = owed ? "Amount owed" : "Ending balance";
  const check = () => {
    const date = parseDay(day);
    const cents = parseMoney(balance);
    if (!date) return setError(BAD_DATE);
    if (cents == null) return setError(`Enter the ${balanceName.toLowerCase()} as a number like 1,250.00.`);
    // `0 - x` rather than `-x`, so nothing owed stays 0 and not -0.
    setAsked({ date, balance: owed ? 0 - cents : cents });
  };
  const shown = (cents: number) => money(owed ? 0 - cents : cents);

  return (
    <section className="tw:flex tw:flex-col tw:gap-2">
      {p.heading && <Heading>Check a statement</Heading>}
      <form
        className="tw:flex tw:flex-col tw:gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <div className="field">
          <label htmlFor="statement-date">Statement date</label>
          <DateField id="statement-date" value={day} onText={typedDay} onBad={() => setError(BAD_DATE)} />
        </div>
        <label className="field">
          {balanceName}
          <input inputMode="decimal" value={balance} onChange={(e) => typed(setBalance)(e.target.value)} placeholder="0.00" />
        </label>
        <Button type="submit" variant="primary" size="control">
          Check
        </Button>
      </form>
      {error && (
        <p className="error-text tw:m-0" role="alert">
          {error}
        </p>
      )}
      <div role="status" className="tw:flex tw:flex-col tw:gap-2">
        {answer && (
          <p className="tw:m-0 tw:text-sm tw:font-semibold">
            {answer.status === "adds_up" && `Adds up through ${showDate(answer.date)}.`}
            {answer.status === "off" && `Off by ${money(Math.abs(answer.difference))}. gmoney adds up to ${shown(answer.total)}.`}
            {answer.status === "too_early" && (answer.startsOn ? `This account's history starts ${showDate(answer.startsOn)}.` : "No transactions yet.")}
          </p>
        )}
        {answer && answer.notCounted.length > 0 && (
          <>
            <Heading>Not counted, still uncleared</Heading>
            {answer.notCounted.map((t) => (
              <Line key={t.id} t={t} open={p.open} />
            ))}
          </>
        )}
      </div>
    </section>
  );
}
