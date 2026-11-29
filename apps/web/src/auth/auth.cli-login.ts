const CODE_LETTERS = /[BCDFGHJKLMNPQRSTVWXZ]/g;
const COMPLETE_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

export function normalizeUserCode(input: string): string {
  const letters = (input.toUpperCase().match(CODE_LETTERS) ?? []).join("").slice(0, 8);
  return letters.length > 4 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : letters;
}

export function isCompleteUserCode(code: string): boolean {
  return COMPLETE_CODE.test(code);
}
