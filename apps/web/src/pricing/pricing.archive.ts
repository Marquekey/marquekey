import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { PRICING_KEY } from "./pricing.queries.ts";

export function useArchive(base: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (item: { id: string; archivedAt: string | null }) =>
      api("POST", `${base}/${item.id}/${item.archivedAt ? "unarchive" : "archive"}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PRICING_KEY }),
  });
}

export function useSave<Body extends Record<string, unknown>>(base: string, onDone: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: Body }) =>
      id === null ? api("POST", base, body) : api("PATCH", `${base}/${id}`, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PRICING_KEY });
      onDone();
    },
  });
}
