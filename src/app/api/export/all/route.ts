import { asCurrentUser, getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/domain/labels";
import { writeFullExport } from "@/lib/export-all";
import { ZipWriter } from "@/lib/zip";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * 全データの書き出し（管理者のみ・ZIP）。原本・項目・確認事項・操作の記録をまとめて渡す。
 * 利用期限の後もできる（やめるときにデータを持ち帰れるように）。デモ環境でもできる（試せるように）。
 * 少しずつ送る（ストリーム）ので、書類が多くてもサーバーのメモリに全部は載せない。
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("ログインしてください", { status: 401 });
  if (!can.settings(user.role)) return new Response("全データを書き出せるのは管理者だけです", { status: 403 });
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return new Response("不正な要求です", { status: 403 });

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const zip = new ZipWriter((chunk) => writer.write(chunk));
  void asCurrentUser(async (tx) => {
    const { documents } = await writeFullExport(tx, user.organizationId, zip);
    await zip.finish();
    await tx`select record_full_export(${documents})`;
  })
    .then(() => writer.close())
    .catch((e) => {
      console.error(e);
      void writer.abort(e);
    });

  const stamp = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  const name = encodeURIComponent(`DocFlow_全データ_${stamp}.zip`);
  return new Response(readable, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="DocFlow_export_${stamp}.zip"; filename*=UTF-8''${name}`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
