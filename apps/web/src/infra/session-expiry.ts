import { isPublicPathname } from "./pages.ts";

export interface LoginRouter {
  state: { location: { pathname: string; searchStr: string } };
  navigate: (options: { to: "/login"; search: { next: string } }) => Promise<void>;
}

export async function returnToLogin(router: LoginRouter) {
  const { pathname, searchStr } = router.state.location;
  if (isPublicPathname(pathname)) {
    return;
  }
  await router.navigate({ to: "/login", search: { next: `${pathname}${searchStr}` } });
}
