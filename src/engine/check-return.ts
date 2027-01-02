import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Schema, Validator } from "@cfworker/json-schema";
import { sumRupees } from "../parsers/form26as.js";
import {
  expandPath,
  type ItrForm,
  type ItrReturn,
  isObject,
  type JsonObject,
  numberAt,
  parseItrJson,
  rowsAt,
  stringAt,
  toNumber,
  valueAt,
} from "../parsers/itr-json.js";
import {
  type AgeBand,
  computeTax,
  type Regime,
  type TaxBreakdown,
  type TaxInput,
} from "./compute.js";
import { loadRulePack, type RulePack } from "./rulepack.js";

/** Checks a return JSON before it is submitted, in three separate layers:
 *
 *  1. schema -- the official draft-04 schema of the form;
 *  2. rules  -- the CBDT validation rules that can be proven from the JSON
 *     alone (arithmetic and agreement between schedules);
 *  3. engine -- our own tax computation on the return's income figures.
 *
 * Read-only: nothing here edits, completes or signs a return. */

/** What CBDT does with a return that breaks the rule. A: the upload is
 * refused. B: a possible defect under s.139(9). D: a claim that may be
 * disallowed without its supporting form. The ITR-2 document has one combined
 * "B/D" table. */
export type RuleCategory = "A" | "B" | "B/D";

export interface RuleFinding {
  form: ItrForm;
  /** Number(s) in the CBDT validation-rules document of this form. */
  rules: number[];
  category: RuleCategory;
  /** What must hold, in plain words. */
  rule: string;
  /** JSON paths compared: first the figure tested, then what it is tested
   * against. "[*]" stands for every row of a list. */
  paths: string[];
  inReturn: number;
  /** The figure the rule gives. */
  expected: number;
  comparison: "must equal" | "must not exceed" | "must be at least";
  /** The tested field is not in the file at all, so it was read as 0. In a
   * draft this usually means the part is not filled in yet. */
  fieldMissing: boolean;
}

export interface SchemaProblem {
  /** JSON path of the field. */
  path: string;
  /** JSON-schema keyword that failed. */
  keyword: string;
  problem: string;
}

export interface SchemaCheck {
  valid: boolean;
  version: string;
  url: string;
  retrieved: string;
  /** Required fields that are absent. Normal in an unfinished draft. */
  missingRequired: SchemaProblem[];
  missingRequiredTotal: number;
  /** Fields that are present but not acceptable. */
  invalid: SchemaProblem[];
  invalidTotal: number;
  /** Set when a list above was cut: how many more there are. */
  note: string | null;
}

export interface RulesCheck {
  document: string;
  /** At most 25 per rule; `note` says when more were left out. */
  findings: RuleFinding[];
  /** Rule numbers evaluated on this return, per category. */
  rulesChecked: Partial<Record<RuleCategory, number[]>>;
  rulesCheckedCount: number;
  /** Rules this tool knows whose schedule or condition is not in this return. */
  rulesNotApplicableCount: number;
  /** All rules in the CBDT document of this form, checked here or not. */
  rulesInDocument: number;
  note: string;
}

export interface EngineCheck {
  status: "match" | "differs" | "not_comparable";
  /** Why it is not comparable, or what to look at when it differs. */
  reasons: string[];
  /** Tax, surcharge and cess before relief, interest and fees. */
  taxInReturn: number;
  taxComputed: number | null;
  difference: number | null;
  /** Rupees of rounding allowed (s.288A and s.288B both round to ten). */
  tolerance: number;
  components: { name: string; inReturn: number; computed: number }[];
  /** The figures taken from the return and given to compute_tax. */
  input: TaxInput | null;
  notCompared: string[];
}

export interface ReturnCheck {
  form: ItrForm;
  assessmentYear: string;
  /** Null when the regime answers in the return are missing or incomplete. */
  regime: Regime | null;
  schema: SchemaCheck;
  rules: RulesCheck;
  engine: EngineCheck;
  /** Always shown: this check does not replace the portal's. */
  notice: string;
  disclaimers: string[];
}

const NOTICE =
  "The income tax portal's own validation at upload is final and may use a newer schema or rule set than this check. Nothing in the return was changed.";

const DISCLAIMERS = [
  "Not tax advice. A clean result means the figures agree with each other, not that all income was reported or every claim is allowed.",
];

/** AY 2026-27 is FY 2025-26. */
const FY = "2025-26";

const MAX_LISTED = 25;

// ---------------------------------------------------------------------------
// Layer 1: schema
// ---------------------------------------------------------------------------

interface SchemaSource {
  version: string;
  url: string;
}

interface SchemaSources {
  retrieved: string;
  forms: Record<ItrForm, SchemaSource>;
}

/** Same probing as rulepack.ts: data/ is one level above dist/ and two above
 * src/engine/. */
function schemaDir(assessmentYear: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const name = join("data", "schemas", `ay${assessmentYear}`);
  for (const root of [join(here, ".."), join(here, "..", "..")]) {
    if (existsSync(join(root, name, "sources.json"))) return join(root, name);
  }
  throw new Error(
    `The official return schemas (${name}) are missing from this install. Reinstall itr-agent.`,
  );
}

/** Schema patterns that take exponential (account and loan numbers) or cubic
 * (e-mail) time on a long value: 30 digits as a bank account number did
 * not finish. The validator does not anchor a pattern, so each of these accepts
 * exactly the values its short form accepts. */
const SHORT_PATTERNS = new Map([
  [
    String.raw`[a-zA-Z0-9]([/-]?(((\d*[1-9]\d*)*[a-zA-Z/-])|(\d*[1-9]\d*[a-zA-Z]*))+)*[0-9]*`,
    "[a-zA-Z0-9]",
  ],
  [
    String.raw`([\.a-zA-Z0-9_\-])+@([a-zA-Z0-9_\-])+(([a-zA-Z0-9_\-])*\.([a-zA-Z0-9_\-])+)+`,
    String.raw`[\.a-zA-Z0-9_\-]@[a-zA-Z0-9_\-]+\.[a-zA-Z0-9_\-]`,
  ],
  [".*[1-9].*", "[1-9]"],
  [".*[0-9]", "[0-9]"],
]);

const validators = new Map<ItrForm, Validator>();
let sources: SchemaSources | undefined;

function loadSources(assessmentYear: string): SchemaSources {
  sources ??= JSON.parse(
    readFileSync(join(schemaDir(assessmentYear), "sources.json"), "utf8"),
  ) as SchemaSources;
  return sources;
}

function validatorFor(form: ItrForm, assessmentYear: string): Validator {
  const cached = validators.get(form);
  if (cached) return cached;
  const file = join(schemaDir(assessmentYear), `${form.toLowerCase()}.json`);
  const schema = JSON.parse(readFileSync(file, "utf8"), (key, value) =>
    key === "pattern" ? (SHORT_PATTERNS.get(value) ?? value) : value,
  ) as Schema;
  const validator = new Validator(schema, "4", false);
  validators.set(form, validator);
  return validator;
}

/** Keywords that only say "something below me failed". */
const WRAPPER_KEYWORDS = new Set([
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "properties",
  "additionalProperties",
  "items",
]);

const KEYWORD_TEXT: Record<string, string> = {
  required: "required field is missing",
  type: "wrong type of value (for example text where a number is expected)",
  enum: "not one of the values the schema allows here",
  pattern: "not in the format the schema requires",
  minimum: "below the smallest value allowed",
  maximum: "above the largest value allowed",
  multipleOf: "has more decimals than allowed",
  minLength: "shorter than allowed",
  maxLength: "longer than allowed",
  minItems: "the list has too few rows",
  maxItems: "the list has too many rows",
  uniqueItems: "the list repeats a row",
  additionalProperties: "this field is not in the schema",
};

/** "#/ITR/ITR3/ScheduleIT/TaxPayment/0/Amt" to
 * "ITR.ITR3.ScheduleIT.TaxPayment[0].Amt". */
