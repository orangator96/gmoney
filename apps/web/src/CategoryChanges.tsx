// The category changes an assistant suggested, above the tree in Settings, Categories, and the list that reviews them
// (docs/mockups/CategoryChanges.dc.html). The server says what each change touches and which can't be used.
import { useEffect, useState } from "react";
import { useCanEdit } from "./access.ts";
import { ApiError, api, money, type CategorySetView } from "./api.ts";
import { changeWord, grouped, isTicked, stepFlags, stepWords, transactionWord } from "./categoryChanges.ts";
import { ReviewList } from "./ReviewList.tsx";
import { SourceMark } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";
import { sendUndoable } from "./undo.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;

const suggester = (o: CategorySetView["origin"]) => `Suggested by ${o.name}${o.model ? `, ${o.model}` : ""}`;

export function CategoryChanges({ seq, notify, reload }: { seq: number; notify: Notify; reload: () => Promise<void> }) {
  const canEdit = useCanEdit();
  const [open, setOpen] = useState(false);
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const [answer, setAnswer] = useState<{ view: CategorySetView | null; unticked: ReadonlySet<number> } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let stale = false;
    api.categoryChanges([...unticked]).then(
      (view) => {
        if (stale) return;
        setAnswer({ view, unticked });
        setLoadError(null);
        // Gone (dismissed or applied elsewhere): a later set waits for Review to be pressed.
        if (!view) {
          setOpen(false);
          setApplyError(null);
        }
      },
      (e) => !stale && setLoadError((e as Error).message),
    );
    return () => {
      stale = true;
    };
  }, [seq, unticked, again]);

  const view = answer?.view;
  // A newer set starts with everything ticked.
  useEffect(() => {
    setUnticked((was) => (was.size ? new Set() : was));
  }, [view?.id]);
  if (!view)
    return loadError ? (
      <p role="alert" className="tw:m-0 tw:border-b tw:border-border tw:px-3 tw:py-2 tw:text-sm tw:text-destructive">
        Couldn't load the suggested changes: {loadError}
      </p>
    ) : null;

  const pending = answer!.unticked !== unticked || busy;
  const ticked = view.steps.filter((s) => isTicked(s, unticked));
  const toggle = (n: number) => {
    setApplyError(null);
    setUnticked((was) => {
      const next = new Set(was);
      if (!next.delete(n)) next.add(n);
      return next;
    });
  };

  const send = async (cmd: Record<string, unknown>, done: string) => {
    setBusy(true);
    setApplyError(null);
    try {
      const r = await sendUndoable(cmd, done);
      setOpen(false);
      setAgain((n) => n + 1);
      await reload();
      notify(done, "done", r.undoable ? r.actionId : undefined);
    } catch (e) {
      setApplyError(e instanceof ApiError && e.status === 409 ? "Your categories changed. Check the list again." : (e as Error).message);
      setAgain((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };
  const apply = () =>
    send(
      { type: "applyCategoryChanges", id: view.id, version: view.version, basis: view.basis, leaveOut: view.steps.filter((s) => !isTicked(s, unticked)).map((s) => s.n) },
      `Applied ${changeWord(ticked.length)}`,
    );
  const distribute = view.toDistribute && view.toDistribute.now !== view.toDistribute.after ? view.toDistribute : null;

  return (
    <>
      <div className="tw:flex tw:items-center tw:justify-between tw:gap-3 tw:border-b tw:border-border tw:px-3 tw:py-2">
        <span className="tw:flex tw:items-center tw:gap-2 tw:text-sm tw:font-semibold">
          <SourceMark source="model" label={suggester(view.origin)} />
          Glen suggests {changeWord(view.steps.length)}
        </span>
        <Button variant="primary" size="control" onClick={() => setOpen(true)}>
          Review
        </Button>
      </div>
      {open && (
        <ReviewList
          title="Category changes"
          summary={view.summary}
          error={applyError ?? loadError}
          sections={grouped(view.steps).map((g) => ({
            title: g.title,
            rows: g.steps.map((s) => ({
              id: String(s.n),
              text: stepWords(s),
              count: transactionWord(s.transactions),
              reason: s.reason,
              flags: stepFlags(s),
              problem: s.problem,
              ticked: isTicked(s, unticked),
            })),
          }))}
          canEdit={canEdit}
          onToggle={(id) => toggle(Number(id))}
          footer={
            distribute && (
              <div className="tw:flex tw:justify-between tw:gap-3 tw:text-sm">
                <span>To distribute</span>
                <span className="tw:tabular-nums">
                  <span className="tw:text-muted-foreground">{money(distribute.now)} →</span> <b className="tw:font-semibold">{money(distribute.after)}</b>
                </span>
              </div>
            )
          }
          apply={{ label: `Apply ${changeWord(ticked.length)}`, disabled: pending || !ticked.length, onClick: apply }}
          dismiss={{ disabled: busy, onClick: () => send({ type: "dismissProposals", ids: [view.id] }, "Dismissed the changes") }}
          onClose={() => {
            setApplyError(null);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
