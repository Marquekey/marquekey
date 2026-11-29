import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { ConfirmButton, ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { Field, FormError, Input, Notice, Radio, Textarea } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, DatabaseBackup, FileUp } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { api } from "../infra/api.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useReauth } from "../infra/reauth.tsx";
import { useIsCloud, useMe } from "../infra/session.ts";
import {
  CSV_TEMPLATE_URL,
  type DataExport,
  type DataImport,
  type DataScope,
  downloadUrl,
  EXPORTS_KEY,
  exportsQuery,
  type ImportSource,
  MOVE_KEY,
  moveQuery,
  reportOf,
  type SecretKey,
  uploadImport,
  type VendorMove,
} from "./data.queries.ts";
import { ReportView } from "./data.report.tsx";

export const route = "/organization/data";

export const permission: Permission = "exports:read";

export const nav: NavEntry = { section: "organization", label: msg`Export and import`, icon: DatabaseBackup };

type KeyKind = "passphrase" | "age";

function KeyFields({
  kind,
  onKind,
  purpose,
}: {
  kind: KeyKind;
  onKind: (kind: KeyKind) => void;
  purpose: "seal" | "open";
}) {
  const { t } = useLingui();
  const id = useId();
  const name = `${id}-kind`;
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-medium text-sm">
        {purpose === "seal" ? <Trans>Encrypt the file with</Trans> : <Trans>Open the file with</Trans>}
      </legend>
      <div className="flex flex-wrap gap-x-5">
        <Radio
          name={name}
          label={t`A passphrase`}
          checked={kind === "passphrase"}
          onChange={() => onKind("passphrase")}
        />
        <Radio
          name={name}
          label={purpose === "seal" ? t`My age public key` : t`My age secret key`}
          checked={kind === "age"}
          onChange={() => onKind("age")}
        />
      </div>
      {kind === "passphrase" ? (
        <Field
          label={t`Passphrase`}
          htmlFor={`${id}-passphrase`}
          hint={
            purpose === "seal"
              ? t`At least 12 characters. Marquekey does not keep it: without it nobody can open the file.`
              : undefined
          }
        >
          <Input id={`${id}-passphrase`} name="passphrase" type="password" minLength={12} required autoComplete="off" />
        </Field>
      ) : (
        <Field
          label={purpose === "seal" ? t`age public key` : t`age secret key`}
          htmlFor={`${id}-age`}
          hint={purpose === "seal" ? t`Starts with age1pq1.` : t`The line that starts with AGE-SECRET-KEY-PQ-1.`}
        >
          <Textarea
            id={`${id}-age`}
            name="age"
            isCode
            required
            rows={purpose === "seal" ? 6 : 2}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      )}
    </fieldset>
  );
}

function keyOf(form: FormData, kind: KeyKind, purpose: "seal" | "open"): SecretKey {
  if (kind === "passphrase") {
    return { passphrase: String(form.get("passphrase") ?? "") };
  }
  const value = String(form.get("age") ?? "").trim();
  return purpose === "seal" ? { recipient: value } : { identity: value };
}

function ExportState({ item }: { item: DataExport }) {
  const { t } = useLingui();
  const labels = {
    pending: t`Waiting`,
    running: t`Building`,
    ready: t`Ready`,
    failed: t`Failed`,
    expired: t`Expired`,
  };
  const tones = {
    pending: "neutral",
    running: "warning",
    ready: "success",
    failed: "destructive",
    expired: "neutral",
  } as const;
  return (
    <Badge tone={tones[item.status]} hasGlyph isInProgress={item.status === "running" || item.status === "pending"}>
      {labels[item.status]}
    </Badge>
  );
}

function DeleteExport({ item }: { item: DataExport }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/cloud/exports/${item.id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: EXPORTS_KEY }),
  });
  const isPending = item.status === "pending";
  return (
    <ConfirmButton
      variant="ghost"
      size="sm"
      title={isPending ? t`Cancel this export?` : t`Delete this export?`}
      description={
        isPending
          ? t`The export is not built.`
          : t`The file is deleted from this server and cannot be downloaded again.`
      }
      confirmLabel={isPending ? t`Cancel export` : t`Delete export`}
      isLoading={remove.isPending}
      onConfirm={() => remove.mutate()}
    >
      {isPending ? <Trans>Cancel</Trans> : <Trans>Delete</Trans>}
    </ConfirmButton>
  );
}

