// A way in to the suggestions screen: a line with Glen's gold mark and a Review link.
import type { Route } from "./route.ts";
import { linkProps } from "./route.ts";
import { SourceMark } from "./transactions/index.ts";
import { Button } from "./ui/button.tsx";

export function SuggestionsLine({ words, to, onReview, className }: { words: string; to: Route; onReview: () => void; className?: string }) {
  return (
    <div className={`tw:flex tw:items-center tw:justify-between tw:gap-3 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:py-2 ${className ?? ""}`}>
      <span className="tw:flex tw:min-w-0 tw:items-center tw:text-sm tw:font-semibold">
        <SourceMark source="model" label="Suggested by an assistant" />
        {words}
      </span>
      <Button variant="link" {...linkProps(to, onReview)} aria-label={`Review ${words}`}>
        Review
      </Button>
    </div>
  );
}
