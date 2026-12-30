import { extractTextItems, getDocumentProxy } from "unpdf";
import { DEFAULT_FY, loadRulePack } from "../engine/rulepack.js";
import { sumRupees } from "./form26as.js";

/** TRACES-format Form 16 (Part A and Part B) PDF parser.
 *
 * Both parts are ruled tables. Every Part B row has a marker ("1.", "(a)") at
 * the left margin, and the marker and the amount cells sit on the row's vertical
 * centre while a wrapped label sits above and below it. So a row is found by its
 * marker, named by the label lines nearest to it, and only amounts on the
 * marker's own baseline belong to it. Row letters and numbers move between
 * years, so rows are matched on label text, never on the marker.
 *
 * A figure that fails an arithmetic check is returned as null, with a warning. */

export class Form16Error extends Error {}

export interface Form16Header {
  certificateNo: string | null;
  lastUpdatedOn: string | null;
  employerName: string | null;
  deductorTan: string | null;
  deductorPan: string | null;
  employeePan: string | null;
  assessmentYear: string | null;
  periodFrom: string | null;
  periodTo: string | null;
}

export interface Form16Amounts {
  amountPaidCredited: number | null;
  taxDeducted: number | null;
  taxDeposited: number | null;
}

export interface Form16Quarter extends Form16Amounts {
  quarter: "Q1" | "Q2" | "Q3" | "Q4";
  receiptNo: string | null;
}

export interface Form16PartA extends Form16Header {
  quarters: Form16Quarter[];
  totals: Form16Amounts;
}

export interface Form16Deduction {
  gross: number | null;
  deductible: number | null;
}

export interface Form16PartB {
  /** Part B repeats the certificate header; it can differ from Part A's. */
  header: Form16Header;
  optingOutOf115BAC: boolean | null;
  grossSalary: {
    section17_1: number | null;
    section17_2: number | null;
    section17_3: number | null;
    total: number | null;
  };
  salaryFromOtherEmployers: number | null;
  exemptAllowances: {
    section10_5: number | null;
    section10_10: number | null;
    section10_10A: number | null;
    section10_10AA: number | null;
    section10_13A: number | null;
    section10_14: number | null;
    other: number | null;
    total: number | null;
  };
  standardDeduction16ia: number | null;
  entertainmentAllowance16ii: number | null;
  professionalTax16iii: number | null;
  totalDeductions16: number | null;
  incomeUnderSalaries: number | null;
  housePropertyReported: number | null;
  otherSourcesReported: number | null;
  grossTotalIncome: number | null;
  /** Keyed by section; a section the form has no row for is absent. */
  chapterVIA: Record<string, Form16Deduction>;
  chapterVIATotal: number | null;
  totalIncome: number | null;
  taxOnTotalIncome: number | null;
  rebate87A: number | null;
  surcharge: number | null;
  cess: number | null;
  taxPayable: number | null;
  relief89: number | null;
  netTaxPayable: number | null;
}

export interface Form16 {
  partA: Form16PartA | null;
  partB: Form16PartB | null;
  /** The `form16` item of ReconcileInput; null without a Part A TAN and total. */
  forReconcile: {
    tan: string;
    grossSalary?: number;
    tdsDeposited: number;
  } | null;
  checks: { name: string; ok: boolean }[];
  warnings: string[];
}

export interface Form16Options {
  password?: string | undefined;
  pan?: string | undefined;
  /** DDMMYYYY, separators allowed. */
  dob?: string | undefined;
}

interface Item {
  x: number;
  y: number;
  width: number;
  str: string;
}

interface Line {
  page: number;
  y: number;
  items: Item[];
  text: string;
}

interface Row {
  marker: Item;
  page: number;
  labelItems: Item[];
  amountItems: Item[];
  label: string;
  amounts: number[];
}

type Check = Form16["checks"][number];

// Geometry of the A4 TRACES table, in PDF points.
const MARKER_MAX_X = 50;
const AMOUNT_MIN_X = 300;
const SAME_BASELINE = 4;
const LABEL_REACH = 14;

const MARKER = /^(\([a-z]{1,3}\)|\d{1,2}\.{1,2}|A)$/;
const AMOUNT = /^-?\d[\d,]*\.\d{2}$/;
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const TAN = /^[A-Z]{4}\d{5}[A-Z]$/;
const DATE = /^\d{2}-[A-Z][a-z]{2}-\d{4}$/;

