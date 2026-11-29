interface Contracts {
  z: typeof import("zod").z;
  SDK_ERRORS: typeof import("@marquekey/contracts/sdkErrors").SDK_ERRORS;
  serverStatusSchema: typeof import("@marquekey/contracts/enums").serverStatusSchema;
  problemSchema: typeof import("@marquekey/contracts/problem").problemSchema;
  timestampSchema: typeof import("@marquekey/contracts/primitives").timestampSchema;
  activateResponseSchema: typeof import("@marquekey/contracts/instance").activateResponseSchema;
  refreshResponseSchema: typeof import("@marquekey/contracts/instance").refreshResponseSchema;
  heartbeatResponseSchema: typeof import("@marquekey/contracts/instance").heartbeatResponseSchema;
  instanceVersionSchema: typeof import("@marquekey/contracts/instance").instanceVersionSchema;
  artifactReleaseSchema: typeof import("@marquekey/contracts/instance").artifactReleaseSchema;
  leaseResponseSchema: typeof import("@marquekey/contracts/instance").leaseResponseSchema;
  leaseReleaseResponseSchema: typeof import("@marquekey/contracts/instance").leaseReleaseResponseSchema;
  artifactDownloadResponseSchema: typeof import("@marquekey/contracts/instance").artifactDownloadResponseSchema;
  trialRequestCreatedSchema: typeof import("@marquekey/contracts/instance").trialRequestCreatedSchema;
  brandingV1Schema: typeof import("@marquekey/contracts/public").brandingV1Schema;
  publicLinksV1Schema: typeof import("@marquekey/contracts/public").publicLinksV1Schema;
  issuerIdSchema: typeof import("@marquekey/format/schemas").issuerIdSchema;
}

let loading: Promise<Contracts> | undefined;
let loaded: Contracts | undefined;

export function loadContracts(): Promise<Contracts> {
  loading ??= Promise.all([
    import("zod"),
    import("@marquekey/contracts/sdkErrors"),
    import("@marquekey/contracts/enums"),
    import("@marquekey/contracts/problem"),
    import("@marquekey/contracts/instance"),
    import("@marquekey/contracts/primitives"),
    import("@marquekey/contracts/public"),
    import("@marquekey/format/schemas"),
  ]).then(([zod, errors, enums, problem, instance, primitives, publicContracts, formatSchemas]) => {
    loaded = {
      z: zod.z,
      SDK_ERRORS: errors.SDK_ERRORS,
      serverStatusSchema: enums.serverStatusSchema,
      problemSchema: problem.problemSchema,
      timestampSchema: primitives.timestampSchema,
      activateResponseSchema: instance.activateResponseSchema,
      refreshResponseSchema: instance.refreshResponseSchema,
      heartbeatResponseSchema: instance.heartbeatResponseSchema,
      instanceVersionSchema: instance.instanceVersionSchema,
      artifactReleaseSchema: instance.artifactReleaseSchema,
      leaseResponseSchema: instance.leaseResponseSchema,
      leaseReleaseResponseSchema: instance.leaseReleaseResponseSchema,
      artifactDownloadResponseSchema: instance.artifactDownloadResponseSchema,
      trialRequestCreatedSchema: instance.trialRequestCreatedSchema,
      brandingV1Schema: publicContracts.brandingV1Schema,
      publicLinksV1Schema: publicContracts.publicLinksV1Schema,
      issuerIdSchema: formatSchemas.issuerIdSchema,
    };
    return loaded;
  });
  return loading;
}

export function contracts(): Contracts {
  if (loaded === undefined) {
    throw new Error("the SDK contracts are used before loadContracts()");
  }
  return loaded;
}

export function memoized<T>(build: () => T): () => T {
  let value: { built: T } | undefined;
  return () => {
    value ??= { built: build() };
    return value.built;
  };
}
