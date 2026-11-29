import { useParams } from "@tanstack/react-router";
import { LicensesView } from "./licenses.view.tsx";

export const route = "/$slug";

export function Page() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  return <LicensesView slug={slug} />;
}
