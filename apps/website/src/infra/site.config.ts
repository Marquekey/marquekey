export const SITE_ORIGIN = "https://marquekey.com";

export const INSTALLER_HOST = "get.marquekey.com";

export const DOCS_ORIGIN = "https://docs.marquekey.com";

export const DASHBOARD_ORIGIN = "https://dashboard.marquekey.com";

export const siteConfig = {
  name: "marquekey",
  origin: SITE_ORIGIN,
  repoUrl: "https://github.com/marquekey/marquekey",
  docsUrl: DOCS_ORIGIN,
  quickstartUrl: `${DOCS_ORIGIN}/quickstarts/overview`,
  formatSpecUrl: `${DOCS_ORIGIN}/format/spec`,
  formatVectorsUrl: `${DOCS_ORIGIN}/format/vectors`,
  formatConformanceUrl: `${DOCS_ORIGIN}/format/conformance`,
  sdksUrl: `${DOCS_ORIGIN}/sdks`,
  installDocsUrl: `${DOCS_ORIGIN}/self-hosting/install`,
  cloudRoute: "cloud",
  cloudSignupUrl: `${DASHBOARD_ORIGIN}/signup`,
  cloudLoginUrl: `${DASHBOARD_ORIGIN}/login`,
  installCommand: `curl -fsSL https://${INSTALLER_HOST} | sh`,
  devCommand: "npx @marquekey/cli dev",
  salesEmail: "sales@marquekey.com",
  supportEmail: "support@marquekey.com",
  securityEmail: "security@marquekey.com",
} as const;
