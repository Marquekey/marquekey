import { createElement, type FormEvent, type ReactNode } from "react";
import type { Attrs, Child } from "./tree.ts";

const PROPS: Readonly<Record<string, string>> = {
  class: "className",
  for: "htmlFor",
  enctype: "encType",
  autocomplete: "autoComplete",
  autocapitalize: "autoCapitalize",
  spellcheck: "spellCheck",
  readonly: "readOnly",
  inputmode: "inputMode",
};

function propsOf(attrs: Attrs): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined) {
      props[PROPS[name] ?? name] = value;
    }
  }
  return props;
}

function rawText(child: Child): string {
  return child !== null && typeof child === "object" && "raw" in child ? child.raw : "";
}

export function toReact(node: Child, onSubmit: (form: HTMLFormElement) => void, key?: number): ReactNode {
  if (node === null || node === false || typeof node === "string") {
    return node;
  }
  if ("raw" in node) {
    return null;
  }
  if (node.tag === "style") {
    return createElement("style", { key, dangerouslySetInnerHTML: { __html: node.children.map(rawText).join("") } });
  }
  const props: Record<string, unknown> = { ...propsOf(node.attrs), key };
  if (node.tag === "form") {
    props.onSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      onSubmit(event.currentTarget);
    };
  }
  return createElement(node.tag, props, ...node.children.map((child, index) => toReact(child, onSubmit, index)));
}
