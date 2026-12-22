import Link from "next/link";
import { formatUntil } from "@/lib/format";

/**
 * お試し・利用期限の案内。期限なし（契約中）の組織には出さない。
 * 期限を過ぎた組織は、書き込みを DB が断る。閲覧と書き出しはできることを伝える。
 */
export function AccessBanner({ accessUntil, daysLeft, isTrial, open, isAdmin }: { accessUntil: Date | null; daysLeft: number | null; isTrial: boolean; open: boolean; isAdmin: boolean }) {
  if (!accessUntil) return null;
  const until = formatUntil(accessUntil);
  if (open) {
    const days = daysLeft ?? 0;
    // 契約中の期限は、残り14日を切ったときだけ知らせる
    if (!isTrial && days > 14) return null;
    return (
      <div className="border-b bg-brand-soft px-3 py-1.5 text-xs text-info-strong sm:px-6" role="note">
        {isTrial ? "お試し期間" : "利用期限"}：{until} まで（あと {days} 日）。
        {isTrial ? "続けてお使いいただく場合は、担当者までご連絡ください。" : ""}
      </div>
    );
  }
  return (
    <div className="border-b bg-warning-soft px-3 py-2 text-xs sm:px-6" role="alert">
      <span className="font-semibold">{isTrial ? "お試し期間" : "利用期限"}が終わりました（{until}）。</span>
      アップロード・修正・確定はできません。閲覧と出力はできます。
      {isAdmin && <> データは <Link className="underline" href="/settings#export-all">設定 → すべてのデータを書き出す</Link> から持ち帰れます。</>}
    </div>
  );
}
