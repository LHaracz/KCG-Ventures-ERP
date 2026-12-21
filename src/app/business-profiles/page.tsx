import { guardPage } from "@/lib/access/server";
import { Forbidden } from "@/components/access/Forbidden";
import ClientPage from "./client-page";

// Admin only (feature catalog: "/business-profiles"); the table, history and save function also check is_admin().
export default async function Page() {
  if ((await guardPage("/business-profiles")) === "forbidden") return <Forbidden />;
  return <ClientPage />;
}
