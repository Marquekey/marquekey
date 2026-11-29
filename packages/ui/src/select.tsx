import { useLingui } from "@lingui/react/macro";
import { Check, ChevronDown, Search } from "lucide-react";
import {
  type KeyboardEvent,
  type SelectHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { FOCUS_RING } from "./button.tsx";
import { cn } from "./class-names.ts";
import { HIDDEN_POSITION, useCloseOnOutsideClick, usePopupPosition } from "./popup.ts";

const TYPEAHEAD_RESET_MS = 600;

interface Choice {
  value: string;
  label: string;
  icon: string;
  isDisabled: boolean;
}

const STEP: Record<string, (index: number, count: number) => number> = {
  ArrowDown: (index, count) => Math.min(index + 1, count - 1),
  ArrowUp: (index) => Math.max(index - 1, 0),
  Home: () => 0,
  End: (_, count) => count - 1,
  PageDown: (index, count) => Math.min(index + 8, count - 1),
  PageUp: (index) => Math.max(index - 8, 0),
};

const OPEN_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", " "]);

function readChoices(select: HTMLSelectElement): Choice[] {
  return [...select.options].map((option) => ({
    value: option.value,
    label: option.text,
    icon: option.dataset.icon ?? "",
    isDisabled: option.disabled,
  }));
}

function selectedLabelOf(select: HTMLSelectElement) {
  return select.selectedOptions[0]?.text ?? "";
}

function selectedIconOf(select: HTMLSelectElement) {
  return select.selectedOptions[0]?.dataset.icon ?? "";
}

function OptionIcon({ src }: { src: string }) {
  return <img src={src} alt="" className="size-5 shrink-0 rounded-sm object-contain" />;
}

function nextEnabled(choices: Choice[], from: number, step: (index: number, count: number) => number) {
  let index = step(from, choices.length);
  while (choices[index]?.isDisabled && index !== from) {
    const next = step(index, choices.length);
    if (next === index) {
      return from;
    }
    index = next;
  }
  return index;
}

export function Select({
  id,
  className,
  isSearchable = false,
  disabled,
  children,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  autoFocus,
  title,
  ...nativeProps
}: SelectHTMLAttributes<HTMLSelectElement> & { isSearchable?: boolean }) {
  const { t } = useLingui();
  const selectRef = useRef<HTMLSelectElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeahead = useRef({ text: "", at: 0 });
  const listId = useId();
  const [selectedLabel, setSelectedLabel] = useState("");
  const [selectedIcon, setSelectedIcon] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const popupRef = useRef<HTMLDivElement>(null);
  const outsideRefs = [triggerRef, popupRef];

  const { position, hide } = usePopupPosition({ isOpen, triggerRef, popupRef, fit: "trigger-width" });

  useLayoutEffect(() => {
    const select = selectRef.current;
    if (!select) {
      return;
    }
    if (selectedLabelOf(select) !== selectedLabel) {
      setSelectedLabel(selectedLabelOf(select));
    }
    if (selectedIconOf(select) !== selectedIcon) {
      setSelectedIcon(selectedIconOf(select));
    }
  });

  useEffect(() => {
    const select = selectRef.current;
    const form = select?.form;
    if (!(select && form)) {
      return;
    }
    const syncAfterReset = () =>
      window.setTimeout(() => {
        setSelectedLabel(selectedLabelOf(select));
        setSelectedIcon(selectedIconOf(select));
      });
    form.addEventListener("reset", syncAfterReset);
    return () => form.removeEventListener("reset", syncAfterReset);
  }, []);

  const normalizedQuery = query.trim().toLowerCase();
  const visible = normalizedQuery
    ? choices.filter(
        (choice) =>
          choice.label.toLowerCase().includes(normalizedQuery) || choice.value.toLowerCase().includes(normalizedQuery),
      )
    : choices;

  useEffect(() => {
    if (!isOpen || position === HIDDEN_POSITION) {
      return;
    }
    (isSearchable ? searchRef.current : listRef.current)?.focus();
  }, [isOpen, isSearchable, position]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [isOpen, activeIndex]);

  const dismiss = useCallback(() => {
    setIsOpen(false);
    hide();
  }, [hide]);
  useCloseOnOutsideClick(isOpen, outsideRefs, dismiss);

  const open = () => {
    const select = selectRef.current;
    if (!select || disabled) {
      return;
    }
    const all = readChoices(select);
    setChoices(all);
    setQuery("");
    setActiveIndex(Math.max(select.selectedIndex, 0));
    setIsOpen(true);
  };

  const close = (shouldFocusTrigger: boolean) => {
    dismiss();
    if (shouldFocusTrigger) {
      triggerRef.current?.focus();
    }
  };

  const choose = (choice: Choice | undefined) => {
    const select = selectRef.current;
    if (!(select && choice) || choice.isDisabled) {
      return;
    }
    close(true);
    if (select.value === choice.value) {
      return;
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setValue?.call(select, choice.value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    setSelectedLabel(selectedLabelOf(select));
    setSelectedIcon(selectedIconOf(select));
  };

  const jumpByTypeahead = (key: string) => {
    const now = Date.now();
    const text = now - typeahead.current.at > TYPEAHEAD_RESET_MS ? key : typeahead.current.text + key;
    typeahead.current = { text, at: now };
    const match = visible.findIndex((choice) => !choice.isDisabled && choice.label.toLowerCase().startsWith(text));
    if (match >= 0) {
      setActiveIndex(match);
    }
  };

  const navigate = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close(false);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(visible[activeIndex]);
      return;
    }
    const step = STEP[event.key];
    if (step) {
      event.preventDefault();
      setActiveIndex(nextEnabled(visible, activeIndex, step));
      return;
    }
    if (isSearchable || event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      choose(visible[activeIndex]);
      return;
    }
    jumpByTypeahead(event.key.toLowerCase());
  };

  const activeId = visible[activeIndex] ? `${listId}-${activeIndex}` : undefined;

  return (
    <div className={cn("relative w-full", className)}>
      <select ref={selectRef} disabled={disabled} tabIndex={-1} aria-hidden="true" className="sr-only" {...nativeProps}>
        {children}
      </select>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-label={ariaLabel ?? (selectedLabel === "" && !id ? t`Choose an option` : undefined)}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={nativeProps.required || undefined}
        // biome-ignore lint/a11y/noAutofocus: callers opt in, the same as with the native select this replaces.
        autoFocus={autoFocus}
        title={title}
        disabled={disabled}
        onClick={() => (isOpen ? close(true) : open())}
        onKeyDown={(event) => {
          if (!isOpen && OPEN_KEYS.has(event.key)) {
            event.preventDefault();
            open();
          }
        }}
        className={cn(
          "w-full rounded-lg border border-input/70 bg-card px-3 text-sm transition-colors hover:border-input disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive",
          FOCUS_RING,
          "focus-visible:ring-offset-1",
          "flex h-9 items-center justify-between gap-2 text-left text-foreground pointer-coarse:h-11",
          isOpen && "border-input",
        )}
      >
        {selectedIcon && <OptionIcon src={selectedIcon} />}
        <span className="min-w-0 flex-1 truncate">{selectedLabel || " "}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
            isOpen && "rotate-180",
          )}
        />
      </button>
      {isOpen &&
        triggerRef.current &&
        createPortal(
          <div
            ref={popupRef}
            style={position}
            className="fixed z-[60] flex max-h-80 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-[0_18px_40px_-20px_rgb(0_0_0/0.35)]"
          >
            {isSearchable && (
              <div className="flex items-center gap-2 border-b px-3">
                <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label={t`Search options`}
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  placeholder={t`Search…`}
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={navigate}
                  className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
            )}
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              tabIndex={-1}
              aria-label={ariaLabel}
              aria-activedescendant={isSearchable ? undefined : activeId}
              onKeyDown={navigate}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 outline-none"
            >
              {visible.length === 0 && (
                <p className="px-2 py-6 text-center text-muted-foreground text-sm">{t`No matching options`}</p>
              )}
              {visible.map((choice, index) => {
                const isSelected = choice.label === selectedLabel && choice.value === selectRef.current?.value;
                return (
                  <div
                    key={`${choice.value}-${choice.label}`}
                    id={`${listId}-${index}`}
                    data-index={index}
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    aria-disabled={choice.isDisabled || undefined}
                    onMouseMove={() => !choice.isDisabled && index !== activeIndex && setActiveIndex(index)}
                    onClick={() => choose(choice)}
                    onKeyDown={navigate}
                    className={cn(
                      "flex cursor-default select-none items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm pointer-coarse:py-2.5",
                      index === activeIndex && "bg-accent text-accent-foreground",
                      isSelected && "font-medium",
                      choice.isDisabled && "opacity-50",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {choice.icon && <OptionIcon src={choice.icon} />}
                      <span className="min-w-0 truncate">{choice.label || " "}</span>
                    </span>
                    {isSelected && <Check aria-hidden="true" className="size-4 shrink-0 text-ring" />}
                  </div>
                );
              })}
            </div>
          </div>,
          triggerRef.current.closest("dialog") ?? document.body,
        )}
    </div>
  );
}
