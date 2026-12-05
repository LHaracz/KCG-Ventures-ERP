/**
 * The Dashboard title: "Welcome, {first name}", else the display name, else
 * "Welcome back".
 */
export function welcomeTitle(person: { firstName?: string | null; fullName?: string | null } | null | undefined): string {
  const first = person?.firstName?.trim();
  if (first) return `Welcome, ${first}`;
  const display = person?.fullName?.trim();
  if (display) return `Welcome, ${display}`;
  return "Welcome back";
}
