import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};
mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));
mock.module("@lingui/core/macro", () => ({
  msg: (strings: TemplateStringsArray) => ({ id: strings.join(""), message: strings.join("") }),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));
const { ApiError } = await import("./api-error.ts");
const { Field, FormError, markFieldErrorShown, SuggestInput } = await import("./form.tsx");

test("an input with suggestions hides the native arrow and shows the chevron of the house select", () => {
  const html = renderToStaticMarkup(
    <Field label="Counter key" htmlFor="key" hint="Pick a counter">
      <SuggestInput id="key" suggestions={["seats", "projects"]} value="" onChange={() => undefined} />
    </Field>,
  );
  const list = html.match(/<input[^>]*list="([^"]+)"/)?.[1];
  assert.ok(list);
  assert.match(
    html,
    new RegExp(`<datalist id="${list}"><option value="seats"></option><option value="projects"></option></datalist>`),
  );
  assert.match(html, /<input[^>]*class="[^"]*\[&amp;::-webkit-calendar-picker-indicator\]:opacity-0/);
  assert.match(html, /<input[^>]*aria-describedby="key-hint"/);
  assert.match(html, /lucide-chevron-down/);
});

test("a disabled input with suggestions shows no chevron", () => {
  const html = renderToStaticMarkup(<SuggestInput suggestions={["seats"]} disabled value="seats" readOnly />);
  assert.doesNotMatch(html, /lucide-chevron-down/);
});

test("a lockout tells how long to wait, in seconds below a minute and in minutes above", () => {
  const lockout = (retryAfter: number) =>
    renderToStaticMarkup(
      <FormError
        error={new ApiError(429, { code: "rate_limited", message: "too many failed attempts", retryAfter })}
      />,
    );
  assert.match(lockout(1), /too many failed attempts Try again in 1 second\./);
  assert.match(lockout(45), /Try again in 45 seconds\./);
  assert.match(lockout(61), /Try again in 2 minutes\./);
  assert.match(lockout(60), /Try again in 1 minute\./);
  const plain = renderToStaticMarkup(
    <FormError error={new ApiError(429, { code: "rate_limited", message: "slow down" })} />,
  );
  assert.doesNotMatch(plain, /Try again/);
});

const rejectedEmail = () =>
  new ApiError(400, { code: "invalid_request", message: "email: not valid", setting: "email" });

test("the general alert hides while a field shows the rejection", () => {
  const unmark = markFieldErrorShown("not valid");
  try {
    const markup = renderToStaticMarkup(<FormError error={rejectedEmail()} />);
    assert.match(markup, /<p[^>]*role="alert"[^>]*hidden/);
    assert.doesNotMatch(markup, /not valid/);
  } finally {
    unmark();
  }
});

test("the general alert shows the rejection when a field of another form shows it", () => {
  const unmark = markFieldErrorShown("not valid", {} as Element);
  try {
    assert.doesNotMatch(renderToStaticMarkup(<FormError error={rejectedEmail()} />), /hidden/);
  } finally {
    unmark();
  }
});

test("the general alert shows the rejection when no field shows it", () => {
  assert.match(renderToStaticMarkup(<FormError error={rejectedEmail()} />), /role="alert"/);
});

test("the general alert shows the rejection when a field shows another message", () => {
  const unmark = markFieldErrorShown("too short");
  try {
    assert.doesNotMatch(renderToStaticMarkup(<FormError error={rejectedEmail()} />), /hidden/);
  } finally {
    unmark();
  }
});

test("the general alert shows again once the field that showed the rejection is gone", () => {
  markFieldErrorShown("not valid")();
  assert.doesNotMatch(renderToStaticMarkup(<FormError error={rejectedEmail()} />), /hidden/);
});

test("the general alert shows a rejection without a setting", () => {
  const unmark = markFieldErrorShown("not valid");
  try {
    const plain = new ApiError(400, { code: "invalid_request", message: "email: not valid" });
    assert.doesNotMatch(renderToStaticMarkup(<FormError error={plain} />), /hidden/);
  } finally {
    unmark();
  }
});

test("a field marks its control invalid and links the message when it has an error", () => {
  const html = renderToStaticMarkup(
    <Field label="Email" htmlFor="email" error="not valid">
      <input id="email" />
    </Field>,
  );
  assert.match(html, /<input[^>]*aria-invalid="true"/);
  assert.match(html, /<input[^>]*aria-describedby="email-error"/);
});

test("an error without text of its own reads as the status", () => {
  assert.match(renderToStaticMarkup(<FormError error={new ApiError(500, {})} />), /Request failed with status 500/);
});
