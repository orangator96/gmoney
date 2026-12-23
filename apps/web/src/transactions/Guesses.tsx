import { useEffect, useState } from "react";
import { api, shortCategoryLabel, categoryLabel, type Category, type GuessWay, type Tx, type WayResult } from "../api.ts";
import { Button } from "../ui/button.tsx";
import { StatusWord } from "../ui/status-word.tsx";
import { SourceMark } from "./SourceMark.tsx";

const WAYS: Record<GuessWay, { name: string; mark: string }> = {
  rule: { name: "Rule", mark: "rule" },
  inflow: { name: "Money in", mark: "inflow" },
  history: { name: "Last time", mark: "history" },
  imported: { name: "From the file", mark: "imported" },
  similar: { name: "Similar rows", mark: "similar" },
  model: { name: "Glen", mark: "model" },
  order: { name: "Store order", mark: "order" },
};

const NO_PICK: Record<NonNullable<WayResult["why"]>, string> = {
  no_match: "No match",
  no_history: "No history",
  no_suggestion: "No suggestion",
  not_asked: "Not asked",
  no_guess: "No guess",
  too_few_rows: "Too few approved rows",
  too_few_similar: "Too few similar rows",
  not_sure: "Not sure enough",
};

const percent = (share = 0) => `${Math.round(share * 100)}%`;

/**
 * "Compare guesses" (docs/mockups/GuessCompare.dc.html): what each way of guessing picks for this row and which one
 * was used. Closed until asked for, and it changes nothing. The panel gives it the row's id as its key, so another
 * row starts closed.
 */
export function Guesses({ t, categories }: { t: Tx; categories: Category[] }) {
  const [open, setOpen] = useState(false);
  const [guesses, setGuesses] = useState<WayResult[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(false);
    api
      .transactionGuesses(t.id)
      .then((r) => live && setGuesses(r.guesses))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [open, t.id, t.version]);

  if (!open)
    return (
      <Button variant="link" className="tw:self-start" aria-expanded={false} onClick={() => setOpen(true)}>
        Compare guesses
      </Button>
    );

  const quiet = "tw:text-muted-foreground";
  const small = "tw:text-xs tw:text-muted-foreground";
  const category = (id: string | null | undefined) => categories.find((c) => c.id === id);
  const label = (id: string | null | undefined) => {
    const c = category(id);
    return c ? shortCategoryLabel(c) : "Uncategorized";
  };

  return (
    <section aria-label="Guesses" className="tw:flex tw:flex-col tw:gap-1 tw:rounded-lg tw:border tw:border-border tw:bg-background tw:p-3">
      <h3 className="tw:m-0 tw:text-xs tw:font-semibold tw:text-muted-foreground">Guesses</h3>
      {failed && <p className={`tw:m-0 ${quiet}`}>Couldn't load the guesses</p>}
      {!failed && !guesses && <p className={`tw:m-0 ${quiet}`}>Loading…</p>}
      {!failed &&
        guesses?.map((g) => {
          const pick = category(g.categoryId);
          const d = g.detail;
          const second =
            g.why === "too_few_rows" || g.why === "too_few_similar"
              ? `${d?.have} of ${d?.need}`
              : g.why === "not_sure"
                ? `${label(d?.categoryId)} ${percent(d?.confidence)}, needs ${percent(d?.need)}`
                : g.way === "similar" && g.categoryId
                  ? `${percent(g.confidence)}, ${g.similarCount} rows`
                  : null;
          // The way that was used would pick something else today: say what the row has.
          const was = g.used && g.categoryId !== t.category_id ? `Was ${label(t.category_id)}` : null;
          return (
            <div key={g.way} data-way={g.way} className="tw:flex tw:min-h-7 tw:items-center tw:gap-2">
              <SourceMark source={WAYS[g.way].mark} label={WAYS[g.way].name} />
              <span className={`tw:w-[88px] tw:flex-none ${quiet}`}>{WAYS[g.way].name}</span>
              <span className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col" title={was && second ? second : undefined}>
                {pick ? (
                  <span className="tw:truncate" title={was && second ? undefined : categoryLabel(pick)}>
                    {shortCategoryLabel(pick)}
                  </span>
                ) : (
                  <span className={`tw:truncate ${quiet}`}>{g.why ? NO_PICK[g.why] : "Uncategorized"}</span>
                )}
                {(was ?? second) && <span className={small}>{was ?? second}</span>}
              </span>
              {g.used && <StatusWord>Used</StatusWord>}
            </div>
          );
        })}
      <Button variant="link" className="tw:mt-1 tw:self-start" aria-expanded={true} onClick={() => setOpen(false)}>
        Hide guesses
      </Button>
    </section>
  );
}