function ExportList() {
  const exports = useInfiniteQuery({
    ...exportsQuery,
    refetchInterval: (query) =>
      itemsOf(query.state.data).some((item) => item.status === "pending" || item.status === "running") ? 5_000 : false,
  });
  const items = itemsOf(exports.data);
  if (exports.isPending || exports.error) {
    return <LoadingOrError error={exports.error} />;
  }
  if (items.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>No exports yet.</Trans>
      </p>
    );
  }
  return (
    <>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="font-medium text-sm">
                <Trans>Requested on {formatDateTime(item.createdAt)}</Trans>
              </p>
              {item.status === "ready" && item.expiresAt && (
                <p className="text-muted-foreground text-xs">
                  <Trans>Available until {formatDateTime(item.expiresAt)}</Trans>
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <ExportState item={item} />
              {item.status === "ready" && (
                <a className={buttonVariants({ variant: "outline", size: "sm" })} href={downloadUrl(item.id)} download>
                  <Trans>Download</Trans>
                </a>
              )}
              {item.status !== "running" && <DeleteExport item={item} />}
            </div>
          </li>
        ))}
      </ul>
      <LoadMore list={exports} />
    </>
  );
}

function ExportForm() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<KeyKind>("passphrase");
  const [scope, setScope] = useState<DataScope>("both");
  const start = useMutation({
    mutationFn: (key: SecretKey) => withReauth(() => api("POST", "/v1/cloud/exports", { scope, ...key })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: EXPORTS_KEY }),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    start.mutate(keyOf(new FormData(event.currentTarget), kind, "seal"));
  };
  const scopes: { value: DataScope; label: string }[] = [
    { value: "both", label: t`Test and live` },
    { value: "live", label: t`Live only` },
    { value: "test", label: t`Test only` },
  ];
  return (
    <FormCard
      id="data-export"
      label={t`Export your data`}
      onSubmit={submit}
      actions={
        <Button type="submit" isLoading={start.isPending}>
          <Trans>Start export</Trans>
        </Button>
      }
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium text-sm">
          <Trans>Data to include</Trans>
        </legend>
        <div className="flex flex-wrap gap-x-5">
          {scopes.map((option) => (
            <Radio
              key={option.value}
              name="scope"
              label={option.label}
              checked={scope === option.value}
              onChange={() => setScope(option.value)}
            />
          ))}
        </div>
      </fieldset>
      <KeyFields kind={kind} onKind={setKind} purpose="seal" />
      <FormError error={start.error} />
    </FormCard>
  );
}

function ExportSection() {
  const { t } = useLingui();
  const capabilities = useQuery(capabilitiesQuery);
  const isLocked = capabilities.data?.items.find((item) => item.capability === "data.portability")?.status === "locked";
  return (
    <FormSection
      title={t`Export`}
      description={t`One encrypted file with your products, plans, customers, licenses, activations, documents, events and usage. Private keys, roots and the secrets of webhooks, Stripe and email never leave; download the root of live from Trust.`}
    >
      {isLocked ? (
        <Notice tone="info">
          <Trans>
            Exporting needs a license with data portability. Exports made before stay available to download until they
            expire.
          </Trans>
        </Notice>
      ) : (
        <ExportForm />
      )}
      <ExportList />
    </FormSection>
  );
}

function SourceChoice({ source, onSource }: { source: ImportSource; onSource: (source: ImportSource) => void }) {
  const { t } = useLingui();
  const name = useId();
  const options: { value: ImportSource; label: string }[] = [
    { value: "marquekey", label: t`Export of Marquekey` },
    { value: "csv", label: t`CSV of licenses` },
    { value: "keygen", label: t`Keygen` },
  ];
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium text-sm">
        <Trans>Where the data comes from</Trans>
      </legend>
      <div className="flex flex-wrap gap-x-5">
        {options.map((option) => (
          <Radio
            key={option.value}
            name={name}
            label={option.label}
            checked={source === option.value}
            onChange={() => onSource(option.value)}
          />
        ))}
      </div>
    </fieldset>
  );
}

