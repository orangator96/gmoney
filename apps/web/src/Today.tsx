import { money, type Account, type State } from "./api.ts";
import { useCanEdit } from "./access.ts";
import { checkedAgainstBank, offFromBank } from "./AccountsNav.tsx";
import { daysAgo, localToday, relativeDay, showDate } from "./dates.ts";
import { importedText, mostOverdue, needsFile } from "./freshness.ts";

/**
 * Today, the home screen (docs/mockups/Main.dc.html). What needs the user now: the review queue, accounts whose
 * total doesn't agree with the bank, and how fresh each bank connection and file is. The mockup's budget and
 * "coming up" cards wait for the budget engine, and "Ask about your money" for the AI features.
 */
export function Today(p: { state: State; review: () => void; openAccount: (id: string) => void; settings: () => void; pickFile: () => void; /** Ask Glen's panel is open and shows him, so the greeting doesn't. */ hideGlen?: boolean }) {
  const { state } = p;
  const now = new Date();
  const failed = state.sources.filter((s) => s.last_error);
  return (
    <div className="today">
      <header className="today-head">
        <div className="grow">
          <div className="today-date">{now.toLocaleDateString("en-US", { weekday: "long" })}, {showDate(localToday(now))}</div>
          <h1>Keeping an eye on your money</h1>
        </div>
        {p.hideGlen ? null : failed.length ? (
          <img className="today-glen" src="/glen-puzzled.svg" alt="Glen the gator, puzzled" width={84} height={106} />
        ) : (
          <img className="today-glen" src="/glen-wave.svg" alt="Glen the gator, waving a gold coin" width={84} height={106} />
        )}
      </header>

      <section className="today-row">
        <ReviewCard counts={state.reviewCounts} onReview={p.review} />
        <MatchCard accounts={state.accounts} openAccount={p.openAccount} />
      </section>

      <section className="today-row">
        <ConnectionsCard state={state} now={now} settings={p.settings} pickFile={p.pickFile} />
      </section>
    </div>
  );
}

function ReviewCard({ counts, onReview }: { counts: Record<string, number>; onReview: () => void }) {
  const n = counts.toReview ?? 0;
  const parts = [
    counts.transfersToConfirm ? `${counts.transfersToConfirm} transfer${counts.transfersToConfirm === 1 ? "" : "s"} to confirm` : null,
    counts.possibleDuplicates ? `${counts.possibleDuplicates} possible duplicate${counts.possibleDuplicates === 1 ? "" : "s"}` : null,
    counts.changedByBank ? `${counts.changedByBank} changed by the bank` : null,
  ].filter(Boolean);
  return (
    <div className="today-card review">
      <h2 className="label">Needs your review</h2>
      {n > 0 ? (
        <>
          <div className="big">
            {n.toLocaleString("en-US")} transaction{n === 1 ? "" : "s"}
          </div>
          <p>
            {parts.length ? `${parts.join(" · ")}. ` : ""}
            Categories are already guessed; most need one keystroke.
          </p>
          <button className="gold" onClick={onReview}>
            Review now
          </button>
        </>
      ) : (
        <>
          <div className="big">All caught up</div>
          <p>Nothing is waiting for you. New transactions show up here after the next sync.</p>
        </>
      )}
    </div>
  );
}

/** Accounts whose posted total differs from the balance the bank last reported. Investments move with the market. */
function MatchCard({ accounts, openAccount }: { accounts: Account[]; openAccount: (id: string) => void }) {
  const checked = accounts.filter(checkedAgainstBank);
  const off = accounts.filter(offFromBank);
  return (
    <div className="today-card">
      <h2 className="label">Matches the bank</h2>
      {checked.length === 0 ? (
        <p>Once a bank connection reports balances, gmoney checks every account against them here.</p>
      ) : off.length === 0 ? (
        <>
          <div className="big">{checked.length === 1 ? "Yes" : `All ${checked.length} accounts`}</div>
          <p>Every account's total agrees with the balance its bank last reported.</p>
        </>
      ) : (
        <>
          <p>
            {off.length === 1 ? "One account doesn't" : `${off.length} accounts don't`} agree with the bank. Often it's a payment the bank counted
            before sending the transaction; it settles after the next sync or two.
          </p>
          <ul className="today-list">
            {off.map((a) => (
              <li key={a.id}>
                <button className="link" onClick={() => openAccount(a.id)}>
                  {a.name}
                </button>
                <span className="muted" title={`gmoney ${money(a.posted_balance)}, bank ${money(a.bank_balance!)}`}>
                  off by {money(Math.abs(a.posted_balance - a.bank_balance!))}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ConnectionsCard({ state, now, settings, pickFile }: { state: State; now: Date; settings: () => void; pickFile: () => void }) {
  const canEdit = useCanEdit();
  // An account a connection also syncs never needs a file, so it isn't listed here (Settings still shows it).
  const files = state.fileAccounts.filter((f) => !f.synced);
  const oldest = mostOverdue(files, now);
  return (
    <div className="today-card wide">
      <h2>Bank connections</h2>
      {state.sources.length === 0 && files.length === 0 && <p>No bank is connected yet, and no file has been imported.</p>}
      <ul className="today-list">
        {state.sources.map((s) => (
          <li key={s.id}>
            <span>
              {s.name}
              {s.account_count ? ` (${s.account_count} account${s.account_count === 1 ? "" : "s"})` : ""}
            </span>
            {s.last_error ? (
              <span className="warn" title={s.last_error}>
                Last sync failed
              </span>
            ) : s.last_sync_at ? (
              <span className={daysAgo(s.last_sync_at, now) > 2 ? "warn" : "good"}>Synced {relativeDay(s.last_sync_at, now)}</span>
            ) : (
              <span className="muted">Not synced yet</span>
            )}
          </li>
        ))}
        {files.map((f) => (
          <li key={f.account_id}>
            <span>
              {f.account_name} · file
              {f.last_through && <span className="muted"> · through {showDate(f.last_through)}</span>}
            </span>
            <span className={needsFile(f, now) ? "warn" : "good"}>{importedText(f, now)}</span>
          </li>
        ))}
      </ul>
      <div className="today-actions">
        {!canEdit ? null : oldest?.download_url ? (
          <a href={oldest.download_url} target="_blank" rel="noreferrer noopener">
            Download from {oldest.account_name} ↗, then drop the file here
          </a>
        ) : oldest ? (
          <button className="link" onClick={pickFile}>
            Import a newer file for {oldest.account_name}
          </button>
        ) : null}
        <button className="link" onClick={settings}>
          Manage connections
        </button>
      </div>
    </div>
  );
}

