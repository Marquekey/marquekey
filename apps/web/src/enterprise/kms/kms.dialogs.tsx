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
    name,
    value: values[name] ?? "",
    onChange: (event: { target: { value: string } }) => onChange(name, event.target.value),
    autoComplete: "off",
    spellCheck: false,
    translate: "no" as const,
  });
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

function useReferenceHints(provider: (typeof KMS_PROVIDERS)[number]) {
  const { t } = useLingui();
  if (provider === "gcp_kms") {
    return {
      mldsa: t`The resource name of a key version with the algorithm PQ_SIGN_ML_DSA_65 or PQ_SIGN_ML_DSA_65_EXTERNAL_MU.`,
      ed25519: t`The resource name of a key version with the algorithm EC_SIGN_ED25519.`,
      placeholder: "projects/…/locations/…/keyRings/…/cryptoKeys/…/cryptoKeyVersions/1",
    };
  }
  return {
    mldsa: t`The label of an ML-DSA-65 key pair in the token.`,
    ed25519: t`The label of an Ed25519 key pair in the token.`,
    placeholder: undefined,
  };
}

function ReferenceField({
  name,
  label,
  hint,
  placeholder,
  value,
  onChange,
  error,
}: {
  name: string;
  label: string;
  hint: string;
  placeholder: string | undefined;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} error={error} hint={hint}>
      <Input
        id={id}
        name={name}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={REFERENCE_MAX}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        translate="no"
        className="font-mono text-xs"
        required
      />
    </Field>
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
  const referencesId = useId();
  const [provider, setProvider] = useState<(typeof KMS_PROVIDERS)[number]>("gcp_kms");
  const [purpose, setPurpose] = useState<KmsPurpose>("issuer");
  const [mldsaKeyRef, setMldsaKeyRef] = useState("");
  const [ed25519KeyRef, setEd25519KeyRef] = useState("");
  const hints = useReferenceHints(provider);
  const [credentials, setCredentials] = useState<KmsCredentials>({});
  const create = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api<KmsKey>("POST", "/v1/kms-keys", {
          provider,
          mldsaKeyRef: mldsaKeyRef.trim(),
          ed25519KeyRef: ed25519KeyRef.trim(),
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
      <fieldset className="flex flex-col gap-4" aria-describedby={referencesId}>
        <legend className="font-medium text-sm">
          <Trans>Key pair</Trans>
        </legend>
        <p id={referencesId} className="-mt-2 text-muted-foreground text-sm">
          <Trans>
            Every document is signed by both keys. Marquekey signs a test message with each before it saves them.
          </Trans>
        </p>
        <ReferenceField
          name="mldsaKeyRef"
          label={t`ML-DSA-65 key`}
          hint={hints.mldsa}
          placeholder={hints.placeholder}
          value={mldsaKeyRef}
          onChange={setMldsaKeyRef}
          error={fieldMessageOf(create.error, "mldsaKeyRef")}
        />
        <ReferenceField
          name="ed25519KeyRef"
          label={t`Ed25519 key`}
          hint={hints.ed25519}
          placeholder={hints.placeholder}
          value={ed25519KeyRef}
          onChange={setEd25519KeyRef}
          error={fieldMessageOf(create.error, "ed25519KeyRef")}
        />
      </fieldset>
      <CredentialFields
        provider={provider}
        values={credentials}
        onChange={(name, value) => setCredentials((current) => ({ ...current, [name]: value }))}
        error={create.error}
      />
      <Notice tone="warning">
        <Trans>
          Use both keys only for Marquekey. Once they sign for a product, remove them only after you rotate what they
          sign.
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
