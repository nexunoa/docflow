/**
 * 運営者の操作（お客さまの組織の作成・期限の変更・利用量の集計・全データの書き出し・削除）。
 * お客さま用の環境の DATABASE_URL（.env.local か環境変数）につないで、手元のパソコンから実行する。
 * 画面からはできない操作（組織を作る・期限を変える）なので、DB の持ち主の権限で直接行う。
 *
 *   npm run ops -- list
 *   npm run ops -- create --name "株式会社〇〇" --admin-email taro@example.com --admin-name "山田 太郎" [--trial-days 14]
 *   npm run ops -- extend --org <組織ID> --until 2027-03-31      （その日の終わりまで使える）
 *   npm run ops -- extend --org <組織ID> --none                  （期限なし＝ご契約中）
 *   npm run ops -- usage [--month 2026-12]                       （組織ごとの読み取りの量。請求の確認用）
 *   npm run ops -- export --org <組織ID> --out ./export.zip      （画面の「すべてのデータを書き出す」と同じ ZIP）
 *   npm run ops -- delete --org <組織ID> --confirm "<組織名>"     （組織と書類・ファイル・メンバーを消す。元に戻せません）
 *
 * create は初期パスワードを1回だけ表示する（保存しない）。お客さまに伝え、最初のログインで変えてもらう。
 */
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { parseArgs } from "node:util";
import postgres, { type Sql } from "postgres";
import { toPostgresJsUrl } from "../../src/lib/db/url";
import { DB_TYPES } from "../../src/lib/db/types";
import { hashPassword } from "../../src/lib/password";

const { positionals, values: a } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    "admin-email": { type: "string" },
    "admin-name": { type: "string" },
    "trial-days": { type: "string" },
    org: { type: "string" },
    until: { type: "string" },
    none: { type: "boolean" },
    month: { type: "string" },
    out: { type: "string" },
    confirm: { type: "string" },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function orgId(): string {
  if (!a.org || !UUID.test(a.org)) fail("--org に組織ID（list で表示されるもの）を指定してください");
  return a.org;
}

/** 'YYYY-MM-DD' の日本時間の終わり（翌日 0:00） */
function endOfJstDay(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail("日付は 2027-03-31 の形で指定してください");
  const d = new Date(`${day}T00:00:00+09:00`);
  if (Number.isNaN(d.getTime())) fail("日付が正しくありません");
  return new Date(d.getTime() + 86_400_000);
}

/** 期限の表示（日本時間の日の終わりなら「YYYY-MM-DD まで」、それ以外は日時） */
function fmt(d: Date | null): string {
  if (!d) return "期限なし";
  const jst = new Date(d.getTime() + 9 * 3600_000).toISOString();
  if (jst.slice(11, 19) === "00:00:00") return `${new Date(d.getTime() + 9 * 3600_000 - 1).toISOString().slice(0, 10)} まで`;
  return `${jst.slice(0, 16).replace("T", " ")} まで`;
}

async function list(sql: Sql) {
  const rows = await sql<{ id: string; name: string; access_until: Date | null; is_trial: boolean; members: number; documents: number; created_at: Date }[]>`
    select o.id, o.name, o.access_until, o.is_trial, o.created_at,
           (select count(*)::int from organization_members m where m.organization_id = o.id) members,
           (select count(*)::int from documents d where d.organization_id = o.id) documents
      from organizations o where not o.is_demo and not o.is_template and not o.is_showcase
     order by o.created_at`;
  if (rows.length === 0) return console.log("お客さまの組織はまだありません");
  for (const r of rows) {
    const state = r.access_until && r.access_until <= new Date() ? "終了" : r.is_trial ? "お試し" : "契約中";
    console.log(`${r.id}  ${r.name}  [${state}] 期限：${fmt(r.access_until)}  メンバー ${r.members}・書類 ${r.documents}`);
  }
}

