import { sumRupees } from "./form26as.js";

/** Parser for the pre-filled data JSON the portal offers for offline filing
 * (e-File > Income Tax Returns > File Income Tax Return > offline > Download
 * Pre-filled Data).
 *
 * The department publishes no current schema for this file. What is read here
 * follows a real AY 2025-26 download; for sections that were null in it, the
 * field names come from the 2021 pre-fill schema (V6.5), and a warning names
 * each such section when it was used. Every field is optional.
 *
 * The same income appears under several sources (`insights` is the AIS side,
 * `form24q` the employer's TDS return, `form26as` the tax credit statement), so
 * each source is reported on its own and never added to another. */

export type PrefillSource = "insights" | "form24q" | "form26as";

export interface PrefillSalaryParts {
  /** Salary as per section 17(1). */
  salary17_1: number | null;
  /** Value of perquisites as per section 17(2). */
  perquisites17_2: number | null;
  /** Profits in lieu of salary as per section 17(3). */
  profitsInLieu17_3: number | null;
}

export interface PrefillEmployerSalary extends PrefillSalaryParts {
  tan: string | null;
  name: string | null;
}

export interface PrefillSalary {
  source: "insights" | "form24q";
  /** The source's own total, as printed; not a sum made here. */
  total: PrefillSalaryParts | null;
  employers: PrefillEmployerSalary[];
}

export interface PrefillSalaryTds {
  tan: string | null;
  employer: string | null;
  /** Form 26AS "income under salary" against this TAN. */
  income: number | null;
  tds: number | null;
}

export interface PrefillOtherTds {
  /** TAN of the deductor, or PAN of the buyer or tenant (Form 16B/16C). */
  deductorId: string | null;
  deductor: string | null;
  grossAmount: number | null;
  tdsDeducted: number | null;
  tdsClaimed: number | null;
  tdsBroughtForward: number | null;
  year: string | null;
  headOfIncome: string | null;
}

export interface PrefillTcs {
  tan: string | null;
  collector: string | null;
  tcsCollected: number | null;
  tcsClaimed: number | null;
  year: string | null;
}

export interface PrefillHouse {
  type: string | null;
  grossRent: number | null;
}

export interface PrefillHouseProperty {
  source: PrefillSource;
  houses: PrefillHouse[];
  /** Income under the head as the employer reported it (form24q only). */
  netIncome: number | null;
}

export interface PrefillOtherIncomeRow {
  /** As coded in the file: SAV savings interest, DIV dividend, IFD deposits. */
  nature: string | null;
  amount: number | null;
}

export interface PrefillOtherIncome {
  source: PrefillSource;
  savingsInterest: number | null;
  depositInterest: number | null;
  dividend: number | null;
  /** The source's nature-wise rows. They repeat the savings interest and
   * dividend above, so they are a breakdown, never an addition. */
  rows: PrefillOtherIncomeRow[];
}

export interface PrefillTaxPayment {
  bsrCode: string | null;
  date: string | null;
  challanSerial: string | null;
  amount: number | null;
}

export interface PrefillEmployerDeductions {
  standardDeduction16ia: number | null;
  entertainmentAllowance16ii: number | null;
  professionalTax16iii: number | null;
  exemptAllowances: { section: string | null; amount: number | null }[];
  /** Chapter VI-A as the employer reported it, keyed by the file's section
   * name ("80C", "80CCDEmployer"); sections reported as zero are left out. */
  chapterVIA: Record<string, number>;
  reliefSection89: number | null;
}

export interface PrefillLossLot {
  assessmentYear: string | null;
  filedOn: string | null;
  /** Keyed by the file's own field name; zero amounts are left out. */
  losses: Record<string, number>;
}

export interface PrefillLastFiled {
  originalReturnFiledOn: string | null;
  originalReturnReceiptNo: string | null;
  employerCategory: string | null;
  /** Last year's answer to "do you hold any asset outside India". */
  foreignAssetFlag: string | null;
  /** Sections of last year's return that came with data. */
  sections: string[];
}

/** One figure two or more sources report differently. */
export interface PrefillDisagreement {
  what: string;
  tan: string | null;
  figures: { source: PrefillSource; amount: number }[];
}

