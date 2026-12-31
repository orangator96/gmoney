import { useContext, useEffect, useState, type ReactNode } from "react";
import { UserContext } from "./auth.ts";
import { api, money, num, type Account, type InvestmentNews, type State } from "./api.ts";
import { InvestmentNewsCard } from "./InvestmentNewsCard.tsx";
import { useCanEdit } from "./access.ts";
import { fixWord } from "./fixWords.ts";
import { SourceMark } from "./transactions/index.ts";
import { Alerts } from "./budget/Alerts.tsx";
import { useTodayBudget, type TodayBudget } from "./budget/today.ts";
import type { Navigate } from "./route.ts";
import { checkedAgainstBank, offFromBank } from "./AccountsNav.tsx";
import { daysAgo, localToday, relativeDay, showDate } from "./dates.ts";
import { importedText, mostOverdue, needsFile } from "./freshness.ts";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { Card } from "./ui/card.tsx";
import { cn } from "./ui/cn.ts";

/**
 * Today, the home screen (docs/mockups/TodayInvestments.dc.html). What needs the user now: the review queue, accounts whose
 * total doesn't agree with the bank, and how fresh each bank connection and file is. The budget's banner and
 * card come from `budget/`; the mockup's "coming up" card isn't built.
 */
export function Today(p: { state: State; news: InvestmentNews[]; review: () => void; openAccount: (id: string) => void; settings: () => void; pickFile: () => void; openBackups: () => void; /** Ask Glen's panel is open and shows him, so the greeting doesn't. */ hideGlen?: boolean; /** What is pinned here, given the budget. */ tiles?: (budget: TodayBudget) => ReactNode; seq: number; navigate: Navigate }) {
  const { state } = p;
  const now = new Date();
  const failed = state.sources.filter((s) => s.last_error);
  const canEdit = useCanEdit();
  const { budget, failed: budgetFailed, retry } = useTodayBudget(p.seq);
  return (
    <div className="tw:flex tw:max-w-[1120px] tw:flex-col tw:gap-4">
      {budgetFailed && (
        <div role="alert" className="tw:flex tw:flex-wrap tw:items-center tw:gap-3 tw:text-sm tw:text-destructive">
          Couldn't load the budget. {budgetFailed}
          <Button variant="ghost" size="control" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {budget && <Alerts view={budget.view} notices={budget.notices} canEdit={canEdit} onCover={(cover) => p.navigate({ kind: "budget", cover })} onOk={budget.ok} />}
      <header className="tw:flex tw:flex-wrap tw:items-end tw:gap-4">
        <div className="tw:flex-[1_1_320px]">
          <div className="tw:text-muted-foreground">
            {now.toLocaleDateString("en-US", { weekday: "long" })}, {showDate(localToday(now))}
          </div>
          <h1 className="tw:m-0 tw:font-display tw:text-[32px] tw:leading-10 tw:font-extrabold">Keeping an eye on your money</h1>
        </div>
        {p.hideGlen ? null : failed.length ? (
          <img className="tw:-mb-3 tw:h-[106px] tw:w-[84px] tw:object-contain" src="/glen-puzzled.svg" alt="Glen the gator, puzzled" width={84} height={106} />
        ) : (
          <img className="tw:-mb-3 tw:h-[106px] tw:w-[84px] tw:object-contain" src="/glen-wave.svg" alt="Glen the gator, waving a gold coin" width={84} height={106} />
        )}
      </header>

      <BackupFailed open={p.openBackups} />

      {!!state.reviewCounts.categoryChanges && (
        <Button variant="outline" size="control" className="tw:justify-start tw:gap-2" onClick={() => p.navigate({ kind: "settings", section: "categories" })}>
          <SourceMark source="model" />
          {num(state.reviewCounts.categoryChanges)} category {state.reviewCounts.categoryChanges === 1 ? "change" : "changes"} suggested
        </Button>
      )}

      <section className="tw:flex tw:flex-wrap tw:gap-4">
        <ReviewCard counts={state.reviewCounts} onReview={p.review} />
        <MatchCard accounts={state.accounts} openAccount={p.openAccount} />
      </section>

      {p.tiles?.(budget)}

      <InvestmentNewsCard news={p.news} openAccount={p.openAccount} />

      <ConnectionsCard state={state} now={now} settings={p.settings} pickFile={p.pickFile} />
    </div>
  );
}

/** For whoever runs the server: the last backup didn't work, until one does. */
function BackupFailed({ open }: { open: () => void }) {
  const serverOwner = !!useContext(UserContext)?.serverOwner;
  const [trouble, setTrouble] = useState<string>();
  useEffect(() => {
    if (serverOwner) api.backups().then((r) => setTrouble(r.server?.lastError ? "The last backup failed." : r.server?.incomplete ? "The last backup left a household out." : undefined), () => {});
  }, [serverOwner]);
  if (!serverOwner || !trouble) return null;
  return (
    <p className={cn(TEXT, "tw:rounded-lg tw:bg-warning-soft tw:px-4 tw:py-2 tw:text-warning")}>
      <Button variant="link" className={cn(LINK, "tw:text-warning tw:underline")} onClick={open}>
        {trouble}
      </Button>
    </p>
  );
}

/** The two cards at the top: a small heading, a large figure, a line about it. */
const HALF = "tw:flex-[1_1_320px]";
const LABEL = "tw:m-0 tw:text-[13px] tw:font-semibold tw:tracking-[.04em] tw:uppercase";
const FIGURE = "tw:font-display tw:text-[40px] tw:leading-none tw:font-extrabold";
const TEXT = "tw:m-0 tw:leading-[1.35]";
const TITLE = "tw:m-0 tw:text-[16px] tw:font-semibold";
const LIST = "tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0";
const LINE = "tw:flex tw:items-baseline tw:justify-between tw:gap-3 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:py-[5px] tw:leading-5 tw:last:border-b-0";
const LINK = "tw:text-sm tw:underline-offset-2 tw:hover:underline";

function ReviewCard({ counts, onReview }: { counts: Record<string, number>; onReview: () => void }) {
  const phone = useMedia(PHONE);
  const n = counts.toReview ?? 0;
  const parts = [
    counts.transfersToConfirm ? `${counts.transfersToConfirm} transfer${counts.transfersToConfirm === 1 ? "" : "s"} to confirm` : null,
    counts.possibleDuplicates ? `${counts.possibleDuplicates} possible duplicate${counts.possibleDuplicates === 1 ? "" : "s"}` : null,
    counts.changedByBank ? `${counts.changedByBank} changed by the bank` : null,
  ].filter(Boolean);
  return (
    <Card className={cn(HALF, "tw:border-hero tw:bg-hero tw:text-hero-foreground")}>
      <h2 className={cn(LABEL, "tw:text-hero-label")}>Needs your review</h2>
      {n > 0 ? (
        <>
          <div className={FIGURE}>
            {n.toLocaleString("en-US")} transaction{n === 1 ? "" : "s"}
          </div>
          <p className={cn(TEXT, "tw:text-hero-text")}>
            {parts.length ? `${parts.join(" · ")}. ` : ""}
            Categories are already guessed; most need one {phone ? "tap" : "keystroke"}.
          </p>
          <Button variant="gold" className="tw:mt-1 tw:self-start" onClick={onReview}>
            Review now
          </Button>
        </>
      ) : (
        <>
          <div className={FIGURE}>All caught up</div>
          <p className={cn(TEXT, "tw:text-hero-text")}>Nothing is waiting for you. New transactions show up here after the next sync.</p>
        </>
      )}
    </Card>
  );
}

/** Accounts whose posted total differs from the balance the bank last reported. Investments move with the market. */
function MatchCard({ accounts, openAccount }: { accounts: Account[]; openAccount: (id: string) => void }) {
  const checked = accounts.filter(checkedAgainstBank);
  const off = accounts.filter(offFromBank);
  // Also the ones an assistant left fixes on, whether or not they agree.
  const listed = accounts.filter((a) => offFromBank(a) || a.fixes);
  const list = listed.length > 0 && (
    <ul className={LIST}>
      {listed.map((a) => (
        <li key={a.id} className={LINE}>
          <span className="tw:flex tw:min-w-0 tw:flex-wrap tw:items-baseline tw:gap-x-2">
            <Button variant="link" className={cn(LINK, "tw:font-normal")} onClick={() => openAccount(a.id)}>
              {a.name}
            </Button>
            {!!a.fixes && (
              <span className="tw:flex tw:items-center tw:gap-1 tw:text-xs tw:font-semibold">
                <SourceMark source="model" label="Suggested fixes wait in Reconcile" />
                {fixWord(a.fixes)}
              </span>
            )}
          </span>
          {offFromBank(a) ? (
            <span className="tw:text-muted-foreground tw:tabular-nums" title={`gmoney ${money(a.posted_balance)}, bank ${money(a.bank_balance!)}`}>
              off by {money(Math.abs(a.bank_check!.difference))}
            </span>
          ) : (
            a.bank_check && <span className="tw:text-muted-foreground">agrees</span>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <Card className={HALF}>
      <h2 className={cn(LABEL, "tw:text-muted-foreground")}>Matches the bank</h2>
      {checked.length === 0 ? (
        <>
          <p className={cn(TEXT, "tw:text-secondary-foreground")}>Once a bank connection reports balances, gmoney checks every account against them here.</p>
          {list}
        </>
      ) : off.length === 0 ? (
        <>
          <div className={FIGURE}>{checked.length === 1 ? "Yes" : `All ${checked.length} accounts`}</div>
          <p className={cn(TEXT, "tw:text-secondary-foreground")}>Every account's total agrees with the balance its bank last reported.</p>
          {list}
        </>
      ) : (
        <>
          <p className={cn(TEXT, "tw:text-secondary-foreground")}>
            {off.length === 1 ? "One account doesn't" : `${off.length} accounts don't`} agree with the bank. Often it's a payment the bank counted
            before sending the transaction; it settles after the next sync or two.
          </p>
          {list}
        </>
      )}
    </Card>
  );
}

function ConnectionsCard({ state, now, settings, pickFile }: { state: State; now: Date; settings: () => void; pickFile: () => void }) {
  const canEdit = useCanEdit();
  const phone = useMedia(PHONE);
  // The status column stays straight: the name beside it is what wraps.
  const status = "tw:flex-none tw:text-right tw:whitespace-nowrap";
  // An account a connection also syncs never needs a file, so it isn't listed here (Settings still shows it).
  const files = state.fileAccounts.filter((f) => !f.synced);
  const oldest = mostOverdue(files, now);
  return (
    <Card>
      <h2 className={TITLE}>Bank connections</h2>
      {state.sources.length === 0 && files.length === 0 && <p className={cn(TEXT, "tw:text-secondary-foreground")}>No bank is connected yet, and no file has been imported.</p>}
      <ul className={LIST}>
        {state.sources.map((s) => (
          <li key={s.id} className={LINE}>
            <span className="tw:min-w-0">
              {s.name}
              {s.account_count ? ` (${s.account_count} account${s.account_count === 1 ? "" : "s"})` : ""}
            </span>
            {s.last_error ? (
              <span className={cn(status, "tw:font-semibold tw:text-warning")} title={s.last_error}>
                Needs attention
              </span>
            ) : s.last_sync_at ? (
              <span className={cn(status, daysAgo(s.last_sync_at, now) > 2 ? "tw:font-semibold tw:text-warning" : "tw:text-success")}>Synced {relativeDay(s.last_sync_at, now)}</span>
            ) : (
              <span className={cn(status, "tw:text-muted-foreground")}>Not synced yet</span>
            )}
          </li>
        ))}
        {files.map((f) => (
          <li key={f.account_id} className={LINE}>
            {phone ? (
              <span className="tw:min-w-0">
                <span className="tw:block">{f.account_name}</span>
                <span className="tw:block tw:whitespace-nowrap tw:text-muted-foreground">{f.last_through ? `File · through ${showDate(f.last_through)}` : "File"}</span>
              </span>
            ) : (
              <span className="tw:min-w-0">
                {f.account_name} · file
                {f.last_through && <span className="tw:text-muted-foreground"> · through {showDate(f.last_through)}</span>}
              </span>
            )}
            <span className={cn(status, needsFile(f, now) ? "tw:font-semibold tw:text-warning" : "tw:text-success")}>{importedText(f, now)}</span>
          </li>
        ))}
      </ul>
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-4">
        {!canEdit ? null : oldest?.download_url ? (
          <Button variant="link" className={cn(LINK, "tw:underline")} href={oldest.download_url} target="_blank" rel="noreferrer noopener">
            Download from {oldest.account_name} ↗, then drop the file here
          </Button>
        ) : oldest ? (
          <Button variant="link" className={LINK} onClick={pickFile}>
            Import a newer file for {oldest.account_name}
          </Button>
        ) : null}
        <Button variant="link" className={LINK} onClick={settings}>
          Manage connections
        </Button>
      </div>
    </Card>
  );
}
