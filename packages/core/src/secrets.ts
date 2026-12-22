import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Encrypts stored credentials (such as a SimpleFIN access URL) with AES-256-GCM.
 * The key comes from GMONEY_SECRET_KEY, or a key file generated next to the database.
 */
export class Secrets {
  private key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error("secret key must be 32 bytes");
    this.key = key;
  }

  static fromEnvOrFile(keyFile: string): Secrets {
    const env = process.env.GMONEY_SECRET_KEY;
    if (env) return new Secrets(createHash("sha256").update(env).digest());
    if (!existsSync(keyFile)) {
      mkdirSync(dirname(keyFile), { recursive: true });
      writeFileSync(keyFile, randomBytes(32).toString("base64"), { mode: 0o600 });
    }
    return new Secrets(Buffer.from(readFileSync(keyFile, "utf8").trim(), "base64"));
  }

  static ephemeral() {
    return new Secrets(randomBytes(32));
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  decrypt(sealed: string): string {
    const [v, iv, tag, body] = sealed.split(".");
    if (v !== "v1") throw new Error("unknown secret format");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
  }
}
