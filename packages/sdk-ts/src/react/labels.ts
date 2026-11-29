export interface Labels {
  upgrade: string;
  notIncluded: string;
}

const LABELS: Readonly<Record<string, Labels>> = {
  en: { upgrade: "Upgrade", notIncluded: "{feature} is not included in your plan." },
  es: { upgrade: "Mejorar plan", notIncluded: "{feature} no está incluido en tu plan." },
  pt: { upgrade: "Fazer upgrade", notIncluded: "{feature} não está incluído no seu plano." },
};

export function labelsFor(locale: string | undefined): Labels {
  const language = (locale ?? "en").toLowerCase().split(/[-_]/)[0] ?? "en";
  return LABELS[language] ?? (LABELS.en as Labels);
}
