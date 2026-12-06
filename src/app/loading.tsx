import { Skeleton } from "@/components/ui/Skeleton";

/** Shown while a page's server-side access check runs. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl p-4">
      <Skeleton variant="detail" />
    </div>
  );
}