function CsvFields({ file, onFile }: { file: File | null; onFile: (file: File | null) => void }) {
  const { t } = useLingui();
  const me = useMe();
  const productId = useId();
  const products = useQuery(productsQuery(me.session.vendorId ?? ""));
  return (
    <>
      <Field
        label={t`Product of the licenses`}
        htmlFor={productId}
        hint={t`Every row becomes a license of this product, in the mode you are working in.`}
      >
        <Select id={productId} name="productId" required defaultValue="">
          <option value="" disabled>
            {t`Choose a product`}
          </option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
      </Field>
      <Dropzone
        id="data-import-csv"
        accept=".csv"
        icon={FileUp}
        title={t`Drop the CSV here or choose it`}
        hint={t`UTF-8, one license per row.`}
        file={file}
        isRequired
        onFile={onFile}
        onClear={() => onFile(null)}
      />
      <p className="text-sm">
        <a className="font-medium text-link underline-offset-4 hover:underline" href={CSV_TEMPLATE_URL} download>
          <Trans>Download the CSV template</Trans>
        </a>
      </p>
    </>
  );
}

function KeygenFields({
  file,
  onFile,
  tokenKey,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  tokenKey: number;
}) {
  const { t } = useLingui();
  const id = useId();
  const [via, setVia] = useState<"file" | "account">("file");
  const name = `${id}-via`;
  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium text-sm">
          <Trans>Read Keygen from</Trans>
        </legend>
        <div className="flex flex-wrap gap-x-5">
          <Radio name={name} label={t`A file`} checked={via === "file"} onChange={() => setVia("file")} />
          <Radio
            name={name}
            label={t`My Keygen account`}
            checked={via === "account"}
            onChange={() => setVia("account")}
          />
        </div>
      </fieldset>
      {via === "file" ? (
        <Dropzone
          id="data-import-keygen"
          accept=".json"
          icon={FileUp}
          title={t`Drop the Keygen export here or choose it`}
          hint={t`A JSON file with your policies, users and licenses.`}
          file={file}
          isRequired
          onFile={onFile}
          onClear={() => onFile(null)}
        />
      ) : (
        <>
          <Field label={t`Account id or slug`} htmlFor={`${id}-account`}>
            <Input id={`${id}-account`} name="keygenAccount" required autoComplete="off" spellCheck={false} />
          </Field>
          <Field
            key={tokenKey}
            label={t`Read-only token`}
            htmlFor={`${id}-token`}
            hint={t`Marquekey only reads with it and does not keep it. It is never shown again.`}
          >
            <Input id={`${id}-token`} name="keygenToken" type="password" required autoComplete="off" />
          </Field>
          <Field label={t`Keygen address`} htmlFor={`${id}-url`} hint={t`Only for a self-hosted Keygen.`}>
            <Input
              id={`${id}-url`}
              name="keygenUrl"
              type="url"
              inputMode="url"
              placeholder="https://api.keygen.sh"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        </>
      )}
    </>
  );
}

function formOf(source: ImportSource, event: FormEvent<HTMLFormElement>, kind: KeyKind, file: File | null) {
  const input = new FormData(event.currentTarget);
  const form = new FormData();
  form.set("source", source);
  form.set("scope", "both");
  if (file) {
    form.set("file", file);
  }
  if (source === "marquekey") {
    for (const [name, value] of Object.entries(keyOf(input, kind, "open"))) {
      form.set(name, value);
    }
    return form;
  }
  for (const name of ["productId", "keygenAccount", "keygenToken", "keygenUrl"]) {
    const value = String(input.get(name) ?? "").trim();
    if (value !== "") {
      form.set(name, value);
    }
  }
  return form;
}