const PART_A_TITLE = /^PART ?A$/i;
const PART_B_TITLE = /^PART ?B(?: ?\(Annexure\))?$/i;

const toAmount = (s: string): number => Number(s.replace(/,/g, ""));

function passwordCandidates(pan: string, dob: string): string[] {
  const full = pan.trim().toUpperCase();
  const date = dob.replace(/[-/]/g, "");
  const first5 = full.slice(0, 5);
  return [
    first5 + date,
    first5.toLowerCase() + date,
    full + date,
    full.toLowerCase() + date,
    full.slice(-4) + date,
    full,
    full.toLowerCase(),
  ];
}

async function openPdf(data: Uint8Array, opts: Form16Options) {
  // pdf.js takes ownership of the buffer and rejects a Node Buffer, so each
  // attempt gets its own plain copy.
  const open = (password?: string) =>
    getDocumentProxy(new Uint8Array(data), {
      verbosity: 0,
      ...(password === undefined ? {} : { password }),
    });
  const isLocked = (e: unknown) =>
    e instanceof Error && e.name === "PasswordException";
  const unreadable = () =>
    new Form16Error(
      "the file is not a readable PDF. Download the Form 16 again and pass the PDF itself.",
    );

  try {
    return await open(opts.password);
  } catch (e) {
    if (!isLocked(e)) throw unreadable();
  }
  if (opts.password !== undefined) {
    throw new Form16Error(
      "the password did not open the PDF. The employer sets the Form 16 password: check the email it came with.",
    );
  }
  if (!opts.pan || !opts.dob) {
    throw new Form16Error(
      "the PDF is encrypted. Pass `password` (the employer sets it), or `pan` + `dob` (DDMMYYYY) to try the common conventions.",
    );
  }
  for (const candidate of passwordCandidates(opts.pan, opts.dob)) {
    try {
      return await open(candidate);
    } catch (e) {
      if (!isLocked(e)) throw unreadable();
    }
  }
  throw new Form16Error(
    "none of the common PAN / date of birth passwords opened the PDF. The employer sets the password: check their email and pass `password`.",
  );
}

