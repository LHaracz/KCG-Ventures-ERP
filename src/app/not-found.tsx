import { ErrorView } from "@/components/ui/ErrorView";

export default function NotFound() {
  return <ErrorView title="We couldn't find that page" message="The link may be old or mistyped." testId="not-found" />;
}
