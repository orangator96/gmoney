import { num } from "./api.ts";

/** "1 fix", "6 fixes": the panel, the account's link and Today count them in the same words. */
export const fixWord = (n: number) => `${num(n)} ${n === 1 ? "fix" : "fixes"}`;
