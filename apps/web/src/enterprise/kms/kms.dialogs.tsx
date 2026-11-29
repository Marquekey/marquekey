import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { useReauth } from "../../infra/reauth.tsx";
import {
  credentialsOf,
  KMS_KEYS_KEY,
  KMS_PROVIDERS,
  type KmsCredentials,
  type KmsKey,
  type KmsProvider,
  type KmsPurpose,
} from "./kms.queries.ts";

const REFERENCE_MAX = 512;

export function useProviderLabels(): Record<KmsProvider, string> {
  const { t } = useLingui();
  return {
    vault_transit: t`HashiCorp Vault (Transit)`,
    gcp_kms: t`Google Cloud KMS`,
    pkcs11: t`HSM (PKCS#11)`,
    aws_kms: t`AWS KMS`,
  };
}

export function usePurposeLabels(): Record<KmsPurpose, string> {
  const { t } = useLingui();
  return { issuer: t`Issuer`, distribution: t`Distribution brands`, root: t`Root` };
}

function CredentialFields({
  provider,
  values,
  onChange,
  error,
}: {
  provider: (typeof KMS_PROVIDERS)[number];
  values: KmsCredentials;
  onChange: (name: string, value: string) => void;
  error: unknown;
}) {
  const { t } = useLingui();
  const ids = useId();
  const errorOf = (name: string) => fieldMessageOf(error, `credentials.${name}`);
  const field = (name: string) => ({
    id: `${ids}-${name}`,
    value: values[name] ?? "",
    onChange: (event: { target: { value: string } }) => onChange(name, event.target.value),
    autoComplete: "off",
    spellCheck: false,
    translate: "no" as const,
  });
  if (provider === "vault_transit") {
    return (
      <>
        <Field label={t`Vault address`} htmlFor={`${ids}-address`} error={errorOf("address")}>
          <Input {...field("address")} type="url" required placeholder="https://vault.example.com" />
        </Field>
        <Field
          label={t`Token`}
          htmlFor={`${ids}-token`}
          error={errorOf("token")}
          hint={t`It is stored encrypted and never shown again.`}
        >
          <Input {...field("token")} type="password" required />
        </Field>
        <Field label={t`Namespace (optional)`} htmlFor={`${ids}-namespace`} error={errorOf("namespace")}>
          <Input {...field("namespace")} />
        </Field>
      </>
    );
  }
  if (provider === "gcp_kms") {
    return (
      <>
        <Field label={t`Service account email`} htmlFor={`${ids}-clientEmail`} error={errorOf("clientEmail")}>
          <Input {...field("clientEmail")} type="email" required />
        </Field>
        <Field
          label={t`Private key`}
          htmlFor={`${ids}-privateKey`}
          error={errorOf("privateKey")}
          hint={t`It is stored encrypted and never shown again.`}
        >
          <Textarea {...field("privateKey")} rows={4} required className="font-mono text-xs" />
        </Field>
      </>
    );
  }
  return (
    <>
      <Field label={t`Token label`} htmlFor={`${ids}-label`} error={errorOf("label")}>
        <Input {...field("label")} required />
      </Field>
      <Field
        label={t`PIN`}
        htmlFor={`${ids}-pin`}
        error={errorOf("pin")}
        hint={t`It is stored encrypted and never shown again.`}
      >
        <Input {...field("pin")} type="password" required />
      </Field>
    </>
  );
}

export function NewKmsKeyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <Dialog open={open} onClose={onClose} title={t`Add a KMS key`}>
      <KmsKeyForm onClose={onClose} />
    </Dialog>
  );
}

function KmsKeyForm({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const providers = useProviderLabels();
  const purposes = usePurposeLabels();
  const providerId = useId();
  const purposeId = useId();
  const referenceId = useId();
  const [provider, setProvider] = useState<(typeof KMS_PROVIDERS)[number]>("vault_transit");
  const [purpose, setPurpose] = useState<KmsPurpose>("issuer");
  const [keyRef, setKeyRef] = useState("");
  const [credentials, setCredentials] = useState<KmsCredentials>({});
  const create = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api<KmsKey>("POST", "/v1/kms-keys", {
          provider,
          keyRef: keyRef.trim(),
          purpose,
          credentials: credentialsOf(credentials),
        }),
      ),
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries({ queryKey: KMS_KEYS_KEY });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <Field label={t`Provider`} htmlFor={providerId} error={fieldMessageOf(create.error, "provider")}>
        <Select
          id={providerId}
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value as (typeof KMS_PROVIDERS)[number]);
            setCredentials({});
          }}
        >
          {KMS_PROVIDERS.map((value) => (
            <option key={value} value={value}>
              {providers[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t`Used for`} htmlFor={purposeId} error={fieldMessageOf(create.error, "purpose")}>
        <Select id={purposeId} value={purpose} onChange={(event) => setPurpose(event.target.value as KmsPurpose)}>
          {(Object.keys(purposes) as KmsPurpose[]).map((value) => (
            <option key={value} value={value}>
              {purposes[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label={t`Key reference`}
        htmlFor={referenceId}
        error={fieldMessageOf(create.error, "keyRef")}
        hint={t`The path or resource name of an Ed25519 key. Marquekey signs a test message before it saves the key.`}
      >
        <Input
          id={referenceId}
          value={keyRef}
          onChange={(event) => setKeyRef(event.target.value)}
          maxLength={REFERENCE_MAX}
          autoComplete="off"
          spellCheck={false}
          translate="no"
          required
        />
      </Field>
      <CredentialFields
        provider={provider}
        values={credentials}
        onChange={(name, value) => setCredentials((current) => ({ ...current, [name]: value }))}
        error={create.error}
      />
      <Notice tone="warning">
        <Trans>
          Only Ed25519 keys work. Once a key signs for a product, remove it only after you rotate what it signs.
        </Trans>
      </Notice>
      <FormError error={create.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" isLoading={create.isPending}>
          <Trans>Add key</Trans>
        </Button>
      </div>
    </form>
  );
}
