export function appPath(path: string, base: string = import.meta.env.BASE_URL ?? "/"): string {
  return `${base.replace(/\/$/, "")}${path}`;
}