function dottedPath(pointer: string): string {
  let path = "";
  for (const raw of pointer.replace(/^#\/?/, "").split("/")) {
    if (raw === "") continue;
    const step = decodeURIComponent(raw)
      .replaceAll("~1", "/")
      .replaceAll("~0", "~");
    path += /^\d+$/.test(step) ? `[${step}]` : `${path ? "." : ""}${step}`;
  }
  return path;
}

function checkSchema(itr: ItrReturn): SchemaCheck {
  const origin = loadSources(itr.assessmentYear);
  const result = validatorFor(itr.form, itr.assessmentYear).validate(
    itr.document,
  );
  const missing = new Map<string, SchemaProblem>();
  const invalid = new Map<string, SchemaProblem>();
  for (const unit of result.errors) {
    if (WRAPPER_KEYWORDS.has(unit.keyword)) continue;
    // `unit.error` can quote the value, so only a property name is taken
    // from it.
    const base = dottedPath(unit.instanceLocation);
    if (unit.keyword === "required") {
      const name = /required property "(.*)"/.exec(unit.error)?.[1] ?? "?";
      const path = base ? `${base}.${name}` : name;
      missing.set(path, problem(path, "required"));
      continue;
    }
    // A field under `additionalProperties: false` fails the schema `false`.
    const keyword =
      unit.keyword === "false" ? "additionalProperties" : unit.keyword;
    invalid.set(`${base} ${keyword}`, problem(base, keyword));
  }
  const cut =
    Math.max(0, missing.size - MAX_LISTED) +
    Math.max(0, invalid.size - MAX_LISTED);
  const source = origin.forms[itr.form];
  return {
    valid: result.valid,
    version: source.version,
    url: source.url,
    retrieved: origin.retrieved,
    missingRequired: [...missing.values()].slice(0, MAX_LISTED),
    missingRequiredTotal: missing.size,
    invalid: [...invalid.values()].slice(0, MAX_LISTED),
    invalidTotal: invalid.size,
    note: cut > 0 ? `${cut} more schema problems are not listed.` : null,
  };
}

function problem(path: string, keyword: string): SchemaProblem {
  return {
    path,
    keyword,
    problem: KEYWORD_TEXT[keyword] ?? "does not satisfy the schema",
  };
}

// ---------------------------------------------------------------------------
// Layer 2: CBDT validation rules
// ---------------------------------------------------------------------------

interface Context {
  body: JsonObject;
  form: ItrForm;
  assessmentYear: string;
  regime: Regime | null;
  ageBand: AgeBand | null;
  pack: RulePack;
}

interface Problem {
  paths: string[];
  inReturn: number;
  expected: number;
  comparison: RuleFinding["comparison"];
}

/** Null when the return has nothing this rule applies to. */
type Check = (c: Context) => Problem[] | null;

interface Rule {
  numbers: number[];
  category: RuleCategory;
  title: string;
  check: Check;
}

/** Rule number(s) per form: { 2: 25, 3: 163 }. A form without an entry has no
 * such rule (or its text is not clear enough to hold a return to it). */
type Numbers = Partial<Record<1 | 2 | 3 | 4, number | readonly number[]>>;

interface Options {
  /** Rupees of difference allowed. Amounts are whole rupees and each is
   * rounded by itself, so one rupee is always allowed. */
  slack?: number | ((c: Context) => number);
  when?: (c: Context) => boolean;
  comparison?: RuleFinding["comparison"];
}

function has(c: Context, path: string): boolean {
  return valueAt(c.body, path) !== undefined;
}

function sum(c: Context, pattern: string): number {
  return sumRupees(expandPath(c.body, pattern).map((p) => numberAt(c.body, p)));
}

/** Signed sum: "-A.B" subtracts. */
function total(c: Context, terms: string[]): number {
  return sumRupees(
    terms.map((t) => (t.startsWith("-") ? -sum(c, t.slice(1)) : sum(c, t))),
  );
}

/** Sum of `field` over the rows whose `key` is one of `codes`. */
function sumWhere(
  c: Context,
  list: string,
  field: string,
  key: string,
  codes: string[],
): number {
  return sumRupees(
    rowsAt(c.body, list)
      .filter((row) => codes.includes(String(row[key])))
      .map((row) => toNumber(row[field])),
  );
}

/** The base check: the figure at `target` against `expected`. Several expected
 * figures mean any of them is acceptable; the first is the one reported. */
function compare(
  target: string,
  against: string[],
  expected: (c: Context) => number | number[],
  options: Options = {},
): Check {
  const comparison = options.comparison ?? "must equal";
  return (c) => {
    const parent = target.slice(0, target.lastIndexOf("."));
    if (!isObject(valueAt(c.body, parent))) return null;
    if (options.when && !options.when(c)) return null;
    const slack =
      typeof options.slack === "function"
        ? options.slack(c)
        : (options.slack ?? 1);
    const inReturn = sum(c, target);
    const accepted = [expected(c)].flat();
    const ok = accepted.some((figure) => {
      if (comparison === "must equal") {
        return Math.abs(inReturn - figure) <= slack;
      }
      return comparison === "must not exceed"
        ? inReturn <= figure + slack
        : inReturn >= figure - slack;
    });
    if (ok) return [];
    return [
      {
        paths: [target, ...against.map((p) => p.replace(/^-/, ""))],
        inReturn,
        expected: accepted[0] ?? 0,
        comparison,
      },
    ];
  };
}

const equals = (target: string, terms: string[], options?: Options): Check =>
  compare(target, terms, (c) => total(c, terms), options);

/** Same, where the form says "enter nil if negative / if loss". */
const equalsOrNil = (
  target: string,
  terms: string[],
  options?: Options,
): Check =>
  compare(target, terms, (c) => Math.max(0, total(c, terms)), options);

const atMost = (target: string, terms: string[], options?: Options): Check =>
  compare(target, terms, (c) => total(c, terms), {
    ...options,
    comparison: "must not exceed",
  });

const limit = (
  target: string,
  figure: (c: Context) => number,
  options?: Options,
): Check =>
  compare(target, [], figure, { ...options, comparison: "must not exceed" });

const zero = (target: string, options?: Options): Check =>
  limit(target, () => 0, { slack: 0, ...options });

/** Run a check for every row of a list. */
function eachRow(list: string, build: (row: string) => Check): Check {
  return (c) => {
    const found = expandPath(c.body, `${list}[*]`).map((row) => build(row)(c));
    const applied = found.filter((r): r is Problem[] => r !== null);
    return applied.length === 0 ? null : applied.flat();
  };
}

/** Several checks under one rule number. */
function all(...checks: Check[]): Check {
  return (c) => {
    const applied = checks
      .map((check) => check(c))
      .filter((r): r is Problem[] => r !== null);
    return applied.length === 0 ? null : applied.flat();
  };
}

const isOld = (c: Context) => c.regime === "old";
const isNew = (c: Context) => c.regime === "new";

const cap = (c: Context, key: string): number =>
  c.pack.oldRegime.deductionCaps[key] ?? Number.POSITIVE_INFINITY;

class RuleBook {
  readonly rules: Rule[] = [];
  constructor(private readonly form: 1 | 2 | 3 | 4) {}

  add(
    numbers: Numbers,
    title: string,
    check: Check,
    category: RuleCategory = "A",
  ): void {
    const own = numbers[this.form];
    if (own === undefined) return;
    this.rules.push({ numbers: [own].flat(), category, title, check });
  }
}

/** Chapter VI-A deductions, in the order the CBDT documents number the "not
 * more than the amount entered" rules. */
const VIA_KEYS = [
  "Section80C",
  "Section80CCC",
  "Section80CCDEmployeeOrSE",
  "Section80CCD1B",
  "Section80CCDEmployer",
  "Section80D",
  "Section80DD",
  "Section80DDB",
  "Section80E",
  "Section80EE",
  "Section80EEA",
  "Section80EEB",
  "Section80G",
  "Section80GG",
  "Section80GGA",
  "Section80GGC",
  "Section80TTA",
  "Section80TTB",
  "Section80U",
  "AnyOthSec80CCH",
];

/** Rules on schedules that all four forms share. `deductions` is the object
 * that holds UsrDeductUndChapVIA and DeductUndChapVIA, `houses` the list of
 * house properties. */
function addSharedRules(
  book: RuleBook,
  form: 1 | 2 | 3 | 4,
  deductions: string,
  houses: string,
  grossTotal: string,
): void {
  // House property, row by row.
  const rent = (row: string, field: string) => `${row}.Rentdetails.${field}`;
  const selfOccupied = (row: string) => (c: Context) =>
    stringAt(c.body, `${row}.ifLetOut`) === "S";
  const coOwned = (row: string) => (c: Context) =>
    stringAt(c.body, `${row}.PropCoOwnedFlg`) === "YES";

  book.add(
    { 1: 298, 2: 76, 3: 219, 4: 349 },
    "House property: total of unrealised rent and local taxes",
    eachRow(houses, (r) =>
      equals(rent(r, "TotalUnrealizedAndTax"), [
        rent(r, "RentNotRealized"),
        rent(r, "LocalTaxes"),
      ]),
    ),
  );
  book.add(
    { 1: 46, 2: 75, 3: 218, 4: 55 },
    "House property: annual value is the gross rent less unrealised rent and local taxes",
    eachRow(houses, (r) =>
      equalsOrNil(rent(r, "BalanceALV"), [
        rent(r, "AnnualLetableValue"),
        `-${rent(r, "TotalUnrealizedAndTax")}`,
      ]),
    ),
  );
  book.add(
    { 1: 295, 2: 68, 3: 211, 4: 346 },
    "House property: the shares of all co-owners add up to 100%",
    eachRow(houses, (r) =>
      compare(
        `${r}.AsseseeShareProperty`,
        [`${r}.CoOwners[*].PercentShareProperty`],
        (c) => 100 - sum(c, `${r}.CoOwners[*].PercentShareProperty`),
        { slack: 0.05, when: coOwned(r) },
      ),
    ),
  );
  book.add(
    { 1: 296, 2: 69, 3: 212, 4: 347 },
    "House property: a co-owner reports own share x annual value",
    eachRow(houses, (r) =>
      compare(
        rent(r, "AnnualOfPropOwned"),
        [`${r}.AsseseeShareProperty`, rent(r, "BalanceALV")],
        (c) =>
          (numberAt(c.body, `${r}.AsseseeShareProperty`) / 100) *
          numberAt(c.body, rent(r, "BalanceALV")),
        { when: coOwned(r) },
      ),
    ),
  );
  book.add(
    { 1: 43, 2: 67, 3: 210, 4: 57 },
    "House property: the standard deduction is 30% of the annual value",
    eachRow(houses, (r) =>
      compare(
        rent(r, "ThirtyPercentOfBalance"),
        [rent(r, "AnnualOfPropOwned")],
        (c) =>
          Math.max(0, numberAt(c.body, rent(r, "AnnualOfPropOwned"))) *
          c.pack.houseProperty.standardDeductionPct,
      ),
    ),
  );
  book.add(
    { 1: 299, 2: 77, 3: 220, 4: 350 },
    "House property: total deduction is the 30% plus the interest",
    eachRow(houses, (r) =>
      equals(rent(r, "TotalDeduct"), [
        rent(r, "ThirtyPercentOfBalance"),
        rent(r, "IntOnBorwCap"),
      ]),
    ),
  );
  const houseIncome = eachRow(houses, (r) =>
    equals(rent(r, "IncomeOfHP"), [
      rent(r, "AnnualOfPropOwned"),
      `-${rent(r, "TotalDeduct")}`,
      rent(r, "ArrearsUnrealizedRentRcvd"),
    ]),
  );
  const houseTitle =
    "House property: income is the own annual value less deductions plus arrears of rent";
  book.add({ 2: 78, 3: 221 }, houseTitle, houseIncome);
  book.add(
    { 1: 336, 4: 408 },
    "House property: unrealised rent is not more than the gross rent",
    eachRow(houses, (r) =>
      atMost(rent(r, "RentNotRealized"), [rent(r, "AnnualLetableValue")], {
        slack: 0,
      }),
    ),
  );
  // A self-occupied house may carry less interest than the loan table (the
  // s.24(b) limit), so there only the excess is wrong.
  book.add(
    { 1: 240, 2: 607, 3: 230, 4: 289 },
    "House property: interest claimed agrees with the s.24(b) loan table",
    eachRow(houses, (r) => {
      const interest = rent(r, "IntOnBorwCap");
      const table = rent(r, "Section24B.TotalInterestUs24B");
      return all(
        equals(interest, [table], { when: (c) => !selfOccupied(r)(c) }),
        atMost(interest, [table], { when: selfOccupied(r) }),
      );
    }),
  );
  book.add(
    { 1: 246, 2: 608, 3: 231, 4: 295 },
    "House property: the s.24(b) loan rows add up to their total",
    eachRow(houses, (r) =>
      equals(rent(r, "Section24B.TotalInterestUs24B"), [
        rent(r, "Section24B.Section24BDtls[*].InterestUs24B"),
      ]),
    ),
  );
  book.add(
    { 1: 48, 2: 72, 3: 215, 4: 154 },
    "Old regime: interest on a self-occupied house is within the s.24(b) limit",
    eachRow(houses, (r) =>
      limit(rent(r, "IntOnBorwCap"), (c) => cap(c, "24b_selfOccupied"), {
        when: (c) => isOld(c) && selfOccupied(r)(c),
      }),
    ),
  );
  book.add(
    { 1: [162, 253], 2: [81, 609], 3: [224, 232], 4: [207, 302] },
    "New regime: no interest deduction for a self-occupied house",
    eachRow(houses, (r) =>
      zero(rent(r, "IntOnBorwCap"), {
        when: (c) => isNew(c) && selfOccupied(r)(c),
      }),
    ),
  );

  // Chapter VI-A.
  const entered = `${deductions}.UsrDeductUndChapVIA`;
  const eligible = `${deductions}.DeductUndChapVIA`;
  const firstEligibleRule = { 1: 272, 2: 666, 3: 803, 4: 324 }[form];
  VIA_KEYS.filter((k) => form !== 4 || k !== "Section80GGA").forEach(
    (key, i) => {
      book.add(
        { [form]: firstEligibleRule + i },
        `Chapter VI-A: the eligible amount (${key}) is not more than the amount entered`,
        atMost(`${eligible}.${key}`, [`${entered}.${key}`], {
          when: (c) => has(c, `${entered}.${key}`),
        }),
      );
    },
  );
  book.add(
    { 1: 1, 2: 346, 3: 750, 4: 21 },
    "Old regime: 80C + 80CCC + 80CCD(1) within the s.80CCE limit",
    compare(
      `${eligible}.Section80C`,
      [`${eligible}.Section80CCC`, `${eligible}.Section80CCDEmployeeOrSE`],
      (c) =>
        cap(c, "80C") -
        sum(c, `${eligible}.Section80CCC`) -
        sum(c, `${eligible}.Section80CCDEmployeeOrSE`),
      { when: isOld, comparison: "must not exceed" },
    ),
  );

  // "Deduction under VIA is the total of its schedule". The eligible amount
  // may be limited further, so either column may carry the schedule total.
  const scheduleApplies = (key: string, totalPath: string) => (c: Context) =>
    sum(c, `${eligible}.${key}`) > 0 || (sum(c, totalPath) > 0 && !isNew(c));
  const fromSchedule = (key: string, totalPath: string): Check =>
    compare(
      `${eligible}.${key}`,
      [totalPath, `${entered}.${key}`],
      (c) => {
        const scheduleTotal = sum(c, totalPath);
        return Math.abs(sum(c, `${entered}.${key}`) - scheduleTotal) <= 1
          ? [scheduleTotal, sum(c, `${eligible}.${key}`)]
          : scheduleTotal;
      },
      { when: scheduleApplies(key, totalPath) },
    );
  // For 80DD and 80U the ITR-4 document names both columns.
  const bothFromSchedule = (key: string, totalPath: string): Check =>
    all(
      ...[entered, eligible].map((column) =>
        equals(`${column}.${key}`, [totalPath], {
          when: scheduleApplies(key, totalPath),
        }),
      ),
    );
  const schedules: [string, string, string, Numbers, Numbers][] = [
    [
      "Section80C",
      "Schedule80C.TotalAmt",
      "Schedule80C.Schedule80CDtls[*].Amount",
      { 1: 241, 2: 643, 3: 694, 4: 290 },
      { 1: 247, 2: 644, 3: 695, 4: 296 },
    ],
    [
      "Section80E",
      "Schedule80E.TotalInterest80E",
      "Schedule80E.Schedule80EDtls[*].Interest80E",
      { 1: 242, 2: 631, 3: 728, 4: 291 },
      { 1: 248, 2: 635, 3: 729, 4: 297 },
    ],
    [
      "Section80EE",
      "Schedule80EE.TotalInterest80EE",
      "Schedule80EE.Schedule80EEDtls[*].Interest80EE",
      { 1: 243, 2: 632, 3: 733, 4: 292 },
      { 1: 249, 2: 636, 3: 734, 4: 298 },
    ],
    [
      "Section80EEA",
      "Schedule80EEA.TotalInterest80EEA",
      "Schedule80EEA.Schedule80EEADtls[*].Interest80EEA",
      { 1: 244, 2: 633, 3: 739, 4: 293 },
      { 1: 250, 2: 637, 3: 740, 4: 299 },
    ],
    [
      "Section80EEB",
      "Schedule80EEB.TotalInterest80EEB",
      "Schedule80EEB.Schedule80EEBDtls[*].Interest80EEB",
      { 1: 245, 2: 634, 3: 743, 4: 294 },
      { 1: 251, 2: 638, 3: 744, 4: 300 },
    ],
  ];
  for (const [key, totalPath, rows, matchNumbers, sumNumbers] of schedules) {
    book.add(
      matchNumbers,
      `Chapter VI-A: ${key} agrees with the total of its schedule`,
      fromSchedule(key, totalPath),
    );
    book.add(
      sumNumbers,
      `${totalPath.split(".")[0]}: the rows add up to the total`,
      equals(totalPath, [rows]),
    );
  }
  for (const [key, numbers] of [
    ["80DD", { 1: 205, 4: 248 }],
    ["80U", { 1: 202, 4: 249 }],
  ] as const) {
    const rule = form === 4 ? bothFromSchedule : fromSchedule;
    book.add(
      numbers,
      `Chapter VI-A: ${key} agrees with Schedule ${key}`,
      rule(`Section${key}`, `Schedule${key}.DeductionAmount`),
    );
  }
  book.add(
    { 1: 302, 4: 366 },
    "Chapter VI-A: the 80CCC rows add up to the 80CCC amount",
    equals(
      `${entered}.Section80CCC`,
      [`${entered}.PensionContribution80CCC[*].Amount`],
      { when: (c) => has(c, `${entered}.PensionContribution80CCC`) },
    ),
  );

  // Schedule 80D.
  const d = "Schedule80D.Sec80DSelfFamSrCtznHealth";
  const blocks: [string, string, string[], string, Numbers, Numbers][] = [
    [
      `${d}.SelfAndFamily`,
      "80D_self",
      [`${d}.HealthInsPremSlfFam`, `${d}.PrevHlthChckUpSlfFam`],
      `${d}.Sec80DSelfFamHIDtls`,
      { 1: 128, 2: 292, 3: 698, 4: 169 },
      { 1: 234, 2: 615, 3: 719, 4: 283 },
    ],
    [
      `${d}.SelfAndFamilySeniorCitizen`,
      "80D_self_senior",
      [
        `${d}.HlthInsPremSlfFamSrCtzn`,
        `${d}.PrevHlthChckUpSlfFamSrCtzn`,
        `${d}.MedicalExpSlfFamSrCtzn`,
      ],
      `${d}.Sec80DSelfFamSrCtznHIDtls`,
      { 1: 131, 2: 295, 3: 701, 4: 172 },
      { 1: 235, 2: 616, 3: 720, 4: 284 },
    ],
    [
      `${d}.Parents`,
      "80D_parents",
      [`${d}.HlthInsPremParents`, `${d}.PrevHlthChckUpParents`],
      `${d}.Sec80DParentsHIDtls`,
      { 1: 133, 2: 297, 3: 703, 4: 174 },
      { 1: 236, 2: 617, 3: 721, 4: 285 },
    ],
    [
      `${d}.ParentsSeniorCitizen`,
      "80D_parents_senior",
      [
        `${d}.HlthInsPremParentsSrCtzn`,
        `${d}.PrevHlthChckUpParentsSrCtzn`,
        `${d}.MedicalExpParentsSrCtzn`,
      ],
      `${d}.Sec80DParentsSrCtznHIDtls`,
      { 1: 135, 2: 299, 3: 705, 4: 176 },
      { 1: 237, 2: 618, 3: 722, 4: 286 },
    ],
  ];
  for (const [target, capKey, parts, details, sumNo, rowNo] of blocks) {
    const name = target.slice(d.length + 1);
    book.add(
      sumNo,
      `Schedule 80D: ${name} is the sum of its parts, up to the limit`,
      compare(target, parts, (c) => Math.min(total(c, parts), cap(c, capKey)), {
        when: isOld,
      }),
    );
    book.add(
      rowNo,
      `Schedule 80D: the policy rows agree with the premium (${name})`,
      equals(parts[0] ?? "", [`${details}.Sch80DInsDtls[*].HealthInsAmt`], {
        when: (c) => has(c, `${details}.Sch80DInsDtls`),
      }),
    );
  }
  const checkups = [
    "PrevHlthChckUpSlfFamSrCtzn",
    "PrevHlthChckUpParents",
    "PrevHlthChckUpParentsSrCtzn",
  ].map((k) => `${d}.${k}`);
  book.add(
    { 1: 129, 2: 293, 3: 699, 4: 170 },
    "Schedule 80D: preventive check-ups together are within the limit",
    compare(
      `${d}.PrevHlthChckUpSlfFam`,
      checkups,
      (c) => cap(c, "80D_preventiveCheckup") - total(c, checkups),
      { when: isOld, comparison: "must not exceed" },
    ),
  );
  const partsOf80D = blocks.map(([target]) => target);
  book.add(
    { 1: 137, 2: 301, 3: 707, 4: 178 },
    "Schedule 80D: the eligible amount is the sum of the four blocks",
    compare(`${d}.EligibleAmountOfDedn`, partsOf80D, (c) => {
      const parts = total(c, partsOf80D);
      return [parts, Math.min(parts, Math.max(0, sum(c, grossTotal)))];
    }),
  );
  book.add(
    { 1: 138, 2: 303, 3: 709 },
    "Chapter VI-A: 80D agrees with the eligible amount of Schedule 80D",
    fromSchedule("Section80D", `${d}.EligibleAmountOfDedn`),
  );

  // Schedule 80G.
  const tables: [string, string, string, Numbers][] = [
    [
      "Don100Percent",
      "TotDon100Percent",
      "A",
      { 1: 84, 2: 283, 3: 639, 4: 104 },
    ],
    [
      "Don50PercentNoApprReqd",
      "TotDon50PercentNoApprReqd",
      "B",
      { 1: 85, 2: 284, 3: 640, 4: 105 },
    ],
    [
      "Don100PercentApprReqd",
      "TotDon100PercentApprReqd",
      "C",
      { 1: 86, 2: 285, 3: 641, 4: 106 },
    ],
    [
      "Don50PercentApprReqd",
      "TotDon50PercentApprReqd",
      "D",
      { 1: 87, 2: 286, 3: 642, 4: 107 },
    ],
  ];
  for (const [table, name, letter, numbers] of tables) {
    const at = `Schedule80G.${table}.${name}`;
    book.add(
      numbers,
      `Schedule 80G table ${letter}: total is cash plus other mode`,
      equals(at, [`${at}Cash`, `${at}OtherMode`]),
    );
  }
  book.add(
    { 1: 83, 2: 287, 3: 643, 4: 103 },
    "Schedule 80G: total donations are the sum of tables A to D",
    equals(
      "Schedule80G.TotalDonationsUs80G",
      tables.map(([table, name]) => `Schedule80G.${table}.${name}`),
    ),
  );
  book.add(
    { 1: 10, 2: 288 },
    "Old regime: 80G is not more than the eligible donations in Schedule 80G",
    atMost(
      `${eligible}.Section80G`,
      ["Schedule80G.TotalEligibleDonationsUs80G"],
      { when: isOld },
    ),
  );

  // Tax payments and credits with the same shape in all forms.
  const payments = form === 1 ? "TaxPayments" : "ScheduleIT";
  book.add(
    { 1: 95, 2: 459, 4: 110 },
    "Advance and self-assessment tax: the challans add up to the total",
    equals(`${payments}.TotalTaxPayments`, [`${payments}.TaxPayment[*].Amt`]),
  );
}

/** Tax challans paid inside / after the previous year, by deposit date. */
function challans(list: string, when: "during" | "after") {
  return (c: Context): number => {
    const end = Number(c.assessmentYear.slice(0, 4));
    const from = `${end - 1}-04-01`;
    const to = `${end}-03-31`;
    return sumRupees(
      rowsAt(c.body, list)
        .filter((row) => {
          const date = String(row.DateDep ?? "").slice(0, 10);
          return when === "during" ? date >= from && date <= to : date > to;
        })
        .map((row) => toNumber(row.Amt)),
    );
  };
}

/** s.288B rounds the refund or the balance payable to the nearest ten. */
const halfOf288B = (c: Context) => c.pack.rounding.taxPayable288B / 2;
const halfOf288A = (c: Context) => c.pack.rounding.income288A / 2;

/** ITR-1 and ITR-4. */
function simpleFormRules(form: 1 | 4): Rule[] {
  const book = new RuleBook(form);
  const inc = form === 1 ? "ITR1_IncomeDeductions" : "IncomeDeductions";
  const tax = form === 1 ? "ITR1_TaxComputation" : "TaxComputation";
  const eligible = `${inc}.DeductUndChapVIA`;
  const houses = `${inc}.PropertyDetails`;
  const gtiWithGains = `${inc}.GrossTotIncomeIncLTCG112A`;
  const gti = `${inc}.GrossTotIncome`;
  const gains = "LTCG112A.LongCap112A";
  addSharedRules(book, form, inc, houses, gtiWithGains);

  // Salary.
  book.add(
    { 1: 59, 4: 63 },
    "Gross salary is salary + perquisites + profits in lieu of salary",
    equals(`${inc}.GrossSalary`, [
      `${inc}.Salary`,
      `${inc}.PerquisitesValue`,
      `${inc}.ProfitsInSalary`,
    ]),
  );
  const allowances = `${inc}.AllwncExemptUs10.AllwncExemptUs10Dtls`;
  const allowanceTotal = `${inc}.AllwncExemptUs10.TotalAllwncExemptUs10`;
  book.add(
    { 1: 77, 4: 160 },
    "Exempt allowances u/s 10: the rows add up to the total",
    equals(allowanceTotal, [`${allowances}[*].SalOthAmount`]),
  );
  book.add(
    { 1: 63, 4: 69 },
    "Exempt allowances u/s 10 are not more than the gross salary",
    atMost(allowanceTotal, [`${inc}.GrossSalary`]),
  );
  book.add(
    { 1: 60, 4: 64 },
    "Net salary is the gross salary less exempt allowances",
    equals(`${inc}.NetSalary`, [`${inc}.GrossSalary`, `-${allowanceTotal}`]),
  );
  const entertainment =
    form === 1 ? "EntertainmentAlw16ii" : "EntertainmntalwncUs16ii";
  book.add(
    { 1: 61, 4: 65 },
    "Deductions u/s 16 are the sum of 16(ia), 16(ii) and 16(iii)",
    equals(`${inc}.DeductionUs16`, [
      `${inc}.DeductionUs16ia`,
      `${inc}.${entertainment}`,
      `${inc}.ProfessionalTaxUs16iii`,
    ]),
  );
  book.add(
    { 1: 62, 4: 66 },
    "Income from salary is the net salary less deductions u/s 16",
    equalsOrNil(`${inc}.IncomeFromSal`, [
      `${inc}.NetSalary`,
      `-${inc}.DeductionUs16`,
    ]),
  );
  book.add(
    { 1: 112, 4: 143 },
    "Old regime: standard deduction u/s 16(ia) within its limit",
    limit(`${inc}.DeductionUs16ia`, (c) => c.pack.oldRegime.standardDeduction, {
      when: isOld,
    }),
  );
  book.add(
    { 1: 215, 4: 262 },
    "New regime: standard deduction u/s 16(ia) within its limit",
    limit(`${inc}.DeductionUs16ia`, (c) => c.pack.newRegime.standardDeduction, {
      when: isNew,
    }),
  );
  book.add(
    { 1: 163 },
    "New regime: no entertainment allowance u/s 16(ii)",
    zero(`${inc}.${entertainment}`, { when: isNew }),
  );
  book.add(
    { 1: 168, 4: 195 },
    "New regime: no professional tax u/s 16(iii)",
    zero(`${inc}.ProfessionalTaxUs16iii`, { when: isNew }),
  );
  const barred: [string, Numbers][] = [
    ["10(5)", { 1: [149, 164], 4: [184, 198] }],
    ["10(13A)", { 1: [149, 165], 4: [184, 199] }],
    ["10(14)(i)", { 1: [149, 166], 4: [184, 200] }],
    ["10(14)(ii)", { 1: [149, 167], 4: [184, 201] }],
    ["10(17)", { 1: 161, 4: 202 }],
  ];
  for (const [code, numbers] of barred) {
    book.add(
      numbers,
      `New regime: no exemption u/s ${code}`,
      allowancesZero(allowances, [code], isNew),
    );
  }
  book.add(
    { 1: 150, 4: 187 },
    "Old regime: the 10(14) entries meant for the new regime stay empty",
    allowancesZero(allowances, NEW_REGIME_ALLOWANCES, isOld),
  );
  book.add(
    { 1: 269, 4: 320 },
    "HRA exemption agrees with Schedule 10(13A)",
    hraAgrees(allowances, "ScheduleEA10_13A.EligbleExmpAllwncUs13A"),
  );
  book.add(
    { 1: 9, 4: 2 },
    "TDS on salary is not more than the gross salary",
    atMost("TDSonSalaries.TotalTDSonSalaries", [`${inc}.GrossSalary`]),
    "B",
  );

  // House property total. The old-regime loss may already be limited to the
  // s.71(3A) amount here.
  const houseTotal = `${inc}.TotalIncomeChargeableUnHP`;
  book.add(
    { 1: 47, 4: 60 },
    "House property: each house and the total are worked out as the form says",
    all(
      eachRow(houses, (r) =>
        equals(
          `${r}.Rentdetails.IncomeOfHP`,
          [
            `${r}.Rentdetails.AnnualOfPropOwned`,
            `-${r}.Rentdetails.TotalDeduct`,
            `${r}.Rentdetails.ArrearsUnrealizedRentRcvd`,
          ],
          // The ITR-4 text of this rule leaves the arrears out.
          {
            when: (c) =>
              form === 1 ||
              sum(c, `${r}.Rentdetails.ArrearsUnrealizedRentRcvd`) === 0,
          },
        ),
      ),
      compare(
        houseTotal,
        [`${houses}[*].Rentdetails.IncomeOfHP`],
        (c) => {
          const rows = sum(c, `${houses}[*].Rentdetails.IncomeOfHP`);
          return [rows, Math.max(rows, -cap(c, "housePropertyLossSetOff"))];
        },
        { when: (c) => rowsAt(c.body, houses).length > 0 },
      ),
    ),
  );

  // Other sources.
  const others = `${inc}.OthersInc.OthersIncDtlsOthSrc`;
  book.add(
    { 1: 52, 4: 62 },
    "Income from other sources is the sum of its rows",
    compare(
      `${inc}.IncomeOthSrc`,
      [`${others}[*].OthSrcOthAmount`, `${inc}.DeductionUs57iia`],
      (c) => {
        const rows = sum(c, `${others}[*].OthSrcOthAmount`);
        return [rows, rows - sum(c, `${inc}.DeductionUs57iia`)];
      },
    ),
  );
  book.add(
    { 1: 145, 4: 185 },
    "Dividend income is the sum of its quarterly break-up",
    eachRow(others, (r) =>
      equals(
        `${r}.OthSrcOthAmount`,
        [
          "Upto15Of6",
          "Upto15Of9",
          "Up16Of9To15Of12",
          "Up16Of12To15Of3",
          "Up16Of3To31Of3",
        ].map((q) => `${r}.DividendInc.DateRange.${q}`),
        {
          when: (c) => stringAt(c.body, `${r}.OthSrcNatureDesc`) === "DIV",
        },
      ),
    ),
  );

  // LTCG u/s 112A within the simple-form limit.
  book.add(
    { 1: 217, 4: 265 },
    "LTCG u/s 112A is within the limit for this form",
    limit(gains, (c) => c.pack.itrEligibility.ltcg112ASimpleFormCap, {
      slack: 0,
    }),
  );
  book.add(
    { 1: 218, 4: 266 },
    "LTCG u/s 112A is the sale value less the cost",
    equalsOrNil(gains, ["LTCG112A.TotSaleCnsdrn", "-LTCG112A.TotCstAcqisn"]),
  );

  // Heads to gross total income.
  const business = form === 4 ? [`${inc}.IncomeFromBusinessProf`] : [];
  const heads = [
    ...business,
    `${inc}.IncomeFromSal`,
    houseTotal,
    `${inc}.IncomeOthSrc`,
    gains,
  ];
  book.add(
    { 1: 22, 4: 49 },
    "Old regime: gross total income is the sum of the heads and LTCG u/s 112A",
    compare(
      gtiWithGains,
      heads,
      (c) => {
        const all = total(c, heads);
        const house = sum(c, houseTotal);
        const limited = Math.max(house, -cap(c, "housePropertyLossSetOff"));
        return [all, all - house + limited].flatMap((n) => [n, Math.max(0, n)]);
      },
      { when: isOld },
    ),
  );
  const newRegimeGti: [Numbers, string, (house: number) => boolean][] = [
    [
      { 1: 160, 4: 197 },
      "New regime: a house property loss is left out of gross total income",
      (house) => house < 0,
    ],
    [
      { 1: 174, 4: 196 },
      "New regime: gross total income is the sum of the heads and LTCG u/s 112A",
      (house) => house >= 0,
    ],
  ];
  for (const [numbers, title, applies] of newRegimeGti) {
    book.add(
      numbers,
      title,
      compare(
        gtiWithGains,
        heads,
        (c) => {
          const n = total(c, heads) - Math.min(0, sum(c, houseTotal));
          return [n, Math.max(0, n)];
        },
        { when: (c) => isNew(c) && applies(sum(c, houseTotal)) },
      ),
    );
  }
  book.add(
    { 1: 292, 4: 343 },
    "Gross total income with and without LTCG u/s 112A differ by that gain",
    compare(gtiWithGains, [gti, gains], (c) => sum(c, gti) + sum(c, gains)),
  );

  // Chapter VI-A and total income.
  const present = VIA_KEYS.filter((k) => form === 1 || k !== "Section80GGA");
  const viaTotal = `${eligible}.TotalChapVIADeductions`;
  book.add(
    { 1: 17, 4: 18 },
    "Chapter VI-A total is the sum of the deductions, limited to gross total income",
    compare(
      viaTotal,
      present.map((k) => `${eligible}.${k}`),
      (c) => {
        const parts = total(
          c,
          present.map((k) => `${eligible}.${k}`),
        );
        return [
          parts,
          Math.min(parts, Math.max(0, sum(c, gti))),
          Math.min(parts, Math.max(0, sum(c, gtiWithGains))),
        ];
      },
    ),
  );
  book.add(
    { 1: 18, 4: 19 },
    "Chapter VI-A deductions are not more than gross total income",
    compare(
      viaTotal,
      [gtiWithGains],
      (c) => Math.max(0, sum(c, gtiWithGains)),
      {
        comparison: "must not exceed",
      },
    ),
  );
  const barredDeductions: [string, Numbers][] = [
    ["Section80C", { 1: [146, 153], 4: [183, 189] }],
    ["Section80CCC", { 1: [146, 153], 4: [183, 189] }],
    ["Section80CCDEmployeeOrSE", { 1: [146, 153], 4: [183, 189, 208] }],
    ["Section80CCD1B", { 1: [146, 169], 4: [183, 203] }],
    ["Section80D", { 1: [146, 173], 4: [183, 211] }],
    ["Section80DD", { 1: [146, 154], 4: [183, 204] }],
    ["Section80DDB", { 1: [146, 155], 4: [183, 205] }],
    ["Section80E", { 1: 146, 4: 183 }],
    ["Section80EE", { 1: [146, 170], 4: [183, 206] }],
    ["Section80EEA", { 1: [146, 171], 4: [183, 209] }],
    ["Section80EEB", { 1: [146, 172], 4: [183, 210] }],
    ["Section80G", { 1: [146, 156], 4: [183, 190] }],
    ["Section80GG", { 1: 146, 4: [183, 191] }],
    ["Section80GGA", { 1: [146, 175] }],
    ["Section80GGC", { 1: 146, 4: 183 }],
    ["Section80TTA", { 1: [146, 157], 4: [183, 192] }],
    ["Section80TTB", { 1: [146, 158], 4: [183, 193] }],
    ["Section80U", { 1: [146, 159], 4: [183, 194] }],
  ];
  for (const [key, numbers] of barredDeductions) {
    book.add(
      numbers,
      `New regime: no deduction under ${key}`,
      zero(`${eligible}.${key}`, { when: isNew }),
    );
  }
  book.add(
    { 1: 255, 4: 305 },
    "New regime: the 80C, 80E, 80EE, 80EEA, 80EEB and 10(13A) schedules stay empty",
    all(
      ...[
        "Schedule80C.TotalAmt",
        "Schedule80E.TotalInterest80E",
        "Schedule80EE.TotalInterest80EE",
        "Schedule80EEA.TotalInterest80EEA",
        "Schedule80EEB.TotalInterest80EEB",
        "ScheduleEA10_13A.EligbleExmpAllwncUs13A",
      ].map((p) => zero(p, { when: isNew })),
    ),
  );
  book.add(
    { 1: 12 },
    "Old regime: 80TTA is not more than the savings account interest",
    compare(
      `${eligible}.Section80TTA`,
      [`${others}[*].OthSrcOthAmount`],
      (c) =>
        sumWhere(c, others, "OthSrcOthAmount", "OthSrcNatureDesc", ["SAV"]),
      { when: isOld, comparison: "must not exceed" },
    ),
  );
  book.add(
    { 1: 13 },
    "80TTA is not for a senior citizen (80TTB is)",
    zero(`${eligible}.Section80TTA`, {
      when: (c) => c.ageBand === "senior" || c.ageBand === "superSenior",
    }),
  );
  book.add(
    { 1: 15 },
    "80TTB is only for a senior citizen",
    zero(`${eligible}.Section80TTB`, { when: (c) => c.ageBand === "below60" }),
  );
  book.add(
    { 1: 123, 4: 157 },
    "80EE and 80EEA are not claimed together",
    zero(`${eligible}.Section80EE`, {
      when: (c) =>
        (form === 1 || isOld(c)) && sum(c, `${eligible}.Section80EEA`) > 0,
    }),
  );
  for (const [schedule, suffix, numbers] of [
    ["Schedule80GGA", "80GGA", { 1: 90 }],
    ["Schedule80GGC", "80GGC", { 1: 195, 4: 243 }],
  ] as const) {
    book.add(
      numbers,
      `${schedule}: total is cash plus other mode`,
      equals(`${schedule}.TotalDonationsUs${suffix}`, [
        `${schedule}.TotalDonationAmtCash${suffix}`,
        `${schedule}.TotalDonationAmtOtherMode${suffix}`,
      ]),
    );
  }
  const contributions = "Schedule80GGC";
  book.add(
    { 1: 197, 4: 245 },
    "Schedule 80GGC: each total is the sum of its column",
    all(
      ...[
        ["TotalDonationAmtCash80GGC", "DonationAmtCash"],
        ["TotalDonationAmtOtherMode80GGC", "DonationAmtOtherMode"],
        ["TotalDonationsUs80GGC", "DonationAmt"],
      ].map(([totalKey, column]) =>
        equals(`${contributions}.${totalKey}`, [
          `${contributions}.Schedule80GGCDetails[*].${column}`,
        ]),
      ),
    ),
  );
  book.add(
    { 1: 92 },
    "Schedule 80GGA: eligible donations are not more than the donations",
    atMost("Schedule80GGA.TotalEligibleDonationAmt80GGA", [
      "Schedule80GGA.TotalDonationsUs80GGA",
    ]),
  );
  book.add(
    { 1: 93 },
    "80GGA is not more than the eligible amount in Schedule 80GGA",
    atMost(`${eligible}.Section80GGA`, [
      "Schedule80GGA.TotalEligibleDonationAmt80GGA",
    ]),
  );
  const totalIncome = `${inc}.TotalIncome`;
  book.add(
    { 1: 24, 4: 46 },
    "Total income is gross total income less Chapter VI-A deductions, rounded to ten",
    compare(
      totalIncome,
      [gtiWithGains, viaTotal],
      (c) => {
        const less = sum(c, viaTotal);
        const withGains = Math.max(0, sum(c, gtiWithGains) - less);
        // The ITR-1 text does not say whether the s.112A gain is inside.
        return form === 4
          ? withGains
          : [withGains, Math.max(0, sum(c, gti) - less)];
      },
      { slack: halfOf288A },
    ),
  );

  // Exempt income.
  const exempt =
    form === 1
      ? {
          rows: `${inc}.ExemptIncAgriOthUs10.ExemptIncAgriOthUs10Dtls`,
          total: `${inc}.ExemptIncAgriOthUs10.ExemptIncAgriOthUs10Total`,
        }
      : {
          rows: "TaxExmpIntIncDtls.OthersInc.OthersIncDtls",
          total: "TaxExmpIntIncDtls.OthersInc.OthersTotalTaxExe",
        };
  book.add(
    { 1: 30 },
    "Exempt income: the rows add up to the total",
    equals(exempt.total, [`${exempt.rows}[*].OthAmount`]),
  );
  book.add(
    { 1: 29, 4: 130 },
    "Agricultural income is within the limit for this form",
    (c) => {
      const agri = sumWhere(c, exempt.rows, "OthAmount", "Category", ["AGRI"]);
      const allowed = c.pack.itrEligibility.agriIncomeCap;
      if (rowsAt(c.body, exempt.rows).length === 0) return null;
      if (agri <= allowed) return [];
      return [
        {
          paths: [`${exempt.rows}[*].OthAmount`],
          inReturn: agri,
          expected: allowed,
          comparison: "must not exceed",
        },
      ];
    },
  );

  // Tax.
  const paid = "TaxPaid.TaxesPaid";
  const interest = [
    "IntrstPayUs234A",
    "IntrstPayUs234B",
    "IntrstPayUs234C",
    "LateFilingFee234F",
    "FeeFurnish234I",
  ].map((k) => `${tax}.IntrstPay.${k}`);
  book.add(
    { 1: 192, 4: 229 },
    "Old regime: the s.87A rebate is within its limit",
    limit(`${tax}.Rebate87A`, (c) => c.pack.oldRegime.rebate87A.maxRebate, {
      when: isOld,
      slack: 0,
    }),
  );
  book.add(
    { 1: 23, 4: 51 },
    "Old regime: no s.87A rebate above the income limit",
    zero(`${tax}.Rebate87A`, {
      when: (c) =>
        isOld(c) &&
        sum(c, totalIncome) > c.pack.oldRegime.rebate87A.incomeThreshold,
    }),
  );
  book.add(
    { 1: 25, 4: 52 },
    "Tax after rebate is the tax on total income less the s.87A rebate",
    equals(`${tax}.TaxPayableOnRebate`, [
      `${tax}.TotalTaxPayable`,
      `-${tax}.Rebate87A`,
    ]),
  );
  book.add(
    { 1: 26, 4: 53 },
    "Total tax and cess is the tax after rebate plus cess",
    equals(`${tax}.GrossTaxLiability`, [
      `${tax}.TaxPayableOnRebate`,
      `${tax}.EducationCess`,
    ]),
  );
  book.add(
    { 4: 56 },
    "Tax after relief is total tax and cess less relief u/s 89",
    equals(`${tax}.NetTaxLiability`, [
      `${tax}.GrossTaxLiability`,
      `-${tax}.Section89`,
    ]),
  );
  book.add(
    { 1: 28 },
    "Total interest and fees is the sum of 234A, 234B, 234C, 234F and 234-I",
    equals(`${tax}.TotalIntrstPay`, interest),
  );
  const liability = `${tax}.TotTaxPlusIntrstPay`;
  book.add(
    { 1: 27 },
    "Total tax, fees and interest is tax and cess plus interest and fees less relief u/s 89",
    equals(liability, [
      `${tax}.GrossTaxLiability`,
      ...interest,
      `-${tax}.Section89`,
    ]),
  );
  book.add(
    { 1: 140 },
    "Total tax, fees and interest is the tax after relief plus total interest and fees",
    equals(liability, [`${tax}.NetTaxLiability`, `${tax}.TotalIntrstPay`]),
  );
  book.add(
    { 4: 54 },
    "Total tax, fees and interest is the tax after relief plus interest and fees",
    equals(liability, [`${tax}.NetTaxLiability`, ...interest]),
  );

  // Taxes paid.
  const list = form === 1 ? "TaxPayments" : "ScheduleIT";
  book.add(
    { 1: 100, 4: 118 },
    "TDS on salary: the rows add up to the total",
    equals("TDSonSalaries.TotalTDSonSalaries", [
      "TDSonSalaries.TDSonSalary[*].TotalTDSSal",
    ]),
  );
  const tds2Rows =
    form === 1
      ? "TDSonOthThanSals.TDSonOthThanSal"
      : "TDSonOthThanSals.TDSonOthThanSalDtls";
  const tds2Claimed = form === 1 ? "ClaimOutOfTotTDSOnAmtPaid" : "TDSClaimed";
  book.add(
    { 1: 101, 4: 119 },
    "TDS other than salary: the amounts claimed add up to the total",
    equals("TDSonOthThanSals.TotalTDSonOthThanSals", [
      `${tds2Rows}[*].${tds2Claimed}`,
    ]),
  );
  book.add(
    { 1: 98 },
    "TDS other than salary: the claim is not more than the tax deducted",
    eachRow(tds2Rows, (r) =>
      atMost(`${r}.${tds2Claimed}`, [`${r}.TotTDSOnAmtPaid`]),
    ),
  );
  book.add(
    { 4: 113 },
    "TDS other than salary: the claim is not more than the tax deducted and brought forward",
    all(
      ...[tds2Rows, "ScheduleTDS3Dtls.TDS3Details"].map((rows) =>
        eachRow(rows, (r) =>
          atMost(`${r}.TDSClaimed`, [
            `${r}.TDSDeducted`,
            `${r}.BroughtFwdTDSAmt`,
          ]),
        ),
      ),
    ),
  );
  book.add(
    { 1: 102, 4: 120 },
    "TDS by a buyer or tenant (Schedule TDS3): the amounts claimed add up to the total",
    equals("ScheduleTDS3Dtls.TotalTDS3Details", [
      "ScheduleTDS3Dtls.TDS3Details[*].TDSClaimed",
    ]),
  );
  book.add(
    { 1: 96, 4: 111 },
    "TCS: the claim is not more than the tax collected",
    eachRow("ScheduleTCS.TCS", (r) =>
      atMost(`${r}.AmtTCSClaimedThisYear`, [`${r}.TotalTCS`]),
    ),
  );
  book.add(
    { 1: 97, 4: 112 },
    "TCS: the amounts claimed add up to the total",
    equals("ScheduleTCS.TotalSchTCS", [
      "ScheduleTCS.TCS[*].AmtTCSClaimedThisYear",
    ]),
  );
  book.add(
    { 1: 108, 4: 131 },
    "TDS claimed is the sum of the three TDS schedules",
    equals(`${paid}.TDS`, [
      "TDSonSalaries.TotalTDSonSalaries",
      "TDSonOthThanSals.TotalTDSonOthThanSals",
      "ScheduleTDS3Dtls.TotalTDS3Details",
    ]),
  );
  book.add(
    { 1: 109, 4: 132 },
    "TCS claimed is the total of Schedule TCS",
    equals(`${paid}.TCS`, ["ScheduleTCS.TotalSchTCS"]),
  );
  addChallanRules(book, `${list}.TaxPayment`, paid, {
    advance: { 1: 110, 4: 133 },
    selfAssessment: { 1: 111, 4: 134 },
  });
  book.add(
    { 1: 104, 4: 127 },
    "Total taxes paid is the sum of advance tax, TDS, TCS and self-assessment tax",
    equals(
      `${paid}.TotalTaxesPaid`,
      ["AdvanceTax", "TDS", "TCS", "SelfAssessmentTax"].map(
        (k) => `${paid}.${k}`,
      ),
    ),
  );
  addBalanceRules(book, "", liability, {
    refund: { 1: 105, 4: 128 },
    payable: { 1: 106, 4: 129 },
  });

  if (form === 4) addPresumptiveRules(book, inc);
  return book.rules;
}

/** Schedule BP of ITR-4: ss.44AD, 44ADA and 44AE. */
function addPresumptiveRules(book: RuleBook, inc: string): void {
  const ad = "ScheduleBP.PersumptiveInc44AD";
  const ada = "ScheduleBP.PersumptiveInc44ADA";
  const ae = "ScheduleBP.PersumptiveInc44AE";
  const floor = (
    target: string,
    base: string[],
    rate: (c: Context) => number,
  ): Check =>
    compare(target, base, (c) => total(c, base) * rate(c), {
      comparison: "must be at least",
    });
  book.add(
    { 4: 240 },
    "44AD: gross turnover is the sum of its three receipt modes",
    equals(`${ad}.GrsTotalTrnOver`, [
      `${ad}.GrsTrnOverBank`,
      `${ad}.GrsTotalTrnOverInCash`,
      `${ad}.GrsTrnOverAnyOthMode`,
    ]),
  );
  book.add(
    { 4: 5 },
    "44AD: income on bank and digital receipts is at least the deemed rate",
    floor(
      `${ad}.PersumptiveInc44AD6Per`,
      [`${ad}.GrsTrnOverBank`],
      (c) => c.pack.itrEligibility.presumptive.deemedProfit44ADDigital,
    ),
  );
  book.add(
    { 4: 6 },
    "44AD: income on other receipts is at least the deemed rate",
    floor(
      `${ad}.PersumptiveInc44AD8Per`,
      [`${ad}.GrsTotalTrnOverInCash`, `${ad}.GrsTrnOverAnyOthMode`],
      (c) => c.pack.itrEligibility.presumptive.deemedProfit44AD,
    ),
  );
  book.add(
    { 4: 7 },
    "44AD: total presumptive income is the sum of its two parts",
    equals(`${ad}.TotPersumptiveInc44AD`, [
      `${ad}.PersumptiveInc44AD6Per`,
      `${ad}.PersumptiveInc44AD8Per`,
    ]),
  );
  book.add(
    { 4: 8 },
    "44AD: income is not more than the turnover",
    atMost(`${ad}.TotPersumptiveInc44AD`, [`${ad}.GrsTotalTrnOver`]),
  );
  book.add(
    { 4: 239 },
    "44ADA: gross receipts are the sum of the three receipt modes",
    equals(`${ada}.GrsReceipt`, [
      `${ada}.GrsTrnOverBank44ADA`,
      `${ada}.GrsTotalTrnOverInCash44ADA`,
      `${ada}.GrsTrnOverAnyOthMode44ADA`,
    ]),
  );
  book.add(
    { 4: 13 },
    "44ADA: income is not more than the receipts",
    atMost(`${ada}.TotPersumptiveInc44ADA`, [`${ada}.GrsReceipt`]),
  );
  book.add(
    { 4: 14 },
    "44ADA: income is at least the deemed share of the receipts",
    floor(
      `${ada}.TotPersumptiveInc44ADA`,
      [`${ada}.GrsReceipt`],
      (c) => c.pack.itrEligibility.presumptive.deemedProfit44ADA,
    ),
  );
  book.add(
    { 4: 136 },
    "44AE: the vehicle rows add up to the presumptive income",
    equals(`${ae}.TotPersumInc44AE`, [
      "ScheduleBP.GoodsDtlsUs44AE[*].PresumptiveIncome",
    ]),
  );
  const chargeable = `${ae}.IncChargeableUnderBus`;
  book.add(
    { 4: 2 },
    "Business income agrees with Schedule BP",
    equals(`${inc}.IncomeFromBusinessProf`, [chargeable], {
      when: (c) => has(c, chargeable),
    }),
  );
  book.add(
    { 4: 1 },
    "Business income is the sum of the 44AD, 44ADA and 44AE incomes",
    compare(
      chargeable,
      [
        `${ad}.TotPersumptiveInc44AD`,
        `${ada}.TotPersumptiveInc44ADA`,
        `${ae}.TotalPersumptiveInc`,
      ],
      (c) => {
        const other =
          sum(c, `${ad}.TotPersumptiveInc44AD`) +
          sum(c, `${ada}.TotPersumptiveInc44ADA`);
        // A firm's figure is after partners' salary and interest.
        return [
          other + sum(c, `${ae}.TotalPersumptiveInc`),
          other + sum(c, `${ae}.TotPersumInc44AE`),
        ];
      },
    ),
    "B",
  );
  const particulars = "ScheduleBP.FinanclPartclrOfBusiness";
  const at = (keys: string[]) => keys.map((k) => `${particulars}.${k}`);
  book.add(
    { 4: 3 },
    "Financial particulars: total capital and liabilities is the sum of its lines",
    equals(
      `${particulars}.TotCapLiabilities`,
      at([
        "PartnerMemberOwnCapital",
        "SecuredLoans",
        "UnSecuredLoans",
        "Advances",
        "SundryCreditors",
        "OthrCurrLiab",
      ]),
    ),
  );
  book.add(
    { 4: 4 },
    "Financial particulars: total assets is the sum of its lines",
    equals(
      `${particulars}.TotalAssets`,
      at([
        "FixedAssets",
        "Investments",
        "Inventories",
        "SundryDebtors",
        "BalWithBanks",
        "CashInHand",
        "LoansAndAdvances",
        "OtherAssets",
      ]),
    ),
  );
}

/** The 10(14) allowances that survive s.115BAC have their own codes. */
const NEW_REGIME_ALLOWANCES = ["10(14)(i)(115BAC)", "10(14)(ii)(115BAC)"];

function allowancesZero(
  list: string,
  codes: string[],
  when: (c: Context) => boolean,
): Check {
  return eachRow(list, (r) =>
    zero(`${r}.SalOthAmount`, {
      when: (c) =>
        when(c) && codes.includes(stringAt(c.body, `${r}.SalNatureDesc`)),
    }),
  );
}

function hraAgrees(list: string, eligible: string): Check {
  return eachRow(list, (r) =>
    equals(`${r}.SalOthAmount`, [eligible], {
      when: (c) => stringAt(c.body, `${r}.SalNatureDesc`) === "10(13A)",
    }),
  );
}

function addChallanRules(
  book: RuleBook,
  list: string,
  paid: string,
  numbers: { advance: Numbers; selfAssessment: Numbers },
): void {
  book.add(
    numbers.advance,
    "Advance tax is the sum of the challans deposited during the previous year",
    compare(
      `${paid}.AdvanceTax`,
      [`${list}[*].Amt`, `${list}[*].DateDep`],
      challans(list, "during"),
    ),
  );
  book.add(
    numbers.selfAssessment,
    "Self-assessment tax is the sum of the challans deposited after 31 March of the previous year",
    compare(
      `${paid}.SelfAssessmentTax`,
      [`${list}[*].Amt`, `${list}[*].DateDep`],
      challans(list, "after"),
    ),
  );
}

function addBalanceRules(
  book: RuleBook,
  /** "PartB_TTI." in ITR-2 and ITR-3; the simple forms keep both at the top. */
  parent: string,
  liability: string,
  numbers: { refund: Numbers; payable: Numbers },
): void {
  const totalPaid = `${parent}TaxPaid.TaxesPaid.TotalTaxesPaid`;
  book.add(
    numbers.refund,
    "Refund is total taxes paid less total tax, fees and interest",
    equalsOrNil(`${parent}Refund.RefundDue`, [totalPaid, `-${liability}`], {
      slack: halfOf288B,
      when: (c) => has(c, liability),
    }),
  );
  book.add(
    numbers.payable,
    "Tax payable is total tax, fees and interest less total taxes paid",
    equalsOrNil(
      `${parent}TaxPaid.BalTaxPayable`,
      [liability, `-${totalPaid}`],
      {
        slack: halfOf288B,
        when: (c) => has(c, liability),
      },
    ),
  );
}

/** Heads of Schedule CYLA and Schedule BFLA, in the order of the form. ITR-2
 * has no business heads. `cfl` is the loss a brought-forward set-off uses. */
interface Head {
  key: string;
  businessOnly?: boolean;
  /** Schedule BFLA column 1 against Schedule CYLA's last column. */
  carried: Numbers;
}

const HEADS: Head[] = [
  { key: "Salary", carried: { 2: 239, 3: 593 } },
  { key: "HP", carried: { 2: 240, 3: 594 } },
  { key: "BusProfExclSpecProf", businessOnly: true, carried: { 3: 595 } },
  { key: "SpeculativeInc", businessOnly: true, carried: { 3: 596 } },
  { key: "SpecifiedInc", businessOnly: true, carried: { 3: 597 } },
  { key: "STCG20Per", carried: { 2: 579, 3: [612, 614] } },
  { key: "STCG30Per", carried: { 2: 241, 3: 598 } },
  { key: "STCGAppRate", carried: { 2: 242, 3: 599 } },
  { key: "STCGDTAARate", carried: { 2: 243, 3: 600 } },
  { key: "LTCG12_5Per", carried: { 2: 580, 3: 613 } },
  { key: "LTCGDTAARate", carried: { 2: 244, 3: 601 } },
  { key: "OthSrcExclRaceHorse", carried: { 2: 245, 3: 602 } },
  { key: "OthSrcRaceHorse", carried: { 2: 246, 3: 603 } },
  { key: "IncOSDTAA", carried: { 2: 587, 3: 604 } },
];

const headsOf = (form: 2 | 3) =>
  HEADS.filter((h) => form === 3 || !h.businessOnly);

/** Capital-gain rows: Table E of Schedule CG, the same figure in Schedule
 * CYLA, and in Part B-TI. */
const GAIN_ROWS: {
  row: string;
  loss: string;
  head: string;
  ti: string;
  cyla: Numbers;
  partB: Numbers;
  within: Numbers;
  lossWithin: Numbers;
}[] = [
  {
    row: "InStcg20Per",
    loss: "StclSetoff20Per",
    head: "STCG20Per",
    ti: "ShortTerm.ShortTerm20Per",
    cyla: { 2: 567, 3: 582 },
    partB: { 2: 565, 3: 958 },
    within: { 3: 453 },
    lossWithin: { 3: 459 },
  },
  {
    row: "InStcg30Per",
    loss: "StclSetoff30Per",
    head: "STCG30Per",
    ti: "ShortTerm.ShortTerm30Per",
    cyla: { 2: 257, 3: 564 },
    partB: { 2: 496, 3: 923 },
    within: { 3: 454 },
    lossWithin: { 3: 460 },
  },
  {
    row: "InStcgAppRate",
    loss: "StclSetoffAppRate",
    head: "STCGAppRate",
    ti: "ShortTerm.ShortTermAppRate",
    cyla: { 2: 258, 3: 565 },
    partB: { 2: 497, 3: 924 },
    within: { 3: 455 },
    lossWithin: { 3: 461 },
  },
  {
    row: "InStcgDTAARate",
    loss: "StclSetoffDTAARate",
    head: "STCGDTAARate",
    ti: "ShortTerm.ShortTermSplRateDTAA",
    cyla: { 2: 259, 3: 566 },
    partB: { 2: 498, 3: 925 },
    within: { 3: 456 },
    lossWithin: { 3: 462 },
  },
  {
    row: "InLtcg12_5Per",
    loss: "LtclSetOff12_5Per",
    head: "LTCG12_5Per",
    ti: "LongTerm.LongTerm12_5Per",
    cyla: { 2: 568, 3: 583 },
    partB: { 2: 566, 3: 959 },
    within: { 3: 457 },
    lossWithin: { 3: 463 },
  },
  {
    row: "InLtcgDTAARate",
    loss: "LtclSetOffDTAARate",
    head: "LTCGDTAARate",
    ti: "LongTerm.LongTermSplRateDTAA",
    cyla: { 2: 263, 3: 567 },
    partB: { 2: 499, 3: 926 },
    within: { 3: 458 },
    lossWithin: { 3: 464 },
  },
];

const CG = "ScheduleCGFor23";
const TABLE_E = `${CG}.CurrYrLosses`;
const TI = "PartB-TI";
const OS = "ScheduleOS.IncOthThanOwnRaceHorse";
const RACE = "ScheduleOS.IncFromOwnHorse.BalanceOwnRaceHorse";

/** ITR-2 and ITR-3. */
function fullFormRules(form: 2 | 3): Rule[] {
  const book = new RuleBook(form);
  addSharedRules(
    book,
    form,
    "ScheduleVIA",
    "ScheduleHP.PropertyDetails",
    `${TI}.GrossTotalIncome`,
  );
  addSalaryRules(book);
  addCapitalGainRules(book, form);
  addOtherSourceRules(book);
  if (form === 3) addBusinessRules(book);
  addLossRules(book, form);
  addIncomeRules(book, form);
  addTaxRules(book, form);
  addCreditRules(book, form);
  return book.rules;
}

function addSalaryRules(book: RuleBook): void {
  const s = "ScheduleS";
  const employers = `${s}.Salaries`;
  const pay = (row: string, field: string) => `${row}.Salarys.${field}`;
  book.add(
    { 2: 22, 3: 160 },
    "Salary: gross salary of each employer is the sum of 1a to 1f",
    eachRow(employers, (r) =>
      equals(
        pay(r, "GrossSalary"),
        [
          "Salary",
          "ValueOfPerquisites",
          "ProfitsinLieuOfSalary",
          "IncomeNotified89A",
          "IncomeNotifiedOther89A",
          "IncomeNotifiedPrYr89A",
        ].map((k) => pay(r, k)),
      ),
    ),
  );
  const breakups: [Numbers, string, string, string][] = [
    [{ 2: 32, 3: 169 }, "Salary", "NatureOfSalary.OthersIncDtls", "OthAmount"],
    [
      { 2: 33, 3: 170 },
      "ValueOfPerquisites",
      "NatureOfPerquisites.OthersIncDtls",
      "OthAmount",
    ],
    [
      { 2: 34, 3: 171 },
      "ProfitsinLieuOfSalary",
      "NatureOfProfitInLieuOfSalary.OthersIncDtls",
      "OthAmount",
    ],
    [{ 2: 61 }, "IncomeNotified89A", "IncomeNotified89AType", "NOT89AAmount"],
  ];
  for (const [numbers, field, rows, amount] of breakups) {
    book.add(
      numbers,
      `Salary: the break-up rows add up to ${field}`,
      eachRow(employers, (r) =>
        equals(pay(r, field), [`${pay(r, rows)}[*].${amount}`]),
      ),
    );
  }
  book.add(
    { 2: 23, 3: 161 },
    "Salary: total gross salary is the sum of all employers",
    equals(`${s}.TotalGrossSalary`, [`${employers}[*].Salarys.GrossSalary`]),
  );
  const allowances = `${s}.AllwncExemptUs10.AllwncExemptUs10Dtls`;
  book.add(
    { 2: 24, 3: 162 },
    "Salary: exempt allowances u/s 10 add up to their total",
    equals(`${s}.AllwncExtentExemptUs10`, [`${allowances}[*].SalOthAmount`]),
  );
  book.add(
    { 2: 25, 3: 163 },
    "Salary: net salary is gross salary less exempt allowances and s.89A relief",
    equals(`${s}.NetSalary`, [
      `${s}.TotalGrossSalary`,
      `-${s}.AllwncExtentExemptUs10`,
      `-${s}.Increliefus89A`,
    ]),
  );
  book.add(
    { 2: 26, 3: 164 },
    "Salary: deductions u/s 16 are the sum of 16(ia), 16(ii) and 16(iii)",
    equals(`${s}.DeductionUS16`, [
      `${s}.DeductionUnderSection16ia`,
      `${s}.EntertainmntalwncUs16ii`,
      `${s}.ProfessionalTaxUs16iii`,
    ]),
  );
  book.add(
    { 2: 27, 3: 165 },
    "Salary: income from salary is net salary less deductions u/s 16",
    equalsOrNil(`${s}.TotIncUnderHeadSalaries`, [
      `${s}.NetSalary`,
      `-${s}.DeductionUS16`,
    ]),
  );
  const standard = (
    figure: (c: Context) => number,
    when: (c: Context) => boolean,
  ): Check =>
    compare(
      `${s}.DeductionUnderSection16ia`,
      [`${s}.NetSalary`],
      (c) => Math.min(figure(c), Math.max(0, sum(c, `${s}.NetSalary`))),
      { when, comparison: "must not exceed" },
    );
  book.add(
    { 2: 40, 3: 177 },
    "Old regime: standard deduction within its limit and the net salary",
    standard((c) => c.pack.oldRegime.standardDeduction, isOld),
  );
  book.add(
    { 2: 596 },
    "New regime: standard deduction within its limit and the net salary",
    standard((c) => c.pack.newRegime.standardDeduction, isNew),
  );
  book.add(
    { 2: 57, 3: 194 },
    "New regime: no entertainment allowance u/s 16(ii)",
    zero(`${s}.EntertainmntalwncUs16ii`, { when: isNew }),
  );
  book.add(
    { 2: 58, 3: 195 },
    "New regime: no professional tax u/s 16(iii)",
    zero(`${s}.ProfessionalTaxUs16iii`, { when: isNew }),
  );
  const barred = ["10(5)", "10(13A)", "10(14)(i)", "10(14)(ii)"];
  const barredTitle =
    "New regime: no exemption for LTC, HRA or the general 10(14) allowances";
  book.add({ 3: 198 }, barredTitle, allowancesZero(allowances, barred, isNew));
  book.add(
    { 2: 54 },
    barredTitle,
    allowancesZero(allowances, [...barred, "10(17)"], isNew),
  );
  // ITR-3 rule 197 prints this with the regimes the other way round, against
  // the same rule of the other three forms, so it is left out there.
  book.add(
    { 2: 55 },
    "Old regime: the 10(14) entries meant for the new regime stay empty",
    allowancesZero(allowances, NEW_REGIME_ALLOWANCES, isOld),
  );
  book.add(
    { 2: 651 },
    "HRA exemption agrees with Table 10(13A)",
    hraAgrees(allowances, `${s}.Section10_13A.EligbleExmpAllwncUs13A`),
  );
  book.add(
    { 2: 73, 3: 216 },
    "House property: the total is the sum of all houses and pass-through income",
    equals("ScheduleHP.TotalIncomeChargeableUnHP", [
      "ScheduleHP.PropertyDetails[*].Rentdetails.IncomeOfHP",
      "ScheduleHP.PassThroghIncome",
    ]),
  );
}

function addCapitalGainRules(book: RuleBook, form: 2 | 3): void {
  // Schedule 112A.
  const rows = "Schedule112A.Schedule112ADtls";
  const lower = form === 2 ? "LTCGBeforelowerB1B2" : "LTCGBeforelower6and11";
  const before2018 = (r: string) => (c: Context) =>
    stringAt(c.body, `${r}.ShareOnOrBefore`) === "BE";
  book.add(
    { 2: 84, 3: 485 },
    "Schedule 112A: sale value is quantity x price (shares acquired by 31-01-2018)",
    eachRow(rows, (r) =>
      compare(
        `${r}.TotSaleValue`,
        [`${r}.NumSharesUnits`, `${r}.SalePricePerShareUnit`],
        (c) =>
          numberAt(c.body, `${r}.NumSharesUnits`) *
          numberAt(c.body, `${r}.SalePricePerShareUnit`),
        { when: before2018(r) },
      ),
    ),
  );
  book.add(
    { 2: 85, 3: 486 },
    "Schedule 112A: cost is the higher of the actual cost and the 31-01-2018 value",
    eachRow(rows, (r) =>
      compare(
        `${r}.CostAcqWithoutIndx`,
        [`${r}.AcquisitionCost`, `${r}.${lower}`],
        (c) =>
          Math.max(sum(c, `${r}.AcquisitionCost`), sum(c, `${r}.${lower}`)),
      ),
    ),
  );
  book.add(
    { 2: 86, 3: 487 },
    "Schedule 112A: column 9 is the lower of the sale value and the fair market value",
    eachRow(rows, (r) =>
      compare(
        `${r}.${lower}`,
        [`${r}.TotSaleValue`, `${r}.TotFairMktValueCapAst`],
        (c) =>
          Math.min(
            sum(c, `${r}.TotSaleValue`),
            sum(c, `${r}.TotFairMktValueCapAst`),
          ),
        { when: before2018(r) },
      ),
    ),
  );
  book.add(
    { 2: 87, 3: 488 },
    "Schedule 112A: fair market value is quantity x value per unit",
    eachRow(rows, (r) =>
      compare(
        `${r}.TotFairMktValueCapAst`,
        [`${r}.NumSharesUnits`, `${r}.FairMktValuePerShareunit`],
        (c) =>
          numberAt(c.body, `${r}.NumSharesUnits`) *
          numberAt(c.body, `${r}.FairMktValuePerShareunit`),
        { when: before2018(r) },
      ),
    ),
  );
  book.add(
    { 2: 88, 3: 489 },
    "Schedule 112A: total deductions are cost plus transfer expenses",
    eachRow(rows, (r) =>
      equals(`${r}.TotalDeductions`, [
        `${r}.CostAcqWithoutIndx`,
        `${r}.ExpExclCnctTransfer`,
      ]),
    ),
  );
  book.add(
    { 2: 89, 3: 490 },
    "Schedule 112A: balance is the sale value less total deductions",
    eachRow(rows, (r) =>
      equals(`${r}.Balance`, [`${r}.TotSaleValue`, `-${r}.TotalDeductions`]),
    ),
  );
  const columns: [string, string][] = [
    ["SaleValue112A", "TotSaleValue"],
    ["CostAcqWithoutIndx112A", "CostAcqWithoutIndx"],
    ["AcquisitionCost112A", "AcquisitionCost"],
    ["LTCGBeforelowerB1B2112A", lower],
    ["FairMktValueCapAst112A", "TotFairMktValueCapAst"],
    ["ExpExclCnctTransfer112A", "ExpExclCnctTransfer"],
    ["Deductions112A", "TotalDeductions"],
    ["Balance112A", "Balance"],
  ];
  book.add(
    { 2: 90, 3: 491 },
    "Schedule 112A: each total is the sum of its column",
    all(
      ...columns.map(([totalKey, column]) =>
        equals(`Schedule112A.${totalKey}`, [`${rows}[*].${column}`], {
          // Two columns carry paise in the rows and rupees in the total.
          slack: (c) => Math.max(1, rowsAt(c.body, rows).length / 2),
        }),
      ),
    ),
  );
  book.add(
    { 3: 492 },
    "Schedule 112A: quantity, price and fair market value stay zero for shares acquired after 31-01-2018",
    eachRow(rows, (r) =>
      all(
        ...[
          "NumSharesUnits",
          "SalePricePerShareUnit",
          "FairMktValuePerShareunit",
          "TotFairMktValueCapAst",
        ].map((k) =>
          zero(`${r}.${k}`, {
            when: (c) => stringAt(c.body, `${r}.ShareOnOrBefore`) === "AE",
          }),
        ),
      ),
    ),
  );

  // Schedule VDA.
  const vda = "ScheduleVDA.ScheduleVDADtls";
  book.add(
    { 2: 188, 3: 501 },
    "Schedule VDA: income is the consideration less the cost",
    eachRow(vda, (r) =>
      equalsOrNil(`${r}.IncomeFromVDA`, [
        `${r}.ConsidReceived`,
        `-${r}.AcquisitionCost`,
      ]),
    ),
  );
  for (const [numbers, head, field] of [
    [{ 3: 502 }, "BI", "TotIncBusiness"],
    [{ 2: 189, 3: 503 }, "CG", "TotIncCapGain"],
  ] as const) {
    book.add(
      numbers,
      `Schedule VDA: ${field} is the sum of its rows`,
      compare(`ScheduleVDA.${field}`, [`${vda}[*].IncomeFromVDA`], (c) =>
        sumWhere(c, vda, "IncomeFromVDA", "HeadUndIncTaxed", [head]),
      ),
    );
  }

  // Schedule CG, item by item.
  const st = `${CG}.ShortTermCapGainFor23`;
  const lt = `${CG}.LongTermCapGain23`;
  interface Sale {
    at: string;
    list?: boolean;
    title: string;
    /** Consideration of unquoted shares is the higher of value and price. */
    unquoted?: [Numbers, Numbers];
    deductions: Numbers;
    balance: Numbers;
    gain: Numbers;
    /** What turns the balance into the gain. */
    adjust: string[];
  }
  const sales: Sale[] = [
    {
      at: `${st}.EquityMFonSTT`,
      list: true,
      title: "STCG on equity with STT",
      deductions: { 2: 112, 3: 370 },
      balance: { 2: 113, 3: 371 },
      gain: { 2: 114, 3: 372 },
      adjust: ["LossSec94of7Or94of8"],
    },
    {
      at: `${st}.NRISecur115AD`,
      title: "STCG of foreign institutional investors",
      unquoted: [
        { 2: 115, 3: 373 },
        { 2: 116, 3: 374 },
      ],
      deductions: { 2: 117, 3: 375 },
      balance: { 2: 118, 3: 376 },
      gain: { 2: 119, 3: 377 },
      adjust: ["LossSec94of7Or94of8"],
    },
    {
      at: `${st}.SaleOnOtherAssets`,
      title: "STCG on other assets",
      unquoted: [
        { 2: 120, 3: 378 },
        { 2: 121, 3: 379 },
      ],
      deductions: { 2: 122, 3: 380 },
      balance: { 2: 123, 3: 381 },
      gain: { 2: 124, 3: 382 },
      adjust:
        form === 2
          ? ["LossSec94of7Or94of8"]
          : [
              "LossSec94of7Or94of8",
              "DeemedStcgOnAssets",
              "-ExemptionOrDednUs54.ExemptionGrandTotal",
            ],
    },
    {
      at: `${lt}.Proviso112Applicable`,
      list: true,
      title: "LTCG on listed securities other than 112A",
      deductions: { 2: 131, 3: 390 },
      balance: { 2: 132, 3: 391 },
      gain: { 2: 133, 3: 392 },
      adjust: ["-DeductionUs54F"],
    },
    {
      at: `${lt}.NRIOnSec112and115.NRIOnSec112and115Dtls`,
      list: true,
      title: "LTCG of non-residents on unlisted securities",
      unquoted: [
        { 2: 137, 3: 396 },
        { 2: 138, 3: 397 },
      ],
      deductions: { 2: 139, 3: 398 },
      balance: { 2: 140, 3: 399 },
      gain: { 2: 141, 3: 400 },
      adjust: ["-DeductionUs54F"],
    },
    {
      at: `${lt}.SaleofAssetNADtls.SaleofAssetNA`,
      title: "LTCG on other assets",
      unquoted: [
        { 2: 145, 3: 404 },
        { 2: 146, 3: 405 },
      ],
      deductions: { 2: 147, 3: 406 },
      balance: { 2: 148, 3: 407 },
      gain: { 2: 149, 3: 408 },
      adjust:
        form === 2
          ? ["-DeductionUs54F"]
          : ["-ExemptionOrDednUs54.ExemptionGrandTotal"],
    },
  ];
  const inner: Record<string, string> = {
    [`${st}.EquityMFonSTT`]: ".EquityMFonSTTDtls",
    [`${lt}.Proviso112Applicable`]: ".Proviso112Applicabledtls",
  };
  const under = (prefix: string, term: string) =>
    term.startsWith("-") ? `-${prefix}.${term.slice(1)}` : `${prefix}.${term}`;
  for (const sale of sales) {
    const on = (build: (p: string) => Check): Check =>
      sale.list
        ? eachRow(sale.at, (r) => build(`${r}${inner[sale.at] ?? ""}`))
        : build(sale.at);
    if (sale.unquoted) {
      const [higher, consideration] = sale.unquoted;
      book.add(
        higher,
        `${sale.title}: unquoted shares go in at the higher of price and fair market value`,
        on((p) =>
          compare(
            `${p}.FullValueConsdSec50CA`,
            [`${p}.FullValueConsdRecvUnqshr`, `${p}.FairMrktValueUnqshr`],
            (c) =>
              Math.max(
                sum(c, `${p}.FullValueConsdRecvUnqshr`),
                sum(c, `${p}.FairMrktValueUnqshr`),
              ),
          ),
        ),
      );
      book.add(
        consideration,
        `${sale.title}: total consideration is unquoted shares plus other assets`,
        on((p) =>
          equals(`${p}.FullConsideration`, [
            `${p}.FullValueConsdSec50CA`,
            `${p}.FullValueConsdOthUnqshr`,
          ]),
        ),
      );
    }
    book.add(
      sale.deductions,
      `${sale.title}: deductions u/s 48 are cost + improvement + transfer expenses`,
      on((p) =>
        equals(`${p}.DeductSec48.TotalDedn`, [
          `${p}.DeductSec48.AquisitCost`,
          `${p}.DeductSec48.ImproveCost`,
          `${p}.DeductSec48.ExpOnTrans`,
        ]),
      ),
    );
    book.add(
      sale.balance,
      `${sale.title}: balance is the consideration less deductions`,
      on((p) =>
        equals(`${p}.BalanceCG`, [
          `${p}.FullConsideration`,
          `-${p}.DeductSec48.TotalDedn`,
        ]),
      ),
    );
    book.add(
      sale.gain,
      `${sale.title}: gain is the balance after its adjustments`,
      on((p) =>
        equals(`${p}.CapgainonAssets`, [
          `${p}.BalanceCG`,
          ...sale.adjust.map((term) => under(p, term)),
        ]),
      ),
    );
  }
  const on112A = `${lt}.SaleOfEquityShareUs112A`;
  book.add(
    { 2: 134, 3: 393 },
    "LTCG u/s 112A in Schedule CG is the total balance of Schedule 112A",
    equals(`${on112A}.BalanceCG`, ["Schedule112A.Balance112A"]),
  );
  book.add(
    { 2: 135, 3: 394 },
    "LTCG u/s 112A is the balance less the s.54F deduction",
    equals(`${on112A}.CapgainonAssets`, [
      `${on112A}.BalanceCG`,
      `-${on112A}.DeductionUs54F`,
    ]),
  );

  // Totals. Rows of land and buildings carry a choice of indexed cost that
  // changes the long-term total, so that total is checked without them.
  const landGain = form === 2 ? "STCGonImmvblPrprty" : "CapgainonAssets";
  const slump = (p: string) => (form === 3 ? [p] : []);
  const treaty = (c: Context) =>
    sum(c, `${st}.TotalAmtNotTaxUsDTAAStcg`) !== 0 ||
    sum(c, `${st}.TotalAmtTaxUsDTAAStcg`) !== 0 ||
    sum(c, `${lt}.TotalAmtNotTaxUsDTAALtcg`) !== 0 ||
    sum(c, `${lt}.TotalAmtTaxUsDTAALtcg`) !== 0;
  const noTreaty = (c: Context) => !treaty(c);
  // The rule text does not say whether the total holds the buy-back loss.
  const sumOfItems = (
    target: string,
    loss: string,
    items: string[],
    options?: Options,
  ): Check =>
    compare(
      target,
      [...items, loss],
      (c) => [total(c, items) + sum(c, loss), total(c, items)],
      options,
    );
  const buyback = `${st}.CapitalLossBuyBackShares.TotalCapitalLossBuyBackShares`;
  book.add(
    { 2: 98, 3: 355 },
    "Total short-term capital gain is the sum of its items",
    sumOfItems(`${st}.TotalSTCG`, buyback, [
      `${st}.SaleofLandBuild.SaleofLandBuildDtls[*].${landGain}`,
      ...slump(`${st}.SlumpSaleInStcg.CapgainonAssets`),
      `${st}.EquityMFonSTT[*].EquityMFonSTTDtls.CapgainonAssets`,
      `${st}.NRITransacSec48Dtl.NRItaxSTTPaid`,
      `${st}.NRITransacSec48Dtl.NRItaxSTTNotPaid`,
      `${st}.NRISecur115AD.CapgainonAssets`,
      `${st}.SaleOnOtherAssets.CapgainonAssets`,
      `${st}.TotalAmtDeemedStcg`,
      `${st}.PassThrIncNatureSTCG`,
      `-${st}.TotalAmtNotTaxUsDTAAStcg`,
    ]),
  );
  const land = `${lt}.SaleofLandBuild.SaleofLandBuildDtls`;
  const noLand = (c: Context) => rowsAt(c.body, land).length === 0;
  const longItems = [
    ...slump(`${lt}.SlumpSaleInLtcgDtls.SlumpSaleInLtcg.CapgainonAssets`),
    `${lt}.Proviso112Applicable[*].Proviso112Applicabledtls.CapgainonAssets`,
    `${on112A}.CapgainonAssets`,
    `${lt}.NRIProvisoSec48.BalanceCG`,
    `${lt}.NRIOnSec112and115.NRIOnSec112and115Dtls[*].CapgainonAssets`,
    `${lt}.NRISaleOfEquityShareUs112A.CapgainonAssets`,
    `${lt}.NRISaleofForeignAsset.BalonSpeciAsset`,
    `${lt}.SaleofAssetNADtls.SaleofAssetNA.CapgainonAssets`,
    `${lt}.TotalAmtDeemedLtcg`,
    `${lt}.PassThrIncNatureLTCG`,
  ];
  const longBuyback = `${lt}.CapitalLossBuyBackShares.TotalCapitalLossBuyBackShares`;
  book.add(
    { 2: 99, 3: 356 },
    "Total long-term capital gain is the sum of its items",
    sumOfItems(
      `${lt}.TotalLTCG`,
      longBuyback,
      [...longItems, `-${lt}.TotalAmtNotTaxUsDTAALtcg`],
      { when: noLand },
    ),
  );
  book.add(
    { 3: 357 },
    "Sum of capital gain incomes is the total of Table E's last column",
    equals(
      `${CG}.SumOfCGIncm`,
      GAIN_ROWS.map((g) => `${TABLE_E}.${g.row}.CurrYrCapGain`),
    ),
  );
  book.add(
    { 2: 178, 3: 437 },
    "Capital gains chargeable are the sum of capital gain incomes and VDA income",
    equals(`${CG}.TotScheduleCGFor23`, [
      `${CG}.SumOfCGIncm`,
      `${CG}.IncmFromVDATrnsf`,
    ]),
  );
  book.add(
    { 2: 179, 3: 438 },
    "VDA income in Schedule CG is the capital-gain total of Schedule VDA",
    equals(`${CG}.IncmFromVDATrnsf`, ["ScheduleVDA.TotIncCapGain"]),
  );
  const claims = `${CG}.DeducClaimInfo`;
  book.add(
    { 2: 156, 3: 412 },
    "Schedule CG Table D: the deductions claimed add up to the total",
    equals(
      `${claims}.TotDeductClaim`,
      ["54", "54B", "54D", "54EC", "54F", "54G", "54GA", "115F"].map(
        (k) => `${claims}.DeducClaimDtlsUs${k}[*].AmtDeducted`,
      ),
    ),
  );

  // Schedule CG Table E: set-off of current-year capital losses.
  const setOffs = GAIN_ROWS.map((g) => g.loss);
  book.add(
    { 2: [168, 563], 3: [424, 465] },
    "Schedule CG Table E: gain remaining is the current gain less the losses set off",
    all(
      ...GAIN_ROWS.map((g) =>
        equals(`${TABLE_E}.${g.row}.CurrYrCapGain`, [
          `${TABLE_E}.${g.row}.CurrYearIncome`,
          ...setOffs.map((k) => `-${TABLE_E}.${g.row}.${k}`),
        ]),
      ),
    ),
  );
  book.add(
    { 2: 157, 3: 413 },
    "Schedule CG Table E: total loss set off is the sum of its column",
    all(
      ...setOffs.map((k) =>
        equals(
          `${TABLE_E}.TotLossSetOff.${k}`,
          GAIN_ROWS.map((g) => `${TABLE_E}.${g.row}.${k}`),
        ),
      ),
    ),
  );
  book.add(
    { 2: [158, 564], 3: 414 },
    "Schedule CG Table E: loss remaining is the loss less what was set off",
    all(
      ...setOffs.map((k) =>
        equals(`${TABLE_E}.LossRemainSetOff.${k}`, [
          `${TABLE_E}.InLossSetOff.${k}`,
          `-${TABLE_E}.TotLossSetOff.${k}`,
        ]),
      ),
    ),
  );
  for (const g of GAIN_ROWS) {
    book.add(
      g.within,
      `Schedule CG Table E: losses set off are not more than the gain (${g.row})`,
      compare(
        `${TABLE_E}.${g.row}.CurrYrCapGain`,
        [`${TABLE_E}.${g.row}.CurrYearIncome`],
        () => 0,
        { comparison: "must be at least" },
      ),
    );
    book.add(
      g.lossWithin,
      `Schedule CG Table E: set-off is not more than the loss (${g.loss})`,
      atMost(`${TABLE_E}.TotLossSetOff.${g.loss}`, [
        `${TABLE_E}.InLossSetOff.${g.loss}`,
      ]),
    );
  }

  // Table E column 1: gains go in as income, losses in the loss row.
  const buybackAt = (rate: string) => (c: Context) =>
    sumWhere(
      c,
      `${st}.CapitalLossBuyBackShares.CapitalLossBuyBackSharesDtls`,
      "Amount",
      "Rate",
      [rate],
    );
  const pools: {
    items: string[];
    extra: (c: Context) => number;
    row: string;
    loss: string;
    income: Numbers;
    lossNumber: Numbers;
    when: (c: Context) => boolean;
  }[] = [
    {
      items: [
        `${st}.EquityMFonSTT[*].EquityMFonSTTDtls.CapgainonAssets`,
        `${st}.NRITransacSec48Dtl.NRItaxSTTPaid`,
        `${st}.PassThrIncNatureSTCG20Per`,
      ],
      extra: buybackAt("STL20"),
      row: "InStcg20Per",
      loss: "StclSetoff20Per",
      income: { 2: 574, 3: 448 },
      lossNumber: { 2: 573, 3: 447 },
      when: noTreaty,
    },
    {
      items: [
        `${st}.NRISecur115AD.CapgainonAssets`,
        `${st}.PassThrIncNatureSTCG30Per`,
      ],
      extra: buybackAt("STL30"),
      row: "InStcg30Per",
      loss: "StclSetoff30Per",
      income: { 2: 163, 3: 419 },
      lossNumber: { 2: 159, 3: 415 },
      when: noTreaty,
    },
    {
      items: [
        `${st}.SaleofLandBuild.SaleofLandBuildDtls[*].${landGain}`,
        ...slump(`${st}.SlumpSaleInStcg.CapgainonAssets`),
        `${st}.NRITransacSec48Dtl.NRItaxSTTNotPaid`,
        `${st}.SaleOnOtherAssets.CapgainonAssets`,
        `${st}.TotalAmtDeemedStcg`,
        `${st}.PassThrIncNatureSTCGAppRate`,
      ],
      extra: buybackAt("STLAR"),
      row: "InStcgAppRate",
      loss: "StclSetoffAppRate",
      income: { 2: 164, 3: 420 },
      lossNumber: { 2: 160, 3: 416 },
      when: noTreaty,
    },
    {
      items: longItems,
      extra: (c) => sum(c, longBuyback),
      row: "InLtcg12_5Per",
      loss: "LtclSetOff12_5Per",
      income: { 3: 450 },
      lossNumber: { 2: 575, 3: 449 },
      when: (c) => noTreaty(c) && noLand(c),
    },
    {
      items: [`${st}.TotalAmtTaxUsDTAAStcg`],
      extra: () => 0,
      row: "InStcgDTAARate",
      loss: "StclSetoffDTAARate",
      income: { 2: 165, 3: 421 },
      lossNumber: { 2: 161, 3: 417 },
      when: () => true,
    },
    {
      items: [`${lt}.TotalAmtTaxUsDTAALtcg`],
      extra: () => 0,
      row: "InLtcgDTAARate",
      loss: "LtclSetOffDTAARate",
      income: { 2: 166, 3: 422 },
      lossNumber: { 2: 162, 3: 418 },
      when: () => true,
    },
  ];
  for (const pool of pools) {
    const net = (c: Context) => total(c, pool.items) + pool.extra(c);
    book.add(
      pool.income,
      `Schedule CG Table E: the gain of ${pool.row} is the sum of its Schedule CG items`,
      compare(
        `${TABLE_E}.${pool.row}.CurrYearIncome`,
        pool.items,
        (c) => Math.max(0, net(c)),
        { when: pool.when },
      ),
    );
    book.add(
      pool.lossNumber,
      `Schedule CG Table E: the loss of ${pool.row} is the sum of its Schedule CG items`,
      compare(
        `${TABLE_E}.InLossSetOff.${pool.loss}`,
        pool.items,
        (c) => Math.max(0, -net(c)),
        { when: pool.when },
      ),
    );
  }
}

function addOtherSourceRules(book: RuleBook): void {
  const at = (keys: string[]) => keys.map((k) => `${OS}.${k}`);
  // Item 1e has its own lines, and the JSON does not say whether
  // AnyOtherIncome already holds them.
  const ownLines = at([
    "FamilyPension",
    "IncomeNotified89AOS",
    "IncomeNotifiedOther89AOS",
    "IncomeNotifiedPrYr89AOS",
    "SumRecdPrYrBusTRU562xii",
    "SumRecdPrYrLifIns562xiii",
  ]);
  book.add(
    { 2: 190, 3: 506 },
    "Other sources: gross income at normal rates is the sum of 1a to 1e",
    equals(
      `${OS}.GrossIncChrgblTaxAtAppRate`,
      at([
        "DividendGross",
        "InterestGross",
        "RentFromMachPlantBldgs",
        "Tot562x",
        "AnyOtherIncome",
      ]),
      { when: (c) => total(c, ownLines) === 0 },
    ),
  );
  const dividends = at(["DividendOthThan22e", "Dividend22e", "Dividend22f"]);
  book.add(
    { 2: 218, 3: 533 },
    "Other sources: dividend income is the sum of its lines",
    equals(`${OS}.DividendGross`, dividends, {
      when: (c) => dividends.some((p) => has(c, p)),
    }),
  );
  book.add(
    { 2: 210, 3: 525 },
    "Other sources: interest income is the sum of its lines",
    equals(
      `${OS}.InterestGross`,
      at([
        "IntrstFrmSavingBank",
        "IntrstFrmTermDeposit",
        "IntrstFrmIncmTaxRefund",
        "NatofPassThrghIncome",
        "IntrstSec10XIFirstProviso",
        "IntrstSec10XISecondProviso",
        "IntrstSec10XIIFirstProviso",
        "IntrstSec10XIISecondProviso",
        "IntrstFrmOthers",
      ]),
    ),
  );
  book.add(
    { 2: 197, 3: 513 },
    "Other sources: s.56(2)(x) income is the sum of its lines",
    equals(
      `${OS}.Tot562x`,
      at([
        "Aggrtvaluewithoutcons562x",
        "Immovpropwithoutcons562x",
        "Immovpropinadeqcons562x",
        "Anyotherpropwithoutcons562x",
        "Anyotherpropinadeqcons562x",
      ]),
    ),
  );
  const deductions = `${OS}.Deductions`;
  book.add(
    { 2: 191, 3: 507 },
    "Other sources: deductions u/s 57 are the sum of their lines",
    equals(`${deductions}.TotDeductions`, [
      `${deductions}.Expenses`,
      `${deductions}.IntExp57`,
      `${deductions}.DeductionUs57iia`,
      `${deductions}.Depreciation`,
    ]),
  );
  const balance = `${OS}.BalanceNoRaceHorse`;
  book.add(
    { 2: 206, 3: 521 },
    "Other sources: net income at normal rates is 1 - 3 + 4 + 5 - 5a",
    equals(
      balance,
      [
        `${OS}.GrossIncChrgblTaxAtAppRate`,
        `-${deductions}.TotDeductions`,
        `${OS}.AmtNotDeductibleUs58`,
        `${OS}.ProfitChargTaxUs59`,
        `-${OS}.Increliefus89AOS`,
      ],
      // Treaty income is taken out of item 1 first.
      {
        when: (c) =>
          sum(c, `${OS}.IncChargblSplRateOS.TotalAmtTaxUsDTAASchOs`) === 0,
      },
    ),
  );
  book.add(
    { 2: 196, 3: 512 },
    "Other sources: pass-through income at special rates is the sum of its rows",
    equals(`${OS}.PassThrIncOSChrgblSplRate`, [
      `${OS}.PTIOthersGrossDtls[*].SourceAmount`,
    ]),
  );
  const withoutRace = "ScheduleOS.TotOthSrcNoRaceHorse";
  const special = `${OS}.IncChargeableSpecialRates`;
  book.add(
    { 2: 193, 3: 509 },
    "Other sources: income other than race horses is special-rate income plus net income",
    compare(withoutRace, [special, balance], (c) => [
      sum(c, special) + Math.max(0, sum(c, balance)),
      sum(c, special) + sum(c, balance),
    ]),
  );
  const horse = "ScheduleOS.IncFromOwnHorse";
  book.add(
    { 2: 194, 3: 510 },
    "Other sources: race horse income is 8a - 8b + 8c + 8d",
    equals(RACE, [
      `${horse}.Receipts`,
      `-${horse}.DeductSec57`,
      `${horse}.AmtNotDeductibleUs58`,
      `${horse}.ProfitChargTaxUs59`,
    ]),
  );
  book.add(
    { 2: 195, 3: 511 },
    "Other sources: the head total is income other than race horses plus race horse income",
    compare("ScheduleOS.IncChargeable", [withoutRace, RACE], (c) => [
      sum(c, withoutRace) + Math.max(0, sum(c, RACE)),
      Math.max(0, sum(c, withoutRace) + sum(c, RACE)),
    ]),
  );
}

function addBusinessRules(book: RuleBook): void {
  const bp = "ITR3ScheduleBP";
  const b = `${bp}.BusinessIncOthThanSpec`;
  const at = (keys: string[]) =>
    keys.map((k) => (k.startsWith("-") ? `-${b}.${k.slice(1)}` : `${b}.${k}`));
  const lines: [number | number[], string, string, string[]][] = [
    [
      273,
      "exempt income credited to P&L is the sum of 5a to 5c",
      "IncCredPL.TotExempIncPL",
      [
        "IncCredPL.FirmShareInc",
        "IncCredPL.AOPBOISharInc",
        "IncCredPL.OthExempInc",
      ],
    ],
    [
      247,
      "depreciation allowed is the sum of 12i and 12ii",
      "DepreciationAllowITAct32.TotDeprAllowITAct",
      [
        "DepreciationAllowITAct32.DepreciationAllowUs32_1_ii",
        "DepreciationAllowITAct32.DepreciationAllowUs32_1_i",
      ],
    ],
    [
      245,
      "expenses of other heads and exempt income (A9) are the sum of 7a to 8b",
      "TotExpDebPL",
      [
        "ExpDebToPLOthHeadDtls.Salary",
        "ExpDebToPLOthHeadDtls.HouseProperty",
        "ExpDebToPLOthHeadDtls.CapitalGains",
        "ExpDebToPLOthHeadDtls.OtherSources",
        "ExpDebToPLOthHeadDtls.Us115BBF",
        "ExpDebToPLOthHeadDtls.Us115BBG",
        "ExpDebToPLOthHeadDtls.115BBH",
        "ExpDebToPLExemptInc",
        "ExpDebToPLExemptIncDisAllwUs14A",
      ],
    ],
    [
      246,
      "adjusted profit (A10) is A6 + A9",
      "AdjustedPLOthThanSpecBus",
      ["BalancePLOthThanSpecBus", "TotExpDebPL"],
    ],
    [
      248,
      "profit after depreciation (A13) is A10 + A11 - A12iii",
      "AdjustPLAfterDeprOthSpecInc",
      [
        "AdjustedPLOthThanSpecBus",
        "DepreciationDebPLCosAct",
        "-DepreciationAllowITAct32.TotDeprAllowITAct",
      ],
    ],
    [
      249,
      "additions (A26) are the sum of A14 to A25",
      "TotAfterAddToPLDeprOthSpecInc",
      [
        "AmtDebPLDisallowUs36",
        "AmtDebPLDisallowUs37",
        "AmtDebPLDisallowUs40",
        "AmtDebPLDisallowUs40A",
        "AmtDebPLDisallowUs43B",
        "InterestDisAllowUs23SMEAct",
        "DeemIncUs41",
        "DeemIncUs3380HHD80IA",
        "DeemIncUs43CA",
        "OthItemDisallowUs28To44DA",
        "AnyOthIncNotInclInExpDisallowPL",
        "IncProfDecLossAccICDSAdj",
      ],
    ],
    [
      250,
      "deductions (A33) are the sum of A27 to A32",
      "TotDeductionAmts",
      [
        "DeductUs32_1_iii",
        "DebPLUs35ExcessAmt",
        "AmtDisallUs40NowAllow",
        "AmtDisallUs43BNowAllow",
        "AnyOthAmtAllDeduct",
        "DecProfIncLossAccICDSAdj",
      ],
    ],
    [
      262,
      "income (A34) is A13 + A26 - A33",
      "PLAftAdjDedBusOthThanSpec",
      [
        "AdjustPLAfterDeprOthSpecInc",
        "TotAfterAddToPLDeprOthSpecInc",
        "-TotDeductionAmts",
      ],
    ],
    [
      263,
      "deemed profits are the sum of their sections",
      "DeemedProfitBusUs.TotDeemedProfitBusUs",
      [
        "44AD",
        "44ADA",
        "44AE",
        "44B",
        "44BB",
        "44BBA",
        "44BBC",
        "44BBD",
        "44DA",
      ].map((k) => `DeemedProfitBusUs.Section${k}`),
    ],
    [
      264,
      "net profit (A36) is A34 plus the deemed profits",
      "NetPLAftAdjBusOthThanSpec",
      ["PLAftAdjDedBusOthThanSpec", "DeemedProfitBusUs.TotDeemedProfitBusUs"],
    ],
    [
      265,
      "net profit after rules 7, 7A, 7B and 8 (A37) is the sum of 37a to 37f",
      "NetPLBusOthThanSpec7A7B7C",
      [
        "ChrgblIncUndrRule7",
        "DeemedChrgblIncUndrRule7A",
        "DeemedChrgblIncUndrRule7B1",
        "DeemedChrgblIncUndrRule7B1A",
        "DeemedChrgblIncUndrRule8",
        "IncomeOtherThanRule",
      ],
    ],
  ];
  for (const [numbers, title, target, terms] of lines) {
    book.add(
      { 3: numbers },
      `Schedule BP: ${title}`,
      equals(`${b}.${target}`, at(terms)),
    );
  }
  const spec = `${bp}.SpecBusinessInc`;
  const specified = `${bp}.SpecifiedBusinessInc`;
  const a37 = `${b}.NetPLBusOthThanSpec7A7B7C`;
  const b42 = `${spec}.AdjustedPLFrmSpecuBus`;
  const c48 = `${specified}.PLFrmSpecifiedBus`;
  book.add(
    { 3: 280 },
    "Schedule BP: speculative profit (B39) agrees with A2a",
    equals(`${spec}.NetPLFrmSpecBus`, [`${b}.NetPLFromSpecBus`]),
  );
  book.add(
    { 3: 266 },
    "Schedule BP: speculative income (B42) is B39 + B40 - B41",
    equals(b42, [
      `${spec}.NetPLFrmSpecBus`,
      `${spec}.AdditionUs28to44DA`,
      `-${spec}.DeductUs28to44DA`,
    ]),
  );
  book.add(
    { 3: 267 },
    "Schedule BP: specified business profit (C47) is C43 + C44 - C45",
    equals(`${specified}.ProfitLossSpecifiedBusiness`, [
      `${specified}.NetPLFrmSpecifiedBus`,
      `${specified}.AddSec28to44DA`,
      `-${specified}.DedSec28to44DAOTDedSec35AD`,
    ]),
  );
  book.add(
    { 3: 268 },
    "Schedule BP: specified business income (C48) is C47 less s.35AD(1)",
    equals(c48, [
      `${specified}.ProfitLossSpecifiedBusiness`,
      `-${specified}.DeductionUs35AD`,
    ]),
  );
  book.add(
    { 3: 269 },
    "Schedule BP: income chargeable is A37 + B42 + C48",
    equals(`${bp}.IncChrgUnHdProftGain`, [a37, b42, c48], {
      // A speculative or specified loss stays inside its own business.
      when: (c) => sum(c, b42) >= 0 && sum(c, c48) >= 0,
    }),
  );
  const e = `${bp}.BusSetoffCurrYr`;
  const setOff = ["SpeculativeInc", "SpecifiedInc"];
  book.add(
    { 3: 274 },
    "Schedule BP Table E: income remaining is the income less the loss set off",
    all(
      ...setOff.map((k) =>
        equals(`${e}.${k}.IncOfCurYrAfterSetOff`, [
          `${e}.${k}.IncOfCurYrUnderThatHead`,
          `-${e}.${k}.BusLossSetoff`,
        ]),
      ),
    ),
  );
  book.add(
    { 3: 275 },
    "Schedule BP Table E: total loss set off is the sum of its rows",
    equals(
      `${e}.TotLossSetOffOnBus`,
      setOff.map((k) => `${e}.${k}.BusLossSetoff`),
    ),
  );
  book.add(
    { 3: 276 },
    "Schedule BP Table E: loss remaining is the loss less what was set off",
    equals(`${e}.LossRemainSetOffOnBus`, [
      `${e}.LossSetOffOnBusLoss`,
      `-${e}.TotLossSetOffOnBus`,
    ]),
  );
  // Schedule CYLA, business heads.
  book.add(
    { 3: 561 },
    "Schedule CYLA: business income agrees with Schedule BP (A37)",
    equalsOrNil(cyla("BusProfExclSpecProf", INCOME), [a37]),
  );
  for (const [number, head] of [
    [562, "SpeculativeInc"],
    [563, "SpecifiedInc"],
  ] as const) {
    book.add(
      { 3: number },
      `Schedule CYLA: ${head} agrees with Schedule BP Table E`,
      equals(cyla(head, INCOME), [`${e}.${head}.IncOfCurYrAfterSetOff`], {
        when: (c) => has(c, `${e}.${head}`),
      }),
    );
  }
  // Part B-TI, business head.
  const gains = `${TI}.ProfBusGain`;
  book.add(
    { 3: 914 },
    "Part B-TI: total business income is the sum of its lines",
    equals(
      `${gains}.TotProfBusGain`,
      [
        "ProfGainNoSpecBus",
        "ProfGainSpecBus",
        "ProfGainSpecifiedBus",
        "ProfIncome115BBF",
      ].map((k) => `${gains}.${k}`),
    ),
  );
  book.add(
    { 3: 922 },
    "Part B-TI: business income agrees with Schedule BP",
    equalsOrNil(`${gains}.ProfGainNoSpecBus`, [a37]),
  );
  for (const [number, line, figure, head] of [
    [948, "ProfGainSpecBus", b42, "SpeculativeInc"],
    [949, "ProfGainSpecifiedBus", c48, "SpecifiedInc"],
  ] as const) {
    book.add(
      { 3: number },
      `Part B-TI: ${line} agrees with Schedule BP`,
      compare(`${gains}.${line}`, [figure], (c) => [
        Math.max(0, sum(c, figure)),
        sum(c, `${e}.${head}.IncOfCurYrAfterSetOff`),
      ]),
    );
  }
  book.add(
    { 3: 910 },
    "Schedule IF: the profit shares add up to the total",
    equals("ScheduleIF.TotalProfitShareAmt", [
      "ScheduleIF.PartnerFirmDetails[*].ProfitShareAmt",
    ]),
  );
  const ud = "ITR3ScheduleUD.ScheduleUD";
  book.add(
    { 3: 626 },
    "Schedule UD: depreciation carried forward is 3 - 3a - 4",
    eachRow(ud, (r) =>
      equals(`${r}.BalCFNY`, [
        `${r}.AmtBFUD`,
        `-${r}.AdjustAccTax115BACAmt`,
        `-${r}.AmtDeprSOCY`,
      ]),
    ),
  );
  book.add(
    { 3: 627 },
    "Schedule UD: allowance carried forward is 6 - 7",
    eachRow(ud, (r) =>
      equals(`${r}.AllowBalCFNY`, [`${r}.AmtBFUAllow`, `-${r}.AmtAllowSOCY`]),
    ),
  );
}

const INCOME = "IncOfCurYrUnderThatHead";
const cyla = (head: string, field: string) =>
  `ScheduleCYLA.${head}.IncCYLA.${field}`;
const bfla = (head: string, field: string) =>
  `ScheduleBFLA.${head}.IncBFLA.${field}`;

function addLossRules(book: RuleBook, form: 2 | 3): void {
  const heads = headsOf(form).map((h) => h.key);
  const HP_LOSS = "HPlossCurYrSetoff";
  const BUS_LOSS = "BusLossSetoff";
  const OS_LOSS = "OthSrcLossNoRaceHorseSetoff";
  const losses = [HP_LOSS, BUS_LOSS, OS_LOSS];

  // Schedule CYLA.
  book.add(
    { 2: 262, 3: 571 },
    "Schedule CYLA: salary agrees with Schedule S",
    equals(cyla("Salary", INCOME), ["ScheduleS.TotIncUnderHeadSalaries"]),
  );
  book.add(
    { 3: 552 },
    "Schedule CYLA: house property income agrees with Schedule HP",
    equalsOrNil(cyla("HP", INCOME), ["ScheduleHP.TotalIncomeChargeableUnHP"]),
  );
  book.add(
    { 2: 260, 3: 568 },
    "Schedule CYLA: other-source income agrees with Schedule OS (6)",
    equalsOrNil(cyla("OthSrcExclRaceHorse", INCOME), [
      `${OS}.BalanceNoRaceHorse`,
    ]),
  );
  book.add(
    { 2: 261, 3: 569 },
    "Schedule CYLA: race horse income agrees with Schedule OS (8e)",
    equalsOrNil(cyla("OthSrcRaceHorse", INCOME), [RACE]),
  );
  book.add(
    { 3: 570 },
    "Schedule CYLA: treaty-rate income agrees with Schedule OS (2f)",
    equals(cyla("IncOSDTAA", INCOME), [
      `${OS}.IncChargblSplRateOS.TotalAmtTaxUsDTAASchOs`,
    ]),
  );
  for (const g of GAIN_ROWS) {
    book.add(
      g.cyla,
      `Schedule CYLA: ${g.head} agrees with Schedule CG Table E`,
      equals(cyla(g.head, INCOME), [`${TABLE_E}.${g.row}.CurrYrCapGain`]),
    );
  }
  book.add(
    { 2: 256, 3: 560 },
    "Schedule CYLA: income remaining is the income less the losses set off",
    all(
      ...heads.map((h) =>
        equals(cyla(h, "IncOfCurYrAfterSetOff"), [
          cyla(h, INCOME),
          ...losses.map((l) => `-${cyla(h, l)}`),
        ]),
      ),
    ),
  );
  const setOffTotals: [Numbers, string, string][] = [
    [{ 2: 252, 3: 554 }, "TotHPlossCurYrSetoff", HP_LOSS],
    [{ 3: 555 }, "TotBusLossSetoff", BUS_LOSS],
    [{ 2: 253, 3: 556 }, "TotOthSrcLossNoRaceHorseSetoff", OS_LOSS],
  ];
  for (const [numbers, field, column] of setOffTotals) {
    book.add(
      numbers,
      `Schedule CYLA: ${field} is the sum of its column`,
      equals(
        `ScheduleCYLA.TotalLossSetOff.${field}`,
        heads.map((h) => cyla(h, column)),
      ),
    );
  }
  const remaining: [Numbers, string, string, string, Options][] = [
    // Under the new regime rules 265 / 573 want this line at zero.
    [
      { 2: 254, 3: 557 },
      "BalHPlossCurYrAftSetoff",
      "TotHPlossCurYr",
      "TotHPlossCurYrSetoff",
      { when: isOld },
    ],
    [{ 3: 558 }, "BalBusLossAftSetoff", "TotBusLoss", "TotBusLossSetoff", {}],
    [
      { 2: 255, 3: 559 },
      "BalOthSrcLossNoRaceHorseAftSetoff",
      "TotOthSrcLossNoRaceHorse",
      "TotOthSrcLossNoRaceHorseSetoff",
      {},
    ],
  ];
  for (const [numbers, field, loss, setOff, options] of remaining) {
    book.add(
      numbers,
      `Schedule CYLA: ${field} is the loss less what was set off`,
      equals(
        `ScheduleCYLA.LossRemAftSetOff.${field}`,
        [
          `ScheduleCYLA.TotalCurYr.${loss}`,
          `-ScheduleCYLA.TotalLossSetOff.${setOff}`,
        ],
        options,
      ),
    );
  }
  book.add(
    { 2: 250 },
    "Schedule CYLA: house property loss agrees with Schedule HP",
    compare(
      "ScheduleCYLA.TotalCurYr.TotHPlossCurYr",
      ["ScheduleHP.TotalIncomeChargeableUnHP"],
      (c) => Math.max(0, -sum(c, "ScheduleHP.TotalIncomeChargeableUnHP")),
      { when: isOld },
    ),
  );
  book.add(
    { 2: 251, 3: 553 },
    "Schedule CYLA: other-source loss agrees with Schedule OS",
    compare(
      "ScheduleCYLA.TotalCurYr.TotOthSrcLossNoRaceHorse",
      [`${OS}.BalanceNoRaceHorse`],
      (c) => Math.max(0, -sum(c, `${OS}.BalanceNoRaceHorse`)),
    ),
  );
  book.add(
    { 2: 264, 3: 572 },
    "New regime: a house property loss is not set off against other heads",
    all(...heads.map((h) => zero(cyla(h, HP_LOSS), { when: isNew }))),
  );
  book.add(
    { 2: 265, 3: 573 },
    "New regime: no house property loss is left to carry forward",
    zero("ScheduleCYLA.LossRemAftSetOff.BalHPlossCurYrAftSetoff", {
      when: isNew,
    }),
  );

  // Schedule BFLA.
  const START = "IncOfCurYrUndHeadFromCYLA";
  const LEFT = "IncOfCurYrAfterSetOffBFLosses";
  const OWN = "BFlossPrevYrUndSameHeadSetoff";
  const DEPRECIATION = "BFUnabsorbedDeprSetoff";
  const RESEARCH = "BFAllUs35Cl4Setoff";
  for (const h of headsOf(form)) {
    book.add(
      h.carried,
      `Schedule BFLA: ${h.key} starts from the Schedule CYLA figure`,
      equals(bfla(h.key, START), [cyla(h.key, "IncOfCurYrAfterSetOff")]),
    );
  }
  book.add(
    { 2: 238, 3: 609 },
    "Schedule BFLA: income remaining is the income less brought-forward set-offs",
    all(
      ...heads.map((h) =>
        equals(bfla(h, LEFT), [
          bfla(h, START),
          `-${bfla(h, OWN)}`,
          `-${bfla(h, DEPRECIATION)}`,
          `-${bfla(h, RESEARCH)}`,
        ]),
      ),
    ),
  );
  const broughtTotals: [Numbers, string, string][] = [
    [{ 2: 236, 3: 587 }, "TotalBFLossSetOff.TotBFLossSetoff", OWN],
    [{ 3: 589 }, "TotalBFLossSetOff.TotUnabsorbedDeprSetoff", DEPRECIATION],
    [{ 3: 590 }, "TotalBFLossSetOff.TotAllUs35cl4Setoff", RESEARCH],
    [{ 2: 237, 3: 588 }, "IncomeOfCurrYrAftCYLABFLA", LEFT],
  ];
  for (const [numbers, field, column] of broughtTotals) {
    book.add(
      numbers,
      `Schedule BFLA: ${field} is the sum of its column`,
      equals(
        `ScheduleBFLA.${field}`,
        heads.map((h) => bfla(h, column)),
      ),
    );
  }

  // Schedule CFL.
  const cfl = (block: string, field: string) =>
    `ScheduleCFL.${block}.LossSummaryDetail.${field}`;
  const used: [Numbers, string[], string[]][] = [
    [{ 2: 235, 3: 584 }, ["HP"], ["TotalHPPTILossCF"]],
    [
      { 3: 585 },
      ["BusProfExclSpecProf", "SpeculativeInc", "SpecifiedInc"],
      ["BusLossOthThanSpecLossCF", "LossFrmSpecBusCF", "LossFrmSpecifiedBusCF"],
    ],
    [
      { 2: 247, 3: 586 },
      GAIN_ROWS.map((g) => g.head),
      ["TotalSTCGPTILossCF", "TotalLTCGPTILossCF"],
    ],
    [{ 2: 234, 3: 605 }, ["OthSrcRaceHorse"], ["OthSrcLossRaceHorseCF"]],
  ];
  for (const [numbers, group, fields] of used) {
    const target = cfl("AdjTotBFLossInBFLA", fields[0] ?? "");
    const rest = fields.slice(1).map((f) => cfl("AdjTotBFLossInBFLA", f));
    const setOff = group.map((h) => bfla(h, OWN));
    book.add(
      numbers,
      `Schedule CFL: brought-forward loss used agrees with Schedule BFLA (${fields.join(", ")})`,
      compare(
        target,
        [...rest, ...setOff],
        (c) => total(c, setOff) - total(c, rest),
      ),
    );
  }
  const fields = [
    "TotalHPPTILossCF",
    "TotalSTCGPTILossCF",
    "TotalLTCGPTILossCF",
    "OthSrcLossRaceHorseCF",
    ...(form === 3
      ? [
          "BusLossOthThanSpecLossCF",
          "LossFrmSpecBusCF",
          "LossFrmSpecifiedBusCF",
        ]
      : []),
  ];
  book.add(
    { 2: 275, 3: 622 },
    "Schedule CFL: total brought-forward losses are the sum of the earlier years",
    all(
      ...fields.map((f) =>
        compare(
          cfl("TotalOfBFLossesEarlierYrs", f),
          [`ScheduleCFL.<earlier years>.CarryFwdLossDetail.${f}`],
          (c) => {
            const years = valueAt(c.body, "ScheduleCFL");
            const names = isObject(years)
              ? Object.keys(years).filter((k) => k.startsWith("LossCF"))
              : [];
            return total(
              c,
              names.map((k) => `ScheduleCFL.${k}.CarryFwdLossDetail.${f}`),
            );
          },
        ),
      ),
    ),
  );
  book.add(
    { 2: 748, 3: 623 },
    "Schedule CFL: loss carried forward is brought forward - used + current year",
    all(
      ...fields.map((f) =>
        equalsOrNil(cfl("TotalLossCFSummary", f), [
          cfl("TotalOfBFLossesEarlierYrs", f),
          `-${cfl("AdjTotBFLossInBFLA", f)}`,
          cfl("CurrentAYloss", f),
        ]),
      ),
    ),
  );
  // A loss other than house property is not carried forward when the return
  // is late, so nil is right there. A revised return does not say whether
  // the original was in time.
  const late = (c: Context) =>
    numberAt(c.body, "PartA_GEN1.FilingStatus.ReturnFileSec") !== 11;
  book.add(
    { 2: 26 },
    "Belated return u/s 139(4): no capital loss of this year is carried forward",
    all(
      ...["TotalSTCGPTILossCF", "TotalLTCGPTILossCF"].map((f) =>
        zero(cfl("CurrentAYloss", f), {
          when: (c) =>
            numberAt(c.body, "PartA_GEN1.FilingStatus.ReturnFileSec") === 12,
        }),
      ),
    ),
    "B/D",
  );
  const current: [Numbers, string, string[], string, boolean][] = [
    [
      { 2: 272, 3: 615 },
      "TotalSTCGPTILossCF",
      GAIN_ROWS.filter((g) => g.loss.startsWith("Stcl")).map(
        (g) => `${TABLE_E}.LossRemainSetOff.${g.loss}`,
      ),
      "short-term capital loss agrees with Schedule CG Table E",
      true,
    ],
    [
      { 2: 273, 3: 616 },
      "TotalLTCGPTILossCF",
      GAIN_ROWS.filter((g) => g.loss.startsWith("Ltcl")).map(
        (g) => `${TABLE_E}.LossRemainSetOff.${g.loss}`,
      ),
      "long-term capital loss agrees with Schedule CG Table E",
      true,
    ],
    [
      { 2: 274, 3: 617 },
      "TotalHPPTILossCF",
      ["ScheduleCYLA.LossRemAftSetOff.BalHPlossCurYrAftSetoff"],
      "house property loss agrees with Schedule CYLA",
      false,
    ],
    [
      { 3: 238 },
      "LossFrmSpecBusCF",
      ["-ITR3ScheduleBP.SpecBusinessInc.AdjustedPLFrmSpecuBus"],
      "speculative loss agrees with Schedule BP (B42)",
      true,
    ],
    [
      { 3: 239 },
      "LossFrmSpecifiedBusCF",
      ["-ITR3ScheduleBP.SpecifiedBusinessInc.PLFrmSpecifiedBus"],
      "specified business loss agrees with Schedule BP (C48)",
      true,
    ],
  ];
  for (const [numbers, field, terms, title, lostWhenLate] of current) {
    book.add(
      numbers,
      `Schedule CFL: this year's ${title}`,
      compare(cfl("CurrentAYloss", field), terms, (c) => {
        const loss = Math.max(0, total(c, terms));
        return lostWhenLate && late(c) ? [loss, 0] : loss;
      }),
    );
  }
}

function addIncomeRules(book: RuleBook, form: 2 | 3): void {
  const via = "ScheduleVIA.DeductUndChapVIA";
  const ti = (field: string) => `${TI}.${field}`;
  const gain = (field: string) => `${TI}.CapGain.${field}`;
  const os = (field: string) => `${TI}.IncFromOS.${field}`;
  const gross = ti("GrossTotalIncome");
  const special = ti("IncChargeTaxSplRate111A112");
  const claimed =
    form === 2
      ? ti("DeductionsUnderScheduleVIA")
      : ti("DeductionsUndSchVIADtl.TotDeductUndSchVIA");

  // Schedule VI-A.
  const partB = VIA_KEYS.slice(0, 16);
  const partC = [
    "Section80IA",
    "Section80IAB",
    "Section80IB",
    "Section80IBA",
    "Section80IC",
    "Section80JJA",
    "Section80JJAA",
    "Section80QQB",
    "Section80RRB",
  ];
  const partD = VIA_KEYS.slice(16);
  const at = (keys: string[]) => keys.map((k) => `${via}.${k}`);
  for (const [number, name, keys] of [
    [790, "TotPartBchapterVIA", partB],
    [793, "TotPartCchapterVIA", partC],
    [791, "TotPartCAandDchapterVIA", partD],
  ] as const) {
    book.add(
      { 3: number },
      `Schedule VI-A: ${name} is the sum of its deductions`,
      equals(`${via}.${name}`, at([...keys])),
    );
  }
  book.add(
    { 3: 789 },
    "Schedule VI-A: total deductions are the sum of all deductions",
    equals(`${via}.TotalChapVIADeductions`, at([...partB, ...partC, ...partD])),
  );
  // 80JJAA and the employer's NPS and Agnipath contributions survive
  // s.115BAC, so they are not on the CBDT list.
  const kept = ["Section80CCDEmployer", "AnyOthSec80CCH", "Section80JJAA"];
  const barred =
    form === 2
      ? [...VIA_KEYS, "Section80QQB", "Section80RRB"]
      : [...partB, ...partC, ...partD];
  book.add(
    { 2: 342, 3: 792 },
    "New regime: this Chapter VI-A deduction cannot be claimed",
    all(
      ...barred
        .filter((k) => !kept.includes(k))
        .map((k) => zero(`${via}.${k}`, { when: isNew })),
    ),
  );
  book.add(
    { 3: 696 },
    "New regime: the 80C, 80E, 80EE, 80EEA, 80EEB and 10(13A) tables stay empty",
    all(
      ...[
        "Schedule80C.TotalAmt",
        "Schedule80E.TotalInterest80E",
        "Schedule80EE.TotalInterest80EE",
        "Schedule80EEA.TotalInterest80EEA",
        "Schedule80EEB.TotalInterest80EEB",
        "ScheduleS.Section10_13A.EligbleExmpAllwncUs13A",
      ].map((p) => zero(p, { when: isNew })),
    ),
  );
  book.add(
    { 2: 331 },
    "Schedule VI-A: 80GGA agrees with Schedule 80GGA",
    equals(
      `${via}.Section80GGA`,
      ["Schedule80GGA.TotalEligibleDonationAmt80GGA"],
      { when: (c) => sum(c, `${via}.Section80GGA`) > 0 },
    ),
  );

  // Part B-TI: heads.
  book.add(
    { 2: 494, 3: 920 },
    "Part B-TI: salary agrees with Schedule S",
    equals(ti("Salaries"), ["ScheduleS.TotIncUnderHeadSalaries"]),
  );
  book.add(
    { 2: 495, 3: 921 },
    "Part B-TI: house property income agrees with Schedule HP",
    equalsOrNil(ti("IncomeFromHP"), ["ScheduleHP.TotalIncomeChargeableUnHP"]),
  );
  for (const g of GAIN_ROWS) {
    book.add(
      g.partB,
      `Part B-TI: ${g.ti} agrees with Schedule CG Table E`,
      equals(gain(g.ti), [`${TABLE_E}.${g.row}.CurrYrCapGain`]),
    );
  }
  book.add(
    { 2: 488, 3: 915 },
    "Part B-TI: total short-term gain is the sum of its lines",
    equals(
      gain("ShortTerm.TotalShortTerm"),
      GAIN_ROWS.filter((g) => g.ti.startsWith("ShortTerm")).map((g) =>
        gain(g.ti),
      ),
    ),
  );
  book.add(
    { 2: 489, 3: 916 },
    "Part B-TI: total long-term gain is the sum of its lines",
    equals(
      gain("LongTerm.TotalLongTerm"),
      GAIN_ROWS.filter((g) => g.ti.startsWith("LongTerm")).map((g) =>
        gain(g.ti),
      ),
    ),
  );
  book.add(
    { 2: 490, 3: 917 },
    "Part B-TI: capital gains are the short-term and long-term totals",
    equals(gain("ShortTermLongTermTotal"), [
      gain("ShortTerm.TotalShortTerm"),
      gain("LongTerm.TotalLongTerm"),
    ]),
  );
  book.add(
    { 2: 514, 3: 955 },
    "Part B-TI: VDA income agrees with Schedule CG (C2)",
    equals(gain("CapGains30Per115BBH"), [`${CG}.IncmFromVDATrnsf`]),
  );
  book.add(
    { 2: 515, 3: 956 },
    "Part B-TI: total capital gains include VDA income",
    equals(gain("TotalCapGains"), [
      gain("ShortTermLongTermTotal"),
      gain("CapGains30Per115BBH"),
    ]),
  );
  book.add(
    { 2: 500, 3: 927 },
    "Part B-TI: other-source income at normal rates agrees with Schedule OS (6)",
    equalsOrNil(os("OtherSrcThanOwnRaceHorse"), [`${OS}.BalanceNoRaceHorse`]),
  );
  book.add(
    { 2: 501, 3: 928 },
    "Part B-TI: other-source income at special rates agrees with Schedule OS (2)",
    equals(os("IncChargblSplRate"), [`${OS}.IncChargeableSpecialRates`]),
  );
  book.add(
    { 2: 502, 3: 929 },
    "Part B-TI: race horse income agrees with Schedule OS (8e)",
    equalsOrNil(os("FromOwnRaceHorse"), [RACE]),
  );
  book.add(
    { 2: 491, 3: 918 },
    "Part B-TI: total other-source income is the sum of its lines",
    equals(os("TotIncFromOS"), [
      os("OtherSrcThanOwnRaceHorse"),
      os("IncChargblSplRate"),
      os("FromOwnRaceHorse"),
    ]),
  );
  book.add(
    { 2: 492, 3: 919 },
    "Part B-TI: total of heads is the sum of all heads",
    equals(ti("TotalTI"), [
      ti("Salaries"),
      ti("IncomeFromHP"),
      ...(form === 3 ? [ti("ProfBusGain.TotProfBusGain")] : []),
      gain("TotalCapGains"),
      os("TotIncFromOS"),
    ]),
  );

  // Part B-TI: set-offs and totals.
  book.add(
    { 2: 503, 3: 930 },
    "Part B-TI: current-year losses set off agree with Schedule CYLA",
    equals(ti("CurrentYearLoss"), [
      "ScheduleCYLA.TotalLossSetOff.TotHPlossCurYrSetoff",
      "ScheduleCYLA.TotalLossSetOff.TotBusLossSetoff",
      "ScheduleCYLA.TotalLossSetOff.TotOthSrcLossNoRaceHorseSetoff",
    ]),
  );
  book.add(
    { 2: 510, 3: 945 },
    "Part B-TI: balance after current-year losses",
    equals(ti("BalanceAfterSetoffLosses"), [
      ti("TotalTI"),
      `-${ti("CurrentYearLoss")}`,
    ]),
  );
  book.add(
    { 2: 504, 3: 931 },
    "Part B-TI: brought-forward losses set off agree with Schedule BFLA",
    equals(ti("BroughtFwdLossesSetoff"), [
      "ScheduleBFLA.TotalBFLossSetOff.TotBFLossSetoff",
      "ScheduleBFLA.TotalBFLossSetOff.TotUnabsorbedDeprSetoff",
      "ScheduleBFLA.TotalBFLossSetOff.TotAllUs35cl4Setoff",
    ]),
  );
  book.add(
    { 2: 505, 3: 932 },
    "Part B-TI: gross total income is the balance less brought-forward losses",
    equals(gross, [
      ti("BalanceAfterSetoffLosses"),
      `-${ti("BroughtFwdLossesSetoff")}`,
    ]),
  );
  book.add(
    { 2: 374, 3: [867, 941] },
    "Part B-TI: special-rate income agrees with the total of Schedule SI",
    equals(special, ["ScheduleSI.TotSplRateInc"]),
  );
  book.add(
    { 2: 377, 3: 861 },
    "Schedule SI: total tax is the sum of its rows",
    equals("ScheduleSI.TotSplRateIncTax", [
      "ScheduleSI.SplCodeRateTax[*].SplRateIncTax",
    ]),
  );
  book.add(
    { 2: 376, 3: 860 },
    "Schedule SI: total income is the sum of its rows",
    equals("ScheduleSI.TotSplRateInc", [
      "ScheduleSI.SplCodeRateTax[*].SplRateInc",
    ]),
  );
  // Chapter VI-A is allowed only up to the income taxed at normal rates. The
  // ITR-2 document says so in the rule itself; the ITR-3 one does not, so
  // there both figures pass.
  const room = (c: Context) => Math.max(0, sum(c, gross) - sum(c, special));
  const limited = (parts: string[]) => (c: Context) => {
    const n = total(c, parts);
    return [n, Math.min(n, room(c))];
  };
  book.add(
    { 2: 509 },
    "Part B-TI: Chapter VI-A deduction is the Schedule VI-A total, limited to 9 - 10",
    compare(claimed, [`${via}.TotalChapVIADeductions`, gross, special], (c) =>
      Math.min(sum(c, `${via}.TotalChapVIADeductions`), room(c)),
    ),
  );
  const claim = (part: string) => ti(`DeductionsUndSchVIADtl.${part}`);
  const partBandD = at(["TotPartBchapterVIA", "TotPartCAandDchapterVIA"]);
  book.add(
    { 3: 942 },
    "Part B-TI: 12(a) is Part B, CA and D of Schedule VI-A",
    compare(claim("PartBchapterVIA"), partBandD, limited(partBandD)),
  );
  const partCTotal = at(["TotPartCchapterVIA"]);
  book.add(
    { 3: 943 },
    "Part B-TI: 12(b) is Part C of Schedule VI-A",
    compare(claim("PartCchapterVIA"), partCTotal, limited(partCTotal)),
  );
  book.add(
    { 3: 944 },
    "Part B-TI: 12(c) is 12(a) + 12(b)",
    equals(claimed, [claim("PartBchapterVIA"), claim("PartCchapterVIA")]),
  );
  book.add(
    { 2: 330 },
    "Chapter VI-A deductions are not more than gross total income",
    atMost(claimed, [gross]),
  );
  const totalIncome = ti("TotalIncome");
  book.add(
    { 2: 506, 3: 935 },
    "Part B-TI: total income is gross total income less deductions, rounded to ten",
    equalsOrNil(
      totalIncome,
      [
        gross,
        `-${claimed}`,
        ...(form === 3 ? [`-${ti("DeductionsUnder10Aor10AA")}`] : []),
      ],
      { slack: halfOf288A },
    ),
  );
  book.add(
    { 2: 508, 3: 940 },
    "Part B-TI: agricultural income for rate purposes agrees with Schedule EI",
    compare(
      ti("NetAgricultureIncomeOrOtherIncomeForRate"),
      ["ScheduleEI.NetAgriIncOrOthrIncRule7"],
      (c) => {
        // Too small to change the rate, so it may be left out.
        const income = sum(c, "ScheduleEI.NetAgriIncOrOthrIncRule7");
        return income <= c.pack.itrEligibility.agriIncomeCap
          ? [income, 0]
          : income;
      },
    ),
  );
  book.add(
    { 2: 512, 3: 946 },
    "Part B-TI: aggregate income is total income - special-rate income + agricultural income",
    compare(
      ti("AggregateIncome"),
      [
        totalIncome,
        ti("IncChargeableTaxSplRates"),
        ti("NetAgricultureIncomeOrOtherIncomeForRate"),
      ],
      (c) => {
        const n =
          sum(c, totalIncome) -
          sum(c, ti("IncChargeableTaxSplRates")) +
          sum(c, ti("NetAgricultureIncomeOrOtherIncomeForRate"));
        // Left blank when the income is below the exemption limit.
        return [Math.max(0, n), 0];
      },
      { slack: halfOf288A },
    ),
  );
  book.add(
    { 2: 511, 3: 978 },
    "Part B-TI: deemed income u/s 115JC agrees with Schedule AMT",
    equals(ti("DeemedIncomeUs115JC"), ["ScheduleAMT.AdjustedUnderSec115JC"], {
      when: (c) => isOld(c) && has(c, "ScheduleAMT"),
    }),
  );

  // Schedule EI.
  const ei = "ScheduleEI";
  const agriculture = `${ei}.NetAgriIncOrOthrIncRule7`;
  book.add(
    { 2: 436, 3: 994 },
    "Schedule EI: net agricultural income is receipts less expenses and earlier losses",
    equalsOrNil(agriculture, [
      `${ei}.GrossAgriRecpt`,
      `-${ei}.ExpIncAgri`,
      `-${ei}.UnabAgriLossPrev8`,
      ...(form === 3 ? [`${ei}.AgriIncRule7and8`] : []),
    ]),
  );
  book.add(
    { 2: 433 },
    "Schedule EI: other exempt income is the sum of its rows",
    equals(`${ei}.Others`, [`${ei}.OthersInc.OthersIncDtls[*].OthAmount`]),
  );
  const treatyExempt =
    form === 2 ? `${ei}.IncNotChrgblToTax` : `${ei}.IncChrgblAsPerDTAA`;
  book.add(
    { 2: 434, 3: 998 },
    "Schedule EI: income not chargeable under a tax treaty is the sum of its rows",
    equals(treatyExempt, [
      `${ei}.IncNotChrgblAsPerDTAA.IncNotChrgblAsPerDTAADtls[*].AmountOfIncome`,
    ]),
  );
  book.add(
    { 2: 435, 3: 993 },
    "Schedule EI: total exempt income is the sum of 1 to 5",
    equals(`${ei}.TotalExemptInc`, [
      `${ei}.InterestInc`,
      agriculture,
      `${ei}.Others`,
      treatyExempt,
      `${ei}.PassThrIncNotChrgblTax`,
    ]),
  );
}

function addTaxRules(book: RuleBook, form: 2 | 3): void {
  const tti = "PartB_TTI";
  const c0 = `${tti}.ComputationOfTaxLiability`;
  const onTotal = `${c0}.TaxPayableOnTI`;
  // ITR-2 keeps the lines from the rebate down one level higher.
  const line = (k: string) => `${form === 3 ? onTotal : c0}.${k}`;
  const deemed =
    form === 3
      ? [
          "TaxDeemedTISec115JC",
          "SurchargeOnAboveCrore",
          "EducationCess",
          "TotalTax",
        ].map((k) => `${c0}.TaxPayableOnDeemedTI.${k}`)
      : [
          "TaxPayDeemedTotIncUs115JC",
          "Surcharge",
          "HealthEduCess",
          "TotalTaxPayablDeemedTotInc",
        ].map((k) => `${tti}.${k}`);
  const deemedTotal = deemed[3] ?? "";
  book.add(
    { 2: 522, 3: 962 },
    "Part B-TTI: tax on deemed income u/s 115JC is tax + surcharge + cess",
    equals(deemedTotal, deemed.slice(0, 3)),
  );
  book.add(
    { 2: 543, 3: 983 },
    "New regime: no tax on deemed income u/s 115JC",
    all(...deemed.map((p) => zero(p, { when: isNew }))),
  );
  const totalTax = `${onTotal}.TaxPayableOnTotInc`;
  book.add(
    { 2: 523, 3: 963 },
    "Part B-TTI: tax on total income is normal tax + special-rate tax - agricultural rebate",
    equals(totalTax, [
      `${onTotal}.TaxAtNormalRatesOnAggrInc`,
      `${onTotal}.TaxAtSpecialRates`,
      `-${onTotal}.RebateOnAgriInc`,
    ]),
  );
  book.add(
    { 3: 858 },
    "Part B-TTI: tax at special rates agrees with Schedule SI",
    equals(`${onTotal}.TaxAtSpecialRates`, ["ScheduleSI.TotSplRateIncTax"]),
  );
  const rebate = line("Rebate87A");
  book.add(
    { 2: 485, 3: 957 },
    "Old regime: the s.87A rebate is within its limit",
    limit(rebate, (c) => c.pack.oldRegime.rebate87A.maxRebate, {
      when: isOld,
      slack: 0,
    }),
  );
  book.add(
    { 2: 535, 3: 975 },
    "Old regime: no s.87A rebate above the income limit",
    zero(rebate, {
      when: (c) =>
        isOld(c) &&
        sum(c, `${TI}.TotalIncome`) >
          c.pack.oldRegime.rebate87A.incomeThreshold,
    }),
  );
  book.add(
    { 2: 533, 3: 973 },
    "No s.87A rebate for a non-resident",
    zero(rebate, {
      when: (c) =>
        stringAt(c.body, "PartA_GEN1.FilingStatus.ResidentialStatus") === "NRI",
    }),
  );
  book.add(
    { 2: 534, 3: 974 },
    "No s.87A rebate for a HUF",
    zero(rebate, {
      when: (c) => stringAt(c.body, "PartA_GEN1.PersonalInfo.Status") === "H",
    }),
  );
  book.add(
    { 2: 524, 3: 964 },
    "Part B-TTI: tax after rebate is tax on total income less the s.87A rebate",
    equals(line("TaxPayableOnRebate"), [totalTax, `-${rebate}`]),
  );
  const grossTax = line("GrossTaxLiability");
  book.add(
    { 2: 525, 3: 965 },
    "Part B-TTI: gross tax liability is tax after rebate + surcharge + cess",
    equals(grossTax, [
      line("TaxPayableOnRebate"),
      line("TotalSurcharge"),
      line("EducationCess"),
    ]),
  );
  const payable = `${c0}.GrossTaxPayable`;
  book.add(
    { 2: 539, 3: 979 },
    "Part B-TTI: gross tax payable is the higher of the 115JC tax and the gross tax liability",
    compare(payable, [deemedTotal, grossTax], (c) =>
      Math.max(sum(c, deemedTotal), sum(c, grossTax)),
    ),
  );
  // Tax deferred on start-up ESOPs splits the gross tax.
  const deferred = `${c0}.GrossTaxPay`;
  const split = (c: Context) =>
    sum(c, `${deferred}.TaxInc17`) > 0 ||
    sum(c, `${deferred}.TaxDeferred17`) > 0;
  book.add(
    { 2: 544, 3: [984, 985] },
    "Part B-TTI: tax without deferred ESOP tax plus the deferred part is the gross tax payable",
    equals(payable, [`${deferred}.TaxInc17`, `${deferred}.TaxDeferred17`], {
      when: split,
    }),
  );
  const credit = `${c0}.CreditUS115JD`;
  const afterCredit = `${c0}.TaxPayAfterCreditUs115JD`;
  book.add(
    { 2: 540, 3: 980 },
    "Part B-TTI: tax after AMT credit",
    compare(
      afterCredit,
      [
        payable,
        `${deferred}.TaxInc17`,
        `${deferred}.TaxDeferredPayableCY`,
        credit,
      ],
      (c) =>
        (split(c) ? sum(c, `${deferred}.TaxInc17`) : sum(c, payable)) +
        sum(c, `${deferred}.TaxDeferredPayableCY`) -
        sum(c, credit),
    ),
  );
  const relief = `${c0}.TaxRelief`;
  for (const [numbers, section, source] of [
    [{ 2: 526, 3: 966 }, "Section90", "TaxReliefOutsideIndiaDTAA"],
    [{ 2: 527, 3: 967 }, "Section91", "TaxReliefOutsideIndiaNotDTAA"],
  ] as const) {
    book.add(
      numbers,
      `Part B-TTI: relief u/s ${section.slice(7)} agrees with Schedule TR`,
      equals(`${relief}.${section}`, [`ScheduleTR1.${source}`]),
    );
  }
  book.add(
    { 2: 528, 3: 968 },
    "Part B-TTI: total relief is the sum of ss.89, 90 and 91",
    equals(
      `${relief}.TotTaxRelief`,
      ["Section89", "Section90", "Section91"].map((k) => `${relief}.${k}`),
    ),
  );
  const net = `${c0}.NetTaxLiability`;
  book.add(
    { 2: 541, 3: 981 },
    "Part B-TTI: net tax liability is tax after credit less relief",
    equalsOrNil(net, [afterCredit, `-${relief}.TotTaxRelief`]),
  );
  const interest = `${c0}.IntrstPay`;
  const charges = [
    "IntrstPayUs234A",
    "IntrstPayUs234B",
    "IntrstPayUs234C",
    "LateFilingFee234F",
    "FeeFurnish234I",
  ].map((k) => `${interest}.${k}`);
  book.add(
    { 2: 529, 3: 969 },
    "Part B-TTI: total interest and fees is the sum of 234A, 234B, 234C, 234F and 234-I",
    equals(`${interest}.TotalIntrstPay`, charges),
  );
  const liability = `${c0}.AggregateTaxInterestLiability`;
  book.add(
    { 2: 530, 3: 970 },
    "Part B-TTI: aggregate liability is net tax liability plus interest and fees",
    equals(liability, [net, `${interest}.TotalIntrstPay`]),
  );
  addBalanceRules(book, "PartB_TTI.", liability, {
    refund: { 2: 536, 3: 976 },
    payable: { 2: 537, 3: 977 },
  });

  // Schedule AMT, AMTC and TR.
  book.add(
    { 2: 430, 3: 836 },
    "New regime: Schedule AMT carries no tax",
    zero("ScheduleAMT.TaxPayableUnderSec115JC", { when: isNew }),
  );
  const amtc = "ScheduleAMTC";
  book.add(
    { 2: 422, 3: 840 },
    "Schedule AMTC: tax u/s 115JC agrees with Part B-TTI",
    equals(`${amtc}.TaxSection115JC`, [deemedTotal]),
  );
  book.add(
    { 3: 841 },
    "Schedule AMTC: tax under other provisions agrees with the gross tax liability",
    equals(`${amtc}.TaxOthProvisions`, [grossTax]),
  );
  book.add(
    { 2: 423 },
    "Schedule AMTC: tax under other provisions agrees with the gross tax liability",
    equals(`${amtc}.TaxOthProvisions`, [grossTax], { when: isOld }),
  );
  book.add(
    { 2: [424, 425], 3: [842, 843] },
    "Schedule AMTC: tax against which credit is available is 2 - 1, or nil",
    equalsOrNil(`${amtc}.AmtTaxCreditAvailable`, [
      `${amtc}.TaxOthProvisions`,
      `-${amtc}.TaxSection115JC`,
    ]),
  );
  const both = (c: Context) => form === 3 || isOld(c);
  book.add(
    { 2: 426, 3: 844 },
    "Schedule AMTC: credit used agrees with the total of column 4C",
    equals(`${amtc}.TaxSection115JD`, [`${amtc}.TotAmtCreditUtilisedCY`], {
      when: both,
    }),
  );
  book.add(
    { 2: 427, 3: 845 },
    "Schedule AMTC: credit for later years agrees with the total of column 4D",
    equals(`${amtc}.AmtLiabilityAvailable`, [`${amtc}.TotBalAMTCreditCF`], {
      when: both,
    }),
  );
  book.add(
    { 2: 518, 3: 847 },
    "Part B-TTI: AMT credit agrees with Schedule AMTC",
    equals(credit, [`${amtc}.TaxSection115JD`]),
  );
  book.add(
    { 2: 431, 3: 848 },
    "New regime: no AMT credit is used or carried forward",
    all(
      ...["TotAmtCreditUtilisedCY", "TotBalAMTCreditCF"].map((k) =>
        zero(`${amtc}.${k}`, { when: isNew }),
      ),
    ),
  );
  const tr = "ScheduleTR1";
  for (const [number, field, codes] of [
    [895, "TaxReliefOutsideIndiaDTAA", ["90", "90A"]],
    [896, "TaxReliefOutsideIndiaNotDTAA", ["91"]],
  ] as const) {
    book.add(
      { 3: number },
      `Schedule TR: ${field} is the sum of its rows`,
      compare(
        `${tr}.${field}`,
        [`${tr}.ScheduleTR[*].TaxReliefOutsideIndia`],
        (c) =>
          sumWhere(
            c,
            `${tr}.ScheduleTR`,
            "TaxReliefOutsideIndia",
            "ReliefClaimedUsSection",
            [...codes],
          ),
      ),
    );
  }
  book.add(
    { 3: 897 },
    "Schedule TR: the two relief totals add up to the column total",
    equals(`${tr}.TotalTaxReliefOutsideIndia`, [
      `${tr}.TaxReliefOutsideIndiaDTAA`,
      `${tr}.TaxReliefOutsideIndiaNotDTAA`,
    ]),
  );

  // Schedules a return must carry.
  book.add(
    { 2: 746, 3: 901 },
    "Schedule FA is filled when the foreign asset question is answered Yes",
    (c) => {
      const flag = `${tti}.AssetOutIndiaFlag`;
      if (stringAt(c.body, flag) !== "YES") return null;
      const lists = valueAt(c.body, "ScheduleFA");
      const entries = isObject(lists)
        ? Object.values(lists).reduce<number>(
            (n, v) => n + (Array.isArray(v) ? v.length : 0),
            0,
          )
        : 0;
      return entries > 0 ? [] : [missingSchedule("ScheduleFA", flag)];
    },
  );
  book.add(
    { 2: 456, 3: 905 },
    "Schedule AL is filled when total income is above its limit",
    (c) => {
      const income = `${TI}.TotalIncome`;
      const above =
        sum(c, income) > c.pack.itrEligibility.scheduleALIncomeThreshold;
      if (!above) return null;
      return has(c, "ScheduleAL")
        ? []
        : [missingSchedule("ScheduleAL", income)];
    },
  );
}

/** For "this schedule has to be filled": figures count its entries. */
function missingSchedule(schedule: string, because: string): Problem {
  return {
    paths: [schedule, because],
    inReturn: 0,
    expected: 1,
    comparison: "must be at least",
  };
}

function addCreditRules(book: RuleBook, form: 2 | 3): void {
  const paid = "PartB_TTI.TaxPaid.TaxesPaid";
  const totals = [
    "ScheduleTDS1.TotalTDSonSalaries",
    "ScheduleTDS2.TotalTDSonOthThanSals",
    "ScheduleTDS3.TotalTDS3OnOthThanSal",
  ];
  const tds2 = "ScheduleTDS2.TDSOthThanSalaryDtls";
  const tds3 = "ScheduleTDS3.TDS3onOthThanSalDtls";
  const tcs = "ScheduleTCS.TCS";
  book.add(
    { 2: 471 },
    "TDS on salary is not more than the salary of that employer",
    eachRow("ScheduleTDS1.TDSonSalary", (r) =>
      atMost(`${r}.TotalTDSSal`, [`${r}.IncChrgSal`]),
    ),
  );
  book.add(
    { 3: 1003 },
    "Schedule TDS1: the rows add up to the total",
    equals(totals[0] ?? "", ["ScheduleTDS1.TDSonSalary[*].TotalTDSSal"]),
  );
  for (const [number, name, target, rows] of [
    [1004, "TDS2", totals[1] ?? "", tds2],
    [1005, "TDS3", totals[2] ?? "", tds3],
  ] as const) {
    book.add(
      { 3: number },
      `Schedule ${name}: the amounts claimed in own hands add up to the total`,
      equals(target, [`${rows}[*].TaxDeductCreditDtls.TaxClaimedOwnHands`]),
    );
  }
  const tds = (r: string, k: string) => `${r}.TaxDeductCreditDtls.${k}`;
  const available = (r: string) => [
    `${r}.BroughtFwdTDSAmt`,
    tds(r, "TaxDeductedOwnHands"),
    tds(r, "TaxDeductedTDS"),
  ];
  for (const [numbers, name, rows] of [
    [{ 2: 466, 3: 1011 }, "TDS2", tds2],
    [{ 2: 467, 3: 1012 }, "TDS3", tds3],
  ] as const) {
    book.add(
      numbers,
      `Schedule ${name}: the claim is not more than the tax deducted and brought forward`,
      eachRow(rows, (r) =>
        atMost(tds(r, "TaxClaimedOwnHands"), [
          ...available(r),
          `-${tds(r, "TaxClaimedTDS")}`,
        ]),
      ),
    );
  }
  book.add(
    { 2: 479, 3: 1020 },
    "Schedule TDS2: credit carried forward is brought forward + deducted - claimed",
    eachRow(tds2, (r) =>
      equals(`${r}.AmtCarriedFwd`, [
        ...available(r),
        `-${tds(r, "TaxClaimedOwnHands")}`,
        `-${tds(r, "TaxClaimedTDS")}`,
      ]),
    ),
  );
  const claimedByOther =
    form === 2
      ? "TCSClaimedThisYearDtls.TCSAmtCollSpouseOrOthrHand"
      : "TCSClaimedThisYearDtls.TCSAmtCollOthrHands.TCSAmtCollSpouseOrOthrHand";
  const collected = (r: string) => [
    `${r}.BroughtFwdTDSAmt`,
    `${r}.TCSCurrFYDtls.TCSAmtCollOwnHand`,
    `${r}.TCSCurrFYDtls.TCSAmtCollSpouseOrOthrHand`,
  ];
  const ownClaim = "TCSClaimedThisYearDtls.TCSAmtCollOwnHand";
  book.add(
    { 2: 474, 3: 1025 },
    "Schedule TCS: the claim is not more than the tax collected and brought forward",
    eachRow(tcs, (r) =>
      atMost(`${r}.${ownClaim}`, [...collected(r), `-${r}.${claimedByOther}`]),
    ),
  );
  book.add(
    { 2: 478, 3: 1029 },
    "Schedule TCS: credit carried forward is brought forward + collected - claimed",
    eachRow(tcs, (r) =>
      equals(`${r}.AmtCarriedFwd`, [
        ...collected(r),
        `-${r}.${ownClaim}`,
        `-${r}.${claimedByOther}`,
      ]),
    ),
  );
  book.add(
    { 2: 461, 3: 1023 },
    "Schedule TCS: the amounts claimed in own hands add up to the total",
    equals("ScheduleTCS.TotalSchTCS", [`${tcs}[*].${ownClaim}`]),
  );
  book.add(
    { 3: 987 },
    "Part B-TTI: TDS is the sum of the three TDS schedules",
    equals(`${paid}.TDS`, totals),
  );
  book.add(
    { 2: 460, 3: 986 },
    "Part B-TTI: TCS is the total of Schedule TCS",
    equals(`${paid}.TCS`, ["ScheduleTCS.TotalSchTCS"]),
  );
  addChallanRules(book, "ScheduleIT.TaxPayment", paid, {
    advance: { 2: 521 },
    selfAssessment: { 2: 520 },
  });
  book.add(
    { 2: 531, 3: 971 },
    "Part B-TTI: total taxes paid is the sum of advance tax, TDS, TCS and self-assessment tax",
    equals(
      `${paid}.TotalTaxesPaid`,
      ["AdvanceTax", "TDS", "TCS", "SelfAssessmentTax"].map(
        (k) => `${paid}.${k}`,
      ),
    ),
  );
  book.add(
    { 2: 493, 3: 961 },
    "Part B-TTI: taxes paid agree with Schedules IT, TDS1, TDS2, TDS3 and TCS",
    equals(`${paid}.TotalTaxesPaid`, [
      "ScheduleIT.TotalTaxPayments",
      ...totals,
      "ScheduleTCS.TotalSchTCS",
    ]),
  );
}

/** Rule counts of the four CBDT documents (AY 2026-27, version 1.0). The
 * ITR-4 list skips the numbers 400 and 401. */
const RULE_DOCUMENTS: Record<ItrForm, { rules: number; build: () => Rule[] }> =
  {
    "ITR-1": { rules: 339 + 9 + 1, build: () => simpleFormRules(1) },
    "ITR-2": {
      rules: 764 + 26,
      build: () => fullFormRules(2),
    },
    "ITR-3": {
      rules: 1029 + 40 + 17,
      build: () => fullFormRules(3),
    },
    "ITR-4": { rules: 409 + 13 + 2, build: () => simpleFormRules(4) },
  };

function checkRules(c: Context, root: string): RulesCheck {
  const { rules: rulesInDocument, build } = RULE_DOCUMENTS[c.form];
  const findings: RuleFinding[] = [];
  const checked: Partial<Record<RuleCategory, Set<number>>> = {};
  const known = new Set<string>();
  let unlisted = 0;
  for (const rule of build()) {
    for (const n of rule.numbers) known.add(`${rule.category} ${n}`);
    const problems = rule.check(c);
    if (problems === null) continue;
    const seen = checked[rule.category] ?? new Set<number>();
    checked[rule.category] = seen;
    for (const n of rule.numbers) seen.add(n);
    unlisted += Math.max(0, problems.length - MAX_LISTED);
    for (const p of problems.slice(0, MAX_LISTED)) {
      const tested = p.paths[0] ?? "";
      findings.push({
        form: c.form,
        rules: rule.numbers,
        category: rule.category,
        rule: rule.title,
        paths: p.paths.map((path) => `${root}.${path}`),
        inReturn: p.inReturn,
        expected: sumRupees([p.expected]),
        comparison: p.comparison,
        fieldMissing: !tested.includes("[*]") && !has(c, tested),
      });
    }
  }
  const rulesChecked: Partial<Record<RuleCategory, number[]>> = {};
  let rulesCheckedCount = 0;
  for (const category of ["A", "B", "B/D"] as const) {
    const seen = checked[category];
    if (!seen) continue;
    rulesChecked[category] = [...seen].sort((a, b) => a - b);
    rulesCheckedCount += seen.size;
  }
  return {
    document: `CBDT e-Filing Project, ${c.form} Validation Rules for AY ${c.assessmentYear}, version 1.0`,
    findings,
    rulesChecked,
    rulesCheckedCount,
    rulesNotApplicableCount: known.size - rulesCheckedCount,
    rulesInDocument,
    note: `${rulesCheckedCount} of the ${rulesInDocument} rules in the CBDT document were checked. The others need the department's databases, the filing date or a supporting form, do not apply to this return, or are not covered here.${unlisted > 0 ? ` ${unlisted} more findings of the same rules are not listed.` : ""}`,
  };
}

// ---------------------------------------------------------------------------
// Regime and age, from the general information part
// ---------------------------------------------------------------------------

/** The regime the return is filed under, from the s.115BAC(6) answers. */
export function regimeOf(itr: ItrReturn): Regime | null {
  const { body, form } = itr;
  const status =
    form === "ITR-1" || form === "ITR-4"
      ? "FilingStatus"
      : "PartA_GEN1.FilingStatus";
  const answer = (field: string) => stringAt(body, `${status}.${field}`);
  const optedOut = (field: string): Regime | null =>
    answer(field) === "Y" ? "old" : answer(field) === "N" ? "new" : null;

  if (form === "ITR-1" || form === "ITR-2") {
    return optedOut("OptOutNewTaxRegime");
  }
  if (form === "ITR-3" && answer("IncFrmBusOrProf") === "N") {
    return optedOut("OptOldRegimeCurrAY");
  }
  // Business income: Form 10-IEA, now or in an earlier year.
  if (answer("Form10IEAEarlierAYOldRegime") === "N") {
    return optedOut("F10IEACurrAYOldRegime");
  }
  if (answer("Form10IEAEarlierAYOldRegime") !== "Y") return null;
  if (answer("F10IEAEarlierAYNewRegime") === "Y") return "new";
  const reentered = answer("F10IEACurrAYNewRegime");
  return reentered === "Y" ? "new" : reentered === "N" ? "old" : null;
}

/** Age band on 31 March of the previous year. Someone born on 1 April
 * completes the year of age on 31 March (CBDT rule: "on or before
 * 01.04.1966" is a senior citizen for AY 2026-27). */
function ageBandOf(itr: ItrReturn): AgeBand | null {
  const at =
    itr.form === "ITR-1" || itr.form === "ITR-4"
      ? "PersonalInfo.DOB"
      : "PartA_GEN1.PersonalInfo.DOB";
  const born = stringAt(itr.body, at).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(born)) return null;
  const year = Number(itr.assessmentYear.slice(0, 4));
  if (born <= `${year - 80}-04-01`) return "superSenior";
  if (born <= `${year - 60}-04-01`) return "senior";
  return "below60";
}

