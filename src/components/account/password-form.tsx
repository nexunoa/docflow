"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePassword, type ChangePasswordInput } from "@/lib/actions/account";
import { safeAction } from "@/lib/client/safe-action";

const EMPTY: Required<ChangePasswordInput> = { current: "", next: "", confirm: "" };

export function PasswordForm() {
  const [v, setV] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const res = await safeAction(() => changePassword(v));
    setBusy(false);
    if (!res.ok) {
      setErrors(res.fieldErrors ?? {});
      toast.error(res.error);
      return;
    }
    setV(EMPTY);
    setErrors({});
    toast.success("パスワードを変更しました。ほかの端末のログインは切れています");
  };
  const field = (id: keyof typeof v, label: string, autoComplete: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`pw-${id}`}>{label}</Label>
      <Input id={`pw-${id}`} type="password" autoComplete={autoComplete} value={v[id]} aria-invalid={!!errors[id]}
        onChange={(e) => setV((c) => ({ ...c, [id]: e.target.value }))} />
      {errors[id] && <p className="text-xs text-destructive">{errors[id]}</p>}
    </div>
  );
  return (
    <form className="grid max-w-sm gap-4 px-5 py-5" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      {field("current", "今のパスワード", "current-password")}
      {field("next", "新しいパスワード（10文字以上）", "new-password")}
      {field("confirm", "新しいパスワード（確認）", "new-password")}
      <div>
        <Button type="submit" variant="brand" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden />}変更する</Button>
      </div>
    </form>
  );
}
