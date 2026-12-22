/**
 * ZIP の書き出し（無圧縮・ストリーム）。外部のライブラリを使わず、Node.js の標準機能（zlib.crc32）だけで作る。
 * 1ファイルずつ書き出すので、全データを一度にメモリへ載せない。
 * 名前は UTF-8（汎用ビット 11）。ZIP64 には対応しないため、合計 4GB・65,535 ファイルまで。
 */
import { crc32 } from "node:zlib";

const LIMIT = 0xffff_ffff;

export class ZipTooLargeError extends Error {}

export class ZipWriter {
  private offset = 0;
  private entries: { name: Buffer; crc: number; size: number; offset: number; time: number; date: number }[] = [];

  constructor(private readonly write: (chunk: Uint8Array) => void | Promise<void>) {}

  async add(name: string, data: Uint8Array | string, at = new Date()): Promise<void> {
    const body = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const nameBuf = Buffer.from(name, "utf8");
    if (this.entries.length >= 0xffff || this.offset + body.byteLength + 30 + nameBuf.byteLength >= LIMIT) {
      throw new ZipTooLargeError("書き出すデータが大きすぎます（4GB まで）");
    }
    const { time, date } = dosTime(at);
    const crc = crc32(body);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // 展開に必要なバージョン
    header.writeUInt16LE(0x0800, 6); // 名前は UTF-8
    header.writeUInt16LE(0, 8); // 無圧縮
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.byteLength, 18);
    header.writeUInt32LE(body.byteLength, 22);
    header.writeUInt16LE(nameBuf.byteLength, 26);
    header.writeUInt16LE(0, 28);
    this.entries.push({ name: nameBuf, crc, size: body.byteLength, offset: this.offset, time, date });
    await this.write(Buffer.concat([header, nameBuf]));
    await this.write(body);
    this.offset += 30 + nameBuf.byteLength + body.byteLength;
  }

  /** 目次（セントラルディレクトリ）を書いて閉じる */
  async finish(): Promise<void> {
    const start = this.offset;
    const parts: Buffer[] = [];
    for (const e of this.entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(0x0314, 4); // 作成：Unix・2.0
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(0, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.size, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.name.byteLength, 28);
      h.writeUInt32LE((0o100644 << 16) >>> 0, 38); // 通常のファイル（rw-r--r--）
      h.writeUInt32LE(e.offset, 42);
      parts.push(h, e.name);
    }
    const dir = Buffer.concat(parts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(dir.byteLength, 12);
    end.writeUInt32LE(start, 16);
    await this.write(dir);
    await this.write(end);
    this.offset += dir.byteLength + 22;
  }
}

/** ZIP の日時（日本時間の壁時計の時刻で入れる） */
function dosTime(d: Date): { time: number; date: number } {
  const jst = new Date(d.getTime() + 9 * 3600_000);
  const year = Math.max(1980, jst.getUTCFullYear());
  return {
    time: (jst.getUTCHours() << 11) | (jst.getUTCMinutes() << 5) | Math.floor(jst.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((jst.getUTCMonth() + 1) << 5) | jst.getUTCDate(),
  };
}

/** ZIP の中で使えるファイル名にする（フォルダの区切りや制御文字を除く） */
export function safeEntryName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").trim();
  return cleaned.slice(0, 150) || "file";
}
