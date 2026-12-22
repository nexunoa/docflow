-- 商用で使うための追加（お試し・利用期限・パスワードの変更）
--
-- * organizations.access_until：利用期限（null なら期限なし＝契約中）。is_trial：お試し中か（画面の案内だけに使う）
--   期限を過ぎた組織は、書き込み（アップロード・修正・確定・設定の変更など）を DB 関数で断る。
--   閲覧と出力（全データの書き出しを含む）はできる。やめるときにデータを持ち帰れるように。
--   期限の設定・延長は運営者が scripts/ops/org.ts で行う（利用者は変えられない）。
-- * パスワード：本人の変更はサーバーが現在のパスワードを確かめてから行う（app_auth はアプリのサーバーだけが触る）。
--   管理者による再設定は admin_reset_password（同じ組織のメンバーだけ・デモでは不可）。

alter table public.organizations
  add column access_until timestamptz,
  add column is_trial boolean not null default false;

-- 組織が期限内か（期限なし・期限前なら true）
create or replace function app_private.org_is_open(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select o.access_until is null or o.access_until > now() from public.organizations o where o.id = p_org), false)
$$;

-- 役割の確認だけ（期限は見ない）。期限後もできる操作（出力の記録）に使う
create or replace function app_private.require_member_role(p_roles public.org_role[]) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null then
    raise exception 'ログインしてください' using errcode = '42501';
  end if;
  if not (public.current_org_role() = any (p_roles)) then
    raise exception 'この操作を行う権限がありません' using errcode = '42501';
  end if;
  return v_org;
end $$;

-- 書き込みの関数が使う確認。役割に加えて、利用期限を過ぎていれば断る
create or replace function app_private.require_role(p_roles public.org_role[]) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org uuid := app_private.require_member_role(p_roles);
begin
  if not app_private.org_is_open(v_org) then
    raise exception '利用期限が過ぎているため、この操作はできません（閲覧と書き出しはできます）' using errcode = '42501';
  end if;
  return v_org;
end $$;

-- メンバーの追加も期限内だけ（もとは独自に管理者を確かめていた）
create or replace function public.admin_add_member(
  p_email text, p_display_name text, p_role public.org_role, p_password_hash text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := app_private.require_role(array['admin']::public.org_role[]);
  v_id uuid;
begin
  if (select o.is_demo from public.organizations o where o.id = v_org) then
    raise exception 'デモ環境ではメンバーを追加できません' using errcode = '42501';
  end if;
  if p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(p_email) > 200 then
    raise exception 'メールアドレスの形式が正しくありません' using errcode = '22023';
  end if;
  if exists (select 1 from app_auth.users u where lower(u.email) = lower(p_email)) then
    raise exception 'このメールアドレスは既に登録されています' using errcode = '23514';
  end if;
  if p_password_hash !~ '^scrypt\$' then
    raise exception 'パスワードの形式が正しくありません' using errcode = '22023';
  end if;
  insert into app_auth.users (email, encrypted_password) values (lower(p_email), p_password_hash) returning id into v_id;
  insert into public.profiles (id, display_name) values (v_id, p_display_name);
  insert into public.organization_members (organization_id, user_id, role) values (v_org, v_id, p_role);
  perform app_private.audit(v_org, 'member.add', 'profile', v_id, jsonb_build_object('role', p_role));
  return v_id;
end $$;

-- 出力は期限後もできる（データを持ち帰れるように）
create or replace function public.record_export(p_format text, p_target text, p_document_ids uuid[], p_row_count integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := app_private.require_member_role(array['admin', 'staff']::public.org_role[]);
  v_id uuid;
begin
  if exists (select 1 from unnest(p_document_ids) x(id)
              where not exists (select 1 from public.documents d where d.id = x.id and d.organization_id = v_org)) then
    raise exception '書類が見つかりません' using errcode = 'P0002';
  end if;
  insert into public.export_jobs (organization_id, requested_by, format, target, document_ids, row_count)
  values (v_org, auth.uid(), p_format, p_target, p_document_ids, p_row_count) returning id into v_id;
  perform app_private.audit(v_org, 'export.create', 'export', v_id,
    jsonb_build_object('format', p_format, 'target', p_target, 'documents', cardinality(p_document_ids), 'rows', p_row_count));
  return v_id;
end $$;

-- 全データの書き出しの記録（管理者のみ。期限後もできる）
create or replace function public.record_full_export(p_documents integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := app_private.require_member_role(array['admin']::public.org_role[]);
begin
  perform app_private.audit(v_org, 'export.full', 'organization', v_org, jsonb_build_object('documents', p_documents));
end $$;

-- 管理者が、同じ組織のメンバーのパスワードを再設定する（ハッシュはアプリで作って渡す）。その人のログインはすべて切る
create or replace function public.admin_reset_password(p_user uuid, p_password_hash text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := app_private.require_role(array['admin']::public.org_role[]);
begin
  if (select o.is_demo from public.organizations o where o.id = v_org) then
    raise exception 'デモ環境ではパスワードを変更できません' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception '自分のパスワードは「パスワードの変更」から変えてください' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organization_members m where m.organization_id = v_org and m.user_id = p_user) then
    raise exception 'メンバーが見つかりません' using errcode = 'P0002';
  end if;
  -- ほかの組織にも所属している人は、その組織の管理者が勝手に変えられないようにする
  if exists (select 1 from public.organization_members m where m.user_id = p_user and m.organization_id <> v_org) then
    raise exception 'ほかの組織にも所属しているため、本人に変更してもらってください' using errcode = '42501';
  end if;
  if p_password_hash !~ '^scrypt\$' then
    raise exception 'パスワードの形式が正しくありません' using errcode = '22023';
  end if;
  update app_auth.users set encrypted_password = p_password_hash where id = p_user and not is_anonymous;
  delete from app_auth.sessions where user_id = p_user;
  perform app_private.audit(v_org, 'member.password_reset', 'profile', p_user, '{}'::jsonb);
end $$;

revoke all on function app_private.org_is_open(uuid), app_private.require_member_role(public.org_role[]) from public, anon, authenticated;
revoke all on function public.record_full_export(integer), public.admin_reset_password(uuid, text) from public, anon;
grant execute on function public.record_full_export(integer), public.admin_reset_password(uuid, text) to authenticated;
