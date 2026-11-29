import { buttonVariants } from "@marquekey/ui/button.tsx";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function LinkButton({
  to,
  variant,
  size,
  children,
}: { to: string; children: ReactNode } & Pick<NonNullable<Parameters<typeof buttonVariants>[0]>, "variant" | "size">) {
  return (
    <Link to={to} className={buttonVariants({ variant, size })}>
      {children}
    </Link>
  );
}
