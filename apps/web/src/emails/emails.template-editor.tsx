import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import {
  EMAILS_KEY,
  type EmailKeyEntry,
  type EmailLocale,
  type EmailPreview,
  type EmailTemplate,
} from "./emails.queries.ts";

export function TemplateEditor({
  entry,
  locale,
  productId,
  template,
}: {
  entry: EmailKeyEntry;
  locale: EmailLocale;
  productId: string | null;
  template: EmailTemplate;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const canSave = useAllows("emailTemplates.put");
  const canReset = useAllows("emailTemplates.reset");
  const canSendTest = useAllows("emailTemplates.sendTest");
  const ids = { subject: useId(), body: useId() };
  const [subject, setSubject] = useState(template.subject);
  const [bodyMd, setBodyMd] = useState(template.bodyMd);
  const scope = { locale, productId };
  const refresh = () => queryClient.invalidateQueries({ queryKey: EMAILS_KEY });
  const save = useMutation({
    mutationFn: () => api<EmailTemplate>("PUT", `/v1/email-templates/${entry.emailKey}`, { ...scope, subject, bodyMd }),
    onSuccess: refresh,
  });
  const reset = useMutation({
    mutationFn: () =>
      api(
        "DELETE",
        `/v1/email-templates/${entry.emailKey}?locale=${locale}${productId ? `&productId=${productId}` : ""}`,
      ),
    onSuccess: async () => {
      await refresh();
      setSubject(template.subject);
      setBodyMd(template.bodyMd);
    },
  });
  const preview = useMutation({
    mutationFn: () =>
      api<EmailPreview>("POST", `/v1/email-templates/${entry.emailKey}/preview`, { ...scope, subject, bodyMd }),
  });
  const sendTest = useMutation({
    mutationFn: () =>
      api<{ to: string }>("POST", `/v1/email-templates/${entry.emailKey}/send-test`, { ...scope, subject, bodyMd }),
  });
  const insert = (variable: string) => {
    const area = document.getElementById(ids.body) as HTMLTextAreaElement | null;
    const at = area?.selectionStart ?? bodyMd.length;
    const end = area?.selectionEnd ?? at;
    setBodyMd(`${bodyMd.slice(0, at)}{{${variable}}}${bodyMd.slice(end)}`);
    area?.focus();
  };
  const error = save.error ?? reset.error ?? preview.error ?? sendTest.error;
  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Subject`} htmlFor={ids.subject} error={fieldMessageOf(error, "subject")}>
          <Input
            id={ids.subject}
            required
            autoComplete="off"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
          />
        </Field>
        <Field
          label={t`Body (Markdown)`}
          htmlFor={ids.body}
          error={fieldMessageOf(error, "bodyMd")}
          hint={t`Raw HTML is shown as text. Values are escaped.`}
        >
          <Textarea
            id={ids.body}
            isCode
            required
            rows={12}
            value={bodyMd}
            onChange={(event) => setBodyMd(event.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-2">
          <p className="font-medium text-sm">
            <Trans>Variables of this email</Trans>
          </p>
          <ul className="flex flex-wrap gap-2">
            {entry.variables.map((variable) => (
              <li key={variable}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="font-mono"
                  onClick={() => insert(variable)}
                >
                  {variable}
                </Button>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSave && (
            <Button type="submit" isLoading={save.isPending}>
              <Trans>Save template</Trans>
            </Button>
          )}
          <Button type="button" variant="outline" isLoading={preview.isPending} onClick={() => preview.mutate()}>
            <Trans>Preview</Trans>
          </Button>
          {canSendTest && (
            <Button type="button" variant="outline" isLoading={sendTest.isPending} onClick={() => sendTest.mutate()}>
              <Trans>Send test</Trans>
            </Button>
          )}
          {canReset && template.source !== "default" && (
            <Button type="button" variant="ghost" isLoading={reset.isPending} onClick={() => reset.mutate()}>
              <Trans>Use the default</Trans>
            </Button>
          )}
        </div>
        {sendTest.data && (
          <Notice>
            <Trans>Test sent to {sendTest.data.to}.</Trans>
          </Notice>
        )}
        <FormError error={error} />
      </form>
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-medium text-sm">
          <Trans>Preview with sample data</Trans>
        </p>
        {preview.data ? (
          <>
            <p className="text-sm">
              <span className="text-muted-foreground">
                <Trans>Subject:</Trans>
              </span>{" "}
              {preview.data.subject}
            </p>
            <iframe
              title={t`Email preview`}
              sandbox=""
              srcDoc={preview.data.html}
              className="h-[28rem] w-full rounded-xl border bg-white"
            />
          </>
        ) : (
          <p className="text-muted-foreground text-sm">
            <Trans>Press Preview to see the email with your brand.</Trans>
          </p>
        )}
      </div>
    </div>
  );
}

export function ScopeSelect({
  products,
  value,
  onChange,
}: {
  products: { id: string; name: string }[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  return (
    <Field label={t`Applies to`} htmlFor={id}>
      <Select id={id} value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{t`All products`}</option>
        {products.map((product) => (
          <option key={product.id} value={product.id}>
            {product.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
