import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { asUser, type Tx } from "@/lib/db";
import type { OrgRole } from "@/lib/domain/labels";
import { readSession } from "@/lib/session";

export type OrgSettings = {
  timezone: string;
  maxFileMb: number;
  maxPages: number;
  confidenceThreshold: number;
  staffConfirmLimit: number | null;
  llmEnabled: boolean;
};

export type CurrentUser = {
  userId: string;
  role: OrgRole;
  organizationId: string;
  organizationName: string;
  displayName: string;
  isDemo: boolean;
  isAnonymous: boolean;
  /** 利用期限（null なら期限なし）。過ぎると書き込みはできず、閲覧と書き出しだけ */
  accessUntil: Date | null;
  isTrial: boolean;
  /** 期限内か（期限なしなら true） */
  accessOpen: boolean;
  /** 期限までの日数（切り上げ。期限なしなら null） */
  accessDaysLeft: number | null;
  settings: OrgSettings;
};

/** ログイン中の利用者と所属組織（未ログイン・所属なしなら null） */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await readSession();
  if (!session) return null;
  const rows = await asUser(session.id, (tx) => tx<{
    role: OrgRole; organization_id: string; organization_name: string; display_name: string; is_demo: boolean;
    access_until: Date | null; is_trial: boolean; access_open: boolean; access_days_left: number | null;
    timezone: string; max_file_mb: number; max_pages: number; confidence_threshold: string; staff_confirm_limit: number | null; llm_enabled: boolean;
  }[]>`
    select m.role, o.id organization_id, o.name organization_name, p.display_name, o.is_demo,
           o.access_until, o.is_trial, (o.access_until is null or o.access_until > now()) access_open,
           greatest(0, ceil(extract(epoch from o.access_until - now()) / 86400))::int access_days_left,
           s.timezone, s.max_file_mb, s.max_pages, s.confidence_threshold, s.staff_confirm_limit, s.llm_enabled
      from organizations o
      join organization_members m on m.organization_id = o.id and m.user_id = ${session.id} and m.is_active
      join profiles p on p.id = m.user_id
      join organization_settings s on s.organization_id = o.id
     where o.id = current_org_id()`, session.organizationId);
  const row = rows[0];
  if (!row) return null;
  return {
    userId: session.id,
    role: row.role,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    displayName: row.display_name,
    isDemo: row.is_demo,
    isAnonymous: session.isAnonymous,
    accessUntil: row.access_until,
    isTrial: row.is_trial,
    accessOpen: row.access_open,
    accessDaysLeft: row.access_days_left,
    settings: {
      timezone: row.timezone,
      maxFileMb: row.max_file_mb,
      maxPages: row.max_pages,
      confidenceThreshold: Number(row.confidence_threshold),
      staffConfirmLimit: row.staff_confirm_limit === null ? null : Number(row.staff_confirm_limit),
      llmEnabled: row.llm_enabled,
    },
  };
});

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** 役割が足りなければダッシュボードへ（画面用。Server Actions も同じ確認をし、DB の関数と RLS が最終的に断る） */
export async function requireRole(roles: OrgRole[]): Promise<CurrentUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) redirect("/dashboard?denied=1");
  return user;
}

/** ログイン中の利用者として RLS 付きで実行（データ取得と Server Actions の入口） */
export async function asCurrentUser<T>(fn: (tx: Tx, user: CurrentUser) => Promise<T>): Promise<T> {
  const user = await requireUser();
  return asUser(user.userId, (tx) => fn(tx, user), user.organizationId);
}
