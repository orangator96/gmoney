// `gmoney users reset-owner`: a new password typed at the terminal, or a one-time code where that isn't possible.
import { StringDecoder } from "node:string_decoder";
import { checkPassword, hashPassword, type Users } from "@gmoney/core";

export type Input = NodeJS.EventEmitter & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown; resume: () => unknown; pause: () => unknown };
export type Output = { isTTY?: boolean; write: (s: string) => unknown };

/**
 * Reads lines from a terminal without showing them. Raw mode, so nothing is echoed and Ctrl-C arrives as a key.
 * A line is null when the person cancels (Ctrl-C, or Ctrl-D on an empty line) or the input ends.
 */
export async function withHiddenInput<T>(input: Input, output: Output, use: (ask: (prompt: string) => Promise<string | null>) => Promise<T>): Promise<T> {
  const decoder = new StringDecoder("utf8");
  const keys: string[] = [];
  let ended = false;
  let wake = () => {};
  const onData = (d: Buffer | string) => {
    const text = typeof d === "string" ? d : decoder.write(d);
    // Arrow and function keys send escape sequences, which are not part of a password.
    keys.push(...text.replace(/\x1b(\[[0-9;]*[A-Za-z~]|O[A-Za-z]|.)?/g, ""));
    wake();
  };
  const onEnd = () => {
    ended = true;
    wake();
  };
  const ask = async (prompt: string) => {
    output.write(prompt);
    let line: string[] = [];
    for (;;) {
      const key = keys.shift();
      if (key === undefined) {
        if (ended) break;
        await new Promise<void>((done) => (wake = done));
        continue;
      }
      if (key === "\r" || key === "\n") {
        // Windows terminals may send both.
        if (key === "\r" && keys[0] === "\n") keys.shift();
        output.write("\n");
        return line.join("");
      }
      if (key === "\x03" || (key === "\x04" && !line.length)) break;
      if (key === "\x7f" || key === "\b") line.pop();
      else if (key === "\x15") line = [];
      else if (key >= " ") line.push(key);
    }
    output.write("\n");
    return null;
  };
  input.setRawMode!(true);
  input.on("data", onData);
  input.on("end", onEnd);
  input.resume();
  try {
    return await use(ask);
  } finally {
    input.off("data", onData);
    input.off("end", onEnd);
    input.setRawMode!(false);
    input.pause();
  }
}

/** Returns the exit code. */
export async function resetOwner(users: Users, o: { codeOnly: boolean; input: Input; output: Output }): Promise<number> {
  const say = (s: string) => o.output.write(`${s}\n`);
  const owner = users.owner();
  if (!owner) {
    say("This server has no owner yet. Use the claim code from the server log (or GMONEY_CLAIM_CODE) on the sign-in screen.");
    return 1;
  }
  const terminal = !!(o.input.isTTY && o.output.isTTY && o.input.setRawMode);
  if (o.codeOnly || !terminal) {
    say(`Reset code for ${owner.name} (works once, valid for an hour, replaces any earlier one):\n\n  ${users.createResetCode(owner.id)}\n\nOn the sign-in screen, choose "Use a recovery or reset code".`);
    if (!o.codeOnly) say("To type a new password here instead, run this in a terminal (docker exec -it, or podman exec -it).");
    return 0;
  }
  say(`New password for ${owner.name}. What you type stays hidden; Ctrl-C cancels.`);
  const password = await withHiddenInput(o.input, o.output, async (ask) => {
    for (;;) {
      const first = await ask("New password: ");
      if (first === null) return null;
      const why = checkPassword(first);
      if (why) {
        say(why);
        continue;
      }
      const second = await ask("Again: ");
      if (second === null) return null;
      if (second === first) return first;
      say("Those don't match. Try again.");
    }
  });
  if (password === null) {
    say("Nothing changed.");
    return 1;
  }
  const { name } = users.resetOwnerPassword(await hashPassword(password));
  say(`Password changed for ${name}, who is now signed out everywhere. Passkeys, recovery codes and API tokens still work.`);
  say("If sign-in says too many tries, wait 15 minutes or restart gmoney.");
  return 0;
}
