import { CFunction, dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

const FUNCTION_SLOTS = {
  initialize: 1,
  getSlotList: 5,
  getTokenInfo: 7,
  openSession: 13,
  closeSession: 14,
  login: 19,
  getAttributeValue: 25,
  findObjectsInit: 27,
  findObjects: 28,
  findObjectsFinal: 29,
  signInit: 43,
  sign: 44,
} as const;

const FUNCTION_LIST_SLOTS = 70;
const CKR_OK = 0n;
const CKR_ATTRIBUTE_TYPE_INVALID = 0x12n;
const CKR_USER_ALREADY_LOGGED_IN = 0x100n;
const CKR_CRYPTOKI_ALREADY_INITIALIZED = 0x191n;
const CKA_CLASS = 0x0;
const CKA_LABEL = 0x3;
const CKA_VALUE = 0x11;
const CKA_KEY_TYPE = 0x100;
const CKA_PARAMETER_SET = 0x61d;
const CKA_EC_PARAMS = 0x180;
const CKA_EC_POINT = 0x181;
const CKO_PUBLIC_KEY = 2;
const CKO_PRIVATE_KEY = 3;
const CKM_EDDSA = 0x1057;
const CKM_ML_DSA = 0x1d;
const CKK_ML_DSA = 0x4a;
const CKP_ML_DSA_65 = 0x2;
const CKF_SERIAL_SESSION = 4;
const CKU_USER = 1;
const TOKEN_LABEL_BYTES = 32;
const TOKEN_INFO_BYTES = 512;
const ED25519_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const MLDSA_KEY_BYTES = 1952;
const MLDSA_SIGNATURE_BYTES = 3309;
const ULONG_BYTES = 8;
const ED25519_OID = Buffer.from("06032b6570", "hex");
const ED25519_CURVE_NAME = Buffer.from("edwards25519");
const DER_OCTET_STRING = 0x04;
const { u64, ptr: pointer } = FFIType;

interface Target {
  modulePath: string;
  tokenLabel: string;
  pin: string;
  keyLabel: string;
}

export type Pkcs11Algorithm = "mldsa65" | "ed25519";

export type Pkcs11Request =
  | { id: number; op: "publicKey"; algorithm: Pkcs11Algorithm; target: Target }
  | { id: number; op: "sign"; algorithm: Pkcs11Algorithm; target: Target; message: Uint8Array };

function callable(address: number, args: FFIType[]) {
  return CFunction({ ptr: address as never, args, returns: u64 }) as unknown as (...values: unknown[]) => bigint;
}

function loadFunctions(modulePath: string) {
  const library = dlopen(modulePath, { C_GetFunctionList: { args: [pointer], returns: u64 } });
  const out = new BigUint64Array(1);
  check(library.symbols.C_GetFunctionList(ptr(out)) as bigint);
  const list = new BigUint64Array(toArrayBuffer(Number(out[0]) as never, 0, FUNCTION_LIST_SLOTS * 8));
  const at = (slot: number) => Number(list[slot]);
  return {
    initialize: callable(at(FUNCTION_SLOTS.initialize), [pointer]),
    getSlotList: callable(at(FUNCTION_SLOTS.getSlotList), [u64, pointer, pointer]),
    getTokenInfo: callable(at(FUNCTION_SLOTS.getTokenInfo), [u64, pointer]),
    openSession: callable(at(FUNCTION_SLOTS.openSession), [u64, u64, pointer, pointer, pointer]),
    closeSession: callable(at(FUNCTION_SLOTS.closeSession), [u64]),
    login: callable(at(FUNCTION_SLOTS.login), [u64, u64, pointer, u64]),
    getAttributeValue: callable(at(FUNCTION_SLOTS.getAttributeValue), [u64, u64, pointer, u64]),
    findObjectsInit: callable(at(FUNCTION_SLOTS.findObjectsInit), [u64, pointer, u64]),
    findObjects: callable(at(FUNCTION_SLOTS.findObjects), [u64, pointer, u64, pointer]),
    findObjectsFinal: callable(at(FUNCTION_SLOTS.findObjectsFinal), [u64]),
    signInit: callable(at(FUNCTION_SLOTS.signInit), [u64, pointer, u64]),
    sign: callable(at(FUNCTION_SLOTS.sign), [u64, pointer, u64, pointer, pointer]),
  };
}

type Functions = ReturnType<typeof loadFunctions>;

const modules = new Map<string, Functions>();

function check(result: bigint, ...tolerated: bigint[]) {
  if (result !== CKR_OK && !tolerated.includes(result)) {
    throw new Error(`pkcs11 error 0x${result.toString(16)}`);
  }
}

function moduleOf(modulePath: string): Functions {
  const known = modules.get(modulePath);
  if (known) {
    return known;
  }
  const functions = loadFunctions(modulePath);
  check(functions.initialize(null), CKR_CRYPTOKI_ALREADY_INITIALIZED);
  modules.set(modulePath, functions);
  return functions;
}

function slotOf(functions: Functions, tokenLabel: string): bigint {
  const count = new BigUint64Array(1);
  check(functions.getSlotList(1, null, ptr(count)));
  if (count[0] === 0n) {
    throw new Error("pkcs11 token not found");
  }
  const slots = new BigUint64Array(Number(count[0]));
  check(functions.getSlotList(1, ptr(slots), ptr(count)));
  const info = new Uint8Array(TOKEN_INFO_BYTES);
  for (const slot of slots) {
    check(functions.getTokenInfo(slot, ptr(info)));
    if (Buffer.from(info.subarray(0, TOKEN_LABEL_BYTES)).toString("utf8").trimEnd() === tokenLabel) {
      return slot;
    }
  }
  throw new Error("pkcs11 token not found");
}

function ulongBytes(value: number): Uint8Array {
  return new Uint8Array(BigUint64Array.of(BigInt(value)).buffer);
}

function attributeTemplate(attributes: readonly (readonly [number, Uint8Array | null, number])[]) {
  const template = new BigUint64Array(attributes.length * 3);
  attributes.forEach(([type, value, length], index) => {
    template[index * 3] = BigInt(type);
    template[index * 3 + 1] = value ? BigInt(ptr(value)) : 0n;
    template[index * 3 + 2] = BigInt(length);
  });
  return template;
}

function findKey(functions: Functions, session: bigint, objectClass: number, label: string): bigint {
  const classBytes = ulongBytes(objectClass);
  const labelBytes = new Uint8Array(Buffer.from(label));
  const template = attributeTemplate([
    [CKA_CLASS, classBytes, classBytes.length],
    [CKA_LABEL, labelBytes, labelBytes.length],
  ]);
  check(functions.findObjectsInit(session, ptr(template), 2));
  const found = new BigUint64Array(1);
  const count = new BigUint64Array(1);
  const result = functions.findObjects(session, ptr(found), 1, ptr(count));
  check(functions.findObjectsFinal(session));
  check(result);
  if (count[0] === 0n) {
    throw new Error("pkcs11 key not found");
  }
  return found[0] as bigint;
}

function attribute(functions: Functions, session: bigint, key: bigint, type: number): Uint8Array | null {
  const probe = attributeTemplate([[type, null, 0]]);
  const sized = functions.getAttributeValue(session, key, ptr(probe), 1);
  if (sized === CKR_ATTRIBUTE_TYPE_INVALID) {
    return null;
  }
  check(sized);
  const value = new Uint8Array(Number(probe[2]));
  check(functions.getAttributeValue(session, key, ptr(attributeTemplate([[type, value, value.length]])), 1));
  return value;
}

function withSession<T>(target: Target, run: (functions: Functions, session: bigint) => T): T {
  const functions = moduleOf(target.modulePath);
  const out = new BigUint64Array(1);
  check(functions.openSession(slotOf(functions, target.tokenLabel), CKF_SERIAL_SESSION, null, null, ptr(out)));
  const session = out[0] as bigint;
  try {
    const pin = new Uint8Array(Buffer.from(target.pin));
    check(functions.login(session, CKU_USER, ptr(pin), pin.length), CKR_USER_ALREADY_LOGGED_IN);
    return run(functions, session);
  } finally {
    functions.closeSession(session);
  }
}

function isEd25519Params(params: Uint8Array | null): boolean {
  const bytes = Buffer.from(params ?? []);
  return bytes.includes(ED25519_OID) || bytes.includes(ED25519_CURVE_NAME);
}

function rawPoint(point: Uint8Array): Uint8Array {
  const isWrapped = point.length === ED25519_KEY_BYTES + 2 && point[0] === DER_OCTET_STRING;
  return isWrapped ? point.subarray(2) : point;
}

function ulongOf(value: Uint8Array | null): bigint | null {
  return value?.length === ULONG_BYTES ? (new BigUint64Array(new Uint8Array(value).buffer)[0] ?? null) : null;
}

function mldsaPublicKeyOf(target: Target): Uint8Array | null {
  return withSession(target, (functions, session) => {
    const key = findKey(functions, session, CKO_PUBLIC_KEY, target.keyLabel);
    const keyType = ulongOf(attribute(functions, session, key, CKA_KEY_TYPE));
    if (keyType !== BigInt(CKK_ML_DSA)) {
      return null;
    }
    if (ulongOf(attribute(functions, session, key, CKA_PARAMETER_SET)) !== BigInt(CKP_ML_DSA_65)) {
      return null;
    }
    const value = attribute(functions, session, key, CKA_VALUE);
    return value?.length === MLDSA_KEY_BYTES ? value : null;
  });
}

function ed25519PublicKeyOf(target: Target): Uint8Array | null {
  return withSession(target, (functions, session) => {
    const key = findKey(functions, session, CKO_PUBLIC_KEY, target.keyLabel);
    if (!isEd25519Params(attribute(functions, session, key, CKA_EC_PARAMS))) {
      return null;
    }
    const point = rawPoint(attribute(functions, session, key, CKA_EC_POINT) ?? new Uint8Array());
    return point.length === ED25519_KEY_BYTES ? point : null;
  });
}

const MECHANISMS = {
  mldsa65: { mechanism: CKM_ML_DSA, signatureBytes: MLDSA_SIGNATURE_BYTES },
  ed25519: { mechanism: CKM_EDDSA, signatureBytes: ED25519_SIGNATURE_BYTES },
} as const;

function signWith(target: Target, algorithm: Pkcs11Algorithm, message: Uint8Array): Uint8Array {
  const { mechanism: type, signatureBytes } = MECHANISMS[algorithm];
  return withSession(target, (functions, session) => {
    const key = findKey(functions, session, CKO_PRIVATE_KEY, target.keyLabel);
    const mechanism = BigUint64Array.of(BigInt(type), 0n, 0n);
    check(functions.signInit(session, ptr(mechanism), key));
    const signature = new Uint8Array(signatureBytes);
    const length = BigUint64Array.of(BigInt(signature.length));
    const input = new Uint8Array(message);
    check(functions.sign(session, ptr(input), input.length, ptr(signature), ptr(length)));
    return signature.subarray(0, Number(length[0]));
  });
}

const PUBLIC_KEY_READERS = { mldsa65: mldsaPublicKeyOf, ed25519: ed25519PublicKeyOf } as const;

declare const self: Worker;

self.onmessage = ({ data }: MessageEvent<Pkcs11Request>) => {
  try {
    const value =
      data.op === "sign"
        ? signWith(data.target, data.algorithm, data.message)
        : PUBLIC_KEY_READERS[data.algorithm](data.target);
    self.postMessage({ id: data.id, value });
  } catch {
    self.postMessage({ id: data.id, failed: true });
  }
};
