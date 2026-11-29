import { Trans, useLingui } from "@lingui/react/macro";
import { LOCALES } from "@marquekey/i18n";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { ColorSchemeToggle } from "@marquekey/ui/color-scheme.tsx";
import { LogoMark } from "@marquekey/ui/logo-mark.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Sheet } from "@marquekey/ui/sheet.tsx";
import { SkipLink } from "@marquekey/ui/skip-link.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useParams } from "@tanstack/react-router";
import { FileQuestion, Menu, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { navQuery, type SectionId, searchQuery, sectionOf } from "./docs.content.ts";
import { changeDocsLocale, useDocsLocale } from "./docs.locale.ts";
import { THIRD_PARTY_PAGE } from "./docs.pages.ts";
import { SearchDialog } from "./docs.search-dialog.tsx";
import { SECTIONS } from "./docs.sections.ts";

const NAV_LINK =
  "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-muted-foreground text-sm transition-colors hover:bg-accent/60 hover:text-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-foreground";

export function useNavGroups(section: SectionId) {
  const nav = useQuery(navQuery(useDocsLocale()));
  return (nav.data?.sections ?? []).filter((group) => sectionOf(group.pages[0]?.slug ?? "") === section);
}

function SectionNav({ section, onNavigate }: { section: SectionId; onNavigate?: () => void }) {
  const { t } = useLingui();
  const groups = useNavGroups(section);
  return (
    <nav aria-label={t`Documentation`} className="flex flex-col gap-6">
      {groups.map((group) => (
        <div key={group.title}>
          <p lang={group.lang} className="mb-1.5 px-2.5 font-semibold text-foreground text-xs">
            {group.title}
          </p>
          <ul className="flex flex-col gap-px">
            {group.pages.map((page) => (
              <li key={page.slug}>
                <Link to="/$" params={{ _splat: page.slug }} onClick={onNavigate} className={NAV_LINK}>
                  <span lang={page.lang} className="min-w-0 flex-1 truncate">
                    {page.title}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function useSearchShortcuts(open: () => void, toggle: () => void) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        toggle();
        return;
      }
      const target = event.target;
      const isTyping =
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.key === "/" && !isTyping) {
        event.preventDefault();
        open();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, toggle]);
}

const SEARCH_PREFETCH_DELAY_MS = 1500;

function useSearchPrefetch(locale: ReturnType<typeof useDocsLocale>) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const timer = window.setTimeout(
      () => void queryClient.prefetchQuery(searchQuery(locale)),
      SEARCH_PREFETCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [locale, queryClient]);
}

export function DocsLayout() {
  const { t, i18n } = useLingui();
  const locale = useDocsLocale();
  const nav = useQuery(navQuery(locale));
  useSearchPrefetch(locale);
  const params = useParams({ strict: false });
  const activeSection = sectionOf(params._splat ?? "");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  useSearchShortcuts(
    () => setIsSearchOpen(true),
    () => setIsSearchOpen((isOpen) => !isOpen),
  );

  if (nav.isError) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-center">
        <p>
          <Trans>The documentation could not load. Reload the page to try again.</Trans>
        </p>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[90rem] items-center gap-3 px-4 lg:px-6">
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            aria-label={t`Open navigation`}
            aria-expanded={isMenuOpen}
            className="-ml-1 lg:hidden"
            onClick={() => setIsMenuOpen(true)}
          >
            <Menu aria-hidden="true" className="size-5" />
          </Button>
          <Link to="/" className="flex min-h-7 items-center gap-2 font-semibold tracking-tight">
            <LogoMark className="size-6" />
            <span>
              <Trans>Marquekey</Trans>
            </span>
            <span className="border-l pl-2.5 font-medium text-[0.9375rem] text-muted-foreground">
              <Trans>Docs</Trans>
            </span>
          </Link>
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsSearchOpen(true)}
            aria-label={t`Search the documentation`}
            className="ml-auto w-9 justify-center rounded-lg bg-muted/40 px-0 font-normal text-muted-foreground shadow-none hover:border-foreground/25 hover:bg-muted/40 hover:text-foreground has-[>svg]:px-0 sm:w-72 sm:justify-start sm:px-3 sm:has-[>svg]:px-3 md:ml-8 md:w-80 pointer-coarse:h-9"
          >
            <Search aria-hidden="true" className="size-4 shrink-0" />
            <span className="hidden flex-1 text-left sm:inline">
              <Trans>Search docs</Trans>
            </span>
            <kbd className="hidden rounded border bg-background px-1.5 py-0.5 font-mono text-[0.625rem] sm:inline">
              {isMac ? "⌘K" : <Trans>Ctrl K</Trans>}
            </kbd>
          </Button>
          <div className="flex items-center gap-1 md:ml-auto">
            <Select
              aria-label={t`Language`}
              value={locale}
              onChange={(event) => void changeDocsLocale(event.target.value as typeof locale)}
              className="w-auto px-2"
            >
              {LOCALES.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.name}
                </option>
              ))}
            </Select>
            <ColorSchemeToggle />
          </div>
        </div>
        <div className="mx-auto max-w-[90rem] overflow-x-auto px-2 lg:px-4">
          <nav aria-label={t`Documentation sections`} className="flex h-11 items-stretch gap-1">
            {SECTIONS.map((section) => (
              <Link
                key={section.id}
                to="/$"
                params={{ _splat: section.firstPage }}
                aria-current={section.id === activeSection ? "true" : undefined}
                className={cn(
                  "relative flex items-center gap-2 whitespace-nowrap px-3 font-medium text-muted-foreground text-sm transition-colors hover:text-foreground",
                  section.id === activeSection &&
                    "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ring",
                )}
              >
                <section.icon aria-hidden="true" className="size-4" />
                {i18n._(section.title)}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[90rem] flex-1">
        <aside className="sticky top-[6.3rem] hidden h-[calc(100dvh-6.3rem)] w-72 shrink-0 overflow-y-auto border-r px-4 py-6 lg:block">
          <SectionNav section={activeSection} />
        </aside>
        <main id="main" className="min-w-0 flex-1 px-5 py-8 sm:px-8 lg:px-12 lg:py-10">
          <Outlet />
        </main>
      </div>

      <footer className="border-t">
        <div className="mx-auto flex max-w-[90rem] flex-wrap items-center gap-4 px-4 py-4 text-muted-foreground text-sm lg:px-6">
          <span>
            <Trans>© Marquekey</Trans>
          </span>
          <Link to="/$" params={{ _splat: THIRD_PARTY_PAGE }} className="underline underline-offset-4">
            <Trans>Third-party licenses</Trans>
          </Link>
        </div>
      </footer>

      <Sheet open={isMenuOpen} onClose={() => setIsMenuOpen(false)} title={t`Documentation`}>
        <SectionNav section={activeSection} onNavigate={() => setIsMenuOpen(false)} />
      </Sheet>

      <SearchDialog open={isSearchOpen} onClose={() => setIsSearchOpen(false)} locale={locale} />
    </div>
  );
}

export function NotFound() {
  const { t } = useLingui();
  useEffect(() => {
    document.title = t`Page not found | Marquekey`;
  }, [t]);
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-24 text-center">
      <span className="inline-flex size-12 items-center justify-center rounded-full border bg-muted/50">
        <FileQuestion aria-hidden="true" className="size-5 text-muted-foreground" />
      </span>
      <h1 className="font-semibold text-xl">
        <Trans>Page not found</Trans>
      </h1>
      <p className="text-muted-foreground text-sm">
        <Trans>The page you are looking for does not exist or was moved.</Trans>
      </p>
      <Link to="/" className="text-sm underline underline-offset-4">
        <Trans>Back to the documentation</Trans>
      </Link>
    </div>
  );
}
