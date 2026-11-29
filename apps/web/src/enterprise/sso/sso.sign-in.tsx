import { Trans } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { appPath } from "../../infra/base-path.ts";
import { type Discovered, startSso } from "./sso.queries.ts";

export function ConnectionChoices({ found, next }: { found: Discovered; next: string }) {
  const start = useMutation({
    mutationFn: (connectionId: string) => startSso(connectionId, "login", appPath(next)),
  });
  const isLeaving = start.isPending || start.isSuccess;
  return (
    <div className="flex flex-col gap-2">
      <FormError error={start.error} />
      {found.items.map((connection) => (
        <Button
          key={connection.connectionId}
          type="button"
          size="lg"
          isLoading={isLeaving && start.variables === connection.connectionId}
          disabled={isLeaving}
          onClick={() => start.mutate(connection.connectionId)}
        >
          <KeyRound aria-hidden="true" />
          <Trans>Continue with {connection.name}</Trans>
        </Button>
      ))}
    </div>
  );
}

export function OtherMethodLink() {
  return (
    <Link to="/login" className="text-center text-link text-sm underline-offset-4 hover:underline">
      <Trans>Sign in with your email and password</Trans>
    </Link>
  );
}
