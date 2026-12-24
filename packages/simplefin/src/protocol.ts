// SimpleFIN protocol client: https://www.simplefin.org/protocol.html
// Setup token = base64(claim URL). POST to the claim URL once to get an access URL
// of the form https://user:pass@host/path. Node's fetch refuses URLs with credentials,
// so they are moved into a Basic auth header.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface SfTransaction {
  id: string;
  posted: number;
  amount: string;
  description: string;
  pending?: boolean;
  transacted_at?: number;
  payee?: string;
  memo?: string;
  extra?: Record<string, unknown>;
}

export interface SfAccount {
  org: { domain?: string; name?: string; "sfin-url"?: string; url?: string; id?: string };
  id: string;
  name: string;
  currency: string;
  balance: string;
  "available-balance"?: string;
  "balance-date": number;
  transactions?: SfTransaction[];
  extra?: Record<string, unknown>;
}

export interface SfAccountSet {
  /** What SimpleFIN says is wrong, from `errors` and protocol 2's `errlist`. */
  errors: string[];
  accounts: SfAccount[];
}

export class SimplefinError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

/** Call SimpleFIN, turning a network failure (offline, DNS, refused, timeout) into a message a person can act on. */
async function request(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code;
    const why =
      code === "ENOTFOUND" || code === "EAI_AGAIN" ? "its address couldn't be looked up (DNS)"
      : code === "ECONNREFUSED" ? "the connection was refused"
      : code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" ? "the connection timed out"
      : "the network request failed";
    throw new SimplefinError(`Couldn't reach SimpleFIN: ${why}. Check that this server is online, then try again.`);
  }
}

/** A readable message for an HTTP error from SimpleFIN that isn't one of the specific cases. */
function httpError(status: number): SimplefinError {
  if (status === 429) return new SimplefinError("SimpleFIN is limiting requests right now (HTTP 429). Try again later; the daily sync will also retry.", status);
  if (status >= 500) return new SimplefinError(`SimpleFIN is having trouble right now (HTTP ${status}). Try again later; the daily sync will also retry.`, status);
  return new SimplefinError(`SimpleFIN returned an unexpected response (HTTP ${status}).`, status);
}

export function claimUrlFromSetupToken(token: string): string {
  let url: string;
  try {
    url = Buffer.from(token.trim(), "base64").toString("utf8").trim();
    new URL(url);
  } catch {
    throw new SimplefinError("That doesn't look like a SimpleFIN setup token.");
  }
  return url;
}

/** Exchange a one-time setup token for a permanent access URL. Store the result encrypted. */
export async function claim(setupToken: string, fetchImpl: FetchLike = fetch): Promise<string> {
  const url = claimUrlFromSetupToken(setupToken);
  const res = await request(fetchImpl, url, { method: "POST", headers: { "Content-Length": "0" } });
  if (res.status === 403) throw new SimplefinError("This setup token was already used or has expired. Create a new one in SimpleFIN Bridge.", 403);
  if (!res.ok) throw httpError(res.status);
  const access = (await res.text()).trim();
  try {
    new URL(access);
  } catch {
    throw new SimplefinError("SimpleFIN returned an invalid access URL");
  }
  return access;
}

export function splitAccessUrl(accessUrl: string): { base: string; authorization: string } {
  const u = new URL(accessUrl);
  const user = decodeURIComponent(u.username);
  const pass = decodeURIComponent(u.password);
  u.username = "";
  u.password = "";
  return { base: u.toString().replace(/\/$/, ""), authorization: "Basic " + Buffer.from(`${user}:${pass}`).toString("base64") };
}

export async function fetchAccounts(
  accessUrl: string,
  opts: { startDate?: string; endDate?: string; pending?: boolean; balancesOnly?: boolean; accountIds?: string[]; fetch?: FetchLike } = {},
): Promise<SfAccountSet> {
  const { base, authorization } = splitAccessUrl(accessUrl);
  const login = new URL(accessUrl);
  const secrets = [login.username, login.password]
    .flatMap((v) => [v, decodeURIComponent(v)])
    .concat(authorization, authorization.replace("Basic ", ""))
    .flatMap((v) => [v, encodeURIComponent(v)]);
  const params = new URLSearchParams();
  if (opts.startDate) params.set("start-date", String(toEpoch(opts.startDate)));
  if (opts.endDate) params.set("end-date", String(toEpoch(opts.endDate)));
  if (opts.pending ?? true) params.set("pending", "1");
  if (opts.balancesOnly) params.set("balances-only", "1");
  for (const a of opts.accountIds ?? []) params.append("account", a);
  const res = await request(opts.fetch ?? fetch, `${base}/accounts?${params}`, { headers: { Authorization: authorization } });
  if (res.status === 403) throw new SimplefinError("SimpleFIN refused the access URL. It may have been revoked; connect again with a new setup token.", 403);
  if (res.status === 402) throw new SimplefinError("SimpleFIN says your subscription needs attention (payment required). Check your account at SimpleFIN Bridge.", 402);
  if (!res.ok) throw httpError(res.status);
  const body = (await res.json()) as SfAccountSet & { errlist?: unknown };
  return { errors: messages(body.errors, body.errlist, secrets), accounts: body.accounts ?? [] };
}

/** Each message once. They are stored and shown, so this login, and any inside an address, is cut out. */
function messages(errors: unknown, errlist: unknown, secrets: string[]): string[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const all = [...list(errors), ...list(errlist).map((e) => (e as { msg?: unknown } | null)?.msg)];
  // Longest first, so a value inside a longer one doesn't break it up. Very short ones would cut ordinary words.
  const cut = [...new Set(secrets)].filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
  const clean = (m: string) => cut.reduce((t, v) => t.replaceAll(v, ""), m.replace(/\/\/[^/\s]*@/g, "//")).trim();
  return [...new Set(all.filter((m): m is string => typeof m === "string").map(clean).filter(Boolean))];
}

/** Midnight UTC of the date: the earliest instant of that day, for start-date filtering. */
export function toEpoch(date: string): number {
  return Math.floor(Date.parse(date + "T00:00:00Z") / 1000);
}

export function epochToDate(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

/** "-12.3" -> -1230. SimpleFIN amounts are decimal strings. */
export function toCents(amount: string | number): number {
  const s = String(amount).replace(/[,$\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new SimplefinError(`Unreadable amount "${amount}"`);
  const neg = s.startsWith("-");
  const [whole, frac = ""] = s.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2)) + (Number(frac.charAt(2) || 0) >= 5 ? 1 : 0);
  return neg ? -cents : cents;
}
