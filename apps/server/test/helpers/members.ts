import type { Role } from "@gmoney/core";
import { SESSION_COOKIE } from "../../src/auth/session.ts";
import { HOUSEHOLD_COOKIE } from "../../src/households.ts";
import type { signedInApp } from "./auth.ts";

/** A second person with a session and membership only in the given households (there's no way to invite one yet). */
export function addMember(h: ReturnType<typeof signedInApp>, name: string, households: string[], role: Role = "member") {
  const id = `user-${name}`;
  const ts = new Date().toISOString();
  h.users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, name, ts, ts);
  for (const hh of households) h.users.addMembership(id, hh, role);
  h.users.createSession(`token-${name}`, id, { remember: true, cookieSecure: false });
  const as = (path: string, init: RequestInit & { household?: string } = {}) => {
    const { household, headers, ...rest } = init;
    return h.app.request(path, { ...rest, headers: { origin: "http://localhost", "content-type": "application/json", cookie: `${SESSION_COOKIE}=token-${name}${household ? `; ${HOUSEHOLD_COOKIE}=${household}` : ""}`, ...(headers as any) } });
  };
  return { id, as };
}
