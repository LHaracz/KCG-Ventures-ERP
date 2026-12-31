/**
 * A small streaming zip writer (server): entries are deflated as they are
 * written, so a big table is never held in memory. Uses data descriptors
 * (sizes and CRC after the data) and writes to any sink (a temp file).
 * Zip64 is not needed below 4 GB per file and 65,535 entries.
 */
import { createDeflateRaw } from "node:zlib";
import { once } from "node:events";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf: Uint8Array, prev = 0): number {
  let c = ~prev >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export type Sink = { write(chunk: Buffer): Promise<void> };
type Entry = { name: Buffer; crc: number; size: number; csize: number; offset: number; time: number; date: number };

function dosTime(d: Date) {
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

export class ZipWriter {
  private offset = 0;
  private entries: Entry[] = [];
  constructor(
    private sink: Sink,
    private when = new Date(),
  ) {}

  private async out(b: Buffer) {
    await this.sink.write(b);
    this.offset += b.length;
  }

  /** Writes one file from chunks (strings or bytes); returns its size and SHA-free stats. */
  async addEntry(name: string, chunks: AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>): Promise<{ size: number }> {
    const nameBuf = Buffer.from(name, "utf8");
    const { time, date } = dosTime(this.when);
    const e: Entry = { name: nameBuf, crc: 0, size: 0, csize: 0, offset: this.offset, time, date };
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0808, 6); // data descriptor + UTF-8 names
    h.writeUInt16LE(8, 8); // deflate
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt16LE(nameBuf.length, 26);
    await this.out(Buffer.concat([h, nameBuf]));

    const def = createDeflateRaw({ level: 6 });
    const pending: Buffer[] = [];
    def.on("data", (c: Buffer) => pending.push(c));
    const flush = async () => {
      while (pending.length) {
        const c = pending.shift()!;
        e.csize += c.length;
        await this.out(c);
      }
    };
    for await (const chunk of chunks as AsyncIterable<string | Uint8Array>) {
      const b = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      if (!b.length) continue;
      e.crc = crc32(b, e.crc);
      e.size += b.length;
      if (!def.write(b)) await once(def, "drain");
      await flush();
    }
    const ended = once(def, "end");
    def.end();
    await ended;
    await flush();

    const d = Buffer.alloc(16);
    d.writeUInt32LE(0x08074b50, 0);
    d.writeUInt32LE(e.crc, 4);
    d.writeUInt32LE(e.csize, 8);
    d.writeUInt32LE(e.size, 12);
    await this.out(d);
    this.entries.push(e);
    return { size: e.size };
  }

  async finish(): Promise<number> {
    const start = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0808, 8);
      c.writeUInt16LE(8, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.csize, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.name.length, 28);
      c.writeUInt32LE(e.offset, 42);
      await this.out(Buffer.concat([c, e.name]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - start, 12);
    end.writeUInt32LE(start, 16);
    await this.out(end);
    return this.offset;
  }
}
