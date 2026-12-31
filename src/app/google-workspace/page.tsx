import { guardPage } from "@/lib/access/server";
import { Forbidden } from "@/components/access/Forbidden";
import ClientPage from "./client-page";

// Admin only (feature catalog: "/google-workspace"); every route it calls is admin only too.
export default async function Page() {
  if ((await guardPage("/google-workspace")) === "forbidden") return <Forbidden />;
  return <ClientPage />;
}