export interface PrefillParsed {
  taxpayer: {
    pan: string | null;
    name: string | null;
    dob: string | null;
    residentialStatus: string | null;
  };
  salary: PrefillSalary[];
  tdsOnSalary: { rows: PrefillSalaryTds[]; total: number };
  tdsOnOtherIncome: { rows: PrefillOtherTds[]; total: number };
  tcs: { rows: PrefillTcs[]; total: number };
  houseProperty: PrefillHouseProperty[];
  otherIncome: PrefillOtherIncome[];
  /** Interest on an income-tax refund, from the department's own records. */
  refundInterest: number | null;
  /** `otherSourceIncome` rows, a list the file keeps outside any source. */
  unsourcedOtherIncome: PrefillOtherIncomeRow[];
  taxPayments: { rows: PrefillTaxPayment[]; total: number };
  employerDeductions: PrefillEmployerDeductions | null;
  broughtForwardLosses: PrefillLossLot[];
  lastFiledReturn: PrefillLastFiled | null;
  /** How many bank accounts came prefilled. The numbers are never returned. */
  bankAccountCount: number;
  disagreements: PrefillDisagreement[];
  /** Sections that hold data this parser did not read. */
  uninterpretedSections: string[];
  warnings: string[];
}

type Obj = Record<string, unknown>;

const HOW_TO_GET =
  "Download it from the portal: e-File > Income Tax Returns > File Income Tax Return > choose the year and offline mode > Download Pre-filled Data.";

/** Sections (and parts of the source sections) this parser reads or that carry
 * only identifiers it has no use for. Anything else holding data is listed in
 * `uninterpretedSections`. */
const READ_SECTIONS = new Set([
  "personalInfo",
  "bankAccountDtls",
  "scheduleCFL",
  "lastFiledITR",
  "otherSourceIncome",
]);
const OTHER_INCOME_PARTS = [
  "intrstFrmSavingBank",
  "intrstFrmTermDeposit",
  "scheduleOS",
  "incomeDeductionsOthersInc",
];
const HOUSE_PARTS = ["scheduleHP", "grossRent", "typeOfHP"];
const READ_PARTS: Record<string, Set<string>> = {
  insights: new Set([
    ...OTHER_INCOME_PARTS,
    ...HOUSE_PARTS,
    "cumulativeSalary",
    "salaries",
  ]),
  form24q: new Set([
    ...OTHER_INCOME_PARTS,
    "taxComputation",
    "form24qTimestamp",
    "dedDetId24Q",
    "PensionerFlag",
    "isActive",
    "usrDeductUndChapVIAType",
    "salaries",
    "incomeDeductions",
    "allwncExemptUs10DtlsType",
    "TotalAllwncExemptUs10",
  ]),
  form26as: new Set([
    ...OTHER_INCOME_PARTS,
    ...HOUSE_PARTS,
    "scheduleTCS",
    "tdsOnOthThanSals",
    "scheduleTDS3Dtls",
    "tdsOnSalaries",
    "taxPayments",
  ]),
  filingStatus: new Set(["origRetFiledDate", "receiptNo", "residentialStatus"]),
  itba: new Set(["intrstFrmIncmTaxRefund"]),
};

/** True when anything below `v` is set: nulls, blanks, zeros and empty
 * containers are how the portal writes "nothing here". */
function hasData(v: unknown): boolean {
  if (v === null || v === undefined || v === "" || v === 0) return false;
  if (Array.isArray(v)) return v.some(hasData);
  if (typeof v === "object") return Object.values(v).some(hasData);
  return true;
}

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Reads the file by path, so a value of the wrong type is reported by its
 * path and never quoted. */
class Reader {
  readonly warnings: string[] = [];
  readonly from2021 = new Set<string>();

  obj(parent: Obj | null, key: string, path: string): Obj | null {
    const v = parent?.[key];
    if (v === null || v === undefined) return null;
    if (isObj(v)) return v;
    this.warnings.push(`${path} is not an object as expected; it was skipped`);
    return null;
  }

  rows(parent: Obj | null, key: string, path: string): Obj[] {
    const v = parent?.[key];
    if (v === null || v === undefined) return [];
    if (!Array.isArray(v)) {
      this.warnings.push(`${path} is not a list as expected; it was skipped`);
      return [];
    }
    const rows = v.filter(isObj);
    if (rows.length < v.length) {
      this.warnings.push(
        `${path}: ${v.length - rows.length} row(s) are not objects and were skipped`,
      );
    }
    return rows;
  }

