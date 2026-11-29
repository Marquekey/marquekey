import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { Notice, useErrorMessage } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, Rocket } from "lucide-react";
import { useState } from "react";
import { createTestLicense } from "../add-to-your-app/add-to-your-app.queries.ts";
import { rememberTestKey } from "../add-to-your-app/test-key-handoff.ts";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useMode } from "../infra/mode.ts";
import { useSelectedProduct } from "../infra/product.ts";
import { useVendorId } from "../infra/product-scope.ts";
import { PRODUCTS_KEY } from "../products/products.queries.ts";
import { isReachable, needsTestLicense } from "./onboarding.model.ts";
import {
  ONBOARDING_KEY,
  ONBOARDING_STEPS,
  type OnboardingStep,
  onboardingQuery,
  type StepResult,
} from "./onboarding.queries.ts";
import { CatalogStep, PaymentsStep, PlansStep, ProductStep, SalesStep } from "./onboarding.steps.tsx";

export const route = "/onboarding";

export const permission: Permission = "onboarding:manage";

function useStepLabels(): Record<OnboardingStep, string> {
  const { t } = useLingui();
  return {
    product: t`Product`,
    catalog: t`Catalog`,
    plans: t`Plans`,
    sales: t`How you sell`,
    payments: t`Payments`,
  };
}

function StepList({
  position,
  skipped,
  viewing,
  onView,
}: {
  position: StepResult["progress"]["step"];
  skipped: OnboardingStep[];
  viewing: OnboardingStep | null;
  onView: (step: OnboardingStep) => void;
}) {
  const { t } = useLingui();
  const labels = useStepLabels();
  return (
    <nav aria-label={t`Setup steps`}>
      <ol className="flex flex-wrap gap-2 sm:gap-3">
        {ONBOARDING_STEPS.map((step, index) => {
          const reachable = isReachable(step, position);
          const isCurrent = step === viewing;
          const isDone = position === "done" || index < ONBOARDING_STEPS.indexOf(position as OnboardingStep);
          return (
            <li key={step}>
              <button
                type="button"
                disabled={!reachable}
                aria-current={isCurrent ? "step" : undefined}
                onClick={() => onView(step)}
                className={cn(
                  "flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-muted-foreground",
                  isCurrent ? "border-primary bg-primary/10 font-medium" : "bg-card enabled:hover:bg-accent",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border text-xs",
                    isDone && "border-success bg-success/15 text-success",
                  )}
                >
                  {isDone ? <Check className="size-3" strokeWidth={3} /> : index + 1}
                </span>
                {labels[step]}
                {skipped.includes(step) && (
                  <span className="text-muted-foreground text-xs">
                    <Trans>(default)</Trans>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function Done({ result, licenseError }: { result: StepResult["progress"]; licenseError?: unknown }) {
  const { t } = useLingui();
  const errorMessage = useErrorMessage();
  return (
    <ListCard
      title={t`${result.product?.name ?? ""} is ready in test mode`}
      description={t`Nothing here reaches customers. Everything you set up can be edited later from its own page.`}
      action={
        <Badge tone="success" hasGlyph>
          <Trans>Setup complete</Trans>
        </Badge>
      }
    >
      {licenseError ? (
        <Notice tone="warning">
          <Trans>The test license could not be created. You can create it from Add it to your app.</Trans>{" "}
          {errorMessage(licenseError)}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {result.product && (
          <LinkButton to={`/products/${result.product.id}`}>
            <Trans>Open the product</Trans>
          </LinkButton>
        )}
        <LinkButton to="/developers/add-to-your-app" variant="outline">
          <Trans>Add it to your app</Trans>
        </LinkButton>
        <LinkButton to="/plans" variant="outline">
          <Trans>See the plans</Trans>
        </LinkButton>
        <LinkButton to="/" variant="outline">
          <Trans>Go to Home</Trans>
        </LinkButton>
      </div>
    </ListCard>
  );
}

function Wizard({ progress }: { progress: StepResult["progress"] }) {
  const canRun = useCan("onboarding:manage");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [, selectProduct] = useSelectedProduct(useVendorId());
  const [viewing, setViewing] = useState<OnboardingStep | null>(null);
  const [skippedSwitches, setSkippedSwitches] = useState(0);
  const [licenseError, setLicenseError] = useState<unknown>(null);
  const position = progress.step;
  const shown: OnboardingStep | "done" = viewing ?? position;
  const run = useMutation({
    mutationFn: ({ step, input }: { step: OnboardingStep; input: Record<string, unknown> | null }) =>
      input === null
        ? api<StepResult>("POST", `/v1/onboarding/skip/${step}`)
        : api<StepResult>("POST", `/v1/onboarding/steps/${step}`, input),
    onSuccess: async (result) => {
      queryClient.setQueryData(ONBOARDING_KEY, result.progress);
      setSkippedSwitches(result.skippedSwitches.length);
      setLicenseError(null);
      setViewing(null);
      if (result.progress.product) {
        selectProduct(result.progress.product.id);
      }
      await queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
      const { product } = result.progress;
      if (product && needsTestLicense(result.progress)) {
        try {
          const created = await createTestLicense(product.id);
          rememberTestKey(product.id, created.licenseKey);
          await queryClient.invalidateQueries({ queryKey: ONBOARDING_KEY });
          await navigate({ to: "/developers/add-to-your-app" });
        } catch (error) {
          setLicenseError(error);
        }
      }
    },
  });
  if (!canRun) {
    return (
      <Notice tone="info">
        <Trans>The guided setup is run by an owner or admin.</Trans>
      </Notice>
    );
  }
  if (shown === "done") {
    return <Done result={progress} licenseError={licenseError} />;
  }
  const props = {
    progress,
    isPending: run.isPending,
    error: run.error,
    save: (input: Record<string, unknown>) => run.mutate({ step: shown, input }),
    skip: () => run.mutate({ step: shown, input: null }),
  };
  return (
    <div className="flex flex-col gap-6">
      <StepList position={position} skipped={progress.skipped} viewing={shown} onView={setViewing} />
      {shown === "product" && <ProductStep key={progress.product?.id ?? "new"} {...props} />}
      {shown === "catalog" && <CatalogStep {...props} />}
      {shown === "plans" && <PlansStep {...props} />}
      {shown === "sales" && <SalesStep key={progress.product?.saleMode} {...props} />}
      {shown === "payments" && <PaymentsStep {...props} skippedSwitches={skippedSwitches} />}
    </div>
  );
}

function TestModeOnly() {
  const [, setMode] = useMode();
  return (
    <Notice tone="warning">
      <span className="block">
        <Trans>The guided setup works in test mode, where nothing reaches customers.</Trans>
      </span>
      <Button type="button" size="sm" className="mt-2" onClick={() => setMode("test")}>
        <Trans>Switch to test mode</Trans>
      </Button>
    </Notice>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const progress = useQuery(onboardingQuery);
  return (
    <>
      <title>{t`Guided setup`}</title>
      <PageHeader
        icon={Rocket}
        title={t`Guided setup`}
        description={t`Five short steps to a product you can try. Every step can be skipped and keeps its default.`}
      />
      {mode !== "test" && <TestModeOnly />}
      {mode === "test" && progress.data && <Wizard key={progress.data.id ?? "new"} progress={progress.data} />}
      {mode === "test" && !progress.data && <LoadingOrError error={progress.error} />}
    </>
  );
}
