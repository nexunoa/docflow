/** 全データの書き出しに使う ZIP（無圧縮）が、一般的な展開ソフトで開けること。確かめには exceljs が使う jszip を使う */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { safeEntryName, ZipWriter } from "@/lib/zip";

async function build(entries: [string, Uint8Array | string][]): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const zip = new ZipWriter((c) => void chunks.push(Buffer.from(c)));
  for (const [name, data] of entries) await zip.add(name, data, new Date("2026-12-22T10:30:00+09:00"));
  await zip.finish();
  return Buffer.concat(chunks);
}

describe("ZipWriter", () => {
  it("日本語の名前・フォルダ・バイナリをそのまま取り出せる", async () => {
    const bin = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    const buf = await build([
      ["documents.csv", "\ufeff書類ID,ファイル名\r\n1,請求書.pdf\r\n"],
      ["files/00001_請求書_山田商事.pdf", bin],
      ["空.txt", ""],
    ]);
    const z = await JSZip.loadAsync(buf);
    expect(Object.keys(z.files).sort()).toEqual(["documents.csv", "files/00001_請求書_山田商事.pdf", "空.txt"]);
    expect(await z.file("documents.csv")!.async("string")).toContain("請求書.pdf");
    expect(Buffer.from(await z.file("files/00001_請求書_山田商事.pdf")!.async("uint8array")).equals(Buffer.from(bin))).toBe(true);
    expect(await z.file("空.txt")!.async("string")).toBe("");
    const date = z.file("documents.csv")!.date;
    expect(date.getUTCHours() === 10 || date.getHours() === 10).toBe(true);
  });

  it("ZIP の中のファイル名から、フォルダの区切り・先頭のドットを除く", () => {
    const evil = safeEntryName("../../etc/passwd");
    expect(evil).not.toMatch(/[\\/]/);
    expect(evil.startsWith(".")).toBe(false);
    expect(safeEntryName("a/b\\c:d.pdf")).toBe("a_b_c_d.pdf");
    expect(safeEntryName("")).toBe("file");
  });
});