function ImportFrozen({ move }: { move: VendorMove }) {
  const { t } = useLingui();
  return (
    <FormSection title={t`Import data`}>
      <Notice tone="info">
        {move.movedAt === null ? (
          <Trans>
            This vendor is moving to <span translate="no">{move.url}</span>. Imports stay closed until the move is
            canceled.
          </Trans>
        ) : (
          <Trans>
            This vendor moved to <span translate="no">{move.url}</span>, so imports are closed here.
          </Trans>
        )}
      </Notice>
    </FormSection>
  );
}

function isMovingOrMoved(move: VendorMove | undefined) {
  return move !== undefined && (move.status === "moving" || move.movedAt !== null);
}

function ImportSection() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const capabilities = useQuery(capabilitiesQuery);
  const isLocked = capabilities.data?.items.find((item) => item.capability === "data.portability")?.status === "locked";
  const [source, setSource] = useState<ImportSource>("marquekey");
  const [file, setFile] = useState<File | null>(null);
  const [tokenKey, setTokenKey] = useState(0);
  const [kind, setKind] = useState<KeyKind>("passphrase");
  const [checked, setChecked] = useState<{ item: DataImport; key: SecretKey | null } | null>(null);
  const check = useMutation({
    mutationFn: ({ form, key }: { form: FormData; key: SecretKey | null }) =>
      uploadImport(form).then((item) => ({ item, key })),
    onSuccess: setChecked,
  });
  const apply = useMutation({
    mutationFn: (current: { item: DataImport; key: SecretKey | null }) =>
      withReauth(() => api<DataImport>("POST", `/v1/cloud/imports/${current.item.id}/apply`, current.key ?? {})),
    onSuccess: (item) => setChecked((current) => (current ? { ...current, item } : null)),
  });
  const changeSource = (next: ImportSource) => {
    setSource(next);
    setFile(null);
    setChecked(null);
    check.reset();
    apply.reset();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const hasFile = file !== null;
    const input = new FormData(event.currentTarget);
    const isAccount = source === "keygen" && String(input.get("keygenAccount") ?? "") !== "";
    if (!hasFile && !isAccount) {
      return;
    }
    setChecked(null);
    check.mutate({
      form: formOf(source, event, kind, isAccount ? null : file),
      key: source === "marquekey" ? keyOf(input, kind, "open") : null,
    });
    setTokenKey((value) => value + 1);
  };
  const cancel = useMutation({
    mutationFn: (current: { item: DataImport }) => api("DELETE", `/v1/cloud/imports/${current.item.id}`),
    onSuccess: () => setChecked(null),
  });
  const failedReport = reportOf(check.error) ?? reportOf(apply.error);
  const isBlocked = source !== "marquekey" && isLocked;
  return (
    <FormSection
      title={t`Import data`}
      description={t`Bring data into this vendor from another Marquekey, keeping the ids so the instances of your customers keep refreshing without activating again, or from a CSV or Keygen. Nothing changes until you apply the import. An import of Marquekey needs a vendor with no live licenses; hosts, domains, Stripe, webhooks and API keys are set up again here.`}
    >
      <FormCard
        id="data-import"
        label={t`Import data`}
        onSubmit={submit}
        actions={
          <Button
            type="submit"
            variant="outline"
            isLoading={check.isPending}
            disabled={isBlocked || (source !== "keygen" && file === null)}
          >
            <Trans>Check the data</Trans>
          </Button>
        }
      >
        <SourceChoice source={source} onSource={changeSource} />
        {isBlocked && (
          <Notice tone="info">
            <Trans>Importing a CSV or Keygen needs a license with data portability.</Trans>
          </Notice>
        )}
        {source === "marquekey" && (
          <>
            <Dropzone
              id="data-import-file"
              accept=".age"
              icon={FileUp}
              title={t`Drop the export file here or choose it`}
              hint={t`The file ends in .tar.zst.age.`}
              file={file}
              isRequired
              onFile={setFile}
              onClear={() => setFile(null)}
            />
            <KeyFields kind={kind} onKind={setKind} purpose="open" />
          </>
        )}
        {source === "csv" && !isBlocked && <CsvFields file={file} onFile={setFile} />}
        {source === "keygen" && !isBlocked && <KeygenFields file={file} onFile={setFile} tokenKey={tokenKey} />}
        <FormError error={check.error} />
      </FormCard>
      {failedReport && <ReportView report={failedReport} />}
      {checked && (
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
          <p className="font-medium">
            {checked.item.status === "applied" ? (
              <Trans>The import is applied.</Trans>
            ) : (
              <Trans>The file is ready. Review what comes in, then apply it.</Trans>
            )}
          </p>
          <ReportView report={checked.item.report} />
          {checked.item.status === "ready" && (
            <div className="flex flex-wrap gap-2">
              <ConfirmButton
                title={t`Apply this import?`}
                description={t`The records are added to this vendor and cannot be removed in one step.`}
                confirmLabel={t`Apply import`}
                isLoading={apply.isPending}
                onConfirm={() => apply.mutate(checked)}
              >
                <Trans>Apply import</Trans>
              </ConfirmButton>
              <Button
                type="button"
                variant="outline"
                isLoading={cancel.isPending}
                onClick={() => cancel.mutate(checked)}
              >
                <Trans>Cancel import</Trans>
              </Button>
            </div>
          )}
          <FormError error={apply.error ?? cancel.error} />
        </div>
      )}
    </FormSection>
  );
}

