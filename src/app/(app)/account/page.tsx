import { Page } from "@/components/common/page";
import { PageHeader, Panel, SectionTitle } from "@/components/common/page-header";
import { PasswordForm } from "@/components/account/password-form";
import { requireUser } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/domain/labels";

export const metadata = { title: "アカウント" };

export default async function AccountPage() {
  const user = await requireUser();
  return (
    <Page>
      <PageHeader title="アカウント" sub={`${user.organizationName}・${user.displayName}（${ROLE_LABEL[user.role]}）`} />
      <SectionTitle>パスワードの変更</SectionTitle>
      <Panel>
        {user.isDemo ? (
          <p className="px-5 py-6 text-sm text-muted-foreground">デモ環境ではパスワードを変更できません。</p>
        ) : (
          <PasswordForm />
        )}
      </Panel>
      <p className="mt-4 text-xs text-muted-foreground">パスワードを忘れたときは、組織の管理者に「設定 → メンバー」から再設定してもらってください。</p>
    </Page>
  );
}
