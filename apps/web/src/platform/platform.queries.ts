import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Setting, SettingChange } from "./platform.settings.tsx";

export interface InstanceSettings {
  publicUrl: string;
  settings: Setting[];
}

export type SmtpSecurity = "tls" | "starttls" | "none";

export interface EmailSettings {
  isConfigured: boolean;
  host: string | null;
  port: number | null;
  security: SmtpSecurity | null;
  username: string | null;
  hasStoredCredential: boolean;
  from: string | null;
}

export interface EmailSettingsInput {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string | null;
  password?: string;
  from: string;
}

const INSTANCE_SETTINGS_KEY = ["instance-settings"] as const;
const EMAIL_SETTINGS_KEY = ["email-settings"] as const;

export function useInstanceSettings() {
  return useQuery({
    queryKey: INSTANCE_SETTINGS_KEY,
    queryFn: () => api<InstanceSettings>("GET", "/v1/settings/instance"),
  });
}

export function useUpdateInstanceSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: SettingChange[]) => api<InstanceSettings>("PATCH", "/v1/settings/instance", { changes }),
    onSuccess: (data) => queryClient.setQueryData(INSTANCE_SETTINGS_KEY, data),
  });
}

export function useEmailSettings() {
  return useQuery({ queryKey: EMAIL_SETTINGS_KEY, queryFn: () => api<EmailSettings>("GET", "/v1/settings/email") });
}

export function useUpdateEmailSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EmailSettingsInput) => api<EmailSettings>("PUT", "/v1/settings/email", input),
    onSuccess: (data) => queryClient.setQueryData(EMAIL_SETTINGS_KEY, data),
  });
}

export function useSendTestEmail() {
  return useMutation({ mutationFn: () => api<{ status: "sent"; to: string }>("POST", "/v1/settings/email/test") });
}