  num(parent: Obj | null, key: string, path: string): number | null {
    const v = parent?.[key];
    if (v === null || v === undefined || v === "") return null;
    const n =
      typeof v === "number"
        ? v
        : typeof v === "string"
          ? Number(v.replace(/[,\s]/g, ""))
          : Number.NaN;
    if (Number.isFinite(n)) return n;
    this.warnings.push(`${path}.${key} is not a number; it was left out`);
    return null;
  }

  /** Mark a section whose layout is known only from the 2021 schema. */
  stale(value: unknown, path: string): void {
    if (hasData(value)) this.from2021.add(path);
  }
}

function str(parent: Obj | null, key: string): string | null {
  const v = parent?.[key];
  if (typeof v === "number") return String(v);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function total(values: (number | null)[]): number {
  return sumRupees(values.filter((v): v is number => v !== null));
}

function partsTotal(p: PrefillSalaryParts): number | null {
  const parts = [p.salary17_1, p.perquisites17_2, p.profitsInLieu17_3];
  return parts.every((v) => v === null) ? null : total(parts);
}

function readSalary(
  r: Reader,
  source: "insights" | "form24q",
  section: Obj | null,
): PrefillSalary | null {
  const totalKey =
    source === "insights" ? "cumulativeSalary" : "incomeDeductions";
  const t = r.obj(section, totalKey, `${source}.${totalKey}`);
  const path = `${source}.salaries.salary`;
  const employers = r
    .rows(r.obj(section, "salaries", `${source}.salaries`), "salary", path)
    .map((row, i) => {
      const at = `${path}[${i}].salarys`;
      const s = r.obj(row, "salarys", at);
      return {
        tan: str(row, "tanOfEmployer"),
        name: str(row, "nameOfEmployer"),
        salary17_1: r.num(s, "salary", at),
        perquisites17_2: r.num(s, "valueOfPerquisites", at),
        profitsInLieu17_3: r.num(s, "profitsinLieuOfSalary", at),
      };
    });
  if (!t && employers.length === 0) return null;
  const at = `${source}.${totalKey}`;
  return {
    source,
    total: t
      ? {
          salary17_1: r.num(t, "salary", at),
          perquisites17_2: r.num(t, "perquisitesValue", at),
          profitsInLieu17_3: r.num(t, "profitsInSalary", at),
        }
      : null,
    employers,
  };
}

function readOtherIncome(
  r: Reader,
  source: PrefillSource,
  section: Obj | null,
): PrefillOtherIncome | null {
  const osPath = `${source}.scheduleOS.incOthThanOwnRaceHorse`;
  const os = r.obj(
    r.obj(section, "scheduleOS", `${source}.scheduleOS`),
    "incOthThanOwnRaceHorse",
    osPath,
  );
  const rowsPath = `${source}.incomeDeductionsOthersInc`;
  const out: PrefillOtherIncome = {
    source,
    savingsInterest: r.num(section, "intrstFrmSavingBank", source),
    depositInterest: r.num(section, "intrstFrmTermDeposit", source),
    dividend:
      r.num(os, "dividendGross", osPath) ??
      r.num(os, "DividendOthThan22e", osPath),
    rows: r
      .rows(section, "incomeDeductionsOthersInc", rowsPath)
      .map((row, i) => ({
        nature: str(row, "othSrcNatureDesc"),
        amount: r.num(row, "othSrcOthAmount", `${rowsPath}[${i}]`),
      })),
  };
  r.stale(section?.intrstFrmTermDeposit, `${source}.intrstFrmTermDeposit`);
  if (source === "form24q")
    r.stale(section?.scheduleOS, `${source}.scheduleOS`);
  // Only the two dividend fields of scheduleOS have been seen in a real file;
  // whatever else the section holds is named instead of dropped.
  const whole = section?.scheduleOS;
  const rest = Object.entries({ ...(isObj(whole) ? whole : {}), ...os })
    .filter(
      ([k, v]) =>
        ![
          "incOthThanOwnRaceHorse",
          "dividendGross",
          "DividendOthThan22e",
        ].includes(k) && hasData(v),
    )
    .map(([k]) => k);
  if (rest.length > 0) {
    r.warnings.push(
      `${source}.scheduleOS holds other-source income this parser does not read (${rest.join(", ")}); check it on the portal`,
    );
  }
  const found =
    out.savingsInterest !== null ||
    out.depositInterest !== null ||
    out.dividend !== null ||
    out.rows.length > 0;
  return found ? out : null;
}

function readHouseProperty(
  r: Reader,
  source: "insights" | "form26as",
  section: Obj | null,
): PrefillHouseProperty | null {
  const path = `${source}.scheduleHP.propertyDetails`;
  const houses: PrefillHouse[] = r
    .rows(
      r.obj(section, "scheduleHP", `${source}.scheduleHP`),
      "propertyDetails",
      path,
    )
    .map((row, i) => ({
      type: str(row, "typeOfHP") ?? str(row, "ifLetOut"),
      grossRent: r.num(row, "grossRent", `${path}[${i}]`),
    }));
  const rent = r.num(section, "grossRent", source);
  if (rent && houses.every((h) => !h.grossRent)) {
    const [only] = houses;
    if (only && houses.length === 1) only.grossRent = rent;
    else if (!only) {
      houses.push({ type: str(section, "typeOfHP"), grossRent: rent });
    } else {
      r.warnings.push(
        `${source}.grossRent is not zero, but no house in ${path} carries the rent; check on the portal which house it belongs to`,
      );
    }
  }
  r.stale(section?.scheduleHP, `${source}.scheduleHP`);
  r.stale(section?.grossRent, `${source}.grossRent`);
  return houses.length > 0 ? { source, houses, netIncome: null } : null;
}

function readOtherTds(r: Reader, form26as: Obj | null): PrefillOtherTds[] {
  const out: PrefillOtherTds[] = [];
  const read = (
    rows: Obj[],
    path: string,
    id: (row: Obj) => string | null,
    name: (row: Obj) => string | null,
    gross: string[],
  ): void => {
    rows.forEach((row, i) => {
      const at = `${path}[${i}]`;
      const own = r.obj(
        row,
        "taxDeductCreditDtls",
        `${at}.taxDeductCreditDtls`,
      );
      const first = (from: Obj | null, keys: string[]): number | null => {
        for (const k of keys) {
          const v = r.num(from, k, at);
          if (v !== null) return v;
        }
        return null;
      };
      out.push({
        deductorId: id(row),
        deductor: name(row),
        grossAmount: first(row, gross),
        tdsDeducted:
          first(row, ["tdsDeducted", "totTDSOnAmtPaid"]) ??
          first(own, ["taxDeductedOwnHands"]),
        tdsClaimed:
          first(row, ["tdsClaimed", "claimOutOfTotTDSOnAmtPaid"]) ??
          first(own, ["taxClaimedOwnHands"]),
        tdsBroughtForward: first(row, ["broughtFwdTDSAmt"]),
        year: str(row, "deductedYr"),
        headOfIncome: str(row, "headOfIncome"),
      });
    });
  };

  const tds2 = r.obj(form26as, "tdsOnOthThanSals", "form26as.tdsOnOthThanSals");
  const party = (row: Obj): Obj | null => {
    const v = row.employerOrDeductorOrCollectDetl;
    return isObj(v) ? v : null;
  };
  const tds2Path = "form26as.tdsOnOthThanSals.tdSonOthThanSal";
  read(
    r.rows(tds2, "tdSonOthThanSal", tds2Path),
    tds2Path,
    (row) => str(row, "tanOfDeductor") ?? str(party(row), "tan"),
    (row) => str(party(row), "employerOrDeductorOrCollecterName"),
    ["grossAmount", "amtForTaxDeduct"],
  );
  // The real file carried this list empty, so its row layout is the 2021 one.
  r.stale(tds2?.tdSonOthThanSal, tds2Path);

  const tds3 = r.obj(form26as, "scheduleTDS3Dtls", "form26as.scheduleTDS3Dtls");
  const tds3Path = "form26as.scheduleTDS3Dtls.tds3Details";
  read(
    r.rows(tds3, "tds3Details", tds3Path),
    tds3Path,
    (row) => str(row, "panOfTenant") ?? str(row, "panTANofTenant"),
    (row) => str(row, "nameOfTenant"),
    ["grossAmount", "grsRcptToTaxDeduct"],
  );
  r.stale(tds3, "form26as.scheduleTDS3Dtls");
  return out;
}

function readEmployerDeductions(
  r: Reader,
  form24q: Obj | null,
): PrefillEmployerDeductions | null {
  if (!form24q) return null;
  const inc = r.obj(form24q, "incomeDeductions", "form24q.incomeDeductions");
  const viaPath = "form24q.usrDeductUndChapVIAType";
  const via = r.obj(form24q, "usrDeductUndChapVIAType", viaPath);
  const allowPath = "form24q.allwncExemptUs10DtlsType";
  const chapterVIA: Record<string, number> = {};
  for (const [key, value] of Object.entries(via ?? {})) {
    if (typeof value === "object" || key.endsWith("UsrType")) continue;
    const amount = r.num(via, key, viaPath);
    if (amount) chapterVIA[key.replace(/^section/, "")] = amount;
  }
  const at = "form24q.incomeDeductions";
  return {
    standardDeduction16ia: r.num(inc, "deductionUs16Ia", at),
    entertainmentAllowance16ii: r.num(inc, "entertainmentAlw16Ii", at),
    professionalTax16iii: r.num(inc, "professionalTaxUs16Iii", at),
    exemptAllowances: r
      .rows(form24q, "allwncExemptUs10DtlsType", allowPath)
      .map((row, i) => ({
        section: str(row, "salNatureDesc"),
        amount: r.num(row, "salOthAmount", `${allowPath}[${i}]`),
      })),
    chapterVIA,
    reliefSection89: r.num(
      r.obj(form24q, "taxComputation", "form24q.taxComputation"),
      "section89",
      "form24q.taxComputation",
    ),
  };
}

function readLosses(r: Reader, root: Obj): PrefillLossLot[] {
  const path = "scheduleCFL.carryFwdLossDetail";
  const cfl = r.obj(root, "scheduleCFL", "scheduleCFL");
  r.stale(cfl, "scheduleCFL");
  return r.rows(cfl, "carryFwdLossDetail", path).map((row, i) => {
    const losses: Record<string, number> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === "assessmentYear" || key === "dateOfFiling") continue;
      if (typeof value === "object") continue;
      const amount = r.num(row, key, `${path}[${i}]`);
      if (amount) losses[key] = amount;
    }
    return {
      assessmentYear: str(row, "assessmentYear"),
      filedOn: str(row, "dateOfFiling"),
      losses,
    };
  });
}

