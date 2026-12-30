/** Reader for the return JSON of the income tax portal (Return Summary page >
 * Download JSON, and the filed-return download). The file has one root:
 * `{ "ITR": { "ITR1" | "ITR2" | "ITR3" | "ITR4": { ... } } }`. This module only
 * says which form and year it is and reads figures out of it; the checks are
 * in src/engine/check-return.ts. It never writes a return. */

export type ItrForm = "ITR-1" | "ITR-2" | "ITR-3" | "ITR-4";

export type JsonObject = { [key: string]: unknown };

/** The one assessment year whose official schemas are vendored. */
export const SUPPORTED_RETURN_AY = "2026-27";

const FORM_KEYS: Record<string, ItrForm> = {
  ITR1: "ITR-1",
  ITR2: "ITR-2",
  ITR3: "ITR-3",
  ITR4: "ITR-4",
};

const SUPPORTED = `This tool checks ITR-1, ITR-2, ITR-3 and ITR-4 for AY ${SUPPORTED_RETURN_AY} (FY 2025-26).`;

export interface ItrReturn {
  form: ItrForm;
  /** "2026-27" style label. */
  assessmentYear: string;
  /** JSON path of the form body, e.g. "ITR.ITR3". */
  root: string;
  /** The form body itself, under ITR.ITRn. */
  body: JsonObject;
  /** The whole document, as the schema validates it from the top. */
  document: JsonObject;
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse the text of a return JSON and work out its form and year. Throws an
 * error that names the fix when the file is not a return this tool can check. */
export function parseItrJson(text: string): ItrReturn {
  let document: unknown;
  try {
    document = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // The engine's own message quotes the text around the error, which can
    // hold a name or an account number.
    throw new Error(
      "The file is not valid JSON. Download it again from the portal (Return Summary page > Download JSON) and do not edit it by hand.",
    );
  }
  if (!isObject(document) || !isObject(document.ITR)) {
    const prefill = isObject(document) && isObject(document.personalInfo);
    throw new Error(
      prefill
        ? `This is the portal's prefill file, not a return. Use Download JSON on the Return Summary page. ${SUPPORTED}`
        : `The file has no "ITR" root, so it is not a return JSON. Use Download JSON on the Return Summary page. ${SUPPORTED}`,
    );
  }

  const keys = Object.keys(document.ITR);
  const key = keys.find((k) => Object.hasOwn(FORM_KEYS, k));
  const form = key === undefined ? undefined : FORM_KEYS[key];
  if (key === undefined || form === undefined) {
    const other = keys.find((k) => /^ITR[5-7]$/.test(k));
    throw new Error(
      other
        ? `ITR-${other.slice(3)} is not supported. ${SUPPORTED}`
        : `No ITR-1, ITR-2, ITR-3 or ITR-4 found under "ITR". ${SUPPORTED}`,
    );
  }
  const body = document.ITR[key];
  if (!isObject(body)) {
    throw new Error(
      `ITR.${key} is empty. Download the JSON again. ${SUPPORTED}`,
    );
  }

  const header = body[`Form_${key}`];
  const year = isObject(header) ? String(header.AssessmentYear ?? "") : "";
  if (!/^20\d{2}$/.test(year)) {
    throw new Error(
      `No assessment year at ITR.${key}.Form_${key}.AssessmentYear, so the right schema cannot be chosen. ${SUPPORTED}`,
    );
  }
  const assessmentYear = `${year}-${String((Number(year) + 1) % 100).padStart(2, "0")}`;
  if (assessmentYear !== SUPPORTED_RETURN_AY) {
    throw new Error(
      `This return is for AY ${assessmentYear}, whose schema and rules differ. ${SUPPORTED}`,
    );
  }
  return { form, assessmentYear, root: `ITR.${key}`, body, document };
}

/** Value at a dotted path with list indexes ("A.B[0].C"). Undefined when any
 * step is missing: a draft may lack whole schedules. */
export function valueAt(body: JsonObject, path: string): unknown {
  let current: unknown = body;
  for (const step of path.split(".")) {
    const match = /^(.*?)(?:\[(\d+)\])?$/.exec(step);
    const key = match?.[1] ?? step;
    if (!isObject(current)) return undefined;
    current = current[key];
    if (match?.[2] !== undefined) {
      current = Array.isArray(current) ? current[Number(match[2])] : undefined;
    }
  }
  return current;
}

/** Figure at a path. A missing one reads as 0, the way the portal reads a
 * blank; a number typed as text is still read (the schema check reports it). */
export function numberAt(body: JsonObject, path: string): number {
  return toNumber(valueAt(body, path));
}

export function toNumber(value: unknown): number {
  const n =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

export function stringAt(body: JsonObject, path: string): string {
  const value = valueAt(body, path);
  return typeof value === "string" ? value : "";
}

/** Rows of a list; an absent or malformed list has none. */
export function rowsAt(body: JsonObject, path: string): JsonObject[] {
  const value = valueAt(body, path);
  return Array.isArray(value) ? value.filter(isObject) : [];
}

/** Concrete paths for a pattern: "A.B[*].C" gives "A.B[0].C", "A.B[1].C"...
 * A pattern without [*] gives itself. */
export function expandPath(body: JsonObject, pattern: string): string[] {
  const at = pattern.indexOf("[*]");
  if (at < 0) return [pattern];
  const list = pattern.slice(0, at);
  const rest = pattern.slice(at + 3);
  const value = valueAt(body, list);
  const count = Array.isArray(value) ? value.length : 0;
  return Array.from(
    { length: count },
    (_, i) => `${list}[${i}]${rest}`,
  ).flatMap((p) => expandPath(body, p));
}
