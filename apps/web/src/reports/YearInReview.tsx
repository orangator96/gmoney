import { useEffect, useRef, useState } from "react";
import { dollars, money, type Account, type ClosedAccount, type ReportSettings } from "../api.ts";
import { localToday } from "../dates.ts";
import { PHONE, useMedia } from "../layout.ts";
import type { Navigate } from "../route.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { ReportHeader } from "./common.tsx";
import { reducedMotion } from "./glide.ts";
import { accountsText } from "./labels.ts";
import { AccountsPicker } from "./Pickers.tsx";
import type { ReportList } from "./ReportTable.tsx";
import { useReport } from "./useReport.ts";
import { useYears } from "./useYears.ts";
import { MONTH_NAMES, yearCards, yearDays, type Card } from "./yearCards.ts";

const COUNT_MS = 900;
/** How far a finger moves to turn the card. */
const SWIPE = 50;

/** The amount counting up from nothing; at once with reduced motion. A screen reader gets the amount itself. */
function CountUp({ cents }: { cents: number }) {
  const [at, setAt] = useState(() => (reducedMotion() ? 1 : 0));
  useEffect(() => {
    if (reducedMotion()) return;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / COUNT_MS);
      setAt(1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return <>{dollars(at >= 1 ? cents : Math.round((cents * at) / 100) * 100)}</>;
}

/** Twelve months, below the line where a month is below zero. */
function MonthBars({ values, marked, of }: NonNullable<Card["chart"]>) {
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  const scale = 96 / (top - bottom || 1);
  const zero = 2 + top * scale;
  return (
    <svg viewBox="0 0 240 112" role="img" aria-label={`${of} by month`} className="tw:w-full">
      {values.map((v, m) => (
        <g key={m}>
          <rect x={m * 20 + 2} width={16} rx={3} y={v >= 0 ? zero - v * scale : zero} height={Math.abs(v) * scale} className="tw:fill-story-bar" opacity={marked === undefined || marked === m ? 1 : 0.4}>
            <title>{`${MONTH_NAMES[m]} ${money(v)}`}</title>
          </rect>
          <text x={m * 20 + 10} y={110} fontSize={8} textAnchor="middle" className="tw:fill-story-soft">
            {MONTH_NAMES[m]![0]}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** The words of a card that open something, inside its sentences. */
const LINKED = "tw:m-0 tw:inline tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-story-text tw:underline tw:underline-offset-2 tw:[font:inherit]";
const NAV = "tw:m-0 tw:h-9 tw:cursor-pointer tw:rounded-lg tw:border tw:border-story-soft tw:bg-transparent tw:px-4 tw:text-sm tw:font-semibold tw:text-story-text tw:pointer-coarse:h-11";

function Story({ cards, openList, covered }: { cards: Card[]; openList: (list: ReportList) => void; covered?: boolean }) {
  const [chosen, setAt] = useState(0);
  const at = Math.min(chosen, cards.length - 1);
  const card = cards[at]!;
  const last = at === cards.length - 1;
  const forward = () => setAt(last ? 0 : at + 1);
  const back = () => setAt(Math.max(0, at - 1));
  const keys = useRef({ forward, back, last });
  keys.current = { forward, back, last };
  useEffect(() => {
    if (covered) return;
    const key = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      // A field, a popover or a dialog that is open has its own use for the key.
      if ((e.target as HTMLElement).closest?.("input, textarea, select") || document.querySelector('[role="dialog"], [role="menu"], dialog[open], :popover-open')) return;
      if (e.key === "ArrowLeft") keys.current.back();
      // The arrow stops at the last card; only the button starts again.
      else if (!keys.current.last) keys.current.forward();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [covered]);
  const down = useRef<{ x: number; y: number } | null>(null);

  return (
    <div
      role="group"
      aria-label={`Card ${at + 1} of ${cards.length}`}
      className="tw:flex tw:min-h-[470px] tw:w-full tw:max-w-[520px] tw:flex-col tw:self-center tw:rounded-xl tw:bg-story tw:p-6 tw:text-story-text tw:touch-pan-y tw:max-lg:-mx-4 tw:max-lg:min-h-[calc(100dvh-13rem)] tw:max-lg:w-auto tw:max-lg:max-w-none tw:max-lg:self-stretch tw:max-lg:rounded-none"
      onPointerDown={(e) => (down.current = e.pointerType === "mouse" ? null : { x: e.clientX, y: e.clientY })}
      onPointerCancel={() => (down.current = null)}
      onPointerUp={(e) => {
        const from = down.current;
        down.current = null;
        if (!from) return;
        const [x, y] = [e.clientX - from.x, e.clientY - from.y];
        if (Math.abs(x) < SWIPE || Math.abs(x) < Math.abs(y)) return;
        if (x > 0) back();
        else if (!last) forward();
      }}
    >
      <div aria-hidden="true" className="tw:flex tw:gap-1">
        {cards.map((c, i) => (
          <span key={c.id} className={cn("tw:h-1 tw:flex-1 tw:rounded-full", i <= at ? "tw:bg-story-text" : "tw:bg-story-text/25")} />
        ))}
      </div>
      {/* A new card is a new element, so its number counts up again. */}
      <div key={card.id} className="tw:flex tw:flex-1 tw:flex-col" aria-live="polite">
        <h2 className="tw:m-0 tw:mt-4 tw:mb-1 tw:font-display tw:text-[30px] tw:leading-9 tw:font-extrabold tw:text-balance">{card.title}</h2>
        {card.cents !== undefined && (
          <button type="button" className="tw:m-0 tw:cursor-pointer tw:self-start tw:border-0 tw:bg-transparent tw:p-0 tw:font-display tw:text-story-text tw:text-[56px] tw:leading-[64px] tw:font-extrabold tw:tabular-nums" aria-label={money(card.cents)} title={money(card.cents)} onClick={() => card.open && openList(card.open)}>
            <CountUp cents={card.cents} />
          </button>
        )}
        <p className="tw:m-0 tw:text-[17px] tw:leading-6 tw:text-story-soft">
          {card.line.map((s, i) =>
            typeof s === "string" ? (
              s
            ) : (
              <button key={i} type="button" className={LINKED} onClick={() => openList(s.open)}>
                {s.text}
              </button>
            ),
          )}
        </p>
        <div className="tw:flex tw:flex-1 tw:items-center tw:justify-center tw:py-4">
          {card.chart ? <MonthBars {...card.chart} /> : <img src="/glen-wave.svg" alt="Glen the gator, waving a gold coin" width={180} />}
        </div>
      </div>
      <div className="tw:flex tw:justify-between">
        <button type="button" className={cn(NAV, at === 0 && "tw:invisible")} onClick={back}>
          Back
        </button>
        <button type="button" className={NAV} onClick={forward}>
          {last ? "Start again" : "Next"}
        </button>
      </div>
    </div>
  );
}

export function YearInReview(p: {
  settings: ReportSettings;
  /** The year chosen, else the latest that can be told. */
  year?: number;
  navigate: Navigate;
  /** Something is open over the page, so the arrow keys are its own. */
  covered?: boolean;
  seq: number;
  accounts: Account[];
  closedAccounts: ClosedAccount[];
  openList: (list: ReportList) => void;
}) {
  const phone = useMedia(PHONE);
  const today = localToday();
  const { years, failed: noYears } = useYears(p.settings.accounts, p.seq);
  const year = years && (years.includes(p.year!) ? p.year! : years[0]);
  const { report, failed, current } = useReport(year ? { accounts: p.settings.accounts, dates: yearDays(year, today), by: "month" } : null, p.seq, false, true);
  const accounts = p.settings.accounts ?? "on-budget";
  const to = (settings: ReportSettings, chosen?: number) => p.navigate({ kind: "report", report: "year", settings, year: chosen }, { replace: true });
  // Only the report of the year and accounts now asked for: another's numbers never stand under this year.
  const cards = report && current ? yearCards(report, today) : null;

  return (
    <section className="tw:flex tw:flex-col tw:gap-4">
      <ReportHeader report="year" settings={p.settings} phone={phone} navigate={p.navigate} />
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">
        {!!years?.length && (
          <select aria-label="Year" className="tw:h-9 tw:rounded-lg tw:border tw:border-input tw:bg-card tw:px-3 tw:text-sm tw:text-foreground tw:pointer-coarse:h-11" value={year} onChange={(e) => to(p.settings, Number(e.target.value))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        )}
        <AccountsPicker value={accounts} label={accountsText(accounts, p.accounts, p.closedAccounts)} accounts={p.accounts} closedAccounts={p.closedAccounts} onChange={(v) => to({ ...p.settings, accounts: v }, p.year)} className="tw:max-lg:flex-1" />
      </div>
      {(noYears || failed) && <p role="alert" className="tw:m-0 tw:text-destructive">{noYears || failed}</p>}
      {years && !years.length && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">A year needs six months of transactions</p>}
      {!noYears && !failed && (!years || (years.length > 0 && !cards)) && <p className="tw:m-0 tw:text-center tw:text-muted-foreground">Loading…</p>}
      {cards && <Story key={`${year}:${JSON.stringify(accounts)}`} cards={cards} openList={p.openList} covered={p.covered} />}
    </section>
  );
}
