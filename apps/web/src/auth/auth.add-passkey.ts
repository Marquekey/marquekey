import { useLingui } from "@lingui/react/macro";
import { authRequest } from "@marquekey/ui/api-error.ts";
import { createPasskey } from "@marquekey/ui/passkeys.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useReauth } from "../infra/reauth.tsx";

export function useAddPasskey() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  return useMutation({
    mutationFn: () =>
      withReauth(async () => {
        const registration = await authRequest<PublicKeyCredentialCreationOptionsJSON>(
          "GET",
          "/passkey/generate-register-options",
        );
        await authRequest("POST", "/passkey/verify-registration", {
          response: await createPasskey(registration),
          name: t`Passkey`,
        });
      }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
