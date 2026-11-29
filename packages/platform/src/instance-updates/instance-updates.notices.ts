import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";
import {
  INSTANCE_UPDATE_FAILURE_CODES,
  INSTANCE_UPDATE_FINISHED_FAILURES,
  INSTANCE_UPDATE_WARNINGS,
} from "./instance-updates.codes.ts";

export const UPDATES_PATH = "/organization/updates";

const VERSION = z.string().max(40);

export const NOTICES = {
  "update.available": notice("U", {
    group: "instance",
    description: defineMessage("A new version of Marquekey is available"),
    severity: ["info", "warning"],
    audience: { kind: "operator" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ version: VERSION, priority: z.enum(["standard", "urgent"]) }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Marquekey {version} is available"), { version: data.version }),
      text:
        data.priority === "urgent"
          ? _(defineMessage("This release fixes a serious problem. Update soon."))
          : _(defineMessage("Update the instance from the Updates page.")),
      path: UPDATES_PATH,
      fields: [{ label: _(defineMessage("Version")), value: data.version }],
    }),
  }),
  "update.security_available": notice("U", {
    group: "instance",
    description: defineMessage("A version of Marquekey that fixes a security issue is available"),
    severity: "critical",
    audience: { kind: "operator" },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({ version: VERSION }),
    render: ({ data }, _) => ({
      title: _(defineMessage("Marquekey {version} fixes a security issue"), { version: data.version }),
      text: _(defineMessage("This release fixes a security issue. Update soon.")),
      path: UPDATES_PATH,
      fields: [{ label: _(defineMessage("Version")), value: data.version }],
    }),
  }),
  "update.succeeded": notice("U", {
    group: "instance",
    description: defineMessage("The instance was updated"),
    severity: "info",
    audience: { kind: "operator" },
    defaults: { inApp: true, email: false },
    dataSchema: z.object({
      version: VERSION,
      warnings: z.array(z.enum(INSTANCE_UPDATE_WARNINGS)).max(INSTANCE_UPDATE_WARNINGS.length),
      lostFrom: z.iso.datetime({ offset: true }).optional(),
      lostUntil: z.iso.datetime({ offset: true }).optional(),
    }),
    render: ({ data }, _) => {
      let text = _(defineMessage("The update finished."));
      if (data.warnings.length > 0) {
        text = _(defineMessage("The update finished with warnings. See them on the Updates page."));
      }
      if (data.lostFrom) {
        text = _(
          defineMessage(
            "The instance went back to this version. Everything written between {lostFrom} and {lostUntil} was lost.",
          ),
          { lostFrom: data.lostFrom, lostUntil: data.lostUntil ?? "-" },
        );
      }
      return {
        title: _(defineMessage("The instance runs Marquekey {version}"), { version: data.version }),
        text,
        path: UPDATES_PATH,
        fields: [{ label: _(defineMessage("Version")), value: data.version }],
      };
    },
  }),
  "update.failed": notice("U", {
    group: "instance",
    description: defineMessage("An update of the instance failed"),
    severity: "critical",
    audience: { kind: "operator" },
    defaults: { inApp: true, email: true },
    mandatory: true,
    dataSchema: z.object({
      version: VERSION,
      status: z.enum(INSTANCE_UPDATE_FINISHED_FAILURES),
      failureCode: z.enum(INSTANCE_UPDATE_FAILURE_CODES).nullable(),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("The update to Marquekey {version} failed"), { version: data.version }),
      text:
        data.status === "rolled_back"
          ? _(defineMessage("The instance went back to the previous version with its data."))
          : _(defineMessage("See the reason and the next step on the Updates page.")),
      path: UPDATES_PATH,
      fields: [
        { label: _(defineMessage("Version")), value: data.version },
        { label: _(defineMessage("Reason")), value: data.failureCode ?? "-" },
      ],
    }),
  }),
  "update.checks_failing": notice("U", {
    group: "instance",
    description: defineMessage("The instance cannot check for new versions"),
    severity: "warning",
    audience: { kind: "operator" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ failedChecks: z.number().int().min(1) }),
    render: ({ data }, _) => ({
      title: _(defineMessage("The instance could not check for new versions"), {}),
      text: _(
        defineMessage(
          "The last {failedChecks} checks failed. Check the network of the server, or update from its console with sudo marquekey-admin update --version X.Y.Z.",
        ),
        { failedChecks: data.failedChecks },
      ),
      path: UPDATES_PATH,
      fields: [],
    }),
  }),
} as const;
