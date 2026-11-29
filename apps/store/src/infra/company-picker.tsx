import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Field, Input } from "@marquekey/ui/form.tsx";
import { type Contact, managerCompanies, mustChooseCompany } from "./companies.ts";

export const NEW_COMPANY = "new";

export function CompanyPicker({
  uid,
  label,
  contacts,
  target,
  companyName,
  onTarget,
  onCompanyName,
  error,
}: {
  uid: string;
  label: string;
  contacts: Contact[];
  target: string | null;
  companyName: string;
  onTarget: (value: string) => void;
  onCompanyName: (value: string) => void;
  error?: unknown;
}) {
  const { t } = useLingui();
  const companies = managerCompanies(contacts);
  const hasUnmanaged = contacts.some((contact) => contact.portalRole !== "manager");
  return (
    <>
      {mustChooseCompany(contacts) && (
        <Field
          label={label}
          htmlFor={`${uid}-for`}
          error={fieldMessageOf(error, "customerId")}
          hint={
            hasUnmanaged ? (
              <Trans>Only the companies you manage are listed. For another one, ask one of its managers.</Trans>
            ) : undefined
          }
        >
          <select
            id={`${uid}-for`}
            className="h-9 w-full rounded-lg border border-input/70 bg-card px-3 text-sm pointer-coarse:h-11"
            value={target ?? ""}
            onChange={(event) => onTarget(event.target.value)}
          >
            {companies.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            <option value={NEW_COMPANY}>{t`New company`}</option>
          </select>
        </Field>
      )}
      {target === NEW_COMPANY && (
        <Field label={t`Company name`} htmlFor={`${uid}-company`} error={fieldMessageOf(error, "companyName")}>
          <Input
            id={`${uid}-company`}
            name="organization"
            autoComplete="organization"
            required
            value={companyName}
            onChange={(event) => onCompanyName(event.target.value)}
          />
        </Field>
      )}
    </>
  );
}
