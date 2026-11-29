import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export const LOCALE_CODES = ["en", "es", "pt-BR"] as const;
export type EmailLocale = (typeof LOCALE_CODES)[number];

export interface EmailTemplate {
  emailKey: string;
  locale: EmailLocale;
  productId: string | null;
  subject: string;
  bodyMd: string;
  source: "default" | "vendor" | "product";
  updatedAt: string | null;
}

export interface EmailKeyEntry {
  emailKey: string;
  variables: string[];
  templates: EmailTemplate[];
}

export interface EmailPreview {
  subject: string;
  html: string;
  text: string;
}

export type SmtpSecurity = "tls" | "starttls" | "none";

export interface EmailSender {
  isConfigured: boolean;
  fromAddress: string | null;
  fromName: string | null;
  dkimSelector: string | null;
  usesOwnSmtp: boolean;
  host: string | null;
  port: number | null;
  security: SmtpSecurity | null;
  username: string | null;
  hasStoredCredential: boolean;
}

export interface EmailSenderInput {
  fromAddress: string;
  fromName: string | null;
  dkimSelector: string | null;
  smtp: { host: string; port: number; security: SmtpSecurity; username: string | null; password?: string } | null;
}

export type RecordStatus = "pass" | "missing" | "unknown" | "not_checked";

export interface DnsCheck {
  domain: string;
  spf: { status: RecordStatus; record: string | null };
  dkim: { status: RecordStatus; record: string | null; selector: string | null };
  dmarc: { status: RecordStatus; record: string | null };
}

export interface OutboxEmail {
  id: string;
  status: "pending" | "held_quota" | "sent" | "failed" | "suppressed_test";
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  to: string | null;
  subject: string | null;
}

export type OutboxDetail = OutboxEmail & { html: string | null; text: string | null };

export const EMAILS_KEY = ["emails"] as const;

export const templatesQuery = (productId: string | null) =>
  queryOptions({
    queryKey: [...EMAILS_KEY, "templates", productId],
    queryFn: () =>
      api<{ keys: EmailKeyEntry[] }>("GET", `/v1/email-templates${productId ? `?productId=${productId}` : ""}`),
  });

export const senderQuery = queryOptions({
  queryKey: [...EMAILS_KEY, "sender"],
  queryFn: () => api<EmailSender>("GET", "/v1/email-settings"),
});

export const outboxQuery = pagedQuery<OutboxEmail>([...EMAILS_KEY, "outbox"], "/v1/email-outbox");

export const outboxDetailQuery = (id: string) =>
  queryOptions({
    queryKey: [...EMAILS_KEY, "outbox", id],
    queryFn: () => api<OutboxDetail>("GET", `/v1/email-outbox/${id}`),
  });

export function useSaveSender() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EmailSenderInput) => api<EmailSender>("PUT", "/v1/email-settings", input),
    onSuccess: (data) => queryClient.setQueryData(senderQuery.queryKey, data),
  });
}

export function useCheckDns() {
  return useMutation({ mutationFn: () => api<DnsCheck>("POST", "/v1/email-settings/dns-check") });
}
