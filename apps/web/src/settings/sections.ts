import type { SettingsSection } from "../route.ts";

/** Settings in sections, one at a time: one long page of everything had become hard to find your way around. */
export const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "banks", label: "Banks and files" },
  { id: "categories", label: "Categories" },
  { id: "payees", label: "Payees" },
  { id: "ai", label: "AI" },
  { id: "access", label: "Sign-in and tokens" },
  { id: "households", label: "Households" },
  // Only for whoever runs the server.
  { id: "people", label: "People" },
  // Downloads are for everyone; backups for whoever runs the server and a household's owner.
  { id: "backups", label: "Backups and data" },
  { id: "help", label: "Troubleshooting" },
];
