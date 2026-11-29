import { Trans, useLingui } from "@lingui/react/macro";
import { Field, Input, Notice } from "@marquekey/ui/form.tsx";
import { useId } from "react";

const UNLIMITED_ACTIVATIONS = 1_000_000_000;
const LIMIT_ENTRY = /^([^=\s]+)\s*=\s*(\d+)$/;
const ALL_FEATURES = "*";

export interface RequestWant {
  features?: string[];
  limits?: Record<string, number>;
  mac?: number;
}

export interface CeilingText {
  features: string;
  limits: string;
  mac: string;
}

export interface Ceiling {
  features: string[];
  limits: Record<string, number>;
  mac: number;
}

const EMPTY: CeilingText = { features: "", limits: "", mac: "" };

const entriesOf = (text: string) =>
  text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

export function ceilingOf(edits: Partial<CeilingText>, limitsProblem: string): Ceiling {
  const text = { ...EMPTY, ...edits };
  const limits = entriesOf(text.limits).map((entry) => {
    const match = LIMIT_ENTRY.exec(entry);
    if (!match?.[1] || !match[2]) {
      throw new Error(limitsProblem);
    }
    return [match[1], Number(match[2])] as const;
  });
  return { features: entriesOf(text.features), limits: Object.fromEntries(limits), mac: Number(text.mac) };
}

export const asksEveryFeature = (edits: Partial<CeilingText>) => entriesOf(edits.features ?? "").includes(ALL_FEATURES);

function Requested({ want }: { want: RequestWant }) {
  const features = (want.features ?? []).join(", ");
  const limits = Object.entries(want.limits ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
  const mac = want.mac ?? UNLIMITED_ACTIVATIONS;
  return (
    <dl className="grid gap-x-4 gap-y-1 text-muted-foreground text-xs sm:grid-cols-[auto_1fr]">
      <dt>
        <Trans>Requested features</Trans>
      </dt>
      <dd>
        <code translate="no" className="break-all font-mono">
          {features || "-"}
        </code>
      </dd>
      <dt>
        <Trans>Requested limits</Trans>
      </dt>
      <dd>
        <code translate="no" className="break-all font-mono">
          {limits || "-"}
        </code>
      </dd>
      <dt>
        <Trans>Requested activations per license</Trans>
      </dt>
      <dd className="tabular-nums">{mac}</dd>
    </dl>
  );
}

export function CeilingFields({
  want,
  edits,
  onChange,
}: {
  want: RequestWant | undefined;
  edits: Partial<CeilingText>;
  onChange: (edit: Partial<CeilingText>) => void;
}) {
  const { t } = useLingui();
  const featuresId = useId();
  const limitsId = useId();
  const macId = useId();
  const text = { ...EMPTY, ...edits };
  return (
    <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
      <legend className="px-1 font-medium text-sm">
        <Trans>Ceiling of this reseller</Trans>
      </legend>
      <Notice tone="warning">
        <Trans>
          Write what you agreed with this reseller: the certificate can never go above it. What the request asks for is
          only a reference, because a reseller with its own server writes that request.
        </Trans>
      </Notice>
      {want && <Requested want={want} />}
      <Field label={t`Features`} htmlFor={featuresId} hint={t`Comma-separated feature keys, or * for all of them.`}>
        <Input
          id={featuresId}
          required
          autoComplete="off"
          spellCheck={false}
          value={text.features}
          onChange={(event) => onChange({ features: event.target.value })}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Limits`} htmlFor={limitsId} hint={t`For example seats=10, nodes=2. Empty means no ceiling.`}>
          <Input
            id={limitsId}
            autoComplete="off"
            spellCheck={false}
            value={text.limits}
            onChange={(event) => onChange({ limits: event.target.value })}
          />
        </Field>
        <Field label={t`Activations per license`} htmlFor={macId}>
          <Input
            id={macId}
            type="number"
            inputMode="numeric"
            required
            min={1}
            max={UNLIMITED_ACTIVATIONS}
            value={text.mac}
            onChange={(event) => onChange({ mac: event.target.value })}
          />
        </Field>
      </div>
    </fieldset>
  );
}
