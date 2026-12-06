import { ErrorView } from "@/components/ui/ErrorView";

/** Shown instead of a page the signed-in employee has no feature for (same look as the error pages). */
export function Forbidden() {
  return <ErrorView title="You don't have access to this feature" message="Ask an admin if you need it." testId="forbidden" />;
}