async function create(sql: Sql) {
  const name = a.name?.trim();
  const email = a["admin-email"]?.trim().toLowerCase();
  const adminName = a["admin-name"]?.trim();
  if (!name || name.length > 100) fail("--name に組織名（100文字まで）を指定してください");
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("--admin-email に管理者のメールアドレスを指定してください");
  if (!adminName || adminName.length > 50) fail("--admin-name に管理者の名前（50文字まで）を指定してください");
  const trialDays = a["trial-days"] === undefined ? 14 : Number(a["trial-days"]);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) fail("--trial-days は 0〜365 の整数（0 は期限なし）");
  const password = randomBytes(12).toString("base64url");
  const hash = await hashPassword(password);
  const accessUntil = trialDays === 0 ? null : endOfJstDay(new Date(Date.now() + 9 * 3600_000 + (trialDays - 1) * 86_400_000).toISOString().slice(0, 10));
  const org = await sql.begin(async (tx) => {
    const [dup] = await tx`select 1 from app_auth.users where lower(email) = ${email}`;
    if (dup) fail("このメールアドレスは既に登録されています");
    const [o] = await tx<{ id: string }[]>`
      insert into organizations (name, access_until, is_trial) values (${name}, ${accessUntil}, ${accessUntil !== null}) returning id`;
    await tx`insert into organization_settings (organization_id) values (${o.id})`;
    const [u] = await tx<{ id: string }[]>`insert into app_auth.users (email, encrypted_password) values (${email}, ${hash}) returning id`;
    await tx`insert into profiles (id, display_name) values (${u.id}, ${adminName})`;
    await tx`insert into organization_members (organization_id, user_id, role) values (${o.id}, ${u.id}, 'admin')`;
    await tx`insert into audit_logs (organization_id, action, entity, entity_id, detail)
             values (${o.id}, 'organization.create', 'organization', ${o.id}, ${tx.json({ accessUntil: accessUntil?.toISOString() ?? null, trial: accessUntil !== null })})`;
    return o;
  });
  console.log(`組織を作りました：${name}（${org.id}）`);
  console.log(`利用期限：${fmt(accessUntil)}${accessUntil ? "（お試し）" : ""}`);
  console.log(`管理者のログイン：${email}`);
  console.log(`初期パスワード：${password}`);
  console.log("※ 初期パスワードはここにしか表示しません。お客さまに伝え、最初のログインで「パスワードの変更」から変えてもらってください。");
}

async function extend(sql: Sql) {
  const id = orgId();
  if (!a.none && !a.until) fail("--until 2027-03-31 か --none（期限なし）を指定してください");
  const until = a.none ? null : endOfJstDay(a.until as string);
  const rows = await sql<{ name: string }[]>`
    update organizations set access_until = ${until}, is_trial = false
     where id = ${id} and not is_demo and not is_template and not is_showcase returning name`;
  if (rows.length === 0) fail("組織が見つかりません");
  await sql`insert into audit_logs (organization_id, action, entity, entity_id, detail)
            values (${id}, 'organization.access', 'organization', ${id}, ${sql.json({ accessUntil: until?.toISOString() ?? null })})`;
  console.log(`${rows[0].name}：利用期限を「${fmt(until)}」にしました（お試しの表示は外しました）`);
}

