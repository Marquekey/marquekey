import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Setting, SettingChange } from "../platform/platform.settings.tsx";

interface VendorSettings {
  settings: Setting[];
}

const VENDOR_SETTINGS_KEY = ["vendor-settings"] as const;

export function useVendorSettings(enabled = true) {
  return useQuery({
    queryKey: VENDOR_SETTINGS_KEY,
    queryFn: () => api<VendorSettings>("GET", "/v1/settings"),
    enabled,
  });
}

export function useUpdateVendorSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: SettingChange[]) => api<VendorSettings>("PATCH", "/v1/settings", { changes }),
    onSuccess: (data) => queryClient.setQueryData(VENDOR_SETTINGS_KEY, data),
  });
}
