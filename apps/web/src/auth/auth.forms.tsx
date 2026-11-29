import type { ReactNode } from "react";

export function AuthCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-6 rounded-2xl border bg-card p-6 shadow-[0_1px_0_rgb(0_0_0/0.03)] sm:p-8">
      <div>
        <h1 className="text-balance font-semibold text-2xl tracking-[-0.03em]">{title}</h1>
        {description && <p className="mt-1.5 text-pretty text-muted-foreground text-sm">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export function safeNext(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}