// ---------------------------------------------------------------------------
// Layer 3: our own computation
// ---------------------------------------------------------------------------

/** What the return says, reduced to the engine's input. */
interface Extracted {
  /** Things the engine does not model. Any one makes it not comparable. */
  blockers: string[];
  input: TaxInput;
  dividends: number;
  tax: { gross: number; afterRebate: number; surcharge: number; cess: number };
}

/** Schedule SI codes of the two special rates the engine models. */
const MODELLED_CODES = ["1A", "2A", "PTI_STCG20P", "PTI_LTCG12_5P112A"];

const NOT_COMPARED = [
  "Interest u/s 234A, 234B and 234C: the return does not carry the filing date or every instalment date it depends on.",
  "Fees u/s 234F and 234-I: they depend on the date of filing.",
];

/** ReturnFileSec of an updated return, u/s 139(8A). */
const UPDATED_RETURN = 21;
const UPDATED_NOT_COMPARED =
  "Updated return u/s 139(8A): Part A 139(8A), Part B-ATI and the additional income-tax u/s 140B are not checked, only the return itself.";

function extractSimple(c: Context): Extracted {
  const one = c.form === "ITR-1";
  const inc = one ? "ITR1_IncomeDeductions" : "IncomeDeductions";
  const tax = one ? "ITR1_TaxComputation" : "TaxComputation";
  const at = (path: string) => numberAt(c.body, path);
  const via = `${inc}.DeductUndChapVIA`;
  const house = at(`${inc}.TotalIncomeChargeableUnHP`);
  const nps = at(`${via}.Section80CCDEmployer`);
  const blockers: string[] = [];
  if (!one && stringAt(c.body, "PersonalInfo.Status") !== "I") {
    blockers.push("The return is of a HUF or a firm.");
  }
  if (at(`${tax}.Section89`) > 0) blockers.push(reliefText("89"));
  if (at(`${via}.AnyOthSec80CCH`) > 0) blockers.push(AGNIPATH);
  const employer = stringAt(c.body, "PersonalInfo.EmployerCategory");
  return {
    blockers,
    dividends: 0,
    input: {
      regime: c.regime ?? "new",
      ageBand: c.ageBand ?? "below60",
      salaryIncome:
        at(`${inc}.NetSalary`) -
        at(`${inc}.ProfessionalTaxUs16iii`) -
        at(
          `${inc}.${one ? "EntertainmentAlw16ii" : "EntertainmntalwncUs16ii"}`,
        ),
      otherIncome:
        Math.max(0, house) +
        at(`${inc}.IncomeOthSrc`) +
        at(`${inc}.IncomeFromBusinessProf`),
      stcg111A: 0,
      ltcg112A: at("LTCG112A.LongCap112A"),
      deductions: Math.max(0, at(`${via}.TotalChapVIADeductions`) - nps),
      employerNps80CCD2: nps,
      governmentEmployer: employer === "CGOV" || employer === "SGOV",
      // The s.24(b) limits are already applied in the return.
      housePropertyLoss: Math.max(0, -house),
      housePropertyType: "letOut",
    },
    tax: {
      gross: at(`${tax}.GrossTaxLiability`),
      afterRebate: at(`${tax}.TaxPayableOnRebate`),
      surcharge: 0,
      cess: at(`${tax}.EducationCess`),
    },
  };
}

