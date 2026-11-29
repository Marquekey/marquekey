import { Trans } from "@lingui/react/macro";
import { type Mode as AnyMode, LIVE_OR_TEST_MODES, type LiveOrTest } from "@marquekey/contracts/primitives";
import { type CSSProperties, useId } from "react";
import { cn } from "./class-names.ts";

export type Mode = AnyMode;

export interface ModeEnvironment {
  mode: Mode;
  name: string;
  color: string;
}

const SELECTED: Record<LiveOrTest, string> = {
  test: "bg-test-mode text-test-mode-foreground",
  live: "bg-live-mode text-live-mode-foreground",
};

const RADIO_BASE =
  "relative flex h-8 min-w-16 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-3 font-medium text-sm transition-colors motion-reduce:transition-none pointer-coarse:h-11 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-1 has-focus-visible:ring-offset-background";

const LINEAR_FROM = 0.040_45;
const CONTRAST_OFFSET = 0.05;

function linearOf(channel: number): number {
  return channel <= LINEAR_FROM ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminanceOf(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) =>
    linearOf(Number.parseInt(color.slice(start, start + 2), 16) / 255),
  );
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function environmentStyle(color: string): CSSProperties {
  const luminance = luminanceOf(color);
  const onBlack = (luminance + CONTRAST_OFFSET) / CONTRAST_OFFSET;
  const onWhite = (1 + CONTRAST_OFFSET) / (luminance + CONTRAST_OFFSET);
  return { backgroundColor: color, color: onBlack >= onWhite ? "#000000" : "#ffffff" };
}

export function ModeSwitch({
  mode,
  onModeChange,
  environments = [],
  className,
}: {
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  environments?: readonly ModeEnvironment[];
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset
      className={cn(
        "inline-flex min-w-0 max-w-full gap-0.5 overflow-x-auto rounded-md border border-input bg-muted p-0.5",
        className,
      )}
    >
      <legend className="sr-only">
        <Trans>Mode</Trans>
      </legend>
      {LIVE_OR_TEST_MODES.map((value) => (
        <label
          key={value}
          className={cn(RADIO_BASE, mode === value ? SELECTED[value] : "text-muted-foreground hover:text-foreground")}
        >
          <input
            type="radio"
            name={name}
            value={value}
            checked={mode === value}
            onChange={() => onModeChange(value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
          <span aria-hidden="true" className={cn("size-1.5 rounded-full bg-current", mode !== value && "opacity-0")} />
          {value === "test" ? <Trans>Test</Trans> : <Trans>Live</Trans>}
        </label>
      ))}
      {environments.map((environment) => {
        const isSelected = mode === environment.mode;
        return (
          <label
            key={environment.mode}
            className={cn(RADIO_BASE, !isSelected && "text-muted-foreground hover:text-foreground")}
            {...(isSelected ? { style: environmentStyle(environment.color) } : {})}
          >
            <input
              type="radio"
              name={name}
              value={environment.mode}
              checked={isSelected}
              onChange={() => onModeChange(environment.mode)}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full"
              style={{ backgroundColor: isSelected ? "currentColor" : environment.color }}
            />
            <span className="max-w-28 truncate" translate="no">
              {environment.name}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
