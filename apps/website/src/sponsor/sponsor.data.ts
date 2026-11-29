export const sponsorLinks = {
  githubSponsors: "https://github.com/sponsors/marquekey",
  openCollective: "https://opencollective.com/marquekey",
  paypal: "https://www.paypal.com/donate/?hosted_button_id=MARQUEKEY",
  contactEmail: "sponsors@marquekey.com",
} as const;

export const paypalReady = !/hosted_button_id=MARQUEKEY$/.test(sponsorLinks.paypal);

export type SponsorTierId = "supporter" | "backer" | "sponsor" | "featured";

export type SponsorTier = { id: SponsorTierId };

export const sponsorTiers: readonly SponsorTier[] = [
  { id: "supporter" },
  { id: "backer" },
  { id: "sponsor" },
  { id: "featured" },
];

export type Sponsor = {
  name: string;
  tier: SponsorTierId;
  url?: string;
  logo?: string;
};

export const sponsors: readonly Sponsor[] = [];

export function sponsorsInTier(tier: SponsorTierId): readonly Sponsor[] {
  return sponsors.filter((sponsor) => sponsor.tier === tier);
}
