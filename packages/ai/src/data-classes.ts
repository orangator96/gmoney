/** What a feature can send to a model, in the words the app shows. One vocabulary for every disclosure. */
export const DATA_CLASSES = {
  categories: { label: "Category names", example: "the user's category tree, names only" },
  descriptions: { label: "Bank descriptions", example: "SQ *BLUE BOTTLE 0412 (long digit runs removed)" },
  payees: { label: "Payee names", example: "Blue Bottle Coffee" },
  amounts: { label: "Amounts", example: "-4.75" },
  dates: { label: "Dates", example: "2026-12-03" },
  memos: { label: "Memos", example: "the notes you wrote on a transaction" },
  accounts: { label: "Account names and types", example: "Everyday checking, checking (never numbers)" },
  balances: { label: "Balances", example: "an account's balance on a date" },
  orderItems: { label: "Order items", example: "USB-C cable, 2-pack" },
  fileSamples: { label: "File samples", example: "a CSV's header and first five rows, digits scrubbed" },
} as const;

export type DataClassId = keyof typeof DATA_CLASSES;

export const DATA_CLASS_IDS = Object.keys(DATA_CLASSES) as DataClassId[];

/** Never sent, by any feature. Shown on the consent dialog and under every feature's list. */
export const NEVER_SENT = [
  "account numbers or the last digits of one",
  "bank connection links",
  "API keys and secret keys",
  "your name",
  "household ids",
  "anything beyond what the list above names",
] as const;

export function dataClassLabels(ids: readonly DataClassId[]) {
  return ids.map((id) => ({ id, label: DATA_CLASSES[id].label, example: DATA_CLASSES[id].example }));
}
