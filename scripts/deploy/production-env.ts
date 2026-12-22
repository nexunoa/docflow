/** 公開環境に必要な環境変数の確認（足りないものを日本語で返す） */
export function checkProductionEnv(env: Record<string, string | undefined>): string[] {
  const errors: string[] = [];
  if (!env.DATABASE_URL) errors.push("DATABASE_URL：Vercel の Storage から Neon を接続するか、Supabase の接続文字列（Transaction pooler）を設定してください");
  const pw = env.SEED_LOGIN_PASSWORD ?? "";
  // お客さま用の環境（DEMO_ENABLED=false）では見本の組織を作らないので、パスワードは要らない
  const needsSeedPassword = env.DEMO_ENABLED !== "false";
  if (needsSeedPassword && pw.length < 12) errors.push("SEED_LOGIN_PASSWORD：見本の組織のログイン用パスワード（12文字以上）を設定してください");
  else if (needsSeedPassword && pw === "docflow-demo-2026") errors.push("SEED_LOGIN_PASSWORD：README に載っているローカル用の値は使えません");
  if ((env.CRON_SECRET ?? "").length < 16) errors.push("CRON_SECRET：毎日の定期処理用の合言葉（16文字以上のランダムな文字列）を設定してください");
  return errors;
}
