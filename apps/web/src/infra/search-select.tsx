import { useLingui } from "@lingui/react/macro";
import { SearchInput, useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { LoadMore } from "./load-more.tsx";
import { itemsOf, type pagedQuery } from "./paged.ts";

interface Choice {
  id: string;
}

export function SearchSelect<T extends Choice>({
  id,
  query,
  value,
  onChange,
  optionLabel,
  selectedLabel,
  placeholder,
  searchLabel,
  isRequired = false,
}: {
  id: string;
  query: (q: string) => ReturnType<typeof pagedQuery<T>>;
  value: string;
  onChange: (value: string) => void;
  optionLabel: (item: T) => ReactNode;
  selectedLabel?: string;
  placeholder: string;
  searchLabel: string;
  isRequired?: boolean;
}) {
  const { t } = useLingui();
  const [search, setSearch] = useState("");
  const settled = useDebouncedValue(search.trim());
  const list = useInfiniteQuery(query(settled));
  const all = itemsOf(list.data);
  const [chosen, setChosen] = useState<{ id: string; label: ReactNode } | null>(null);
  const items = all;
  const hasValue = value === "" || items.some((item) => item.id === value);
  const fallback = chosen?.id === value ? chosen.label : (selectedLabel ?? value);
  return (
    <div className="flex flex-col gap-2">
      <SearchInput
        aria-label={searchLabel}
        placeholder={t`Search`}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <Select
        id={id}
        required={isRequired}
        value={value}
        onChange={(event) => {
          const next = items.find((item) => item.id === event.target.value);
          setChosen(next ? { id: next.id, label: optionLabel(next) } : null);
          onChange(event.target.value);
        }}
      >
        <option value="">{placeholder}</option>
        {!hasValue && <option value={value}>{fallback}</option>}
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {optionLabel(item)}
          </option>
        ))}
      </Select>
      <LoadMore list={list} />
    </div>
  );
}
