import { siteConfig } from "../infra/site.config.ts";

export type PostBlock =
  | { type: "p"; text: string }
  | { type: "h2"; text: string }
  | { type: "code"; text: string }
  | { type: "ul"; items: readonly string[] }
  | { type: "links"; items: readonly { label: string; href: string }[] };

export type BlogPost = {
  slug: string;
  title: string;
  seoTitle: string;
  description: string;
  publishedAt: string;
  blocks: readonly PostBlock[];
};

export const launchDay = /^\d{4}-\d{2}-\d{2}$/.test(import.meta.env.PUBLIC_LAUNCH_DATE ?? "")
  ? String(import.meta.env.PUBLIC_LAUNCH_DATE)
  : new Date().toISOString().slice(0, 10);

const snippet = `import { Marquekey } from "@marquekey/sdk";

const license = await Marquekey.load({ product: "prod_01JB...", publicKey: "mk_pub_test_..." });
if (license.has("sso")) enableSso();`;

export const blogPosts: readonly BlogPost[] = [
  {
    slug: "introducing-marquekey",
    title: "Introducing marquekey: open source licensing for software your customers run",
    seoTitle: "Introducing marquekey: open source licensing",
    description:
      "marquekey is open source licensing for software that runs on your customer's infrastructure: offline signed licenses, a store, a portal and an open format.",
    publishedAt: launchDay,
    blocks: [
      {
        type: "p",
        text: "Selling software that runs on your customer's infrastructure has a problem that SaaS does not: once you hand it over, how do you decide which features it unlocks, for how long, on how many machines, and how do you charge for it?",
      },
      {
        type: "p",
        text: "Most vendors solve it the same way. They write a license server. Then a document format for the license. Then a way to take payment, a page where the customer sees their keys, a flow for machines with no internet, a way to give a trial. Each piece is a few weeks and none of it is your product.",
      },
      { type: "p", text: "marquekey is those pieces, open source, so you configure them instead of writing them." },
      { type: "h2", text: "How it works" },
      {
        type: "p",
        text: "You create a product in the dashboard and define its features and limits, for example the feature sso and the limit seats. You then put a few lines in your app:",
      },
      { type: "code", text: snippet },
      {
        type: "p",
        text: "The license is a signed document. Your app verifies it on the customer's machine with the public key of your product, so verifying needs no network. The server is only needed to activate an instance and to refresh the document before it expires. If your server is unreachable, the license moves into a grace period instead of stopping your customer.",
      },
      {
        type: "p",
        text: "Machines that can never reach the network activate and renew with a file, text or a QR code that someone with access carries back and forth.",
      },
      {
        type: "p",
        text: "Test mode and live mode are separate, as in Stripe: each has its own keys, customers, licenses, webhooks and Stripe account, and a test license never verifies with the live public key.",
      },
      { type: "h2", text: "Sell it, or don't" },
      {
        type: "p",
        text: "The same install includes a store with Stripe Checkout, a customer portal where customers see their licenses, activations and invoices, trials, payment links for quotes and a Contact sales flow. Each of them is a switch. A vendor that sells by contract keeps the store off. When they are on, they carry the vendor's brand, not ours: domain, emails and texts.",
      },
      {
        type: "p",
        text: "You run it with one install on Docker with Postgres. There is no Redis. A CLI (init, dev, codegen, listen) writes the snippet for your language and lets you develop against signed licenses without a server, and an MCP server lets you operate licenses from an AI agent, with a confirmation before anything is written.",
      },
      { type: "h2", text: "The format is open" },
      {
        type: "p",
        text: "A license is a profile of JWT over compact JWS with Ed25519, with a chain from a root of the product to an issuer to the license. The specification is published with test vectors and reference verifiers. The text is CC BY 4.0, the vectors are CC0 and the verifiers are Apache 2.0. It is called the Marquekey License Format.",
      },
      {
        type: "p",
        text: "We think this matters. If the format is open, a customer can inspect how your license is verified, anyone can write a verifier in another language and check it against the same vectors, and changing your license server does not force you to change your product.",
      },
      { type: "h2", text: "Licensing and what is for sale" },
      {
        type: "p",
        text: "The code is Apache 2.0. The enterprise folders are under the Marquekey Enterprise License and cover what a vendor needs as it grows: resellers with their own issuer and brand, SSO and SCIM, high availability, KMS custody of keys, floating licenses, advanced reports and audit, and a few more. Without an enterprise license those capabilities are off and nothing is deleted. Enterprise editions are quoted by our sales team and issued by marquekey.",
      },
      {
        type: "p",
        text: "Contributions use the DCO; there is no CLA. Changes to enterprise folders from outside are not accepted in v1.",
      },
      { type: "h2", text: "What it does not do" },
      {
        type: "ul",
        items: [
          "It is not a merchant of record. It uses your own Stripe account and does not collect or settle taxes for you.",
          "It does not protect your binary from cracking or obfuscate your code. The SDK verifies; protecting the binary is a different problem. What it does give you is that nobody can issue a license your build accepts without the private key of your issuer.",
          "It does not send information about your use to anyone. There is no telemetry in the server and no analytics on the site.",
          "It was not audited externally. The code went through internal quality and security review rounds run with AI agents. Report vulnerabilities to security@marquekey.com; there is no cash reward for reports yet.",
        ],
      },
      { type: "h2", text: "Try it" },
      {
        type: "links",
        items: [
          { label: "The repository on GitHub", href: siteConfig.repoUrl },
          { label: "Quickstarts", href: siteConfig.quickstartUrl },
          { label: "Install guide", href: siteConfig.installDocsUrl },
        ],
      },
      {
        type: "p",
        text: "I would like to talk to you if you sell self-hosted software: how do you license today, and what hurts?",
      },
      { type: "p", text: "Narciso" },
    ],
  },
];

export function postBySlug(slug: string): BlogPost {
  const found = blogPosts.find((post) => post.slug === slug);
  if (found === undefined) {
    throw new Error(`unknown post ${slug}`);
  }
  return found;
}
