"use client";

import { useSupabase } from "@/components/InstantProvider";
import { ErrorView, retryButtonClass } from "@/components/ui/ErrorView";
import { useErrorReference } from "@/components/ui/useErrorReference";

/** Any page error inside the app layout (sidebar stays when signed in). Never shows details. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { supabase } = useSupabase();
  const code = useErrorReference(error, async () => (await supabase.auth.getSession()).data.session?.access_token ?? null);
  return (
    <ErrorView
      title="Something went wrong"
      message="This page couldn't load. Try again, or go back to the Dashboard. If it keeps happening, share the reference code."
      code={code}
      actions={
        <button type="button" onClick={reset} className={retryButtonClass}>
          Try again
        </button>
      }
    />
  );
}