const AGNIPATH =
  "The return claims s.80CCH (Agnipath), which compute_tax does not take.";
const reliefText = (section: string) =>
  `The return claims relief u/s ${section}, which compute_tax does not model.`;

function extractFull(c: Context): Extracted {
  const three = c.form === "ITR-3";
  const at = (path: string) => numberAt(c.body, path);
  const c0 = "PartB_TTI.ComputationOfTaxLiability";
  const line = (k: string) => at(`${three ? `${c0}.TaxPayableOnTI` : c0}.${k}`);
  const left = (head: string) =>
    at(bfla(head, "IncOfCurYrAfterSetOffBFLosses"));
  const blockers: string[] = [];
  const block = (condition: boolean, reason: string) => {
    if (condition) blockers.push(reason);
  };

  block(
    stringAt(c.body, "PartA_GEN1.PersonalInfo.Status") !== "I",
    "The return is of a HUF.",
  );
  block(
    stringAt(c.body, "PartA_GEN1.FilingStatus.ResidentialStatus") !== "RES",
    "The return is of a non-resident or a not-ordinarily resident.",
  );
  block(
    !isObject(valueAt(c.body, "ScheduleBFLA")),
    "Schedule BFLA is missing, so the income after set-off is not known.",
  );
  const otherCodes = [
    ...new Set(
      rowsAt(c.body, "ScheduleSI.SplCodeRateTax")
        .filter(
          (row) =>
            (toNumber(row.SplRateInc) > 0 || toNumber(row.SplRateIncTax) > 0) &&
            !MODELLED_CODES.includes(String(row.SecCode)),
        )
        .map((row) => String(row.SecCode)),
    ),
  ];
  block(
    otherCodes.length > 0,
    "Schedule SI has income at a special rate other than ss.111A and 112A.",
  );
  block(
    at(`${TI}.IncFromOS.IncChargblSplRate`) > 0 && otherCodes.length === 0,
    "There is other-source income at a special rate.",
  );
  block(
    at(`${TI}.CapGain.CapGains30Per115BBH`) > 0 && otherCodes.length === 0,
    "There is income from virtual digital assets.",
  );
  for (const head of [
    "STCG30Per",
    "STCGDTAARate",
    "LTCGDTAARate",
    "OthSrcRaceHorse",
    "IncOSDTAA",
  ]) {
    block(
      left(head) > 0,
      `Schedule BFLA has income under ${head}, which compute_tax does not model.`,
    );
  }
  block(
    at("ScheduleEI.NetAgriIncOrOthrIncRule7") > 0 ||
      at(`${TI}.NetAgricultureIncomeOrOtherIncomeForRate`) > 0,
    "There is agricultural income, which raises the rate of tax.",
  );
  const deemedTax = three
    ? at(`${c0}.TaxPayableOnDeemedTI.TotalTax`)
    : at("PartB_TTI.TotalTaxPayablDeemedTotInc");
  block(
    deemedTax > 0 || at(`${c0}.CreditUS115JD`) > 0,
    "Alternate minimum tax (s.115JC) or its credit applies.",
  );
  for (const section of ["89", "90", "91"]) {
    block(at(`${c0}.TaxRelief.Section${section}`) > 0, reliefText(section));
  }
  block(
    at(`${TI}.DeductionsUnder10Aor10AA`) > 0,
    "The return claims s.10AA, which compute_tax does not model.",
  );
  block(at("ScheduleVIA.DeductUndChapVIA.AnyOthSec80CCH") > 0, AGNIPATH);
  block(
    c.regime === "new" && at("ScheduleVIA.DeductUndChapVIA.Section80JJAA") > 0,
    "The return claims s.80JJAA in the new regime, which compute_tax does not take.",
  );
  block(
    isObject(valueAt(c.body, "Schedule5A2014")),
    "Income is apportioned with the spouse under the Portuguese Civil Code (Schedule 5A).",
  );

  const claimed = at(
    three
      ? `${TI}.DeductionsUndSchVIADtl.TotDeductUndSchVIA`
      : `${TI}.DeductionsUnderScheduleVIA`,
  );
  const nps = Math.min(
    claimed,
    at("ScheduleVIA.DeductUndChapVIA.Section80CCDEmployer"),
  );
  const employers = rowsAt(c.body, "ScheduleS.Salaries").map((row) =>
    String(row.NatureOfEmployment),
  );
  return {
    blockers,
    dividends: at(`${OS}.DividendGross`),
    input: {
      regime: c.regime ?? "new",
      ageBand: c.ageBand ?? "below60",
      // Every head after the set-offs of Schedules CYLA and BFLA. The engine
      // takes the standard deduction itself, so that goes back on.
      salaryIncome: left("Salary") + at("ScheduleS.DeductionUnderSection16ia"),
      otherIncome: [
        "HP",
        "BusProfExclSpecProf",
        "SpeculativeInc",
        "SpecifiedInc",
        "STCGAppRate",
        "OthSrcExclRaceHorse",
      ].reduce((n, head) => n + left(head), 0),
      stcg111A: left("STCG20Per"),
      ltcg112A: left("LTCG12_5Per"),
      deductions: claimed - nps,
      employerNps80CCD2: nps,
      governmentEmployer:
        // CBDT ITR-2 rule 339: 14% when any of the employers is a government.
        employers.some((e) => e === "CGOV" || e === "SGOV"),
    },
    tax: {
      gross: line("GrossTaxLiability"),
      afterRebate: line("TaxPayableOnRebate"),
      surcharge: line("TotalSurcharge"),
      cess: line("EducationCess"),
    },
  };
}

