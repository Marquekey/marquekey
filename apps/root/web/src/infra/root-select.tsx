import { useLingui } from "@lingui/react/macro";
import { Field } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import type { RootKey } from "./queries.ts";

const KID_SHOWN = 12;

export function RootSelect({
  id,
  roots,
  value,
  onChange,
}: {
  id: string;
  roots: RootKey[];
  value: string;
  onChange: (kid: string) => void;
}) {
  const { t } = useLingui();
  return (
    <Field label={t`Root`} htmlFor={id}>
      <Select id={id} required value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="" disabled>
          {t`Choose a root`}
        </option>
        {roots.map((root) => (
          <option key={root.kid} value={root.kid}>
            {`${root.productId} (${root.mode}) ${root.kid.slice(0, KID_SHOWN)}`}
          </option>
        ))}
      </Select>
    </Field>
  );
}
