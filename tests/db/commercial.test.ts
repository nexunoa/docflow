/**
 * 商用で使うための守り：利用期限（お試しの終了）・パスワードの再設定。
 * ローカルの PostgreSQL が必要（npm run test:db）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { as, expectPgError, prepareTestDb, type World } from "./helpers";

let w: World;

beforeAll(async () => {
  w = await prepareTestDb();
});

afterAll(async () => {
  await w?.sql.end();
});

async function readyDoc(orgId: string) {
  const [d] = await w.sql<{ id: string; version: number }[]>`
    select id, version from documents where organization_id = ${orgId} and status = 'ready' order by uploaded_at limit 1`;
  expect(d).toBeDefined();
  return d;
}

describe("利用期限", () => {
  afterEach(async () => {
    await w.sql`update organizations set access_until = null, is_trial = false where id = ${w.other.id}`;
  });

  it("期限を過ぎると、修正・確定・アップロード・読み直し・設定・メンバーの追加ができない", async () => {
    await w.sql`update organizations set access_until = now() - interval '1 minute', is_trial = true where id = ${w.other.id}`;
    const doc = await readyDoc(w.other.id);
    const { admin, staff } = w.other.users;
    const expired = /利用期限/;
    await expectPgError(as(w, staff, (tx) => tx`select apply_review_changes(${doc.id}, ${doc.version}, '[]'::jsonb)`), "42501", expired);
    await expectPgError(as(w, staff, (tx) => tx`select confirm_document(${doc.id}, ${doc.version})`), "42501", expired);
    await expectPgError(as(w, staff, (tx) => tx`select request_extraction(${doc.id}, null)`), "42501", expired);
    await expectPgError(as(w, staff, (tx) => tx`select register_document('a.pdf', 'pdf', 'application/pdf', 100, 'db:x', null, ${"0".repeat(64)}, 1, null)`), "42501", expired);
    await expectPgError(as(w, admin, (tx) => tx`select update_org_settings(10, 10, 0.8, null, false)`), "42501", expired);
    await expectPgError(as(w, admin, (tx) => tx`select admin_add_member('new@other.example', '新人', 'staff', 'scrypt$x')`), "42501", expired);
    await expectPgError(as(w, admin, (tx) => tx`select * from delete_document(${doc.id})`), "42501", expired);
  });

  it("期限を過ぎても、閲覧・出力・全データの書き出しの記録はできる", async () => {
    await w.sql`update organizations set access_until = now() - interval '1 minute' where id = ${w.other.id}`;
    const doc = await readyDoc(w.other.id);
    const rows = await as(w, w.other.users.viewer, (tx) => tx`select id from documents where id = ${doc.id}`);
    expect(rows.length).toBe(1);
    await as(w, w.other.users.staff, (tx) => tx`select record_export('csv', 'invoice', array[${doc.id}]::uuid[], 1)`);
    await as(w, w.other.users.admin, (tx) => tx`select record_full_export(3)`);
    const [log] = await w.sql<{ n: number }[]>`select count(*)::int n from audit_logs where organization_id = ${w.other.id} and action = 'export.full'`;
    expect(log.n).toBe(1);
  });

  it("期限内なら、これまでどおり操作できる。全データの書き出しの記録は管理者だけ", async () => {
    await w.sql`update organizations set access_until = now() + interval '3 days', is_trial = true where id = ${w.other.id}`;
    const doc = await readyDoc(w.other.id);
    await as(w, w.other.users.staff, (tx) => tx`select apply_review_changes(${doc.id}, ${doc.version}, '[]'::jsonb)`);
    await expectPgError(as(w, w.other.users.staff, (tx) => tx`select record_full_export(1)`), "42501");
  });

  it("利用者は自分の組織の期限を変えられない", async () => {
    await expectPgError(as(w, w.other.users.admin, (tx) => tx`update organizations set access_until = null where id = ${w.other.id}`), "42501");
  });
});

describe("パスワードの再設定（管理者）", () => {
  const HASH = "scrypt$32768$8$1$c2FsdA$aGFzaA";

  it("同じ組織のメンバーのパスワードを変え、その人のログインを切る", async () => {
    const staff = w.other.users.staff;
    await w.sql`insert into app_auth.sessions (token_hash, user_id, expires_at) values ('t-staff', ${staff}, now() + interval '1 day')`;
    await as(w, w.other.users.admin, (tx) => tx`select admin_reset_password(${staff}, ${HASH})`);
    const [u] = await w.sql<{ encrypted_password: string }[]>`select encrypted_password from app_auth.users where id = ${staff}`;
    expect(u.encrypted_password).toBe(HASH);
    const sessions = await w.sql`select 1 from app_auth.sessions where user_id = ${staff}`;
    expect(sessions.length).toBe(0);
    const [log] = await w.sql<{ n: number }[]>`select count(*)::int n from audit_logs where organization_id = ${w.other.id} and action = 'member.password_reset'`;
    expect(log.n).toBe(1);
  });

  it("ほかの組織の人・自分・デモでは変えられない。担当者は変えられない", async () => {
    await expectPgError(as(w, w.other.users.admin, (tx) => tx`select admin_reset_password(${w.showcase.users.staff}, ${HASH})`), "P0002");
    await expectPgError(as(w, w.other.users.admin, (tx) => tx`select admin_reset_password(${w.other.users.admin}, ${HASH})`), "42501");
    await expectPgError(as(w, w.demo.users.admin, (tx) => tx`select admin_reset_password(${w.demo.users.staff}, ${HASH})`), "42501");
    await expectPgError(as(w, w.other.users.staff, (tx) => tx`select admin_reset_password(${w.other.users.viewer}, ${HASH})`), "42501");
    await expectPgError(as(w, w.other.users.admin, (tx) => tx`select admin_reset_password(${w.other.users.viewer}, 'plain')`), "22023");
  });
});
