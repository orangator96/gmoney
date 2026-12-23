/** Settings → Troubleshooting: a scrubbed copy of the database for reproducing a problem, without sharing anyone's real money. */
import { useState } from "react";
import { api } from "../api.ts";
import { Button } from "../ui/button.tsx";
import { Block, Row, RowName } from "./Block.tsx";

function download(href: string, fileName: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  a.click();
}

export function DebugBundle({ notify }: { notify: (t: string, k?: "trouble") => void }) {
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(false);
  const [made, setMade] = useState<Awaited<ReturnType<typeof api.debugBundle>> | null>(null);
  return (
    <Block
      title="Debug bundle"
      hint="Names, descriptions and memos become made-up words, account numbers and bank ids are replaced, amounts are scaled and dates moved by amounts that aren't recorded anywhere, and bank credentials are left out. What links to what, how things matched and what you decided in review all stay, so a problem can be reproduced and fixed."
    >
      <Row>
        <RowName className="tw:max-sm:basis-full" name="Your data with everything personal scrubbed out" />
        <label className="tw:flex tw:min-h-8 tw:items-center tw:gap-2 tw:pointer-coarse:min-h-11" title="Only when a problem depends on the cents">
          <input type="checkbox" className="tw:m-0" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep exact amounts
        </label>
        <Button
          variant="primary"
          size="control"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const bundle = await api.debugBundle(keep);
              setMade(bundle);
              // Saved at once, even if the screen was left while it was being made.
              download(bundle.download, bundle.fileName);
            } catch (e) {
              notify((e as Error).message, "trouble");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Making…" : "Make a debug bundle"}
        </Button>
      </Row>
      {made && (
        <>
          <ul className="tw:m-0 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:py-2 tw:pr-2 tw:pl-8 tw:text-xs tw:text-muted-foreground">
            {made.report.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <Row>
            <RowName sub={`Downloaded ${made.fileName} · ${(made.bytes / 1024).toFixed(0)} KB`} />
            <Button variant="outline" size="control" href={made.download} download={made.fileName}>
              Download again
            </Button>
          </Row>
        </>
      )}
    </Block>
  );
}
