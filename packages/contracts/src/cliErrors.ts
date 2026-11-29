import { z } from "zod";
import { docUrl, docUrlSchema, errorCodeSchema } from "./error-entry.ts";

const CLI_EXIT_CODES = {
  failure: 1,
  usage: 2,
  authentication: 3,
  forbidden: 4,
  notFound: 5,
  conflict: 6,
  invalidRequest: 7,
  unreachable: 8,
  incompatible: 9,
  differences: 12,
  interrupted: 130,
} as const;
const CLI_EXIT_CODE_VALUES = Object.values(CLI_EXIT_CODES) as [number, ...number[]];

export const cliErrorEntrySchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string().min(1),
  nextStep: z.string().min(1),
  docUrl: docUrlSchema,
  exitCode: z
    .number()
    .int()
    .refine((value) => CLI_EXIT_CODE_VALUES.includes(value)),
});
export type CliErrorEntry = z.infer<typeof cliErrorEntrySchema>;

function entry<const C extends string>(
  code: C,
  exitCode: (typeof CLI_EXIT_CODES)[keyof typeof CLI_EXIT_CODES],
  message: string,
  nextStep: string,
) {
  return { code, message, nextStep, docUrl: docUrl(code), exitCode } as const;
}

const {
  failure,
  usage,
  authentication,
  forbidden,
  notFound,
  conflict,
  unreachable,
  incompatible,
  differences,
  interrupted,
} = CLI_EXIT_CODES;

export const CLI_ERRORS = [
  entry(
    "credential_missing",
    authentication,
    "There is no stored credential for this profile",
    "Run `marquekey auth login`",
  ),
  entry(
    "credential_invalid",
    authentication,
    "The stored credential was rejected by the server",
    "Run `marquekey auth login` again",
  ),
  entry("credential_expired", authentication, "The stored credential expired", "Run `marquekey auth login` again"),
  entry(
    "credential_revoked",
    authentication,
    "The stored credential was revoked",
    "Run `marquekey auth login` with a new credential",
  ),
  entry(
    "cli_login_denied",
    authentication,
    "The login request was denied in the dashboard",
    "Run `marquekey auth login` and approve the request",
  ),
  entry(
    "cli_login_expired",
    authentication,
    "The login request expired before it was approved",
    "Run `marquekey auth login` again and approve it in time",
  ),
  entry(
    "unreachable_dns",
    unreachable,
    "The server host name could not be resolved",
    "Check the server URL and your DNS",
  ),
  entry(
    "unreachable_connect",
    unreachable,
    "The connection to the server was refused or failed",
    "Check the server URL, your network and that the server is running",
  ),
  entry("unreachable_timeout", unreachable, "The server did not answer in time", "Check your network and retry"),
  entry(
    "tls_untrusted",
    unreachable,
    "The server certificate is not trusted",
    "Install the certificate authority of the server or use a trusted certificate",
  ),
  entry("not_an_instance", unreachable, "The URL does not belong to a Marquekey server", "Check the server URL"),
  entry(
    "incompatible_cli",
    incompatible,
    "This CLI is too old for the server",
    "Update the CLI with `marquekey update`",
  ),
  entry(
    "incompatible_server",
    incompatible,
    "The server is too old for this CLI",
    "Update the server or use a CLI version that matches it",
  ),
  entry(
    "confirmation_required",
    usage,
    "This action needs confirmation and there is no terminal",
    "Pass `--yes` to confirm the action",
  ),
  entry(
    "profile_exists",
    usage,
    "A profile with this name already exists",
    "Choose another name or remove the profile first",
  ),
  entry(
    "missing_permission",
    forbidden,
    "The credential lacks the permission {permission}, which the role {role} has",
    "Use a credential with that role or ask an owner to grant it",
  ),
  entry(
    "listen_test_only",
    usage,
    "`marquekey listen` only works in test mode",
    "Run the command with a test mode credential",
  ),
  entry("listen_session_ended", failure, "The listen session ended", "Run `marquekey listen` again"),
  entry(
    "project_not_detected",
    usage,
    "The CLI could not detect a project in this folder",
    "Run the command from the project folder or pass `--product`",
  ),
  entry(
    "uncommitted_changes",
    conflict,
    "The working tree has uncommitted changes",
    "Commit or stash the changes, or pass `--force`",
  ),
  entry(
    "catalog_drift",
    differences,
    "The generated catalog differs from the product catalog",
    "Run `marquekey codegen` and commit the result",
  ),
  entry(
    "conformance_failed",
    differences,
    "The SDK conformance run found failures",
    "Read the failing cases in the output and fix them",
  ),
  entry(
    "invalid_flag",
    usage,
    "A flag has an invalid value ({flag})",
    "Run the command with `--help` to see the accepted values",
  ),
  entry("interrupted", interrupted, "The command was interrupted", "Run the command again"),
  entry(
    "local_error",
    failure,
    "The CLI failed on this computer ({reason})",
    "Check the message, fix the local file or setting it names and run the command again",
  ),
  entry("canceled", failure, "The action was canceled and nothing changed", "Run the command again and confirm it"),
  entry(
    "reauth_required",
    authentication,
    "The server asks you to confirm it is you before this action",
    "Run `marquekey auth reauth` and retry the command",
  ),
  entry(
    "panel_session_required",
    authentication,
    "This action needs a signed-in dashboard session",
    "Do it in the dashboard, which asks to confirm it is you",
  ),
  entry(
    "confirmation_expired",
    conflict,
    "The preview of the action expired or was already used",
    "Ask for the preview again and confirm the new one",
  ),
  entry(
    "confirmation_mismatch",
    usage,
    "The confirmation does not match the preview it answers",
    "Repeat the call with the same arguments as the preview",
  ),
  entry("declined", conflict, "The person declined the action and nothing changed", "Ask again only if they want it"),
  entry(
    "human_confirmation_required",
    usage,
    "A person must confirm this action and the client cannot ask them",
    "Run the command in a terminal, or use a client that supports confirmations",
  ),
  entry(
    "invalid_arguments",
    usage,
    "The arguments of the tool call are not valid",
    "Fix the arguments named in the issues and call again",
  ),
  entry(
    "live_writes_disabled",
    forbidden,
    "Writes that reach live mode are off for this MCP server",
    "Start the MCP server with `--allow-live` or do it in the dashboard",
  ),
  entry("not_found", notFound, "The thing the call names does not exist", "List the resource and use one of its ids"),
  entry(
    "operation_not_available_in_mcp",
    usage,
    "This operation is not available through the MCP server",
    "Use the CLI or the dashboard for this operation",
  ),
  entry(
    "server_restart_required",
    incompatible,
    "The CLI was updated while the MCP server was running",
    "Restart the MCP server in your client",
  ),
  entry(
    "api_error",
    failure,
    "The server rejected the request",
    "Follow the nextStep and docUrl returned by the server",
  ),
] as const satisfies readonly CliErrorEntry[];

export type CliErrorCode = (typeof CLI_ERRORS)[number]["code"];

export function cliExitCodeForStatus(status: number): number {
  switch (status) {
    case 401:
      return CLI_EXIT_CODES.authentication;
    case 403:
      return CLI_EXIT_CODES.forbidden;
    case 404:
      return CLI_EXIT_CODES.notFound;
    case 409:
      return CLI_EXIT_CODES.conflict;
    default:
      return status >= 400 && status < 500 ? CLI_EXIT_CODES.invalidRequest : CLI_EXIT_CODES.failure;
  }
}
