"use client";

import { Suspense } from "react";
import { AuthGuard } from "@/components/AuthGuard";
import { BusinessProfilesPage } from "@/components/businessProfiles/BusinessProfilesPage";

export default function ClientPage() {
  return (
    <AuthGuard>
      <Suspense fallback={<p className="text-xs text-fg">Loading…</p>}>
        <BusinessProfilesPage />
      </Suspense>
    </AuthGuard>
  );
}
