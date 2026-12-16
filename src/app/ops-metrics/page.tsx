import { guardPage } from "@/lib/access/server";
import { Forbidden } from "@/components/access/Forbidden";
import ClientPage from "./client-page";

// Admin only (feature catalog: "/ops-metrics"); the data functions also check is_admin().
export default async function Page() {
  if ((await guardPage("/ops-metrics")) === "forbidden") return <Forbidden />;
  return <ClientPage />;
}
