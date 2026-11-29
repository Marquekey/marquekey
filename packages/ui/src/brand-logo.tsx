import { cn } from "./class-names.ts";

interface LogoBrand {
  productName: string | null;
  hasLogo: boolean;
  assets: { logoLight: string; logoDark: string };
}

export function BrandLogo({
  brand,
  className,
  fallbackLabel,
  nameClassName,
}: {
  brand: LogoBrand | undefined;
  className: string;
  fallbackLabel: string;
  nameClassName?: string;
}) {
  if (!brand) {
    return <span aria-hidden="true" className={cn("inline-block", className)} />;
  }
  const { logoLight, logoDark } = brand.assets;
  const visibleName = brand.hasLogo ? null : brand.productName;
  const alt = visibleName ? "" : (brand.productName ?? fallbackLabel);
  return (
    <>
      {logoLight === logoDark ? (
        <img src={logoLight} alt={alt} className={className} />
      ) : (
        <>
          <img src={logoLight} alt={alt} className={cn("dark:hidden", className)} />
          <img src={logoDark} alt={alt} className={cn("hidden dark:block", className)} />
        </>
      )}
      {visibleName && <span className={nameClassName}>{visibleName}</span>}
    </>
  );
}
