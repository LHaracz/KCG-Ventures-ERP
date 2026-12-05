import Link from "next/link";

/** Shown instead of a page the signed-in employee has no feature for. */
export function Forbidden() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-line bg-surface p-6 text-center text-fg shadow-sm" data-testid="forbidden">
      <h1 className="text-lg font-semibold text-fg">You don&apos;t have access to this feature</h1>
      <p className="mt-2 text-sm text-fg">Ask an admin if you need it.</p>
      <Link href="/" className="mt-4 inline-block rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">
        Go to the Dashboard
      </Link>
    </div>
  );
}
