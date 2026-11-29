import type { FormEvent, ReactNode } from "react";

export function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold">{title}</h2>
        {description && <p className="text-muted-foreground text-sm">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export function FormCard({
  id,
  label,
  onSubmit,
  children,
  actions,
}: {
  id: string;
  label: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <form
      id={id}
      aria-label={label}
      onSubmit={onSubmit}
      className="overflow-hidden rounded-xl border bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]"
    >
      <div className="flex flex-col gap-5 p-5 sm:p-6">{children}</div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/40 px-5 py-4 sm:px-6">
        {actions}
      </div>
    </form>
  );
}
