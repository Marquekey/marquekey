import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatTime } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { destinationsQuery, QUERY_KEYS, type StorageDestination, summaryQuery } from "./backups.queries.ts";

const EMPTY = {
  name: "",
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  folder: "",
  accessKeyId: "",
  secretAccessKey: "",
};

function NewDestinationForm({ onDone }: { onDone: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = {
    name: useId(),
    endpoint: useId(),
    region: useId(),
    bucket: useId(),
    folder: useId(),
    key: useId(),
    secret: useId(),
  };
  const [form, setForm] = useState(EMPTY);
  const set = (field: keyof typeof EMPTY) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [field]: event.target.value }));
  const create = useMutation({
    mutationFn: () =>
      api<StorageDestination>("POST", "/v1/storage-destinations", {
        name: form.name.trim(),
        provider: "s3",
        config: {
          ...(form.endpoint.trim() ? { endpoint: form.endpoint.trim() } : {}),
          region: form.region.trim() || "us-east-1",
          bucket: form.bucket.trim(),
          ...(form.folder.trim() ? { folder: form.folder.trim() } : {}),
        },
        secrets: { accessKeyId: form.accessKeyId.trim(), secretAccessKey: form.secretAccessKey },
      }),
    onSuccess: async () => {
      setForm(EMPTY);
      await queryClient.invalidateQueries({ queryKey: destinationsQuery.queryKey });
      onDone();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    create.mutate();
  }
  return (
    <form onSubmit={submit} aria-label={t`New S3 destination`} className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(create.error, "name")}>
          <Input id={ids.name} required maxLength={100} autoComplete="off" value={form.name} onChange={set("name")} />
        </Field>
        <Field
          label={t`Endpoint`}
          htmlFor={ids.endpoint}
          error={fieldMessageOf(create.error, "config.endpoint")}
          hint={t`Leave it empty for Amazon S3.`}
        >
          <Input
            id={ids.endpoint}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://s3.eu-central-1.example.com"
            value={form.endpoint}
            onChange={set("endpoint")}
          />
        </Field>
        <Field label={t`Region`} htmlFor={ids.region} error={fieldMessageOf(create.error, "config.region")}>
          <Input id={ids.region} autoComplete="off" spellCheck={false} value={form.region} onChange={set("region")} />
        </Field>
        <Field label={t`Bucket`} htmlFor={ids.bucket} error={fieldMessageOf(create.error, "config.bucket")}>
          <Input
            id={ids.bucket}
            required
            autoComplete="off"
            spellCheck={false}
            value={form.bucket}
            onChange={set("bucket")}
          />
        </Field>
        <Field
          label={t`Folder`}
          htmlFor={ids.folder}
          error={fieldMessageOf(create.error, "config.folder")}
          hint={t`Optional. Backups go under this path in the bucket.`}
        >
          <Input id={ids.folder} autoComplete="off" spellCheck={false} value={form.folder} onChange={set("folder")} />
        </Field>
        <Field label={t`Access key ID`} htmlFor={ids.key} error={fieldMessageOf(create.error, "secrets.accessKeyId")}>
          <Input
            id={ids.key}
            required
            autoComplete="off"
            spellCheck={false}
            value={form.accessKeyId}
            onChange={set("accessKeyId")}
          />
        </Field>
        <Field
          label={t`Secret access key`}
          htmlFor={ids.secret}
          error={fieldMessageOf(create.error, "secrets.secretAccessKey")}
          hint={t`Stored encrypted. Nobody can read it back.`}
        >
          <Input
            id={ids.secret}
            type="password"
            required
            autoComplete="new-password"
            value={form.secretAccessKey}
            onChange={set("secretAccessKey")}
          />
        </Field>
      </div>
      <FormError error={create.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" isLoading={create.isPending}>
          <Trans>Add destination</Trans>
        </Button>
      </div>
    </form>
  );
}

export function DestinationsSection() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const destinations = useInfiniteQuery(destinationsQuery);
  const summary = useQuery(summaryQuery);
  const [isAdding, setIsAdding] = useState(false);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: destinationsQuery.queryKey });
    await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.summary });
  };
  const probe = useMutation({
    mutationFn: (id: string) => api<StorageDestination>("POST", `/v1/storage-destinations/${id}/test`),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api("DELETE", `/v1/storage-destinations/${id}`),
    onSuccess: refresh,
  });
  const choose = useMutation({
    mutationFn: (destinationIds: string[]) => api("PUT", "/v1/backups/destinations", { destinationIds }),
    onSuccess: refresh,
  });
  const items = itemsOf(destinations.data);
  const chosen = summary.data?.destinationIds ?? [];
  const toggle = (id: string, isOn: boolean) =>
    choose.mutate(isOn ? [...chosen, id] : chosen.filter((entry) => entry !== id));
  return (
    <FormSection
      title={t`Copies off this server`}
      description={t`Each backup is copied to the S3 compatible buckets you check. Without one, a lost server takes its backups with it.`}
    >
      <FormError error={probe.error ?? remove.error ?? choose.error} />
      <Table label={t`Storage destinations`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Destination</Trans>
            </Th>
            <Th>
              <Trans>Last test</Trans>
            </Th>
            <Th>
              <Trans>Copy backups here</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={4}
            isLoading={destinations.isPending}
            error={destinations.error}
            isEmpty={items.length === 0}
            emptyIcon={HardDrive}
            emptyTitle={t`No destinations yet`}
          />
          {items.map((destination) => {
            const isChosen = chosen.includes(destination.id);
            const isInUse = isChosen || destination.isInUse;
            return (
              <TableRow key={destination.id}>
                <Td>
                  <span className="block break-words font-medium">{destination.name}</span>
                  <span translate="no" className="block break-all text-muted-foreground text-xs">
                    {destination.endpoint}/{destination.config.bucket}
                    {destination.config.folder ? `/${destination.config.folder}` : ""}
                  </span>
                </Td>
                <Td>
                  {destination.lastTest ? (
                    <div className="flex flex-col items-start gap-1">
                      <Badge tone={destination.lastTest.ok ? "success" : "destructive"} hasGlyph>
                        {destination.lastTest.ok ? t`Passed` : t`Failed`}
                      </Badge>
                      <span className="text-muted-foreground text-xs">{formatTime(destination.lastTest.at)}</span>
                    </div>
                  ) : (
                    <span className="text-muted-foreground text-sm">{t`Not tested`}</span>
                  )}
                </Td>
                <Td>
                  <Checkbox
                    label={<span className="sr-only">{t`Copy backups to ${destination.name}`}</span>}
                    checked={isChosen}
                    disabled={choose.isPending}
                    onChange={(event) => toggle(destination.id, event.target.checked)}
                  />
                </Td>
                <Td align="end">
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t`Test ${destination.name}`}
                      isLoading={probe.isPending && probe.variables === destination.id}
                      onClick={() => probe.mutate(destination.id)}
                    >
                      <Trans>Test</Trans>
                    </Button>
                    {isInUse ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled
                        aria-label={t`Delete ${destination.name}`}
                        title={t`In use: it receives backups or keeps copies, so it cannot be deleted.`}
                      >
                        <Trans>Delete</Trans>
                      </Button>
                    ) : (
                      <ConfirmButton
                        variant="ghost"
                        size="sm"
                        aria-label={t`Delete ${destination.name}`}
                        title={t`Delete ${destination.name}?`}
                        description={t`Only a destination that receives no backups and keeps no copies can be deleted. Objects already in the bucket stay there.`}
                        confirmLabel={t`Delete destination`}
                        onConfirm={() => remove.mutate(destination.id)}
                      >
                        <Trans>Delete</Trans>
                      </ConfirmButton>
                    )}
                  </div>
                </Td>
              </TableRow>
            );
          })}
        </tbody>
      </Table>
      <LoadMore list={destinations} />
      {isAdding ? (
        <NewDestinationForm onDone={() => setIsAdding(false)} />
      ) : (
        <div>
          <Button variant="outline" onClick={() => setIsAdding(true)}>
            <Trans>Add an S3 destination</Trans>
          </Button>
        </div>
      )}
    </FormSection>
  );
}
