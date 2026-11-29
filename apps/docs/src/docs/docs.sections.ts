import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { LucideIcon } from "lucide-react";
import { AlertTriangle, BookOpen, Bot, Braces, FileCheck, Rocket, SquareTerminal } from "lucide-react";
import type { SectionId } from "./docs.content.ts";
import { FIRST_PAGE } from "./docs.pages.ts";

export const SECTIONS: readonly { id: SectionId; title: MessageDescriptor; icon: LucideIcon; firstPage: string }[] = [
  { id: "quickstarts", title: msg`Quickstarts`, icon: Rocket, firstPage: FIRST_PAGE },
  { id: "guides", title: msg`Guides`, icon: BookOpen, firstPage: "guides/test-and-live" },
  { id: "api", title: msg`API`, icon: Braces, firstPage: "api/introduction" },
  { id: "cli", title: msg`CLI`, icon: SquareTerminal, firstPage: "cli/getting-started" },
  { id: "mcp", title: msg`MCP`, icon: Bot, firstPage: "mcp/getting-started" },
  { id: "errors", title: msg`Errors`, icon: AlertTriangle, firstPage: "errors/overview" },
  { id: "format", title: msg`Format`, icon: FileCheck, firstPage: "format/overview" },
];

export const SECTION_BY_ID = Object.fromEntries(SECTIONS.map((section) => [section.id, section])) as Record<
  SectionId,
  (typeof SECTIONS)[number]
>;

export const SECTION_ALIASES: Record<string, string> = {
  quickstart: FIRST_PAGE,
  ...Object.fromEntries(SECTIONS.map((section) => [section.id, section.firstPage])),
};
