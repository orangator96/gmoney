// Where the Import button on Store orders leads (board AmazonPaste, 1): the pages and receipts to copy and paste here, or the
// files to choose: Amazon's export, or a Costco receipt as a PDF. A link opens a new tab; gmoney never fetches it.
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";
import { OpenLink } from "../OrderLink.tsx";

const PAGES = [
  { name: "Amazon Orders", open: "Open Orders", note: "", url: "https://www.amazon.com/gp/css/order-history" },
  { name: "Amazon Transactions", open: "Open Transactions", note: "Optional: refunds and orders charged in parts", url: "https://www.amazon.com/cpe/yourpayments/transactions" },
  { name: "Costco", open: "", note: "A receipt or an order's page", url: "" },
  { name: "Sam's Club", open: "Open Purchases", note: "An order with its items open", url: "https://www.samsclub.com/orders" },
];

export function OrderImportDialog(p: { onClose: () => void; pickFile: () => void }) {
  return (
    <Modal label="Import orders" onClose={p.onClose}>
      <div className="tw:flex tw:w-[min(480px,100%)] tw:flex-col tw:gap-4 tw:rounded-xl tw:bg-card tw:p-6 tw:shadow-lg">
        <h1 className="tw:m-0 tw:text-xl tw:font-bold">Import orders</h1>
        <p className="tw:m-0 tw:text-sm">Copy one of these, then paste it here.</p>
        <ul className="tw:m-0 tw:list-none tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:p-0">
          {PAGES.map((page) => (
            <li key={page.name} className="tw:flex tw:min-h-11 tw:items-center tw:gap-3 tw:border-t tw:border-border tw:px-3 tw:py-2 tw:first:border-t-0">
              <div className="tw:flex-1">
                <div className="tw:text-sm tw:font-semibold">{page.name}</div>
                {page.note && <div className="tw:text-xs tw:text-muted-foreground">{page.note}</div>}
              </div>
              {page.url && <OpenLink url={page.url} label={page.open} />}
            </li>
          ))}
        </ul>
        <div className="tw:flex tw:items-center tw:gap-3">
          <div className="tw:flex-1 tw:text-sm tw:font-semibold">Amazon's export or a Costco PDF</div>
          <Button variant="outline" size="control" onClick={p.pickFile}>
            Choose file
          </Button>
        </div>
        <div className="tw:flex tw:justify-end">
          <Button variant="ghost" size="control" onClick={p.onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
