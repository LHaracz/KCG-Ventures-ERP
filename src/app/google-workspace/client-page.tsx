"use client";

import { Suspense } from "react";
import { AuthGuard } from "@/components/AuthGuard";
import { GoogleWorkspacePage } from "@/components/google/GoogleWorkspacePage";

export default function ClientPage() {
  return (
    <AuthGuard>
      <Suspense fallback={<p className="text-xs text-fg">Loading…</p>}>
        <GoogleWorkspacePage />
      </Suspense>
    </AuthGuard>
  );
}
