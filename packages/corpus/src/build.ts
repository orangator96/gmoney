import { addBusinessDays, addDays, businessDay } from "./dates.ts";
import type { Rng } from "./prng.ts";
import type { Scenario, ScenarioAccount, SourceRow, TruthKind, TruthTx } from "./types.ts";

/** How a particular bank reports transactions through an aggregator. */
export interface BankProfile {
  /** whether pending rows appear before they post */
  showsPending: boolean;
  /** whether a pending row keeps its id when it posts (many banks issue a new id) */
  keepsIdOnPost: boolean;
  /** business days from purchase to post */
  postDelay: [number, number];
  /** date reported on the posted row: the purchase date, or the date it cleared */
  reportsDate: "purchase" | "post";
  /** how the pending description differs from the posted one */
  pendingStyle: "same" | "truncated" | "prefixed" | "upper-short";
}

export interface EventSpec {
  accountId: string;
  kind: TruthKind;
  purchaseDate: string;
  /** final signed cents */
  amount: number;
  payee: string;
  category: string | null;
  /** posted bank description */
  descriptor: string;
  /** amount shown while pending, when it differs (tips, gas pre-authorizations, holds) */
  pendingAmount?: number;
  /** pending row disappears after this many days and never posts */
  declinedAfterDays?: number;
  /** override the profile's post delay (business days) */
  postDelay?: number;
  /** force the posted row to appear on an exact date */
  postDate?: string;
  needsSplit?: boolean;
  note?: string;
  transferPeer?: string;
  id?: string;
}

export class ScenarioBuilder {
  readonly truth: TruthTx[] = [];
  readonly rows: SourceRow[] = [];
  readonly accounts: ScenarioAccount[] = [];
  private profiles = new Map<string, BankProfile>();
  private counter = 0;

  constructor(
    readonly rng: Rng,
    readonly name: string,
    readonly description: string,
    readonly startDate: string,
    readonly endDate: string,
  ) {}

  account(a: ScenarioAccount, profile: BankProfile) {
    this.accounts.push(a);
    this.profiles.set(a.id, profile);
    return a.id;
  }

  nextId(prefix: string) {
    this.counter++;
    return `${prefix}${String(this.counter).padStart(5, "0")}`;
  }

  /** Add one real-world transaction and the rows a source would report for it. */
  add(e: EventSpec): TruthTx {
    const p = this.profiles.get(e.accountId);
    if (!p) throw new Error(`unknown account ${e.accountId}`);
    const id = e.id ?? this.nextId("tr-");
    const declined = e.declinedAfterDays != null;
    const delay = e.postDelay ?? this.rng.int(p.postDelay[0], p.postDelay[1]);
    const postDate = declined ? null : e.postDate ?? (delay === 0 ? businessDay(e.purchaseDate) : addBusinessDays(e.purchaseDate, delay));
    const truth: TruthTx = {
      id,
      accountId: e.accountId,
      kind: declined ? "declined" : e.kind,
      purchaseDate: e.purchaseDate,
      postDate,
      amount: declined ? 0 : e.amount,
      payee: e.payee,
      category: declined ? null : e.category,
      transferPeer: e.transferPeer,
      needsSplit: e.needsSplit,
      note: e.note,
    };
    this.truth.push(truth);

    const postedId = this.nextId("T");
    const pendingVisible = p.showsPending && (declined || (postDate !== null && postDate > e.purchaseDate));
    if (pendingVisible) {
      const until = declined ? addDays(e.purchaseDate, e.declinedAfterDays!) : postDate!;
      this.rows.push({
        id: p.keepsIdOnPost ? postedId : this.nextId("P"),
        accountId: e.accountId,
        visibleFrom: e.purchaseDate,
        visibleUntil: until,
        date: e.purchaseDate,
        amount: e.pendingAmount ?? e.amount,
        description: pendingDescription(e.descriptor, p.pendingStyle),
        pending: true,
        truthId: id,
      });
    }
    if (!declined) {
      this.rows.push({
        id: postedId,
        accountId: e.accountId,
        visibleFrom: postDate!,
        visibleUntil: null,
        date: p.reportsDate === "purchase" ? e.purchaseDate : postDate!,
        amount: e.amount,
        description: e.descriptor,
        pending: false,
        truthId: id,
      });
    }
    return truth;
  }

  /** Money moving between two of the household's accounts; the far side posts later. */
  transfer(t: {
    from: string;
    to: string;
    date: string;
    amount: number;
    fromDescriptor: string;
    toDescriptor: string;
    kind?: "transfer" | "card-payment";
    /** business days until the receiving side posts */
    lagDays: number;
    note?: string;
  }) {
    const aId = this.nextId("tr-");
    const bId = this.nextId("tr-");
    const kind = t.kind ?? "transfer";
    const a = this.add({
      id: aId,
      accountId: t.from,
      kind,
      purchaseDate: t.date,
      postDate: businessDay(t.date),
      amount: -Math.abs(t.amount),
      payee: "Transfer",
      category: null,
      descriptor: t.fromDescriptor,
      transferPeer: bId,
      note: t.note,
    });
    const b = this.add({
      id: bId,
      accountId: t.to,
      kind,
      purchaseDate: t.date,
      postDate: addBusinessDays(businessDay(t.date), t.lagDays),
      amount: Math.abs(t.amount),
      payee: "Transfer",
      category: null,
      descriptor: t.toDescriptor,
      transferPeer: aId,
      note: t.note,
    });
    return [a, b];
  }

  build(tags: string[]): Scenario {
    return {
      name: this.name,
      description: this.description,
      startDate: this.startDate,
      endDate: this.endDate,
      accounts: this.accounts,
      rows: this.rows.sort((x, y) => (x.visibleFrom < y.visibleFrom ? -1 : x.visibleFrom > y.visibleFrom ? 1 : 0)),
      truth: this.truth,
      tags,
    };
  }
}

function pendingDescription(desc: string, style: BankProfile["pendingStyle"]): string {
  switch (style) {
    case "same":
      return desc;
    case "truncated":
      return desc.toUpperCase().slice(0, 22).trim();
    case "prefixed":
      return `POS AUTH ${desc.toUpperCase()}`.slice(0, 32).trim();
    case "upper-short":
      return desc.toUpperCase().split(" ").slice(0, 3).join(" ");
  }
}
