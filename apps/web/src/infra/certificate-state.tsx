import { Trans } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";

export interface HostCertificate {
  status: "pending" | "active" | "failed" | "revoked";
  lastError: string | null;
  retryAfter: string | null;
  notAfter: string | null;
}

export function CertificateBadge({ certificate }: { certificate: HostCertificate | null }) {
  if (certificate === null) {
    return null;
  }
  if (certificate.status === "active") {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Certificate active</Trans>
      </Badge>
    );
  }
  if (certificate.status === "pending") {
    return (
      <Badge tone="warning" hasGlyph isInProgress>
        <Trans>Issuing the certificate</Trans>
      </Badge>
    );
  }
  if (certificate.status === "failed") {
    return (
      <Badge tone="destructive" hasGlyph>
        <Trans>Certificate failed</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" hasGlyph>
      <Trans>Certificate revoked</Trans>
    </Badge>
  );
}

export function CertificateDetails({ certificate }: { certificate: HostCertificate | null }) {
  if (certificate === null) {
    return null;
  }
  const retry = certificate.retryAfter ? formatDateTime(certificate.retryAfter) : null;
  const end = certificate.notAfter ? formatDateTime(certificate.notAfter) : null;
  return (
    <>
      {certificate.status === "active" && end && (
        <p className="text-muted-foreground text-xs">
          <Trans>The certificate renews by itself before {end}.</Trans>
        </p>
      )}
      {certificate.lastError && certificate.status !== "active" && (
        <p role="status" className="text-destructive text-sm">
          <Trans>
            The last attempt failed: <code translate="no">{certificate.lastError}</code>.
          </Trans>{" "}
          {retry && <Trans>Next attempt: {retry}.</Trans>}
          {certificate.status === "failed" && <Trans>Check the DNS records of the host; it keeps being retried.</Trans>}
        </p>
      )}
    </>
  );
}
