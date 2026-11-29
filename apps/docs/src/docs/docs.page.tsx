import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronRight, TextQuote, TriangleAlert } from "lucide-react";
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DOCS_BASE } from "../infra/api.ts";
import { pageQuery, sectionOf } from "./docs.content.ts";
import { NotFound, useNavGroups } from "./docs.layout.tsx";
import { changeDocsLocale, useDocsLocale } from "./docs.locale.ts";
import { SECTION_BY_ID } from "./docs.sections.ts";

const HEADING_MARGIN = ["-112px", "0px", "-70%", "0px"].join(" ");

function parseHtml(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function Breadcrumb({ slug }: { slug: string }) {
  const { t, i18n } = useLingui();
  const section = sectionOf(slug);
  const group = useNavGroups(section).find((candidate) => candidate.pages.some((page) => page.slug === slug));
  return (
    <nav aria-label={t`Breadcrumb`} className="flex min-h-4 items-center gap-1 text-muted-foreground text-xs">
      <span>{i18n._(SECTION_BY_ID[section].title)}</span>
      {group && <ChevronRight className="size-3" />}
      {group && <span>{group.title}</span>}
    </nav>
  );
}

function PageLoadError({ onRetry, isRetrying }: { onRetry: () => void; isRetrying: boolean }) {
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center gap-3 py-24 text-center">
      <span className="inline-flex size-12 items-center justify-center rounded-full border bg-muted/50">
        <TriangleAlert aria-hidden="true" className="size-5 text-muted-foreground" />
      </span>
      <h1 className="font-semibold text-xl">
        <Trans>The page could not load</Trans>
      </h1>
      <p className="text-muted-foreground text-sm">
        <Trans>The documentation could not load. Reload the page to try again.</Trans>
      </p>
      <Button type="button" variant="outline" disabled={isRetrying} onClick={onRetry}>
        <Trans>Try again</Trans>
      </Button>
    </div>
  );
}

export function DocsPage({ slug }: { slug: string }) {
  const { t } = useLingui();
  const page = useQuery(pageQuery(useDocsLocale(), slug));
  const navigate = useNavigate();
  const { hash } = useLocation();
  const article = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const isFirstPage = useRef(true);
  const lastSlug = useRef<string | undefined>(undefined);
  const html = page.data?.html;
  const [activeId, setActiveId] = useState<string>();

  useLayoutEffect(() => {
    const content = html ? parseHtml(html) : null;
    for (const link of content?.querySelectorAll("a[href^='/']") ?? []) {
      link.setAttribute("href", `${DOCS_BASE.replace(/\/$/, "")}${link.getAttribute("href")}`);
    }
    article.current?.replaceChildren(...Array.from(content?.childNodes ?? []));
    if (content && hash) {
      document.getElementById(hash)?.scrollIntoView();
    }
    const headings = Array.from(article.current?.querySelectorAll<HTMLElement>("h2[id], h3[id]") ?? []);
    setActiveId(hash || headings[0]?.id);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((entry) => entry.isIntersecting);
        if (visible) {
          setActiveId(visible.target.id);
        }
      },
      { rootMargin: HEADING_MARGIN },
    );
    for (const heading of headings) {
      observer.observe(heading);
    }
    return () => observer.disconnect();
  }, [html, hash]);

  useEffect(() => {
    if (page.data) {
      const title = page.data.title;
      document.title = t`${title} | Marquekey`;
    }
  }, [page.data, t]);

  useEffect(() => {
    if (!page.data) {
      return;
    }
    if (lastSlug.current === slug) {
      return;
    }
    lastSlug.current = slug;
    if (isFirstPage.current) {
      isFirstPage.current = false;
      return;
    }
    if (!hash) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [page.data, hash, slug]);

  function followInternalLink(event: MouseEvent<HTMLDivElement>) {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    const href = link?.getAttribute("href") ?? "";
    const isPlainClick = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    const prefix = DOCS_BASE.replace(/\/$/, "");
    if (!isPlainClick || !href.startsWith(`${prefix}/`)) {
      return;
    }
    event.preventDefault();
    const [path = "", anchor = ""] = href.slice(prefix.length + 1).split("#");
    void navigate({ to: "/$", params: { _splat: path }, hash: anchor });
  }

  if (page.data === null) {
    return <NotFound />;
  }

  if (page.isError) {
    return <PageLoadError onRetry={() => void page.refetch()} isRetrying={page.isFetching} />;
  }

  return (
    <div className="flex gap-10 xl:gap-14">
      <article className="min-w-0 max-w-3xl flex-1 pb-16">
        <Breadcrumb slug={slug} />
        {page.data ? (
          <header lang={page.data.lang} className="mt-3 mb-8">
            <h1 ref={heading} tabIndex={-1} className="font-semibold text-3xl tracking-tight outline-none">
              {page.data.title}
            </h1>
            <p className="mt-3 text-lg text-muted-foreground leading-relaxed">{page.data.description}</p>
          </header>
        ) : (
          <div aria-hidden="true" className="mt-3 mb-8 h-20" />
        )}
        {page.data?.isStale && (
          <p className="mb-6 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <Trans>
              This translation may be out of date.{" "}
              <Link
                to="/$"
                params={{ _splat: slug }}
                onClick={() => void changeDocsLocale("en")}
                className="underline underline-offset-4"
              >
                Read the English version.
              </Link>
            </Trans>
          </p>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the click handler only routes the links inside the page through the router. */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: links keep their own keyboard behavior; Enter on a link fires this click. */}
        <div ref={article} lang={page.data?.lang} className="docs-content" onClick={followInternalLink} />
      </article>
      {page.data && page.data.toc.length > 1 && (
        <aside className="hidden w-56 shrink-0 xl:block">
          <nav
            aria-label={t`On this page`}
            className="sticky top-32 max-h-[calc(100dvh-10rem)] overflow-y-auto text-sm"
          >
            <p className="mb-3 flex items-center gap-2 font-semibold text-xs">
              <TextQuote className="size-3.5" />
              <Trans>On this page</Trans>
            </p>
            <ul className="flex flex-col border-l">
              {page.data.toc.map((entry) => (
                <li key={entry.id}>
                  <a
                    href={`#${entry.id}`}
                    className={cn(
                      "-ml-px block border-transparent border-l py-1 text-muted-foreground transition-colors hover:text-foreground",
                      entry.depth === 3 ? "pl-6" : "pl-3",
                      activeId === entry.id && "border-ring font-medium text-foreground",
                    )}
                  >
                    {entry.text}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
      )}
    </div>
  );
}
