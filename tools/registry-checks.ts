import { EVENT_TYPE_PATTERN } from "../packages/contracts/src/webhook.ts";

export type Registry = Record<string, unknown>;

interface RegistryRule {
  name: string;
  file: string;
  keyPattern: RegExp;
  usages: RegExp[];
  requiredFields: string[];
}

const SEGMENT = "[a-z][a-zA-Z0-9]*";

export const REGISTRY_RULES: RegistryRule[] = [
  {
    name: "check-errors",
    file: "errors",
    keyPattern: /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/,
    usages: [/\bnew AppError\(\s*["']([^"']+)["']/g],
    requiredFields: ["status", "owner", "message", "nextStep", "docPath"],
  },
  {
    name: "check-settings",
    file: "settings",
    keyPattern: new RegExp(`^${SEGMENT}(\\.${SEGMENT})+$`),
    usages: [/\b(?:instanceSetting|vendorSetting)\(\s*[^,()]+,\s*(?:[^,()"']+,\s*)?["']([^"']+)["']/g],
    requiredFields: ["scope", "schema", "default", "planControlled", "owner"],
  },
  {
    name: "check-events",
    file: "events",
    keyPattern: EVENT_TYPE_PATTERN,
    usages: [
      /\brecordEvent\(\s*(?:[A-Za-z_.]+\s*,\s*)?["']([^"']+)["']/g,
      /\brecordEvent\([^)]*?\baction:\s*["']([^"']+)["']/g,
    ],
    requiredFields: ["webhook", "owner", "dataSchema"],
  },
  {
    name: "check-jobs",
    file: "jobs",
    keyPattern: new RegExp(`^${SEGMENT}(\\.${SEGMENT})+$`),
    usages: [/\bboss\.(?:work|send|schedule)\(\s*["']([^"']+)["']/g],
    requiredFields: ["owner", "cron", "singleton"],
  },
  {
    name: "check-permissions",
    file: "permissions",
    keyPattern: /^[a-z][a-z_]*:[a-z][a-z_]*$/,
    usages: [],
    requiredFields: ["owner", "roles"],
  },
  {
    name: "check-scopes",
    file: "scopes",
    keyPattern: /^[a-z][a-z_]*:[a-z][a-z_]*$/,
    usages: [],
    requiredFields: ["owner"],
  },
];

const PREFIX_PATTERN = /^[a-z]{2,5}_$/;
const PREFIX_USAGE = /\bnewId\(\s*["']([^"']+)["']/g;

export function findInvalidKeys(registry: Registry, pattern: RegExp): string[] {
  return Object.keys(registry).filter((key) => !pattern.test(key));
}

export function findMissingFields(registry: Registry, fields: string[]): string[] {
  if (fields.length === 0) {
    return [];
  }
  return Object.entries(registry).flatMap(([key, entry]) => {
    const record = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    return fields.filter((field) => record[field] === undefined || record[field] === "").map((f) => `${key}.${f}`);
  });
}

export function findUnregisteredUses(sources: Record<string, string>, usages: RegExp[], known: Set<string>): string[] {
  return Object.entries(sources).flatMap(([file, source]) =>
    usages.flatMap((usage) =>
      [...source.matchAll(usage)].flatMap((match) => {
        const code = match[1] ?? "";
        return known.has(code) ? [] : [`${file}: "${code}"`];
      }),
    ),
  );
}

function prefixOf(entry: unknown): string {
  if (typeof entry === "string") {
    return entry;
  }
  const prefix = (entry as { prefix?: unknown } | null)?.prefix;
  return typeof prefix === "string" ? prefix : "";
}

export function findPrefixProblems(registry: Registry): string[] {
  const owners = new Map<string, string[]>();
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(registry)) {
    const prefix = prefixOf(entry);
    if (!PREFIX_PATTERN.test(prefix)) {
      problems.push(`${key}: invalid prefix "${prefix}"`);
    }
    owners.set(prefix, [...(owners.get(prefix) ?? []), key]);
  }
  for (const [prefix, keys] of owners) {
    if (keys.length > 1) {
      problems.push(`prefix "${prefix}" is used by ${keys.join(", ")}`);
    }
  }
  return problems;
}

function findUnregisteredPrefixes(sources: Record<string, string>, registry: Registry): string[] {
  const known = new Set(Object.values(registry).map(prefixOf));
  return findUnregisteredUses(sources, [PREFIX_USAGE], known);
}

interface RegistryProblems {
  check: string;
  problems: string[];
}

export function runRegistryChecks(
  registries: Record<string, Registry>,
  sources: Record<string, string>,
): RegistryProblems[] {
  const results = REGISTRY_RULES.map((rule) => {
    const registry = registries[rule.file] ?? {};
    const known = new Set(Object.keys(registry));
    return {
      check: rule.name,
      problems: [
        ...findInvalidKeys(registry, rule.keyPattern).map((key) => `invalid key "${key}"`),
        ...findMissingFields(registry, rule.requiredFields).map((field) => `missing ${field}`),
        ...findUnregisteredUses(sources, rule.usages, known).map((use) => `not in the registry: ${use}`),
      ],
    };
  });
  const ids = registries["id-prefixes"] ?? {};
  return [
    ...results,
    {
      check: "check-prefixes",
      problems: [...findPrefixProblems(ids), ...findUnregisteredPrefixes(sources, ids)],
    },
  ];
}
