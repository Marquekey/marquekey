import { downloadFile } from "../infra/download.ts";

export function downloadJson(fileName: string, value: unknown) {
  downloadFile(fileName, JSON.stringify(value, null, 2), "application/json");
}

export async function readJsonFile(file: File): Promise<unknown> {
  try {
    return JSON.parse(await file.text()) as unknown;
  } catch {
    return null;
  }
}
