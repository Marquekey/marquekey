import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { ENVIRONMENTS_KEY, type Environment, environmentHeaders, slugOfName } from "./environments.queries.ts";

const SLUG_MAX_LENGTH = 20;
const NAME_MAX_LENGTH = 60;
const DEFAULT_COLOR = "#7c3aed";

function ColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useLingui();
  const id = useId();
  return (
    <Field
      label={t`Color`}
      htmlFor={id}
      hint={t`The bar at the top of the dashboard takes this color in this environment.`}
    >
      <input
        id={id}
        type="color"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        name="environment-color"
        className="h-10 w-16 cursor-pointer rounded-md border border-input bg-background p-1 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 pointer-coarse:h-11"
      />
    </Field>
  );
}

export function NewEnvironmentDialog({
  open,
  productId,
  onClose,
}: {
  open: boolean;
  productId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const nameId = useId();
  const slugId = useId();
  const [name, setName] = useState("");
  const [typedSlug, setTypedSlug] = useState<string | null>(null);
  const [color, setColor] = useState(DEFAULT_COLOR);
  const slug = typedSlug ?? slugOfName(name, SLUG_MAX_LENGTH);
  const create = useMutation({
    mutationFn: () => api<Environment>("POST", "/v1/environments", { productId, slug, name, color }),
    onSuccess: async () => {
      setName("");
      setTypedSlug(null);
      setColor(DEFAULT_COLOR);
      onClose();
      await queryClient.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <Dialog open={open} onClose={onClose} title={t`New environment`}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(create.error, "name")}>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            autoComplete="off"
            name="environment-name"
            required
          />
        </Field>
        <Field
          label={t`Slug`}
          htmlFor={slugId}
          error={fieldMessageOf(create.error, "slug")}
          hint={t`Lowercase letters, numbers and hyphens. It cannot change later, and it stays taken after you archive the environment.`}
        >
          <Input
            id={slugId}
            value={slug}
            onChange={(event) => setTypedSlug(event.target.value)}
            maxLength={SLUG_MAX_LENGTH}
            name="environment-slug"
            pattern="[a-z0-9\-]+"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            required
          />
        </Field>
        <ColorField value={color} onChange={setColor} />
        <p className="text-muted-foreground text-sm">
          <Trans>
            It gets its own root, API keys, customers and licenses, works like test mode and only emails your team.
            Connect a Stripe sandbox of its own: a test account serves one mode.
          </Trans>
        </p>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Create environment</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function EditEnvironmentDialog({ environment, onClose }: { environment: Environment; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState(environment.name);
  const [color, setColor] = useState(environment.color);
  const update = useMutation({
    mutationFn: () =>
      api<Environment>(
        "PATCH",
        `/v1/environments/${environment.slug}`,
        { productId: environment.productId, name, color },
        environmentHeaders(environment),
      ),
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    update.mutate();
  };
  return (
    <Dialog open onClose={onClose} title={t`Edit ${environment.name}`}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(update.error, "name")}>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            autoComplete="off"
            required
          />
        </Field>
        <ColorField value={color} onChange={setColor} />
        <FormError error={update.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={update.isPending}>
            <Trans>Save changes</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
