import { Navigate } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";
import { rememberReturn } from "./return-to.ts";

export function SignInRedirect() {
  const [from] = useState(() => `${window.location.pathname}${window.location.search}`);
  useLayoutEffect(() => rememberReturn(from), [from]);
  return <Navigate to="/sign-in" replace />;
}
