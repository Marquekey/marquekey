import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { testOrLive } from "@marquekey/platform/modes";
import type { Permission } from "@marquekey/platform/roles";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Code, Loader, Package } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useCan } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useMode } from "../infra/mode.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useSelectedProduct } from "../infra/product.ts";
import { useVendorId } from "../infra/product-scope.ts";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { ONBOARDING_KEY, onboardingQuery } from "../onboarding/onboarding.queries.ts";
import {
  type FirstVerify,
  fillLicenseKey,
  formatElapsed,
  hasLicenseKeyMarker,
  kindFor,
  kindsFor,
  parseFirstVerify,
  quickstartUrl,
} from "./add-to-your-app.model.ts";
import {
  createTestLicense,
  firstVerifyStreamPath,
  SNIPPET_LANGUAGES,
  type SnippetKind,
  type SnippetLanguage,
  snippetQuery,
} from "./add-to-your-app.queries.ts";
import { forgetTestKey, peekTestKey } from "./test-key-handoff.ts";

export const route = "/developers/add-to-your-app";

export const permission: Permission = "onboarding:manage";

export const nav: NavEntry = { section: "developers", label: msg`Add to your app`, icon: Code };

const CLI_PACKAGE = "marquekey";
const INIT_COMMAND = ["npx", CLI_PACKAGE, "init"].join(" ");

function useFirstVerify(productId: string | null, isListening: boolean): FirstVerify | null {
  const [result, setResult] = useState<{ productId: string; value: FirstVerify } | null>(null);
  useEffect(() => {
    if (!productId || !isListening) {
      return;
    }
    const source = new EventSource(firstVerifyStreamPath(productId));
    source.addEventListener("first_verify", (event) => {
      const value = parseFirstVerify((event as MessageEvent<string>).data);
      if (value) {
        setResult({ productId, value });
      }
      source.close();
    });
    return () => source.close();
  }, [productId, isListening]);
  return result?.productId === productId ? result.value : null;
}

function FirstVerifyStatus({ result }: { result: FirstVerify | null }) {
  const { i18n } = useLingui();
  return (
    <div aria-live="polite" className="flex items-start gap-3 rounded-lg border bg-card p-4 text-sm">
      {result ? (
        <>
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4.5 shrink-0 text-success" />
          <div>
            <p className="font-medium">
              <Trans>Your app verified its first license</Trans>
            </p>
            <p className="text-muted-foreground">
              <Trans>It took {formatElapsed(result.elapsedSeconds, i18n.locale)} from the start of your setup.</Trans>
            </p>
          </div>
        </>
      ) : (
        <>
          <Loader
            aria-hidden="true"
            className="mt-0.5 size-4.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
          <p className="text-muted-foreground">
            <Trans>Waiting for your app. This page updates by itself when it activates the test license.</Trans>
          </p>
        </>
      )}
    </div>
  );
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <figure className="flex items-start gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-3">
      <figcaption className="sr-only">{label}</figcaption>
      <pre translate="no" className="min-w-0 flex-1 overflow-x-auto py-2 font-mono text-xs leading-relaxed">
        {code}
      </pre>
      <CopyButton value={code} />
    </figure>
  );
}

function Snippet({
  productId,
  licenseKey,
  mode,
  offersTestLicense,
}: {
  productId: string;
  licenseKey: string | null;
  mode: "test" | "live";
  offersTestLicense: boolean;
}) {
  const { t } = useLingui();
  const [language, setLanguage] = useState<SnippetLanguage>("typescript");
  const [kind, setKind] = useState<SnippetKind>("server");
  const shownKind = kindFor(language, kind);
  const languageId = useId();
  const kindId = useId();
  const snippet = useQuery(snippetQuery(mode, productId, language, shownKind));
  const labels: Record<SnippetKind, string> = {
    server: t`Server`,
    cli: t`CLI`,
    desktop: t`Desktop`,
    react: t`React`,
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          label={t`Language`}
          idBase={languageId}
          value={language}
          onChange={setLanguage}
          tabs={SNIPPET_LANGUAGES.map((value) => ({ value, label: value === "go" ? "Go" : "TypeScript" }))}
        />
        <Tabs
          label={t`Kind of app`}
          idBase={kindId}
          value={shownKind}
          onChange={setKind}
          tabs={kindsFor(language).map((value) => ({ value, label: labels[value] }))}
        />
      </div>
      <TabPanel idBase={languageId} value={language}>
        <TabPanel idBase={kindId} value={shownKind} className="flex flex-col gap-4">
          {snippet.data ? (
            <>
              <CodeBlock
                label={t`Code to add to your app`}
                code={fillLicenseKey(snippet.data.code, mode === "test" ? licenseKey : null)}
              />
              {offersTestLicense && hasLicenseKeyMarker(snippet.data.code) && licenseKey === null && (
                <p className="text-muted-foreground text-sm">
                  <Trans>Create a test license above and its key fills in the marker.</Trans>
                </p>
              )}
              {mode === "test" && (
                <div className="flex flex-col gap-1 text-sm">
                  <a
                    href={quickstartUrl(language, shownKind)}
                    target="_blank"
                    rel="noreferrer"
                    className="w-fit font-medium text-primary underline underline-offset-4"
                  >
                    <Trans>Read the quickstart for this language</Trans>
                  </a>
                  <p className="text-muted-foreground">
                    <Trans>
                      In production your end customer pastes their own key on the license screen of your app. This test
                      key is only for you.
                    </Trans>
                  </p>
                </div>
              )}
            </>
          ) : (
            <LoadingOrError error={snippet.error} />
          )}
        </TabPanel>
      </TabPanel>
    </div>
  );
}

