import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { meQuery } from "./queries.ts";
import { rememberReturn } from "./return-to.ts";
import type { PortalAccount } from "./types.ts";

function SignInRedirect() {
  useEffect(() => {
    rememberReturn(`${window.location.pathname}${window.location.search}`);
  }, []);
  return <Navigate to="/sign-in" replace />;
}

export function SignedIn({ children }: { children: (account: PortalAccount) => ReactNode }) {
  const me = useQuery(meQuery);
  if (me.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (me.isError) {
    return <LoadingOrError error={me.error} />;
  }
  if (!me.data) {
    return <SignInRedirect />;
  }
  return children(me.data);
}