type StepState = "done" | "current" | "later";

function stepStateOf(isDone: boolean, isCurrent: boolean): StepState {
  if (isDone) {
    return "done";
  }
  return isCurrent ? "current" : "later";
}

function MoveSteps({ move }: { move: VendorMove }) {
  const { t } = useLingui();
  const flags = [move.finalExport?.status === "ready", move.hasChangedSource, move.hasChangedSource, false];
  const currentIndex = flags.indexOf(false);
  const steps = [
    {
      text: <Trans>Cloud froze your licenses, customers and plans and builds the final export.</Trans>,
    },
    {
      text: (
        <Trans>
          Install self-hosted, import the export and your root of live, rotate the issuer and connect Stripe there.
        </Trans>
      ),
    },
    {
      text: (
        <Trans>
          Declare the host of the self-hosted server as an external host of each product and change its source to it.
        </Trans>
      ),
    },
    { text: <Trans>Finish the move once the instances talk to the new server.</Trans> },
  ];
  const labels: Record<StepState, string> = { done: t`Done`, current: t`Next`, later: t`Later` };
  return (
    <ol className="flex flex-col gap-3 text-sm">
      {steps.map((step, index) => {
        const state = stepStateOf(flags[index] === true, index === currentIndex);
        return (
          <li
            key={String(index)}
            aria-current={state === "current" ? "step" : undefined}
            className="flex items-start gap-3"
          >
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border font-medium text-xs tabular-nums",
                state === "done" && "border-success bg-success/10 text-success",
                state === "current" && "border-primary bg-primary text-primary-foreground",
                state === "later" && "text-muted-foreground",
              )}
            >
              {state === "done" ? <Check className="size-3" /> : index + 1}
            </span>
            <span className={cn("min-w-0", state === "later" && "text-muted-foreground")}>
              <span className="sr-only">{labels[state]}: </span>
              {step.text}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function MoveSection({ move }: { move: VendorMove }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<KeyKind>("passphrase");
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: MOVE_KEY });
    void queryClient.invalidateQueries({ queryKey: EXPORTS_KEY });
  };
  const action = useMutation({
    mutationFn: (input: { path: string; body?: unknown }) =>
      withReauth(() => api<VendorMove>("POST", input.path, input.body)),
    onSuccess: refresh,
  });
  const isMoving = move.status === "moving";
  const finishHintId = useId();
  const [pendingBody, setPendingBody] = useState<Record<string, unknown> | null>(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPendingBody({ url: String(form.get("url") ?? ""), ...keyOf(form, kind, "seal") });
  };
  if (move.movedAt !== null) {
    return (
      <FormSection title={t`Move to self-hosted`}>
        <Notice tone="info">
          <Trans>
            This vendor moved to <span translate="no">{move.url}</span> on {formatDateTime(move.movedAt)}. You can
            cancel the plan and delete the vendor.
          </Trans>
        </Notice>
      </FormSection>
    );
  }
  return (
    <FormSection
      title={t`Move to self-hosted`}
      description={t`Take your licenses to your own server. Your customers keep their keys and their instances move by themselves on the next check-in; new installations need a release of your app that points to the new server.`}
    >
      {isMoving ? (
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
          <p className="text-sm">
            <Trans>
              Moving to <span translate="no">{move.url}</span>. Instances still on the old address:{" "}
              {move.pendingActivations}.
            </Trans>
          </p>
          <MoveSteps move={move} />
          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              title={t`Finish the move?`}
              description={plural(move.pendingActivations, {
                one: "Stripe disconnects from cloud, so only the self-hosted server processes renewals. # instance is still on the old address and keeps refreshing there.",
                other:
                  "Stripe disconnects from cloud, so only the self-hosted server processes renewals. # instances are still on the old address and keep refreshing there.",
              })}
              confirmLabel={t`Finish the move`}
              disabled={!move.hasChangedSource}
              aria-describedby={move.hasChangedSource ? undefined : finishHintId}
              isLoading={action.isPending}
              onConfirm={() => action.mutate({ path: "/v1/cloud/vendor/move/finish" })}
            >
              <Trans>Finish the move</Trans>
            </ConfirmButton>
            {!move.hasChangedSource && (
              <ConfirmButton
                variant="outline"
                title={t`Cancel the move?`}
                description={t`Licenses, customers, plans and the store work again in cloud.`}
                confirmLabel={t`Cancel the move`}
                onConfirm={() => action.mutate({ path: "/v1/cloud/vendor/move/cancel" })}
              >
                <Trans>Cancel the move</Trans>
              </ConfirmButton>
            )}
          </div>
          {!move.hasChangedSource && (
            <p id={finishHintId} className="text-muted-foreground text-sm">
              <Trans>Change the source of a product to the self-hosted server before finishing the move.</Trans>
            </p>
          )}
          <FormError error={action.error} />
        </div>
      ) : (
        <FormCard
          id="vendor-move"
          label={t`Move to self-hosted`}
          onSubmit={submit}
          actions={
            <Button type="submit" variant="destructive" isLoading={action.isPending}>
              <Trans>Freeze and move</Trans>
            </Button>
          }
        >
          <Field
            label={t`Address of the self-hosted server`}
            htmlFor="vendor-move-url"
            hint={t`New installations that activate in cloud are sent here.`}
          >
            <Input
              id="vendor-move-url"
              name="url"
              type="url"
              inputMode="url"
              placeholder="https://licenses.example.com"
              required
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <KeyFields kind={kind} onKind={setKind} purpose="seal" />
          <FormError error={action.error} />
          <ConfirmDialog
            open={pendingBody !== null}
            onClose={() => setPendingBody(null)}
            title={t`Freeze and move?`}
            description={t`Licenses, customers, plans and the store freeze in cloud until you finish or cancel the move.`}
            confirmLabel={t`Freeze and move`}
            isPending={action.isPending}
            onConfirm={() =>
              action.mutate(
                { path: "/v1/cloud/vendor/move", body: pendingBody },
                { onSuccess: () => setPendingBody(null) },
              )
            }
          />
        </FormCard>
      )}
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  const isCloud = useIsCloud();
  const move = useQuery({ ...moveQuery, enabled: isCloud });
  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <title>{t`Export and import`}</title>
      <PageHeader
        icon={DatabaseBackup}
        title={t`Export and import`}
        description={t`Your data is yours. Take a copy, bring data from another Marquekey or move to your own server.`}
      />
      <LiveWrites>
        <ExportSection />
        {move.data && isMovingOrMoved(move.data) ? <ImportFrozen move={move.data} /> : <ImportSection />}
        {move.data && <MoveSection move={move.data} />}
      </LiveWrites>
    </div>
  );
}
