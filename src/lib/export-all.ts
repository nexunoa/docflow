import "server-only";
/**
 * 組織の全データの書き出し（解約・お試し終了のときにデータを持ち帰ってもらうため）。
 *   files/        原本（アップロードされたそのままのファイル）
 *   documents.csv 書類の一覧（状態・種別・発行元・番号・発行日・合計・原本のファイル名）
 *   fields.csv    読み取った値・直した値・確定した値（項目と明細）
 *   issues.csv    確認事項（承認の理由を含む）
 *   history.csv   操作の記録
 *   members.csv   メンバー
 * 管理者の画面（/api/export/all）と運営者のスクリプト（scripts/ops/org.ts export）の両方から使う。
 * どちらも organization_id で絞る（画面から呼ぶときは、さらに RLS が効いている）。
 */
import type { Sql, TransactionSql } from "postgres";
import { toCsv } from "@/lib/domain/csv";
import { DOCUMENT_STATUS_LABEL } from "@/lib/domain/labels";
import { DOCUMENT_TYPE_LABELS, fieldDef, lineFieldDef } from "@/lib/extraction/schema";
import { getFile } from "@/lib/storage";
import { safeEntryName, type ZipWriter } from "@/lib/zip";
import type { DocumentStatus } from "@/lib/domain/labels";
import type { DocumentType } from "@/lib/extraction/types";

type Q = Sql | TransactionSql;

/** 日時は日本時間（2026-12-22 17:50:42） */
const iso = (d: Date | null) => (d ? new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 19).replace("T", " ") : "");

export async function writeFullExport(q: Q, orgId: string, zip: ZipWriter): Promise<{ documents: number }> {
  const [org] = await q<{ name: string }[]>`select name from organizations where id = ${orgId}`;
  if (!org) throw new Error("組織が見つかりません");

  const docs = await q<{
    id: string; filename: string; mime_type: string; file_size: number; storage_path: string; status: DocumentStatus; document_type: DocumentType | null;
    issuer_name: string | null; document_number: string | null; issue_date: string | null; total_amount: number | null; page_count: number;
    uploaded_at: Date; confirmed_at: Date | null; uploader: string | null; confirmer: string | null;
  }[]>`
    select d.id, d.filename, d.mime_type, d.file_size, d.storage_path, d.status, d.document_type, d.issuer_name, d.document_number,
           d.issue_date::text issue_date, d.total_amount, d.page_count, d.uploaded_at, d.confirmed_at,
           pu.display_name uploader, pc.display_name confirmer
      from documents d
      left join profiles pu on pu.id = d.uploaded_by
      left join profiles pc on pc.id = d.confirmed_by
     where d.organization_id = ${orgId}
     order by d.uploaded_at, d.id`;

  const typeOf = new Map(docs.map((d) => [d.id, d.document_type]));
  const fileName = new Map(docs.map((d, i) => [d.id, `files/${String(i + 1).padStart(5, "0")}_${safeEntryName(d.filename)}`]));

  await zip.add("documents.csv", toCsv(
    ["書類ID", "ファイル名", "ZIP の中の原本", "状態", "種別", "発行元", "番号", "発行日", "合計（円）", "ページ数", "アップロード日時", "アップロードした人", "確定日時", "確定した人"],
    docs.map((d) => [d.id, d.filename, fileName.get(d.id), DOCUMENT_STATUS_LABEL[d.status] ?? d.status, d.document_type ? DOCUMENT_TYPE_LABELS[d.document_type] : "",
      d.issuer_name, d.document_number, d.issue_date, d.total_amount, d.page_count, iso(d.uploaded_at), d.uploader, iso(d.confirmed_at), d.confirmer]),
  ));

  const fields = await q<{ document_id: string; line_index: number | null; field_key: string; extracted_value: string | null; value: string | null; confirmed_value: string | null;
    validation_status: string; review_status: string }[]>`
    select document_id, line_index, field_key, extracted_value, value, confirmed_value, validation_status, review_status
      from document_fields where organization_id = ${orgId}
     order by document_id, line_index nulls first, field_key`;
  await zip.add("fields.csv", toCsv(
    ["書類ID", "明細の行（1から。空欄は見出しの項目）", "項目のキー", "項目", "読み取った値", "今の値", "確定した値", "検証", "確認"],
    fields.map((f) => [f.document_id, f.line_index === null ? "" : f.line_index + 1, f.field_key,
      (f.line_index === null ? fieldDef(typeOf.get(f.document_id), f.field_key)?.label : lineFieldDef(f.field_key)?.label) ?? f.field_key,
      f.extracted_value, f.value, f.confirmed_value, f.validation_status, f.review_status]),
  ));

  const issues = await q<{ document_id: string; issue_type: string; severity: string; reason: string; status: string; accept_reason: string | null; created_at: Date; resolved_at: Date | null }[]>`
    select document_id, issue_type, severity, reason, status, accept_reason, created_at, resolved_at
      from validation_issues where organization_id = ${orgId} order by document_id, created_at`;
  await zip.add("issues.csv", toCsv(
    ["書類ID", "種類", "重さ", "内容", "状態", "承認の理由", "作成日時", "解消日時"],
    issues.map((i) => [i.document_id, i.issue_type, i.severity, i.reason, i.status, i.accept_reason, iso(i.created_at), iso(i.resolved_at)]),
  ));

  const logs = await q<{ created_at: Date; actor: string | null; action: string; entity: string; entity_id: string | null; detail: unknown }[]>`
    select l.created_at, p.display_name actor, l.action, l.entity, l.entity_id, l.detail
      from audit_logs l left join profiles p on p.id = l.actor_id
     where l.organization_id = ${orgId} order by l.created_at, l.id`;
  await zip.add("history.csv", toCsv(
    ["日時", "操作した人", "操作", "対象", "対象ID", "内容（JSON）"],
    logs.map((l) => [iso(l.created_at), l.actor, l.action, l.entity, l.entity_id, JSON.stringify(l.detail)]),
  ));

  const members = await q<{ display_name: string; role: string; is_active: boolean; created_at: Date }[]>`
    select p.display_name, m.role, m.is_active, m.created_at
      from organization_members m join profiles p on p.id = m.user_id
     where m.organization_id = ${orgId} order by m.created_at`;
  await zip.add("members.csv", toCsv(["名前", "役割", "利用中", "追加日時"], members.map((m) => [m.display_name, m.role, m.is_active ? "はい" : "いいえ", iso(m.created_at)])));

  await zip.add("README.txt", [
    `${org.name} の DocFlow の全データ（${iso(new Date())} 時点・日本時間）`,
    "",
    "files/         アップロードされた原本（そのままのファイル）",
    "documents.csv  書類の一覧。「ZIP の中の原本」が files/ のファイル名です",
    "fields.csv     項目と明細。読み取った値・直した値・確定した値",
    "issues.csv     確認事項（金額の不一致など）と承認の理由",
    "history.csv    操作の記録",
    "members.csv    メンバー（ログインのパスワードは含みません）",
    "",
    "CSV は UTF-8（BOM 付き）です。Excel でそのまま開けます。",
    "",
  ].join("\r\n"));

  for (const d of docs) {
    try {
      await zip.add(fileName.get(d.id) as string, await getFile(d.storage_path), d.uploaded_at);
    } catch (e) {
      // 1件の原本が取り出せなくても、ほかは書き出す（取り出せなかったことを ZIP の中に残す）
      await zip.add(`${fileName.get(d.id)}.取り出せませんでした.txt`, e instanceof Error ? e.message : "取り出せませんでした");
    }
  }
  return { documents: docs.length };
}
