"use client";

import { useState } from "react";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { SetPasswordForm } from "@/components/access/SetPasswordForm";
import { ThemeSwitch } from "@/components/ThemeSwitch";

const card = "rounded-lg border border-line bg-surface p-5 shadow-sm";

/** Account Settings: who you are, your password, and this browser's theme. */
export default function AccountPage() {
  const { user } = useSupabase();
  const { me } = useAccess();
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const name = me?.fullName || [me?.firstName, me?.lastName].filter(Boolean).join(" ") || "—";
  const roles = me?.isAdmin ? "Admin" : me?.roles?.length ? me.roles.join(", ") : "No roles assigned";

  return (
    <AuthGuard>
      <div className="mx-auto max-w-2xl space-y-6 text-fg">
        <h1 className="text-2xl font-semibold text-fg-1">Account Settings</h1>

        <section className={card} aria-labelledby="account-heading">
          <h2 id="account-heading" className="mb-3 text-base font-semibold text-fg-1">
            Account
          </h2>
          <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm" data-testid="account-details">
            <dt className="font-medium">Name</dt>
            <dd>{name}</dd>
            <dt className="font-medium">Email</dt>
            <dd className="break-all">{user?.email ?? "—"}</dd>
            <dt className="font-medium">{me?.isAdmin || (me?.roles?.length ?? 0) <= 1 ? "Role" : "Roles"}</dt>
            <dd>{roles}</dd>
          </dl>
        </section>

        <section className={card} aria-label="Password" data-testid="password-card">
          {passwordChanged && (
            <p className="mb-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-success-900" role="status">
              Your password was changed.
            </p>
          )}
          <SetPasswordForm
            key={formKey}
            title="Password"
            intro="Change the password you use to sign in."
            submitLabel="Change password"
            guardUnsaved
            onDone={() => {
              setPasswordChanged(true);
              setFormKey((k) => k + 1);
            }}
          />
        </section>

        <section className={card} aria-labelledby="appearance-heading">
          <h2 id="appearance-heading" className="mb-1 text-base font-semibold text-fg-1">
            Appearance
          </h2>
          <p className="mb-3 text-sm">Choose Light or Dark for this browser.</p>
          <ThemeSwitch />
        </section>
      </div>
    </AuthGuard>
  );
}