/** Points compute_tax cannot settle from the return, or where the statute
 * leaves a choice the portal may make differently. They matter only when the figures disagree. */
function openReadings(
  c: Context,
  input: TaxInput,
  own: TaxBreakdown,
): string[] {
  const readings: string[] = [];
  if (own.employerNps80CCD2Allowed < (input.employerNps80CCD2 ?? 0)) {
    readings.push(
      "s.80CCD(2): the employer's NPS contribution is limited by basic pay and dearness allowance, which the income figures do not show. Check that limit by hand.",
    );
  }
  const gains = input.stcg111A + input.ltcg112A;
  if (gains === 0) return readings;
  const rebateLimit = c.pack.newRegime.rebate87A.incomeThreshold;
  const simple = c.form === "ITR-1" || c.form === "ITR-4";
  if (input.regime === "new" && own.totalIncome > rebateLimit) {
    if (simple || own.rebate87A > 0) {
      readings.push(
        "s.87A: total income passes the rebate limit only partly because of capital gains, and the rebate next to the limit is worked out differently by different readings.",
      );
    }
  }
  if (own.basicExemptionSetOff > 0) {
    readings.push(
      "The unused basic exemption is set off against capital gains, and the order between s.111A and s.112A gains is the taxpayer's choice.",
    );
  }
  const full =
    own.taxBeforeSurcharge *
    Math.min(
      own.surchargeRatePct / 100,
      c.pack.surcharge.capitalGainsAndDividendCap,
    );
  if (own.surchargeRatePct > 0 && own.surcharge < full - 1) {
    readings.push(
      "Marginal relief on surcharge applies to a mix of normal income and capital gains, for which the law gives no order.",
    );
  }
  return readings;
}

