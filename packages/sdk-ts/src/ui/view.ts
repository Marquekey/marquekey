import type { Screen } from "./model.ts";
import { cssOf } from "./style.ts";
import { type Child, type Element, h, raw } from "./tree.ts";

function field(id: string, label: string, hint: string | null, control: Element): Element {
  return h(
    "div",
    { class: "lic-field" },
    h("label", { for: id }, label),
    control,
    hint === null ? null : h("p", { class: "lic-hint", id: `${id}-hint` }, hint),
  );
}

function keyInput(id: string, hint: string | null): Element {
  return h("input", {
    id,
    name: "key",
    type: "text",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    required: true,
    "aria-describedby": hint === null ? undefined : `${id}-hint`,
  });
}

function submit(label: string, kind = ""): Element {
  return h("button", { type: "submit", class: `lic-btn ${kind}`.trim() }, label);
}

function intent(name: string): Element {
  return h("input", { type: "hidden", name: "intent", value: name });
}

function section(summary: string, open: boolean, ...body: Child[]): Element {
  return h("details", { open }, h("summary", {}, summary), h("div", { class: "lic-body" }, ...body));
}

function logosOf(light: string | null, dark: string | null, alt: string): Child[] {
  if (light === null || dark === null) {
    return [];
  }
  if (light === dark) {
    return [h("img", { class: "lic-logo", src: light, alt })];
  }
  return [
    h("img", { class: "lic-logo lic-logo-light", src: light, alt }),
    h("img", { class: "lic-logo lic-logo-dark", src: dark, alt }),
  ];
}

function header(screen: Screen): Element | null {
  const light = screen.logoLight ?? screen.logoDark;
  const dark = screen.logoDark ?? screen.logoLight;
  const alt = screen.name;
  const logos = logosOf(light, dark, alt);
  if (logos.length === 0 && screen.name === "") {
    return null;
  }
  return h(
    "header",
    { class: "lic-head" },
    ...logos,
    logos.length === 0 ? h("p", { class: "lic-brand" }, screen.name) : null,
  );
}

function link(url: string | null, label: string, kind: string): Child {
  return url === null ? null : h("a", { class: `lic-btn ${kind}`, href: url, rel: "noopener noreferrer" }, label);
}

function status(screen: Screen): Element {
  const { labels, state } = screen;
  const showUpgrade = screen.upgradeUrl !== null && state !== "valid";
  return h(
    "section",
    { class: `lic-status lic-tone-${state}`, "aria-labelledby": "lic-state" },
    h("p", { class: "lic-state", id: "lic-state" }, labels.states[state]),
    h("p", { class: "lic-message" }, screen.message),
    state === "paused" ? h("form", { method: "post" }, intent("takeover"), submit(labels.takeover)) : null,
    showUpgrade || screen.portalUrl !== null || screen.supportUrl !== null
      ? h(
          "div",
          { class: "lic-actions" },
          showUpgrade ? link(screen.upgradeUrl, labels.upgrade, "") : null,
          link(screen.portalUrl, labels.portal, "lic-btn-quiet"),
          link(screen.supportUrl, labels.support, "lic-btn-quiet"),
        )
      : null,
  );
}

function details(screen: Screen): Child[] {
  const { labels } = screen;
  return [
    h("dl", { class: "lic-rows" }, ...screen.rows.flatMap(([term, value]) => [h("dt", {}, term), h("dd", {}, value)])),
    screen.state === "unlicensed" || screen.state === "expired"
      ? null
      : h(
          "section",
          { class: "lic-block", "aria-labelledby": "lic-features" },
          h("h2", { id: "lic-features" }, labels.features),
          screen.features.length === 0
            ? h("p", { class: "lic-hint" }, labels.noFeatures)
            : h("ul", { class: "lic-chips" }, ...screen.features.map((feature) => h("li", {}, feature))),
        ),
    screen.limits.length === 0
      ? null
      : h(
          "section",
          { class: "lic-block", "aria-labelledby": "lic-limits" },
          h("h2", { id: "lic-limits" }, labels.limits),
          h("ul", { class: "lic-chips" }, ...screen.limits.map(([key, value]) => h("li", {}, `${key}: ${value}`))),
        ),
  ];
}

function offline(screen: Screen): Element {
  const { labels } = screen;
  const [first] = screen.kinds;
  const needsKey = first === "activation";
  return section(
    labels.offlineSummary,
    false,
    h("p", { class: "lic-hint" }, labels.offlineHint),
    h(
      "form",
      { method: "post" },
      intent("request"),
      needsKey
        ? h("input", { type: "hidden", name: "kind", value: "activation" })
        : field(
            "lic-kind",
            labels.requestKind,
            null,
            h(
              "select",
              { id: "lic-kind", name: "kind" },
              ...screen.kinds.map((kind) => h("option", { value: kind }, labels.kinds[kind])),
            ),
          ),
      needsKey ? field("lic-offline-key", labels.keyLabel, null, keyInput("lic-offline-key", null)) : null,
      submit(labels.generate, "lic-btn-quiet"),
    ),
    h(
      "form",
      { method: "post", enctype: "multipart/form-data" },
      intent("install"),
      field(
        "lic-bundle",
        labels.installLabel,
        null,
        h("textarea", { id: "lic-bundle", name: "bundle", rows: "5", spellcheck: "false", autocomplete: "off" }),
      ),
      field("lic-file", labels.installFile, null, h("input", { id: "lic-file", name: "file", type: "file" })),
      submit(labels.install),
    ),
  );
}

function server(screen: Screen): Element {
  const { labels } = screen;
  return section(
    labels.serverSummary,
    false,
    h(
      "form",
      { method: "post" },
      intent("server"),
      field(
        "lic-server",
        labels.serverLabel,
        labels.serverHint,
        h("input", {
          id: "lic-server",
          name: "server",
          type: "url",
          inputmode: "url",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: "false",
          placeholder: "https://",
          "aria-describedby": "lic-server-hint",
        }),
      ),
      submit(labels.saveServer, "lic-btn-quiet"),
    ),
  );
}

export function viewOf(screen: Screen, page: boolean): Element[] {
  const { labels, state, notice } = screen;
  const hasLicense = state !== "unlicensed";
  const needsKey = state === "unlicensed" || state === "expired";
  const body = h(
    "div",
    { class: "lic-wrap" },
    header(screen),
    h("h1", {}, labels.title),
    notice === null
      ? null
      : h(
          "p",
          { class: `lic-notice lic-notice-${notice.tone}`, role: notice.tone === "bad" ? "alert" : "status" },
          notice.text,
        ),
    status(screen),
    ...details(screen),
    section(
      needsKey ? labels.activateKey : labels.changeKey,
      needsKey,
      h(
        "form",
        { method: "post" },
        intent("activate"),
        field("lic-key", labels.keyLabel, labels.keyHint, keyInput("lic-key", labels.keyHint)),
        submit(labels.activate),
      ),
    ),
    server(screen),
    offline(screen),
    hasLicense
      ? section(
          labels.deactivateSummary,
          false,
          h("p", { class: "lic-hint" }, labels.deactivateHint),
          h("form", { method: "post" }, intent("deactivate"), submit(labels.deactivate, "lic-btn-danger")),
        )
      : null,
  );
  return [h("style", {}, raw(cssOf(screen))), h("main", { class: page ? "lic lic--page" : "lic" }, body)];
}
