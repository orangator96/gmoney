/**
 * Ready-made category trees for getting started. Plain data: original, generic names, nothing tied to a product.
 * Every scheme includes Ready to Assign (`role`), which is the one category the app needs.
 */

export interface SchemeNode {
  name: string;
  /** Marks Ready to Assign. */
  role?: "ready_to_assign";
  children?: SchemeNode[];
}

export interface CategoryScheme {
  id: string;
  name: string;
  description: string;
  tree: SchemeNode[];
}

const RTA: SchemeNode = { name: "Ready to Assign", role: "ready_to_assign" };
const leaves = (...names: string[]): SchemeNode[] => names.map((name) => ({ name }));

/** The seed for a new database. */
export const ENVELOPE_STARTER = "envelope-starter";

export const CATEGORY_SCHEMES: CategoryScheme[] = [
  {
    id: "simple",
    name: "Simple",
    description: "About a dozen top-level categories and nothing below them. Easy to read, easy to keep up.",
    tree: [
      RTA,
      ...leaves("Housing", "Utilities", "Groceries", "Dining out", "Transport", "Health", "Shopping", "Fun", "Travel", "Gifts and giving", "Savings", "Other"),
    ],
  },
  {
    id: "everyday-detail",
    name: "Everyday detail",
    description: "Two to three levels, so reports can show where the money goes: Food splits into groceries and dining out, and dining out into coffee and lunch.",
    tree: [
      { name: "Income", children: [RTA] },
      { name: "Home", children: [{ name: "Rent or mortgage" }, { name: "Utilities", children: leaves("Electric", "Water", "Gas", "Internet", "Phone") }, { name: "Repairs and upkeep" }, { name: "Insurance" }] },
      { name: "Food", children: [{ name: "Groceries" }, { name: "Dining out", children: leaves("Coffee", "Lunch", "Dinner") }] },
      { name: "Transport", children: leaves("Fuel", "Public transit", "Parking", "Car upkeep") },
      { name: "Health", children: leaves("Pharmacy", "Doctor and dental", "Fitness") },
      { name: "Fun", children: leaves("Entertainment", "Hobbies", "Subscriptions") },
      { name: "Shopping", children: leaves("Clothing", "Household goods", "Electronics") },
      { name: "Travel" },
      { name: "Giving", children: leaves("Gifts", "Donations") },
      { name: "Savings", children: leaves("Emergency fund", "Goals") },
    ],
  },
  {
    id: ENVELOPE_STARTER,
    name: "Envelope starter",
    description: "Five groups with the usual envelopes inside: bills, everyday spending, fun and savings.",
    tree: [
      { name: "Income", children: [RTA] },
      { name: "Bills", children: leaves("Rent or Mortgage", "Utilities", "Phone", "Internet", "Insurance", "Subscriptions") },
      { name: "Everyday", children: leaves("Groceries", "Dining Out", "Coffee", "Gas", "Household", "Pharmacy") },
      { name: "Fun", children: leaves("Entertainment", "Shopping", "Travel", "Gifts") },
      { name: "Savings", children: leaves("Emergency Fund", "Car Maintenance") },
    ],
  },
  {
    id: "needs-wants-savings",
    name: "Needs, wants, savings",
    description: "Three top-level categories that answer one question: is this a must, a treat or a future you?",
    tree: [
      RTA,
      { name: "Needs", children: leaves("Housing", "Utilities", "Groceries", "Transport", "Insurance", "Health", "Minimum debt payments") },
      { name: "Wants", children: leaves("Dining out", "Entertainment", "Shopping", "Travel", "Subscriptions", "Gifts") },
      { name: "Savings", children: leaves("Emergency fund", "Retirement", "Goals", "Extra debt payments") },
    ],
  },
];

export const categoryScheme = (id: string) => CATEGORY_SCHEMES.find((s) => s.id === id);

/** A scheme as a flat list, parents before children: the path (names from the top) and each node's own data. */
export function flattenScheme(tree: SchemeNode[]): { path: string[]; role: string | null }[] {
  const out: { path: string[]; role: string | null }[] = [];
  const walk = (nodes: SchemeNode[], parent: string[]) => {
    for (const n of nodes) {
      const path = [...parent, n.name];
      out.push({ path, role: n.role ?? null });
      if (n.children) walk(n.children, path);
    }
  };
  walk(tree, []);
  return out;
}