async function usage(sql: Sql) {
  const month = a.month ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) fail("--month は 2026-12 の形で指定してください");
  const from = new Date(`${month}-01T00:00:00+09:00`);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);
  const rows = await sql<{ id: string; name: string; docs: number; pages: number; ocr_pages: number; llm_calls: number; llm_pages: number; llm_in: number; llm_out: number; llm_failed: number }[]>`
    select o.id, o.name,
           (select count(*)::int from documents d where d.organization_id = o.id and d.uploaded_at >= ${from} and d.uploaded_at < ${to}) docs,
           (select coalesce(sum(d.page_count), 0)::int from documents d where d.organization_id = o.id and d.uploaded_at >= ${from} and d.uploaded_at < ${to}) pages,
           coalesce(sum(l.pages) filter (where l.kind = 'ocr' and l.success), 0)::int ocr_pages,
           count(l.*) filter (where l.kind = 'llm')::int llm_calls,
           coalesce(sum(l.pages) filter (where l.kind = 'llm' and l.success), 0)::int llm_pages,
           coalesce(sum(l.input_tokens) filter (where l.kind = 'llm'), 0)::int llm_in,
           coalesce(sum(l.output_tokens) filter (where l.kind = 'llm'), 0)::int llm_out,
           count(l.*) filter (where l.kind = 'llm' and not l.success)::int llm_failed
      from organizations o
      left join ai_usage_logs l on l.organization_id = o.id and l.created_at >= ${from} and l.created_at < ${to}
     where not o.is_demo and not o.is_template and not o.is_showcase
     group by o.id, o.name order by o.name`;
  console.log(`${month} の利用量（日本時間）。AI の費用は Anthropic Console の金額と照らしてください（トークンは失敗した呼び出しの分も含む）`);
  console.log(["組織ID", "組織名", "書類", "ページ", "OCRページ", "AI回数", "AIページ", "AI入力トークン", "AI出力トークン", "AI失敗"].join("\t"));
  for (const r of rows) {
    console.log([r.id, r.name, r.docs, r.pages, r.ocr_pages, r.llm_calls, r.llm_pages, r.llm_in, r.llm_out, r.llm_failed].join("\t"));
  }
}

async function exportOrg(sql: Sql) {
  const id = orgId();
  if (!a.out) fail("--out に保存する ZIP のパスを指定してください");
  // 画面と同じ書き出し（server-only のモジュールを使うため、--conditions=react-server で実行する）
  const { writeFullExport } = await import("../../src/lib/export-all");
  const { ZipWriter } = await import("../../src/lib/zip");
  const out = createWriteStream(a.out);
  const zip = new ZipWriter((chunk) => new Promise<void>((resolve, reject) => out.write(chunk, (e) => (e ? reject(e) : resolve()))));
  const { documents } = await writeFullExport(sql, id, zip);
  await zip.finish();
  await new Promise<void>((resolve) => out.end(resolve));
  console.log(`書き出しました：${a.out}（書類 ${documents} 件）`);
}

async function remove(sql: Sql) {
  const id = orgId();
  const [org] = await sql<{ name: string }[]>`select name from organizations where id = ${id} and not is_demo and not is_template and not is_showcase`;
  if (!org) fail("組織が見つかりません");
  if (a.confirm !== org.name) fail(`消すには --confirm "${org.name}" を付けてください（元に戻せません。先に export で控えを取ってください）`);
  const { deleteFileIfUnused } = await import("../../src/lib/storage");
  const paths = await sql.begin(async (tx) => {
    const files = await tx<{ p: string }[]>`
      select storage_path p from documents where organization_id = ${id}
      union select preview_path from documents where organization_id = ${id} and preview_path is not null`;
    const users = await tx<{ user_id: string }[]>`select user_id from organization_members where organization_id = ${id}`;
    await tx`delete from organizations where id = ${id}`;
    // ほかの組織に所属していない人は、ログインも消す
    await tx`delete from app_auth.users u where u.id = any(${users.map((x) => x.user_id)}::uuid[])
               and not exists (select 1 from organization_members m where m.user_id = u.id)`;
    return files.map((f) => f.p);
  });
  for (const p of paths) await deleteFileIfUnused(p);
  console.log(`${org.name} を削除しました（ファイル ${paths.length} 件を確認して、使われなくなったものを消しました）`);
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) fail("DATABASE_URL が設定されていません（.env.local か環境変数）");
  const sql = postgres(toPostgresJsUrl(url), { max: 2, prepare: false, onnotice: () => {}, types: DB_TYPES });
  try {
    const command = positionals[0];
    if (command === "list") await list(sql);
    else if (command === "create") await create(sql);
    else if (command === "extend") await extend(sql);
    else if (command === "usage") await usage(sql);
    else if (command === "export") await exportOrg(sql);
    else if (command === "delete") await remove(sql);
    else fail("使い方：npm run ops -- list | create | extend | usage | export | delete（詳しくは scripts/ops/org.ts の先頭）");
  } finally {
    await sql.end();
    // export・delete でファイルを扱うときに開いたアプリの接続も閉じる
    await (globalThis as { __dfSql?: Sql }).__dfSql?.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
