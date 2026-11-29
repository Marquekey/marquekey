import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatter } from "@lingui/format-po";
import {
  checkCatalog,
  checkLocaleFolders,
  checkLocalesDirectory,
  checkSpanishCopiedFromPortugueseDirectory,
  placeholdersOf,
  spanishLanguageProblem,
} from "./i18n.check.ts";

const HEADER = 'msgid ""\nmsgstr ""\n"Language: es\\n"\n\n';

function catalog(entries: string): string {
  return `${HEADER}${entries}`;
}

test("placeholders include plural variables and the variables inside their branches", () => {
  assert.deepEqual([...placeholdersOf("Delete {name}?")], ["name"]);
  assert.deepEqual(
    [...placeholdersOf("{count, plural, one {# server of {owner}} other {# servers of {owner}}}")].sort(),
    ["count", "owner"],
  );
  assert.throws(() => placeholdersOf("Welcome to {product"));
});

test("a translation with invalid ICU or with other variables than the source fails", () => {
  const problems = checkCatalog(
    "es/ui.po",
    catalog(
      'msgid "Welcome to {product}"\nmsgstr "Bienvenido a {product"\n\n' +
        'msgid "Delete {name}?"\nmsgstr "¿Eliminar {nombre}?"\n\n' +
        'msgid "Add a server"\nmsgstr "Agregar un servidor"\n\n' +
        'msgid "Search"\nmsgstr ""\n',
    ),
    "es",
  );
  assert.equal(problems.length, 2);
  assert.match(problems[0]?.problem ?? "", /not valid ICU/);
  assert.match(problems[1]?.problem ?? "", /uses \{nombre\} but the source message uses \{name\}/);
});

test("a catalog with obsolete messages fails", () => {
  const problems = checkCatalog("es/ui.po", catalog('#~ msgid "Old"\n#~ msgstr ""\n'), "es");
  assert.equal(problems.length, 1);
  assert.match(problems[0]?.problem ?? "", /obsolete/);
});

test("the locale folders and LOCALES have to match in both directions", () => {
  assert.deepEqual(checkLocaleFolders(["en", "es"], ["en", "es"]), []);
  assert.equal(checkLocaleFolders(["en"], ["en", "es"]).length, 1);
  assert.equal(checkLocaleFolders(["en", "es", "pt"], ["en", "es"]).length, 1);
});

test("Spanish catalogs reject Portuguese and voseo", () => {
  for (const bad of [
    "Não",
    "Sim",
    "Cancelala a mano",
    "Reducilos",
    "Corré un reporte",
    "configurá tu servidor",
    "desde acá",
    "enviá el link",
    "se vende de a uno",
    "cancelá el plan",
    "Para seguir, poné tu email",
    "Elige un plan y pagá",
    "Borrá la clave",
    "Cerrá la sesión",
    "Cobrá el plan",
    "<0>Cancelá</0> el plan",
    "{count, plural, one {Cancelá uno} other {Cancelá #}}",
    "“Configurá” el servidor",
  ]) {
    assert.ok(spanishLanguageProblem(bad), bad);
  }
  for (const good of [
    "Cancélala a mano",
    "Redúcelos",
    "Corre un reporte",
    "Esto se renovará y estará listo aquí",
    "¿Qué hacer? Sí, así está",
    "Se podrá enviar después",
    "La instancia saldrá del modo sin red",
    "Tu equipo vendrá después",
    "Se pondrá en pausa",
    "El límite valdrá, sabrá, cabrá y querrá",
    "Menú del comité",
    "Un café con el equipo",
    "El servicio se mantendrá y dispondrá de copias",
    "Este año o el próximo será",
    "Quizá necesites otra clave",
  ]) {
    assert.equal(spanishLanguageProblem(good), undefined, good);
  }
  const problems = checkCatalog("es/ui.po", catalog('msgid "Yes"\nmsgstr "Sim"\n'), "es");
  assert.equal(problems.length, 1);
  assert.equal(checkCatalog("pt-BR/ui.po", catalog('msgid "Yes"\nmsgstr "Sim"\n'), "pt-BR").length, 0);
});

test("the glossary terms keep their English form in the translations", () => {
  const check = (locale: string, source: string, translation: string) =>
    checkCatalog(
      `${locale}/ui.po`,
      `msgid ""\nmsgstr ""\n"Language: ${locale}\\n"\n\nmsgid ${JSON.stringify(source)}\nmsgstr ${JSON.stringify(translation)}\n`,
      locale,
    );
  assert.equal(check("es", "Start the trial again", "Inicia la prueba de nuevo").length, 1);
  assert.equal(check("pt-BR", "Start the trial again", "Inicie o teste novamente").length, 1);
  assert.equal(check("es", "Start the trial again", "Inicia el trial de nuevo").length, 0);
  assert.equal(
    check("es", "Create a test license for the trial", "Crea una licencia de prueba para el trial").length,
    0,
  );
  assert.equal(check("es", "Delivery in test mode", "Entrega en modo de prueba").length, 1);
  assert.equal(check("pt-BR", "Delivery in live mode", "Entrega no modo produção").length, 1);
  assert.equal(check("pt-BR", "Delivery in live mode", "Entrega no modo live").length, 0);
  assert.equal(check("es", "No grant found", "Concesión no encontrada").length, 1);
  assert.equal(check("pt-BR", "The issuer key", "A chave do emissor").length, 1);
  assert.equal(check("pt-BR", "Send an email", "Envie um e-mail").length, 1);
});

test("the trial_ending email names the end date and never a count of days", async () => {
  const { EMAILS_EN } = await import("../emails/emails.en.ts");
  const { EMAILS_ES } = await import("../emails/emails.es.ts");
  const { EMAILS_PT_BR } = await import("../emails/emails.pt-BR.ts");
  for (const emails of [EMAILS_EN, EMAILS_ES, EMAILS_PT_BR]) {
    assert.ok(!emails.trial_ending.subject.includes("daysLeft"));
    assert.ok(emails.trial_ending.subject.includes("{{trial.endsAt}}"));
  }
});

test("no Spanish message of the repo is copied from pt-BR", async () => {
  const problems = await checkSpanishCopiedFromPortugueseDirectory(
    fileURLToPath(new URL("../locales", import.meta.url)),
  );
  assert.deepEqual(problems, []);
});

test("the catalogs of the repo pass every check", async () => {
  const problems = await checkLocalesDirectory(fileURLToPath(new URL("../locales", import.meta.url)));
  assert.deepEqual(problems, []);
});

const poFormat = formatter({ lineNumbers: false });

for (const locale of ["es", "pt-BR"]) {
  test(`every message of the ${locale} catalogs is translated and not fuzzy`, () => {
    const localesDir = fileURLToPath(new URL("../locales", import.meta.url));
    const files = readdirSync(join(localesDir, "en")).filter((name) => name.endsWith(".po"));
    assert.ok(files.length > 0);
    const missing: string[] = [];
    for (const name of files) {
      const content = readFileSync(join(localesDir, locale, name), "utf8");
      assert.ok(!content.includes("#, fuzzy"), `${locale}/${name} has fuzzy entries`);
      const catalog = poFormat.parse(content, { locale, sourceLocale: "en", filename: name });
      for (const [id, entry] of Object.entries(catalog)) {
        if (!entry.translation) {
          missing.push(`${locale}/${name}: ${entry.message ?? id}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });
}
