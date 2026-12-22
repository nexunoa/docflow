/**
 * Vercel でのビルドの前処理（package.json の vercel-build）。
 * 本番（VERCEL_ENV=production）のときだけ、環境変数の確認 → マイグレーション → 見本の組織の作り直し（DEMO_ENABLED=false なら作らない）を行う。
 * プレビューでは DB を変更しない。
 */
import postgres from "postgres";
import { toPostgresJsUrl } from "../../src/lib/db/url";
import { migrate } from "../db/migrate";
import { seedShowcase } from "../../src/lib/demo/showcase";
import { checkProductionEnv } from "./production-env";

async function main() {
  if (process.env.VERCEL_ENV !== "production") {
    console.log(`DB の準備：本番ではない（${process.env.VERCEL_ENV ?? "Vercel の外"}）ため、DB は変更しません`);
    return;
  }
  const errors = checkProductionEnv(process.env);
  if (errors.length > 0) {
    console.error("公開に必要な設定が足りません（Vercel の Settings → Environment Variables で設定し、Redeploy してください）：");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const url = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL) as string;
  const sql = postgres(toPostgresJsUrl(url), { max: 1, prepare: false, onnotice: () => {} });
  try {
    // 本番のビルドが2つ同時に動く（続けてマージしたとき）と、片方がデモの元データを消している間に
    // もう片方が書き込んで失敗する。DB の準備は1つずつ行う（接続は1本なので、終わるまでこの鍵を持ち続ける）
    await sql`select pg_advisory_lock(hashtext('docflow:deploy'))`;
    await migrate(sql);
    if (process.env.DEMO_ENABLED === "false") {
      // お客さま用の環境：見本の組織（共通のパスワードでログインできる）とデモの元データは作らない
      console.log("DEMO_ENABLED=false のため、見本の組織とデモの元データは作りません");
    } else {
      await seedShowcase(sql, { password: process.env.SEED_LOGIN_PASSWORD as string });
    }
  } finally {
    await sql.end();
  }
  console.log("DB の準備ができました");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
