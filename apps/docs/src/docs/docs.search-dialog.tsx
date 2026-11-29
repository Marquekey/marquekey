import { Trans, useLingui } from "@lingui/react/macro";
import type { Locale } from "@marquekey/i18n";
import { cn } from "@marquekey/ui/class-names.ts";
import { OVERLAY_MOTION, useModal } from "@marquekey/ui/dialog.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Input } from "@marquekey/ui/form.tsx";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CornerDownLeft, FileText, Search, SearchX } from "lucide-react";
import { useMemo, useState } from "react";
import { searchQuery, sectionOf } from "./docs.content.ts";
import { searchPages } from "./docs.search.ts";
import { SECTIONS } from "./docs.sections.ts";

export function SearchDialog({ open, onClose, locale }: { open: boolean; onClose: () => void; locale: Locale }) {
  const { t, i18n } = useLingui();
  const ref = useModal(open);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmedQuery = query.trim();
  const search = useQuery({ ...searchQuery(locale), enabled: open });
  const entries = search.data?.pages;
  const results = useMemo(() => searchPages(entries ?? [], query), [entries, query]);
  const groups = SECTIONS.map((section) => ({
    section,
    results: results.filter((result) => sectionOf(result.slug) === section.id),
  })).filter((group) => group.results.length > 0);
  const ordered = groups.flatMap((group) => group.results);

  function close() {
    setQuery("");
    setActiveIndex(0);
    onClose();
  }

  function select(index: number) {
    const result = ordered[index];
    if (!result) {
      return;
    }
    onClose();
    void navigate({ to: "/$", params: { _splat: result.slug }, hash: result.anchor });
  }

  return (
    <dialog
      ref={ref}
      aria-label={t`Search the documentation`}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveIndex((index) => Math.min(index + 1, Math.max(ordered.length - 1, 0)));
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex((index) => Math.max(index - 1, 0));
        }
        if (event.key === "Enter") {
          event.preventDefault();
          select(activeIndex);
        }
      }}
      className={`mx-auto mt-[10vh] mb-auto w-[calc(100%-2rem)] max-w-2xl overflow-hidden overscroll-contain rounded-xl border bg-card p-0 text-card-foreground shadow-2xl starting:translate-y-2 ${OVERLAY_MOTION}`}
    >
      {open ? (
        <div className="flex max-h-[75vh] flex-col">
          <div className="flex items-center gap-3 border-b px-4">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <Input
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls="search-options"
              aria-activedescendant={ordered.length > 0 ? `search-option-${activeIndex}` : undefined}
              aria-label={t`Search guides and API endpoints`}
              placeholder={t`Search guides and API endpoints`}
              className="h-14 flex-1 rounded-none border-0 bg-transparent px-0 text-base focus-visible:ring-0 pointer-coarse:h-14"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
            <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground">
              <Trans>ESC</Trans>
            </kbd>
          </div>
          {search.isError ? (
            <p role="alert" className="px-2 py-8 text-center text-muted-foreground text-sm">
              <Trans>The search could not load.</Trans>{" "}
              <button type="button" className="underline underline-offset-4" onClick={() => void search.refetch()}>
                <Trans>Try again</Trans>
              </button>
            </p>
          ) : null}
          {!search.isError && entries === undefined ? (
            <p role="status" className="px-2 py-8 text-center text-muted-foreground text-sm">
              <Trans>Loading the search index…</Trans>
            </p>
          ) : null}
          <div id="search-options" role="listbox" className="flex-1 overflow-y-auto p-2">
            {trimmedQuery || search.isError || entries === undefined ? null : (
              <p className="px-2 py-8 text-center text-muted-foreground text-sm">
                <Trans>Type to search the guides and the API endpoints.</Trans>
              </p>
            )}
            {trimmedQuery && entries !== undefined && ordered.length === 0 ? (
              <EmptyState
                icon={SearchX}
                title={t`No results for "${trimmedQuery}"`}
                description={t`Try fewer words or part of an endpoint path.`}
                isCompact
              />
            ) : null}
            {groups.map((group) => (
              <div key={group.section.id} className="mb-2">
                <p className="flex items-center gap-2 px-2 pt-2 pb-1.5 font-medium text-muted-foreground text-xs">
                  <group.section.icon aria-hidden="true" className="size-3.5" />
                  {i18n._(group.section.title)}
                </p>
                {group.results.map((result) => {
                  const index = ordered.indexOf(result);
                  return (
                    <button
                      key={`${result.slug}#${result.anchor ?? ""}`}
                      id={`search-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === activeIndex}
                      className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left aria-selected:bg-accent"
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => select(index)}
                    >
                      <span className="mt-0.5 flex w-14 shrink-0 justify-center">
                        {result.method ? (
                          <span className="api-method" data-method={result.method.toLowerCase()}>
                            {result.method}
                          </span>
                        ) : (
                          <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-sm">{result.title}</span>
                        <span className="mt-0.5 line-clamp-2 block break-all text-muted-foreground text-xs">
                          {result.description}
                        </span>
                      </span>
                      <CornerDownLeft
                        aria-hidden="true"
                        className={cn(
                          "mt-1 size-3.5 shrink-0 text-muted-foreground opacity-0",
                          index === activeIndex && "opacity-100",
                        )}
                      />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-4 border-t bg-muted/40 px-4 py-2 text-muted-foreground text-xs">
            <span className="flex items-center gap-1.5">
              <kbd className="rounded border bg-background px-1 font-mono">↑</kbd>
              <kbd className="rounded border bg-background px-1 font-mono">↓</kbd>
              <Trans>to navigate</Trans>
            </span>
            <span className="flex items-center gap-1.5">
              <kbd className="rounded border bg-background px-1 font-mono">↵</kbd>
              <Trans>to open</Trans>
            </span>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