function readLastFiled(r: Reader, root: Obj): PrefillLastFiled | null {
  const last = r.obj(root, "lastFiledITR", "lastFiledITR");
  const status = r.obj(root, "filingStatus", "filingStatus");
  r.stale(last, "lastFiledITR");
  r.stale(status?.origRetFiledDate, "filingStatus.origRetFiledDate");
  r.stale(status?.receiptNo, "filingStatus.receiptNo");
  const out: PrefillLastFiled = {
    originalReturnFiledOn: str(status, "origRetFiledDate"),
    originalReturnReceiptNo: str(status, "receiptNo"),
    employerCategory: str(last, "employerCategory"),
    foreignAssetFlag: str(last, "assetOutIndiaFlag"),
    sections: Object.entries(last ?? {})
      .filter(([, v]) => typeof v === "object" && hasData(v))
      .map(([k]) => k),
  };
  return hasData(out) ? out : null;
}

/** The accounts sit in `addtnlBankDetails` lists; only how many there are
 * leaves this function. */
function countBankAccounts(r: Reader, root: Obj): number {
  return r
    .rows(root, "bankAccountDtls", "bankAccountDtls")
    .reduce(
      (n, row, i) =>
        n +
        r.rows(
          row,
          "addtnlBankDetails",
          `bankAccountDtls[${i}].addtnlBankDetails`,
        ).length,
      0,
    );
}

