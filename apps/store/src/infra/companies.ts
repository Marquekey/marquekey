export interface Contact {
  customerId: string;
  customerName: string;
  portalRole: "viewer" | "manager";
}

export function managerCompanies(contacts: Contact[]): [string, string][] {
  return [
    ...new Map(contacts.filter((c) => c.portalRole === "manager").map((c) => [c.customerId, c.customerName] as const)),
  ];
}

export function mustChooseCompany(contacts: Contact[]): boolean {
  return contacts.length > 1;
}

export function defaultCompany(contacts: Contact[], newCompany: string): string | null {
  if (!mustChooseCompany(contacts)) {
    return null;
  }
  return managerCompanies(contacts)[0]?.[0] ?? newCompany;
}
