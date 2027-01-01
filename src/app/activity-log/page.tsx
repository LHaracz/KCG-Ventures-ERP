import { guardPage } from "@/lib/access/server";
import { Forbidden } from "@/components/access/Forbidden";
import ClientPage from "./client-page";

// Admin only (feature catalog: "/activity-log"); every route it calls is admin only too.
export default async function Page() {
  if ((await guardPage("/activity-log")) === "forbidden") return <Forbidden />;
  return <ClientPage />;
}