function compareWithEngine(c: Context): EngineCheck {
  const simple = c.form === "ITR-1" || c.form === "ITR-4";
  const { blockers, input, dividends, tax } = simple
    ? extractSimple(c)
    : extractFull(c);
  if (c.regime === null) {
    blockers.push(
      "The tax regime cannot be read from the return: the s.115BAC questions are not all answered.",
    );
  }
  if (c.regime === "old" && c.ageBand === null) {
    blockers.push(
      "The date of birth is missing, so the exemption limit is not known.",
    );
  }
  const tolerance = c.pack.rounding.taxPayable288B;
  const general = simple ? "FilingStatus" : "PartA_GEN1.FilingStatus";
  const updated =
    numberAt(c.body, `${general}.ReturnFileSec`) === UPDATED_RETURN;
  const result: EngineCheck = {
    status: "not_comparable",
    reasons: blockers,
    taxInReturn: tax.gross,
    taxComputed: null,
    difference: null,
    tolerance,
    components: [],
    input: null,
    notCompared: updated
      ? [...NOT_COMPARED, UPDATED_NOT_COMPARED]
      : NOT_COMPARED,
  };
  if (blockers.length > 0) return result;

  const own = computeTax(input, c.pack);
  const enhanced = c.pack.surcharge.slabs
    .filter((s) => s.rate >= c.pack.surcharge.enhancedBandRateFloor)
    .map((s) => s.above);
  if (dividends > 0 && own.totalIncome > Math.min(...enhanced)) {
    return {
      ...result,
      reasons: [
        "Dividend income has a lower surcharge limit at this income, which compute_tax does not model.",
      ],
    };
  }
  const computed = own.taxBeforeSurcharge + own.surcharge + own.cess;
  const difference = sumRupees([tax.gross, -computed]);
  const agrees = Math.abs(difference) <= tolerance;
  if (!agrees) {
    const readings = openReadings(c, input, own);
    if (readings.length > 0) return { ...result, reasons: readings };
  }
  return {
    ...result,
    status: agrees ? "match" : "differs",
    reasons: agrees
      ? []
      : [
          "The tax in the return is not what the income figures in the same return give. Compare the lines under components and read the rule findings first.",
        ],
    taxComputed: computed,
    difference,
    components: [
      {
        name: "Tax after rebate",
        inReturn: tax.afterRebate,
        computed: own.taxBeforeSurcharge,
      },
      { name: "Surcharge", inReturn: tax.surcharge, computed: own.surcharge },
      { name: "Cess", inReturn: tax.cess, computed: own.cess },
    ],
    input,
  };
}

// ---------------------------------------------------------------------------

/** Check a return that parseItrJson has read. */
export function checkReturn(itr: ItrReturn): ReturnCheck {
  const context: Context = {
    body: itr.body,
    form: itr.form,
    assessmentYear: itr.assessmentYear,
    regime: regimeOf(itr),
    ageBand: ageBandOf(itr),
    pack: loadRulePack(FY),
  };
  return {
    form: itr.form,
    assessmentYear: itr.assessmentYear,
    regime: context.regime,
    schema: checkSchema(itr),
    rules: checkRules(context, itr.root),
    engine: compareWithEngine(context),
    notice: NOTICE,
    disclaimers: DISCLAIMERS,
  };
}

/** Check the text of a return JSON. Throws with the fix when the file is not
 * an ITR-1 to ITR-4 return of a supported year. */
export function checkReturnJson(text: string): ReturnCheck {
  return checkReturn(parseItrJson(text));
}
