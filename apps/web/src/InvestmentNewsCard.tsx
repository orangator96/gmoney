import { money, type InvestmentNews } from "./api.ts";
import { Button } from "./ui/button.tsx";
import { Card } from "./ui/card.tsx";

const NAMES: Record<NonNullable<InvestmentNews["kinds"]>[number]["kind"], [string, string]> = {
  dividend: ["dividend", "dividends"],
  interest: ["interest payment", "interest payments"],
  contribution: ["contribution", "contributions"],
  purchase: ["purchase", "purchases"],
  sale: ["sale", "sales"],
  fee: ["fee", "fees"],
};

const counted = (n: number, [one, many]: [string, string]) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "3 dividends · 1 purchase", or plain "4 transactions" when the descriptions don't say. */
export const whatArrived = (a: InvestmentNews) =>
  a.kinds ? a.kinds.map((k) => counted(k.count, NAMES[k.kind])).join(" · ") : counted(a.count, ["transaction", "transactions"]);

/** Today's look at tracking-only investment accounts since the last visit. Nothing to review, so no card without news. */
export function InvestmentNewsCard({ news, openAccount }: { news: InvestmentNews[]; openAccount: (id: string) => void }) {
  if (!news.length) return null;
  return (
    <Card className="tw:gap-[2px]">
      <h2 className="tw:m-0 tw:text-[16px] tw:font-semibold">New in your investment accounts</h2>
      <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0">
        {news.map((a) => (
          <li key={a.accountId} className="tw:border-0 tw:border-b tw:border-solid tw:border-border tw:last:border-b-0">
            {/* The whole line is the link; on a narrow screen what arrived goes under the name. */}
            <Button
              variant="ghost"
              className="tw:-mx-2 tw:box-content tw:w-full tw:flex-wrap tw:items-baseline tw:justify-start tw:gap-x-4 tw:px-2 tw:py-[5px] tw:leading-5"
              onClick={() => openAccount(a.accountId)}
            >
              <span className="tw:min-w-0 tw:flex-[1_1_160px] tw:truncate tw:text-primary tw:sm:flex-[0_0_260px]">{a.name}</span>
              <span className="tw:order-last tw:basis-full tw:text-secondary-foreground tw:sm:order-none tw:sm:basis-0 tw:sm:grow">{whatArrived(a)}</span>
              <span className="tw:ml-auto tw:whitespace-nowrap tw:text-success tw:tabular-nums">{a.moneyIn > 0 ? `+${money(a.moneyIn)}` : ""}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
