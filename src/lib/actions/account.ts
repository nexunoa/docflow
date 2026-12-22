"use server";
/**
 * 自分のパスワードの変更。今のパスワードを確かめてから変え、この端末以外のログインを切る。
 * ログインの表（app_auth）はアプリのサーバーだけが触る（ログイン処理と同じ）。
 */
import { cookies } from "next/headers";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";
import { hashToken, record, SESSION_COOKIE, underLimit } from "@/lib/session";
import { validate } from "./helpers";
import type { ActionResult } from "./result";

const schema = z
  .object({
    current: z.string().min(1, "今のパスワードを入力してください").max(200),
    next: z.string().min(10, "新しいパスワードは10文字以上にしてください").max(200),
    confirm: z.string().max(200),
  })
  .refine((v) => v.next === v.confirm, { path: ["confirm"], message: "確認のパスワードが一致しません" })
  .refine((v) => v.next !== v.current, { path: ["next"], message: "今のパスワードと違うものにしてください" });

export type ChangePasswordInput = z.input<typeof schema>;

export async function changePassword(input: ChangePasswordInput): Promise<ActionResult> {
  const user = await requireUser();
  if (user.isAnonymous || user.isDemo) return { ok: false, error: "デモ環境ではパスワードを変更できません" };
  const v = validate(schema, input);
  if (!v.ok) return v.result;
  const bucket = `password:user:${user.userId}`;
  if (!(await underLimit(bucket, 10, 15))) return { ok: false, error: "失敗が続いたため、15分ほどしてから再度お試しください" };
  const [row] = await db()<{ encrypted_password: string | null }[]>`
    select encrypted_password from app_auth.users where id = ${user.userId} and not is_anonymous`;
  if (!(await verifyPassword(v.data.current, row?.encrypted_password))) {
    await record(bucket);
    return { ok: false, error: "今のパスワードが正しくありません", fieldErrors: { current: "今のパスワードが正しくありません" } };
  }
  const hash = await hashPassword(v.data.next);
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
  await db().begin(async (tx) => {
    await tx`update app_auth.users set encrypted_password = ${hash} where id = ${user.userId}`;
    await tx`delete from app_auth.sessions where user_id = ${user.userId} and token_hash <> ${hashToken(token)}`;
    await tx`insert into audit_logs (organization_id, actor_id, action, entity, entity_id) values (${user.organizationId}, ${user.userId}, 'member.password_change', 'profile', ${user.userId})`;
  });
  return { ok: true };
}