function TestLicense({
  productId,
  licenseKey,
  onKey,
}: {
  productId: string;
  licenseKey: string | null;
  onKey: (key: string) => void;
}) {
  const { t } = useLingui();
  const canCreate = useCan("licenses:manage", "write", "mode", productId);
  const queryClient = useQueryClient();
  const progress = useQuery(onboardingQuery);
  const [isConfirming, setIsConfirming] = useState(false);
  const create = useMutation({
    mutationFn: () => createTestLicense(productId),
    onSuccess: async (result) => {
      onKey(result.licenseKey);
      await queryClient.invalidateQueries({ queryKey: ONBOARDING_KEY });
    },
  });
  const hasLicense = licenseKey !== null || progress.data?.testLicenseId != null;
  return (
    <ListCard
      title={t`Get a test key`}
      description={t`A test license with the first plan of your product. It only works in test mode and nothing here reaches customers.`}
      action={
        canCreate && (
          <Button
            type="button"
            variant={hasLicense ? "outline" : "default"}
            isLoading={create.isPending}
            onClick={() => (hasLicense ? setIsConfirming(true) : create.mutate())}
          >
            {hasLicense ? <Trans>Generate another key</Trans> : <Trans>Create test license</Trans>}
          </Button>
        )
      }
    >
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Generate another key?`}
        description={t`The key you have now stops working as soon as the new one is created.`}
        confirmLabel={t`Generate another key`}
        onConfirm={() => create.mutate()}
      />
      {create.error && <FormError error={create.error} />}
      {licenseKey !== null && (
        <SecretShownOnce
          label={t`Test license key`}
          value={licenseKey}
          description={
            <Trans>
              Copy it now. It is shown only while this page is open, and generating another key stops this one from
              working.
            </Trans>
          }
        />
      )}
      {licenseKey === null && hasLicense && (
        <p className="text-muted-foreground text-sm">
          <Trans>The key of your test license is not shown again. Generate another one to see a new key.</Trans>
        </p>
      )}
    </ListCard>
  );
}

function ProductMissing() {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Package}
      title={t`Create a product first`}
      description={t`The code to add to your app carries the id and the public key of a product.`}
      action={
        <LinkButton to="/onboarding">
          <Trans>Start the guided setup</Trans>
        </LinkButton>
      }
    />
  );
}

function Content({ productId }: { productId: string }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const [licenseKey, setLicenseKey] = useState<{ productId: string; value: string } | null>(() => {
    const handed = peekTestKey(productId);
    return handed === null ? null : { productId, value: handed };
  });
  useEffect(() => forgetTestKey, []);
  const result = useFirstVerify(productId, mode === "test");
  const key = licenseKey?.productId === productId ? licenseKey.value : null;
  return (
    <div className="flex flex-col gap-6">
      {mode === "live" && (
        <Notice tone="warning">
          <Trans>
            The build you ship must carry only the live public key: a document from test mode does not verify with it.
            There is no license key here, because each customer pastes theirs on the license screen of your app.
          </Trans>
        </Notice>
      )}
      {mode === "test" && (
        <TestLicense productId={productId} licenseKey={key} onKey={(value) => setLicenseKey({ productId, value })} />
      )}
      <ListCard
        title={t`Add it to your app`}
        description={t`Three lines load the license, activate it and gate a feature.`}
      >
        <Snippet productId={productId} licenseKey={key} mode={testOrLive(mode)} offersTestLicense={mode === "test"} />
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-sm">
            <Trans>Or let the command line wire it into your project:</Trans>
          </p>
          <CodeBlock label={t`Command`} code={INIT_COMMAND} />
        </div>
      </ListCard>
      {mode === "test" && (
        <ListCard title={t`Run your app`} description={t`Start your app once with the code above.`}>
          <FirstVerifyStatus result={result} />
        </ListCard>
      )}
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const vendorId = useVendorId();
  const [selected] = useSelectedProduct(vendorId);
  const products = useQuery(productsQuery(vendorId));
  const productId = selected ?? products.data?.[0]?.id ?? null;
  return (
    <>
      <title>{t`Add to your app`}</title>
      <PageHeader
        icon={Code}
        title={t`Add to your app`}
        description={t`The code that checks a license inside your product, with your keys already in it.`}
      />
      {productId && <Content key={productId} productId={productId} />}
      {!productId && products.data && <ProductMissing />}
      {!productId && !products.data && <LoadingOrError error={products.error} />}
    </>
  );
}