/** Items that share a baseline, top to bottom, each line left to right. */
function toLines(items: Item[], page: number): Line[] {
  const groups: Item[][] = [];
  for (const item of [...items].sort((a, b) => b.y - a.y)) {
    const last = groups[groups.length - 1];
    if (last?.[0] && Math.abs(last[0].y - item.y) <= 2) last.push(item);
    else groups.push([item]);
  }
  return groups.map((group) => {
    group.sort((a, b) => a.x - b.x);
    return {
      page,
      y: group[0]?.y ?? 0,
      items: group,
      text: group
        .map((i) => i.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    };
  });
}

function readHeader(lines: Line[]): Form16Header {
  const match = (re: RegExp): string | null => {
    for (const line of lines) {
      const found = re.exec(line.text)?.[1];
      if (found) return found;
    }
    return null;
  };

  const tanLine = lines.find((l) => l.items.some((i) => TAN.test(i.str)));
  const tanItem = tanLine?.items.find((i) => TAN.test(i.str));
  const pans = tanLine?.items.filter((i) => PAN.test(i.str)) ?? [];

  const periodLine = lines.find(
    (l) => l.items.filter((i) => DATE.test(i.str)).length === 2,
  );
  const period = periodLine?.items.filter((i) => DATE.test(i.str)) ?? [];

  const ayHeading = lines.findIndex((l) => /Assessment Year/i.test(l.text));
  const assessmentYear =
    ayHeading < 0
      ? null
      : (lines
          .slice(ayHeading + 1)
          .flatMap((l) => l.items)
          .find((i) => /^20\d\d-\d\d$/.test(i.str))?.str ?? null);

  // The name is the first line of the left-hand address box.
  const nameHeading = lines.findIndex((l) =>
    /Name and address of the Employer/i.test(l.text),
  );
  const employee = lines[nameHeading]?.items.find((i) =>
    /Name and address of the Employee/i.test(i.str),
  );
  const rightColumn = employee?.x ?? AMOUNT_MIN_X;
  const employerName =
    nameHeading < 0
      ? null
      : (lines
          .slice(nameHeading + 1)
          .map((l) => l.items.filter((i) => i.x < rightColumn - 30))
          .find((left) => left.length > 0)
          ?.map((i) => i.str)
          .join(" ") ?? null);

  return {
    certificateNo: match(/Certificate No\.?\s*:?\s*([A-Z0-9]{5,10})\b/),
    lastUpdatedOn: match(/Last updated on\s*:?\s*(\d{2}-[A-Za-z]{3}-\d{4})/),
    employerName,
    deductorTan: tanItem?.str ?? null,
    deductorPan: pans.find((p) => tanItem && p.x < tanItem.x)?.str ?? null,
    employeePan: pans.find((p) => tanItem && p.x > tanItem.x)?.str ?? null,
    assessmentYear,
    periodFrom: period[0]?.str ?? null,
    periodTo: period[1]?.str ?? null,
  };
}

function warnMissingHeader(
  header: Form16Header,
  part: string,
  warnings: string[],
): void {
  const missing = Object.entries(header)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  if (missing.length > 0) {
    warnings.push(`${part}: header field(s) not found: ${missing.join(", ")}`);
  }
}

function parsePartA(
  lines: Line[],
  checks: Check[],
  warnings: string[],
): Form16PartA {
  const header = readHeader(lines);
  warnMissingHeader(header, "Part A", warnings);

  const none = (): Form16Amounts => ({
    amountPaidCredited: null,
    taxDeducted: null,
    taxDeposited: null,
  });
  // The three money columns, left to right. Fewer or more than three means the
  // columns cannot be told apart, so none of them is read.
  const threeColumns = (line: Line, what: string): Form16Amounts => {
    const [paid, deducted, deposited, extra] = line.items
      .filter((i) => AMOUNT.test(i.str))
      .map((i) => toAmount(i.str));
    if (deposited === undefined || extra !== undefined) {
      warnings.push(`Part A: ${what} does not have exactly three amounts`);
      return none();
    }
    return {
      amountPaidCredited: paid ?? null,
      taxDeducted: deducted ?? null,
      taxDeposited: deposited,
    };
  };

  const quarters: Form16Quarter[] = [];
  let lastQuarterLine = -1;
  for (const [index, line] of lines.entries()) {
    const quarter = line.items[0]?.str;
    if (
      quarter !== "Q1" &&
      quarter !== "Q2" &&
      quarter !== "Q3" &&
      quarter !== "Q4"
    ) {
      continue;
    }
    const receipt = line.items[1]?.str;
    quarters.push({
      quarter,
      receiptNo: receipt && !AMOUNT.test(receipt) ? receipt : null,
      ...threeColumns(line, `the ${quarter} row`),
    });
    lastQuarterLine = index;
  }
  if (quarters.length === 0) warnings.push("Part A: no quarter rows found");

  // The book-adjustment and challan tables below have "Total (Rs.)" rows too;
  // the summary's is the first one after the quarters.
  const totalLine = lines
    .slice(lastQuarterLine + 1)
    .find((l) => /^Total \(Rs\.?\)/i.test(l.text));
  let totals = none();
  if (totalLine) totals = threeColumns(totalLine, "the total row");
  else warnings.push("Part A: the total row was not found");

  for (const [column, label] of [
    ["amountPaidCredited", "amount paid/credited"],
    ["taxDeducted", "tax deducted"],
    ["taxDeposited", "tax deposited"],
  ] as const) {
    const total = totals[column];
    const parts = quarters.map((q) => q[column]);
    const read = parts.filter((v): v is number => v !== null);
    if (total === null || read.length === 0 || read.length < parts.length) {
      warnings.push(`Part A: ${label} is not cross-checked (figures missing)`);
      continue;
    }
    const ok = sumRupees(read) === total;
    checks.push({ name: `quarters add up to the total ${label}`, ok });
    if (!ok) {
      totals[column] = null;
      for (const q of quarters) q[column] = null;
      warnings.push(
        `Part A: the quarter rows do not add up to the total ${label}; those figures are set to null`,
      );
    }
  }

  return { ...header, quarters, totals };
}

function toRows(pages: { page: number; items: Item[] }[]): Row[] {
  const rows: Row[] = [];
  for (const { page, items } of pages) {
    const markers = items
      .filter((i) => i.x < MARKER_MAX_X && MARKER.test(i.str))
      .map((marker) => ({
        marker,
        page,
        labelItems: [] as Item[],
        amountItems: [] as Item[],
        label: "",
        amounts: [] as number[],
      }));
    for (const item of items) {
      let nearest: Row | undefined;
      let distance = Number.POSITIVE_INFINITY;
      for (const row of markers) {
        const d = Math.abs(row.marker.y - item.y);
        if (row.marker !== item && d < distance) {
          nearest = row;
          distance = d;
        }
      }
      if (!nearest || markers.some((r) => r.marker === item)) continue;
      if (AMOUNT.test(item.str) && item.x > AMOUNT_MIN_X) {
        if (distance <= SAME_BASELINE) nearest.amountItems.push(item);
      } else if (distance <= LABEL_REACH) {
        nearest.labelItems.push(item);
      }
    }
    for (const row of markers) {
      row.label = toLines(row.labelItems, page)
        .map((l) => l.text)
        .join(" ")
        .toLowerCase()
        .replace(/\s+\(/g, "(");
      row.amounts = row.amountItems
        .sort((a, b) => a.x - b.x)
        .map((i) => toAmount(i.str));
    }
    rows.push(...markers);
  }
  return rows;
}

const VIA_ROWS: [string, RegExp][] = [
  ["80C", /life insurance premia/],
  ["80CCC", /certain pension funds/],
  ["80CCD(1)", /contribution by taxpayer to pension/],
  ["80C+80CCC+80CCD(1)", /total deduction under section 80c, 80ccc/],
  ["80CCD(1B)", /section 80ccd\(1b\)/],
  ["80CCD(2)", /section 80ccd\(2\)/],
  ["80D", /health insurance premia/],
  ["80E", /section 80e(?![a-z])/],
  ["80CCH", /contribution by the employee to agnipath/],
  ["80CCH-centralGovt", /contribution by the central government/],
  ["80G", /section 80g(?![a-z])/],
  ["80TTA", /section 80tta/],
  ["other", /total of amount deductible under any other provision/],
];

// Line 11 adds these rows; 80C, 80CCC and 80CCD(1) enter through their total.
const VIA_PARTS_OF_TOTAL = new Set(["80C", "80CCC", "80CCD(1)"]);

function parsePartB(
  header: Form16Header,
  body: { page: number; items: Item[] }[],
  checks: Check[],
  warnings: string[],
): Form16PartB {
  const rows = toRows(body);
  const rowFor = (re: RegExp, field: string): Row | undefined => {
    const found = rows.filter((r) => re.test(r.label));
    if (found.length > 1) {
      warnings.push(
        `Part B: more than one row reads like ${field}; set to null`,
      );
      return undefined;
    }
    return found[0];
  };
  const one = (re: RegExp, field: string): number | null => {
    const row = rowFor(re, field);
    const [value, extra] = row?.amounts ?? [];
    if (value === undefined || extra !== undefined) {
      warnings.push(
        extra === undefined
          ? `Part B: ${field} not found`
          : `Part B: ${field} has more than one amount; set to null`,
      );
      return null;
    }
    return value;
  };

  const regimeRow = rowFor(
    /whether opting out of taxation/,
    "optingOutOf115BAC",
  );
  const answer = regimeRow?.labelItems
    .map((i) => i.str.trim().toLowerCase())
    .find((s) => s === "yes" || s === "no");
  if (!answer) warnings.push("Part B: optingOutOf115BAC not found");

  const b: Form16PartB = {
    header,
    optingOutOf115BAC: answer ? answer === "yes" : null,
    grossSalary: {
      section17_1: one(/section 17\(1\)/, "grossSalary.section17_1"),
      section17_2: one(/section 17\(2\)/, "grossSalary.section17_2"),
      section17_3: one(/section 17\(3\)/, "grossSalary.section17_3"),
      total: one(/^total$/, "grossSalary.total"),
    },
    salaryFromOtherEmployers: one(
      /salary received from other employer/,
      "salaryFromOtherEmployers",
    ),
    exemptAllowances: {
      section10_5: one(/section 10\(5\)/, "exemptAllowances.section10_5"),
      section10_10: one(/section 10\(10\)/, "exemptAllowances.section10_10"),
      section10_10A: one(/section 10\(10a\)/, "exemptAllowances.section10_10A"),
      section10_10AA: one(/\(10aa\)/, "exemptAllowances.section10_10AA"),
      section10_13A: one(/section 10\(13a\)/, "exemptAllowances.section10_13A"),
      section10_14: one(/section 10\(14\)/, "exemptAllowances.section10_14"),
      other: one(
        /total amount of any other exemption under section 10/,
        "exemptAllowances.other",
      ),
      total: one(
        /total amount of exemption claimed under section 10/,
        "exemptAllowances.total",
      ),
    },
    standardDeduction16ia: one(/section 16\(ia\)/, "standardDeduction16ia"),
    entertainmentAllowance16ii: one(
      /section 16\(ii\)/,
      "entertainmentAllowance16ii",
    ),
    professionalTax16iii: one(/section 16\(iii\)/, "professionalTax16iii"),
    totalDeductions16: one(
      /total amount of deductions under section 16/,
      "totalDeductions16",
    ),
    incomeUnderSalaries: one(
      /income chargeable under the head .?salaries/,
      "incomeUnderSalaries",
    ),
    housePropertyReported: one(
      /from house property reported/,
      "housePropertyReported",
    ),
    otherSourcesReported: one(
      /head other sources offered/,
      "otherSourcesReported",
    ),
    grossTotalIncome: one(/^gross total income/, "grossTotalIncome"),
    chapterVIA: {},
    chapterVIATotal: one(
      /aggregate of deductible amount under chapter vi/,
      "chapterVIATotal",
    ),
    totalIncome: one(/total taxable income/, "totalIncome"),
    taxOnTotalIncome: one(/tax on total income/, "taxOnTotalIncome"),
    rebate87A: one(/rebate under section 87a/, "rebate87A"),
    surcharge: one(/^surcharge/, "surcharge"),
    cess: one(/education cess/, "cess"),
    taxPayable: one(/^tax payable/, "taxPayable"),
    relief89: one(/relief under section 89/, "relief89"),
    netTaxPayable: one(/net tax payable/, "netTaxPayable"),
  };

  for (const [section, re] of VIA_ROWS) {
    const row = rowFor(re, `chapterVIA ${section}`);
    if (!row) continue;
    // Columns are gross, (qualifying,) deductible.
    const n = row.amounts.length;
    const complete = n === 2 || n === 3;
    if (!complete) {
      warnings.push(
        `Part B: the gross and deductible columns of ${section} cannot be told apart; set to null`,
      );
    }
    b.chapterVIA[section] = {
      gross: complete ? (row.amounts[0] ?? null) : null,
      deductible: complete ? (row.amounts[n - 1] ?? null) : null,
    };
  }

  // Form 12BAA credit (lines 19-20): the amount cell spans both rows, so it
  // sits between their markers rather than on either baseline.
  const baa = rows.filter((r) => /12baa/.test(r.label));
  const ys = baa.map((r) => r.marker.y);
  const credit12BAA = sumRupees(
    (body.find((p) => p.page === baa[0]?.page)?.items ?? [])
      .filter(
        (i) =>
          AMOUNT.test(i.str) &&
          i.x > AMOUNT_MIN_X &&
          i.y >= Math.min(...ys) - SAME_BASELINE &&
          i.y <= Math.max(...ys) + SAME_BASELINE,
      )
      .map((i) => toAmount(i.str)),
  );

  checkPartB(b, credit12BAA, checks, warnings);
  return b;
}

/** Every check is evaluated on the figures as read; only then are the figures of
 * a failed one nulled, so one bad cell cannot silently pass a later check. */
function checkPartB(
  b: Form16PartB,
  credit12BAA: number,
  checks: Check[],
  warnings: string[],
): void {
  const { income288A, taxPayable288B } = loadRulePack(DEFAULT_FY).rounding;
  const drop: (() => void)[] = [];

  /** `result` = sum of `plus` - sum of `minus`. A null among `optional` is a row
   * the form does not have and counts as nil; a null elsewhere skips the check. */
  const check = (
    name: string,
    result: number | null,
    terms: {
      plus: (number | null)[];
      minus?: (number | null)[];
      optional?: boolean;
      rounding?: number;
    },
    clear: () => void,
  ): void => {
    const all = [...terms.plus, ...(terms.minus ?? [])];
    const read = all.filter((v) => v !== null);
    const missing = terms.optional
      ? read.length === 0
      : read.length < all.length;
    if (result === null || missing) {
      warnings.push(`Part B: check "${name}" could not run (figures missing)`);
      return;
    }
    const value = sumRupees([
      ...terms.plus.map((v) => v ?? 0),
      ...(terms.minus ?? []).map((v) => -(v ?? 0)),
    ]);
    const ok = Math.abs(sumRupees([value, -result])) <= (terms.rounding ?? 0);
    checks.push({ name, ok });
    if (!ok) {
      drop.push(clear);
      warnings.push(
        `Part B: check "${name}" failed; its figures are set to null`,
      );
    }
  };

  const g = b.grossSalary;
  const e = b.exemptAllowances;

  check(
    "17(1) + 17(2) + 17(3) = total gross salary",
    g.total,
    { plus: [g.section17_1, g.section17_2, g.section17_3], optional: true },
    () => {
      g.section17_1 = g.section17_2 = g.section17_3 = g.total = null;
    },
  );
  check(
    "section 10 lines add up to the total exemption",
    e.total,
    {
      plus: [
        e.section10_5,
        e.section10_10,
        e.section10_10A,
        e.section10_10AA,
        e.section10_13A,
        e.section10_14,
        e.other,
      ],
      optional: true,
    },
    () => {
      for (const key of Object.keys(e) as (keyof typeof e)[]) e[key] = null;
    },
  );
  check(
    "16(ia) + 16(ii) + 16(iii) = total section 16 deductions",
    b.totalDeductions16,
    {
      plus: [
        b.standardDeduction16ia,
        b.entertainmentAllowance16ii,
        b.professionalTax16iii,
      ],
      optional: true,
    },
    () => {
      b.standardDeduction16ia = null;
      b.entertainmentAllowance16ii = null;
      b.professionalTax16iii = null;
      b.totalDeductions16 = null;
    },
  );
  check(
    "gross salary - exemptions - section 16 + other employers = income under salaries",
    b.incomeUnderSalaries,
    {
      plus: [g.total, b.salaryFromOtherEmployers ?? 0],
      minus: [e.total, b.totalDeductions16],
    },
    () => {
      g.total = null;
      e.total = null;
      b.totalDeductions16 = null;
      b.salaryFromOtherEmployers = null;
      b.incomeUnderSalaries = null;
    },
  );
  check(
    "income under salaries + house property + other sources = gross total income",
    b.grossTotalIncome,
    {
      plus: [
        b.incomeUnderSalaries,
        b.housePropertyReported,
        b.otherSourcesReported,
      ],
    },
    () => {
      b.incomeUnderSalaries = null;
      b.housePropertyReported = null;
      b.otherSourcesReported = null;
      b.grossTotalIncome = null;
    },
  );
  const rows = Object.entries(b.chapterVIA)
    .filter(([section]) => !VIA_PARTS_OF_TOTAL.has(section))
    .map(([, v]) => v.deductible);
  check(
    "Chapter VI-A rows add up to the aggregate",
    b.chapterVIATotal,
    { plus: rows, optional: true },
    () => {
      b.chapterVIATotal = null;
      for (const v of Object.values(b.chapterVIA)) {
        v.gross = null;
        v.deductible = null;
      }
    },
  );
  check(
    "gross total income - Chapter VI-A = total income",
    b.totalIncome,
    {
      plus: [b.grossTotalIncome],
      minus: [b.chapterVIATotal],
      rounding: income288A / 2,
    },
    () => {
      b.grossTotalIncome = null;
      b.chapterVIATotal = null;
      b.totalIncome = null;
    },
  );
  check(
    "tax + surcharge + cess - rebate 87A = tax payable",
    b.taxPayable,
    {
      plus: [b.taxOnTotalIncome, b.surcharge, b.cess],
      minus: [b.rebate87A],
      rounding: taxPayable288B / 2,
    },
    () => {
      b.taxOnTotalIncome = null;
      b.surcharge = null;
      b.cess = null;
      b.rebate87A = null;
      b.taxPayable = null;
    },
  );
  check(
    "tax payable - relief 89 - Form 12BAA credit = net tax payable",
    b.netTaxPayable,
    {
      plus: [b.taxPayable],
      minus: [b.relief89 ?? 0, credit12BAA],
      rounding: taxPayable288B / 2,
    },
    () => {
      b.taxPayable = null;
      b.relief89 = null;
      b.netTaxPayable = null;
    },
  );

  for (const clear of drop) clear();
}

export async function parseForm16(
  data: Uint8Array,
  opts: Form16Options = {},
): Promise<Form16> {
  const doc = await openPdf(data, opts);
  let pages: Item[][];
  try {
    pages = (await extractTextItems(doc)).items.map((items) =>
      items
        .map((i) => ({ x: i.x, y: i.y, width: i.width, str: i.str.trim() }))
        .filter((i) => i.str !== ""),
    );
  } finally {
    await doc.loadingTask.destroy();
  }

  const lines = pages.map((items, page) => toLines(items, page));
  const all = lines.flat();
  const has = (re: RegExp) => all.some((l) => re.test(l.text));
  const pagesTitled = (re: RegExp) =>
    lines.flatMap((page, i) => (page.some((l) => re.test(l.text)) ? [i] : []));

  if (all.length === 0) {
    throw new Form16Error(
      "the PDF has no text layer (a scan or a photo). Pass the Form 16 PDF your employer generated from TRACES.",
    );
  }
  const aPages = pagesTitled(PART_A_TITLE);
  const bPages = pagesTitled(PART_B_TITLE);
  const aStart = aPages[0];
  const bStart = bPages[0];
  if (!has(/^FORM NO\.? ?16$/i) || (aStart ?? bStart) === undefined) {
    if (has(/^FORM NO\.? ?130\b/i)) {
      throw new Form16Error(
        "this is Form No. 130 (Income-tax Act, 2025), which is not supported. This tool reads Form No. 16 only.",
      );
    }
    if (has(/^FORM NO\.? ?16 ?A\b/i)) {
      throw new Form16Error(
        "this is Form 16A (TDS on non-salary income). Pass the salary Form 16 (Part A / Part B); Form 16A TDS shows in Form 26AS, which parse_form26as reads.",
      );
    }
    if (has(/^FORM NO\.? ?12BA\b/i)) {
      throw new Form16Error(
        "this is Form 12BA (perquisites statement) on its own. Pass the Form 16 (Part A / Part B) PDF.",
      );
    }
    throw new Form16Error(
      "no FORM NO. 16 with a PART A or PART B heading found. Expected the TRACES-format Form 16 PDF from your employer.",
    );
  }

  const checks: Check[] = [];
  const warnings: string[] = [];
  if (aPages.length > 1 || bPages.length > 1) {
    warnings.push(
      "the PDF holds more than one Part A or Part B; only the first of each was read. Pass each certificate as its own file.",
    );
  }

  let partA: Form16PartA | null = null;
  if (aStart === undefined) {
    warnings.push(
      "no Part A in this PDF: TDS deposited is not known. Pass Part A (from TRACES) as well.",
    );
  } else {
    const end = bStart !== undefined && bStart > aStart ? bStart : lines.length;
    partA = parsePartA(lines.slice(aStart, end).flat(), checks, warnings);
  }

  let partB: Form16PartB | null = null;
  if (bStart === undefined) {
    warnings.push("no Part B in this PDF: salary details are not known.");
  } else {
    // Part B ends at its "Verification" block; the break-up tables and Form
    // 12BA after it number their rows the same way.
    const body: { page: number; items: Item[] }[] = [];
    for (let page = bStart; page < pages.length; page++) {
      if (lines[page]?.some((l) => /^FORM No\.? ?12BA\b/i.test(l.text))) break;
      const end = lines[page]?.find((l) => /^Verification$/i.test(l.text));
      body.push({
        page,
        items: (pages[page] ?? []).filter((i) => !end || i.y > end.y + 2),
      });
      if (end) break;
    }
    const header = readHeader(lines[bStart] ?? []);
    warnMissingHeader(header, "Part B", warnings);
    partB = parsePartB(header, body, checks, warnings);
  }

  // Part A and Part B of one download can still cover different employments.
  const differs: string[] = [];
  if (partA && partB) {
    for (const key of [
      "certificateNo",
      "deductorTan",
      "employeePan",
      "assessmentYear",
      "periodFrom",
      "periodTo",
    ] as const) {
      const a = partA[key];
      const b = partB.header[key];
      if (a !== null && b !== null && a !== b) differs.push(key);
    }
    if (differs.length > 0) {
      warnings.push(
        `Part A and Part B differ in: ${differs.join(", ")}. Part B salary is left out of forReconcile; check the employer issued matching parts.`,
      );
    }
  }

  const tan = partA?.deductorTan;
  const tdsDeposited = partA?.totals.taxDeposited;
  const grossSalary =
    differs.length === 0 ? partB?.grossSalary.total : undefined;
  const forReconcile =
    tan && typeof tdsDeposited === "number"
      ? {
          tan,
          tdsDeposited,
          ...(typeof grossSalary === "number" ? { grossSalary } : {}),
        }
      : null;

  return { partA, partB, forReconcile, checks, warnings };
}