/** Figures the sources give for the same thing, kept only where they differ. */
function findDisagreements(
  salary: PrefillSalary[],
  salaryTds: PrefillSalaryTds[],
  other: PrefillOtherIncome[],
): PrefillDisagreement[] {
  const out: PrefillDisagreement[] = [];
  const check = (
    what: string,
    tan: string | null,
    figures: { source: PrefillSource; amount: number | null }[],
  ): void => {
    const given = figures.filter(
      (f): f is { source: PrefillSource; amount: number } => f.amount !== null,
    );
    if (new Set(given.map((f) => f.amount)).size > 1) {
      out.push({ what, tan, figures: given });
    }
  };

  check("salary total", null, [
    ...salary.map((s) => ({
      source: s.source,
      amount: s.total ? partsTotal(s.total) : null,
    })),
    {
      source: "form26as" as const,
      amount:
        salaryTds.length > 0 ? total(salaryTds.map((t) => t.income)) : null,
    },
  ]);

  const tans = new Set(
    [
      ...salary.flatMap((s) => s.employers.map((e) => e.tan)),
      ...salaryTds.map((t) => t.tan),
    ].filter((t): t is string => t !== null),
  );
  for (const tan of tans) {
    // An employer one source lists twice is compared on the sum of its rows.
    const of = (amounts: (number | null)[]): number | null =>
      amounts.length > 0 ? total(amounts) : null;
    check("salary from one employer", tan, [
      ...salary.map((s) => ({
        source: s.source,
        amount: of(s.employers.filter((e) => e.tan === tan).map(partsTotal)),
      })),
      {
        source: "form26as" as const,
        amount: of(salaryTds.filter((t) => t.tan === tan).map((t) => t.income)),
      },
    ]);
  }

  for (const [what, key] of [
    ["savings interest", "savingsInterest"],
    ["deposit interest", "depositInterest"],
    ["dividend", "dividend"],
  ] as const) {
    check(
      what,
      null,
      other.map((o) => ({ source: o.source, amount: o[key] })),
    );
  }
  return out;
}

