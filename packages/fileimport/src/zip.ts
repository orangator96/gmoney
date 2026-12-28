// Reading named entries out of a zip, for retailers' data exports and YNAB's. Only what's asked for is decompressed.
import { inflateRawSync } from "node:zlib";

const MAX_BYTES = 30 * 1024 * 1024; // unpacked, over all the entries read
const END = 0x06054b50;
const ENTRY = 0x02014b50;

export const looksLikeZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] <= 5;

class Repeated extends Error {}

/**
 * The entries `kindOf` names, at most one of each kind. Throws a plain Error for a damaged, encrypted or oversized zip,
 * and for one holding two files of a kind.
 */
export function readZip<K extends string>(bytes: Uint8Array, kindOf: (path: string) => K | undefined): { kind: K; data: Uint8Array }[] {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const broken = () => new Error("This zip file is damaged or too unusual to read. Unzip it and add the files inside one by one.");
  try {
    // The end record sits at the very end, before a comment of at most 65,535 bytes.
    let end = buf.length - 22;
    while (end >= 0 && end > buf.length - 22 - 65536 && buf.readUInt32LE(end) !== END) end--;
    if (end < 0 || buf.readUInt32LE(end) !== END) throw broken();
    const count = buf.readUInt16LE(end + 10);
    let at = buf.readUInt32LE(end + 16);
    if (count === 0xffff || at === 0xffffffff) throw broken(); // zip64
    const out: { kind: K; data: Uint8Array }[] = [];
    let room = MAX_BYTES;
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(at) !== ENTRY) throw broken();
      const flags = buf.readUInt16LE(at + 8);
      const method = buf.readUInt16LE(at + 10);
      const size = buf.readUInt32LE(at + 20);
      const nameLength = buf.readUInt16LE(at + 28);
      const local = buf.readUInt32LE(at + 42);
      const path = buf.toString("utf8", at + 46, at + 46 + nameLength);
      at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
      const kind = kindOf(path);
      if (!kind) continue;
      if (out.some((e) => e.kind === kind)) throw new Repeated(`This zip has two files like "${path.split("/").pop()}". Add the zip as you downloaded it.`);
      if (flags & 1 || (method !== 0 && method !== 8) || size === 0xffffffff || local === 0xffffffff) throw broken();
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + size > buf.length) throw broken();
      const packed = buf.subarray(start, start + size);
      const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(room, 1) });
      if (data.length > room) throw broken();
      room -= data.length;
      out.push({ kind, data });
    }
    return out;
  } catch (e) {
    throw e instanceof Repeated ? e : broken();
  }
}
