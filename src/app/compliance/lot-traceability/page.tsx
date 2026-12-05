import { Suspense } from "react";
import { guardPage } from "@/lib/access/server";
import { Forbidden } from "@/components/access/Forbidden";
import ClientPage from "./client-page";

// Access is checked on the server for every request (feature catalog: "/compliance/lot-traceability").
export default async function Page() {
  if ((await guardPage("/compliance/lot-traceability")) === "forbidden") return <Forbidden />;
  return (
    <Suspense fallback={null}>
      <ClientPage />
    </Suspense>
  );
}
