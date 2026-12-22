import type { ReviewProposal } from "../api.ts";
import { alsoNote } from "./rowState.ts";
import { SourceMark } from "./SourceMark.tsx";
import type { Run } from "./types.ts";

/** Glen's rule ideas, above the list: make one a rule, or dismiss it. */
export function RuleIdeas(p: { ideas: ReviewProposal[]; run: Run }) {
  return (
    <>
      {p.ideas.map((g) => {
        const what = g.name ?? g.pattern!;
        const tip = `Glen's idea${g.origin.model ? ` (${g.origin.model})` : ""}${g.reason ? `: ${g.reason}` : ""}`;
        const label = g.categoryPath ? `${what} → ${g.categoryPath}` : `${g.pattern} → ${what}`;
        return (
          <div key={g.id} className="card compact rule-idea glen-idea">
            <span className="grow">
              {g.categoryPath ? (
                <>
                  Always file <b>{g.pattern}</b> under <b>{g.categoryPath}</b>?
                </>
              ) : (
                <>
                  Always call <b>{g.pattern}</b> <b>{g.name}</b>?
                </>
              )}{" "}
              <SourceMark source="model" label={tip} />
              {g.matches != null && <span className="muted"> {g.matches} matching</span>}
            </span>
            <button className="primary" onClick={() => p.run({ type: "acceptProposal", id: g.id, version: g.version }, (res) => `Rule created: ${label}${alsoNote(res?.applied)}`)}>
              Make it a rule
            </button>
            <button className="small icon" aria-label="Dismiss Glen's idea" title="Dismiss this idea" onClick={() => p.run({ type: "dismissProposals", ids: [g.id] }, () => "Idea dismissed")}>
              ×
            </button>
          </div>
        );
      })}
    </>
  );
}
