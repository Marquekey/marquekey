import { useEffect, useRef, useState } from "react";
import { sdkError } from "../errors.ts";
import type { CatalogTypes, License } from "../types.ts";
import { intentOf, perform } from "./actions.ts";
import { labelsOf, localeFromHeader } from "./labels.ts";
import { type Notice, pickLocale, type ScreenOptions, screenOf } from "./model.ts";
import { toReact } from "./react-tree.ts";
import { viewOf } from "./view.ts";

export interface LicenseScreenProps<C extends CatalogTypes = CatalogTypes> extends ScreenOptions {
  license: License<C>;
  authorize: () => boolean | Promise<boolean>;
}

function browserLocale() {
  return typeof navigator === "undefined"
    ? null
    : localeFromHeader((navigator.languages ?? [navigator.language]).join(","));
}

function save(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function LicenseScreen<C extends CatalogTypes = CatalogTypes>({
  license,
  authorize,
  ...options
}: LicenseScreenProps<C>) {
  if (typeof authorize !== "function") {
    throw sdkError("ui_authorize_required");
  }
  const first = useRef(authorize);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    Promise.resolve(first.current()).then(
      (granted) => current && setAllowed(granted === true),
      () => current && setAllowed(false),
    );
    return () => {
      current = false;
    };
  }, []);
  useEffect(() => license.onChange(() => setVersion((version) => version + 1)), [license]);

  const preferred = browserLocale();
  const screen = screenOf(license, options, preferred, notice);
  if (allowed === null) {
    return null;
  }
  if (!allowed) {
    return <p role="alert">{labelsOf(pickLocale(options, preferred, undefined)).forbidden}</p>;
  }

  async function submit(element: HTMLFormElement) {
    const form = new FormData(element);
    const intent = intentOf(form);
    if (intent === null || !(await authorize())) {
      return;
    }
    const outcome = await perform(license, intent, form, screen).catch((): { notice: Notice } => ({
      notice: { tone: "bad", text: screen.labels.failed },
    }));
    setNotice(outcome.notice);
    setVersion((version) => version + 1);
    if (outcome.notice.tone === "ok") {
      element.reset();
    }
    if ("download" in outcome && outcome.download !== undefined) {
      save(outcome.download.name, outcome.download.text);
    }
  }

  return <>{viewOf(screen, false).map((node, index) => toReact(node, (form) => void submit(form), index))}</>;
}