function listUninterpreted(root: Obj): string[] {
  const out: string[] = [];
  for (const [section, value] of Object.entries(root)) {
    if (READ_SECTIONS.has(section) || !hasData(value)) continue;
    const parts = READ_PARTS[section];
    if (!parts || !isObj(value)) {
      out.push(section);
      continue;
    }
    for (const [key, v] of Object.entries(value)) {
      if (!parts.has(key) && hasData(v)) out.push(`${section}.${key}`);
    }
  }
  return out;
}

/** Parse the portal's pre-filled data JSON. Throws only when the text is not
 * that file at all; layout surprises land in `warnings`. */
export function parsePrefill(text: string): PrefillParsed {
  let root: unknown;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`this file is not JSON. ${HOW_TO_GET}`);
  }
  if (isObj(root) && isObj(root.ITR)) {
    throw new Error(
      "this is an income tax RETURN JSON (it starts with ITR), not the pre-filled data. Use check_return for a return; for parse_prefill, download the pre-filled data instead.",
    );
  }
  if (
    !isObj(root) ||
    !["personalInfo", "insights", "form26as", "form24q"].some((k) =>
      isObj((root as Obj)[k]),
    )
  ) {
    throw new Error(
      `this JSON has none of the pre-filled data sections (personalInfo, insights, form26as, form24q). ${HOW_TO_GET}`,
    );
  }

  const r = new Reader();
  const person = r.obj(root, "personalInfo", "personalInfo");
  const personName = r.obj(person, "assesseeName", "personalInfo.assesseeName");
  const insights = r.obj(root, "insights", "insights");
  const form24q = r.obj(root, "form24q", "form24q");
  const form26as = r.obj(root, "form26as", "form26as");

  const pan = str(person, "pan");
  if (!pan) r.warnings.push("personalInfo.pan is missing");

  const salary = [
    readSalary(r, "insights", insights),
    readSalary(r, "form24q", form24q),
  ].filter((s) => s !== null);

  const tds1Path = "form26as.tdsOnSalaries.tdsOnSalary";
  const salaryTds: PrefillSalaryTds[] = r
    .rows(
      r.obj(form26as, "tdsOnSalaries", "form26as.tdsOnSalaries"),
      "tdsOnSalary",
      tds1Path,
    )
    .map((row, i) => {
      const at = `${tds1Path}[${i}]`;
      const who = r.obj(
        row,
        "employerOrDeductorOrCollectDetl",
        `${at}.employerOrDeductorOrCollectDetl`,
      );
      return {
        tan: str(who, "tan"),
        employer: str(who, "employerOrDeductorOrCollecterName"),
        income: r.num(row, "incChrgSal", at),
        tds: r.num(row, "totalTDSSal", at),
      };
    });

  const otherTds = readOtherTds(r, form26as);

  const tcsPath = "form26as.scheduleTCS.tcs";
  const tcsSection = r.obj(form26as, "scheduleTCS", "form26as.scheduleTCS");
  r.stale(tcsSection?.tcs, tcsPath);
  const tcs: PrefillTcs[] = r.rows(tcsSection, "tcs", tcsPath).map((row, i) => {
    const at = `${tcsPath}[${i}]`;
    const who = r.obj(
      row,
      "employerOrDeductorOrCollectDetl",
      `${at}.employerOrDeductorOrCollectDetl`,
    );
    return {
      tan: str(who, "tan"),
      collector: str(who, "employerOrDeductorOrCollecterName"),
      tcsCollected:
        r.num(row, "totalTCS", at) ?? r.num(row, "amtTaxCollected", at),
      tcsClaimed: r.num(row, "amtTCSClaimedThisYear", at),
      year: str(row, "collectedYr"),
    };
  });

  const paidPath = "form26as.taxPayments.taxPayment";
  const paidSection = r.obj(form26as, "taxPayments", "form26as.taxPayments");
  r.stale(paidSection, "form26as.taxPayments");
  const payments: PrefillTaxPayment[] = r
    .rows(paidSection, "taxPayment", paidPath)
    .map((row, i) => ({
      bsrCode: str(row, "bsrCode"),
      date: str(row, "dateDep"),
      challanSerial: str(row, "srlNoOfChaln"),
      amount: r.num(row, "amt", `${paidPath}[${i}]`),
    }));

  const otherIncome = [
    readOtherIncome(r, "insights", insights),
    readOtherIncome(r, "form24q", form24q),
    readOtherIncome(r, "form26as", form26as),
  ].filter((o) => o !== null);

  const houseProperty = [
    readHouseProperty(r, "insights", insights),
    readHouseProperty(r, "form26as", form26as),
  ].filter((h) => h !== null);
  const employerHp = r.num(
    r.obj(form24q, "incomeDeductions", "form24q.incomeDeductions"),
    "totalIncomeOfHP",
    "form24q.incomeDeductions",
  );
  if (employerHp) {
    houseProperty.push({
      source: "form24q",
      houses: [],
      netIncome: employerHp,
    });
  }

  const itba = r.obj(root, "itba", "itba");
  r.stale(itba?.intrstFrmIncmTaxRefund, "itba.intrstFrmIncmTaxRefund");
  r.stale(root.otherSourceIncome, "otherSourceIncome");

  const employerDeductions = readEmployerDeductions(r, form24q);
  const broughtForwardLosses = readLosses(r, root);
  const lastFiledReturn = readLastFiled(r, root);

  const disagreements = findDisagreements(salary, salaryTds, otherIncome);
  if (disagreements.length > 0) {
    r.warnings.push(
      `the sources disagree on ${disagreements.length} figure(s), listed in disagreements (${[...new Set(disagreements.map((d) => d.what))].join(", ")}): check each against Form 16, the bank or the broker statement before filing`,
    );
  }
  if (r.from2021.size > 0) {
    r.warnings.push(
      `these sections were read with the field names of the 2021 pre-fill schema, which may have changed since: ${[...r.from2021].join(", ")}. Compare those figures with the portal`,
    );
  }

  return {
    taxpayer: {
      pan,
      name:
        [
          str(personName, "firstName"),
          str(personName, "middleName"),
          str(personName, "surNameOrOrgName"),
        ]
          .filter((n) => n !== null)
          .join(" ") || null,
      dob: str(person, "dob"),
      residentialStatus:
        str(
          r.obj(person, "filingStatus", "personalInfo.filingStatus"),
          "residentialStatus",
        ) ??
        str(r.obj(root, "filingStatus", "filingStatus"), "residentialStatus"),
    },
    salary,
    tdsOnSalary: { rows: salaryTds, total: total(salaryTds.map((t) => t.tds)) },
    tdsOnOtherIncome: {
      rows: otherTds,
      total: total(otherTds.map((t) => t.tdsDeducted)),
    },
    tcs: { rows: tcs, total: total(tcs.map((t) => t.tcsCollected)) },
    houseProperty,
    otherIncome,
    refundInterest: r.num(itba, "intrstFrmIncmTaxRefund", "itba"),
    unsourcedOtherIncome: r
      .rows(root, "otherSourceIncome", "otherSourceIncome")
      .map((row, i) => ({
        nature: str(row, "othSrcNatureDesc"),
        amount: r.num(row, "othSrcOthAmount", `otherSourceIncome[${i}]`),
      })),
    taxPayments: {
      rows: payments,
      total: total(payments.map((p) => p.amount)),
    },
    employerDeductions,
    broughtForwardLosses,
    lastFiledReturn,
    bankAccountCount: countBankAccounts(r, root),
    disagreements,
    uninterpretedSections: listUninterpreted(root),
    // A section reached from two places would report its surprise twice.
    warnings: [...new Set(r.warnings)],
  };
}
