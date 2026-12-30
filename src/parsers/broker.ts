import readXlsxFile from "read-excel-file/node";
import { parseIsoDate } from "../engine/dates.js";
import { sumRupees } from "./form26as.js";

/** Parser for the capital-gains workbooks brokers hand out. Three layouts are
 * known, told apart by what is printed inside and never by the file name:
 * Groww "Capital Gains Statement for stocks", Groww mutual-fund "CAPITAL GAINS
 * STATEMENT FOR FY" and INDmoney "US Stocks" (which carries a ready Schedule
 * FA sheet). It normalises rows and checks them against the report's own
 * totals; what a lot IS for tax is decided in engine/capital-gains.ts. */

export type BrokerReportKind =
  | "growwStocks"
  | "growwMutualFunds"
  | "indmoneyUsStocks";

/** The part of the report a lot was printed in. */
export type LotSection = "intraday" | "shortTerm" | "longTerm" | "buyback";

/** What the report shows the asset to be. A hint, not a classification:
 * `fundUnit` is an INF ISIN in a stocks report, which does not say whether the
 * fund is equity-oriented. */
export type AssetClassHint =
  | "equityShare"
  | "fundUnit"
  | "equityFund"
  | "specifiedFund"
  | "otherFund"
  | "foreignShare"
  | "unknown";

export interface BrokerLot {
  /** Stable within one report: the kind and the spreadsheet row number. */
  id: string;
  broker: string;
  name: string;
  isin: string | null;
  /** Mutual-fund statements print a scheme code and no ISIN. */
  schemeCode: string | null;
  assetClass: AssetClassHint;
  section: LotSection;
  quantity: number;
  /** ISO dates; null when the cell was not a date this parser reads. */
  buyDate: string | null;
  sellDate: string | null;
  /** Rupees. For US stocks, as the report converted them. */
  buyValue: number;
  sellValue: number;
  /** Charges the report ties to this lot; null when it prints none per lot. */
  expenses: number | null;
  reportedGain: number;
  /** NAV or price per unit on 31 January 2018, where the report prints one. It
   * is printed for later purchases too, so it does not mean the lot is
   * grandfathered. */
  fmv31Jan2018: number | null;
}

export interface SummaryLine {
  label: string;
  amount: number;
}

/** One lump for every trade in the report, buys and sells together. */
export interface ReportCharges {
  items: SummaryLine[];
  total: number;
  /** The securities transaction tax inside `total`. */
  stt: number;
}

export interface ReportCheck {
  check: string;
  /** The figure the report prints. */
  reported: number;
  /** The same figure from the rows. */
  computed: number;
  ok: boolean;
}

/** INDmoney's Schedule FA rows as printed, in rupees. */
export interface ReportedCustodialRow {
  countryName: string;
  countryCode: string;
  institutionName: string;
  institutionAddress: string;
  zipCode: string;
  accountNumber: string;
  status: string;
  openDate: string | null;
  peakBalance: number | null;
  closingBalance: number | null;
  natureOfAmount: string | null;
  grossAmount: number | null;
}

export interface ReportedEquityRow {
  countryName: string;
  countryCode: string;
  entityName: string;
  entityAddress: string;
  zipCode: string;
  natureOfEntity: string;
  acquiredOn: string | null;
  initialValue: number | null;
  peakValue: number | null;
  closingValue: number | null;
  grossPaid: number | null;
  grossProceeds: number | null;
}

export interface ReportedScheduleFa {
  /** The "Report as on Date" of the sheet, ISO. */
  asOn: string | null;
  custodialAccounts: ReportedCustodialRow[];
  equityInterests: ReportedEquityRow[];
}

export interface BrokerReport {
  kind: BrokerReportKind;
  broker: string;
  /** The period the report says it covers, ISO dates. */
  periodFrom: string | null;
  periodTo: string | null;
  lots: BrokerLot[];
  /** The report's own totals, labelled as printed. */
  summary: SummaryLine[];
  charges: ReportCharges | null;
  checks: ReportCheck[];
  scheduleFa: ReportedScheduleFa | null;
  warnings: string[];
}

/** A cell as read-excel-file returns it. */
export type Cell = unknown;
export interface WorkbookSheet {
  sheet: string;
  data: Cell[][];
}

export const SUPPORTED_BROKER_REPORTS = [
  'Groww "Capital Gains Statement for stocks" (xlsx)',
  'Groww mutual funds "Capital Gains Statement for FY" (xlsx)',
  'INDmoney US stocks tax report with the "US Stocks" sheet (xlsx)',
];

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** Read a report date: a spreadsheet date, `YYYY-MM-DD`, `DD-MM-YYYY` (Groww
 * stocks) or `31st December, 2025` (INDmoney). Anything else, an impossible
 * date included, is null: a guess at day/month order would move a lot between
 * short and long term. */
export function parseReportDate(value: Cell): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : value.toISOString().slice(0, 10);
  }
  if (typeof value !== "string") return null;
  const s = value.trim();
  let iso = s;
  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s);
  const long = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+),? (\d{4})$/.exec(s);
  if (dmy) {
    iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  } else if (long) {
    const month = MONTHS.indexOf((long[2] ?? "").toLowerCase()) + 1;
    iso = `${long[3]}-${String(month).padStart(2, "0")}-${(long[1] ?? "").padStart(2, "0")}`;
  }
  return parseIsoDate(iso) ? iso : null;
}

function text(cell: Cell): string {
  return typeof cell === "string" || typeof cell === "number"
    ? String(cell).trim()
    : "";
}

/** A number, or a string that is nothing but one ("1,234.50"). */
function number(cell: Cell): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell !== "string") return null;
  const s = cell.trim().replace(/,/g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

function isBlank(row: Cell[]): boolean {
  return row.every((c) => c === null || c === undefined || c === "");
}

/** Column of each wanted heading, or null when one is missing. */
function columns<K extends string>(
  row: Cell[],
  wanted: Record<K, string>,
): Record<K, number> | null {
  const heads = row.map((c) => text(c).toLowerCase());
  const out = {} as Record<K, number>;
  for (const key of Object.keys(wanted) as K[]) {
    const at = heads.indexOf(wanted[key].toLowerCase());
    if (at === -1) return null;
    out[key] = at;
  }
  return out;
}

/** Rows are rounded to the paisa one by one, so a total may be off by up to a
 * paisa a row and no more. */
function check(
  name: string,
  reported: number | null,
  values: number[],
): ReportCheck[] {
  if (reported === null) return [];
  const computed = sumRupees(values);
  const tolerance = 0.01 * Math.max(1, values.length);
  return [
    {
      check: name,
      reported: sumRupees([reported]),
      computed,
      ok: Math.abs(reported - computed) <= tolerance + 1e-6,
    },
  ];
}

function finish(report: BrokerReport): BrokerReport {
  const { warnings, checks, lots } = report;
  for (const c of checks) {
    if (!c.ok) {
      warnings.push(
        `check failed: ${c.check}. The rows read do not add up to the report's own figure, so do not use the lots until the difference is explained`,
      );
    }
  }
  const undated = lots.filter((l) => !l.buyDate || !l.sellDate);
  if (undated.length > 0) {
    warnings.push(
      `${undated.length} lot(s) have a buy or sell date in a format this parser does not read (row ids: ${undated.map((l) => l.id).join(", ")}); they cannot be classified until the date is given`,
    );
  }
  if (lots.length === 0) {
    warnings.push(
      "no sale rows found: either nothing was sold in the period or the layout changed. Compare with the report's summary",
    );
  }
  return report;
}

const STOCKS_TITLE_RE =
  /^Capital Gains Statement for stocks from (.+) to (.+)$/i;
const MF_TITLE_RE = /^CAPITAL GAINS STATEMENT FOR FY (\d{4})-(\d{2})$/i;

function findCell(rows: Cell[][], re: RegExp): RegExpExecArray | null {
  for (const row of rows) {
    for (const cell of row) {
      const m = typeof cell === "string" ? re.exec(cell.trim()) : null;
      if (m) return m;
    }
  }
  return null;
}

const STOCK_SECTIONS: Record<string, LotSection> = {
  "intraday trades": "intraday",
  "short term trades": "shortTerm",
  "long term trades": "longTerm",
  "buyback trades": "buyback",
};

const STOCK_COLUMNS = {
  name: "Stock name",
  isin: "ISIN",
  quantity: "Quantity",
  buyDate: "Buy date",
  buyValue: "Buy value",
  sellDate: "Sell date",
  sellValue: "Sell value",
  gain: "Realised P&L",
};

/** Characters 8 and 9 of an INE ISIN are the security type; 01 is an equity
 * share. Bonds, preference shares and trust units stay `unknown` for the
 * caller to confirm. */
const EQUITY_SHARE_ISIN_RE = /^INE[0-9A-Z]{4}01[0-9A-Z]{2}\d$/;

function stockHint(isin: string): AssetClassHint {
  if (EQUITY_SHARE_ISIN_RE.test(isin)) return "equityShare";
  return isin.startsWith("INF") ? "fundUnit" : "unknown";
}

function parseGrowwStocks(
  rows: Cell[][],
  title: RegExpExecArray,
): BrokerReport {
  const warnings: string[] = [];
  const lots: BrokerLot[] = [];
  const summary: SummaryLine[] = [];
  const chargeItems: SummaryLine[] = [];
  let chargesTotal: number | null = null;
  let block = "";
  let section: LotSection | null = null;
  let cols: Record<keyof typeof STOCK_COLUMNS, number> | null = null;

  for (const [i, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const label = text(row[0]);
    const single = isBlank(row.slice(1));
    if (single && / trades$/i.test(label)) {
      section = STOCK_SECTIONS[label.toLowerCase()] ?? null;
      cols = null;
      block = "trades";
      if (!section && !/^realised trades$/i.test(label)) {
        warnings.push(
          `row ${i + 1} starts a section this parser does not know; its rows were not read`,
        );
      }
      continue;
    }
    if (single) {
      block = /^disclaimer/i.test(label) ? "end" : label.toLowerCase();
      if (block === "end") break;
      continue;
    }
    if (block !== "trades") {
      const amount = number(row[1]);
      if (amount === null) continue;
      if (block !== "charges") {
        // The client code sits above every block: it is not a figure.
        if (block !== "") {
          summary.push({
            label: block === "turnover" ? `Turnover: ${label}` : label,
            amount,
          });
        }
      } else if (/^total$/i.test(label)) chargesTotal = amount;
      else chargeItems.push({ label, amount });
      continue;
    }
    if (!section) continue;
    if (!cols) {
      cols = columns(row, STOCK_COLUMNS);
      if (!cols) {
        warnings.push(
          `row ${i + 1}: expected the column headings of the ${section} section (Stock name, ISIN, Quantity, ...); the section was not read`,
        );
        section = null;
      }
      continue;
    }
    const quantity = number(row[cols.quantity]);
    const buyValue = number(row[cols.buyValue]);
    const sellValue = number(row[cols.sellValue]);
    const gain = number(row[cols.gain]);
    if (
      quantity === null ||
      buyValue === null ||
      sellValue === null ||
      gain === null
    ) {
      warnings.push(
        `row ${i + 1} of the ${section} section has no readable quantity, value or P&L and was skipped`,
      );
      continue;
    }
    const isin = text(row[cols.isin]).toUpperCase();
    lots.push({
      id: `growwStocks:${i + 1}`,
      broker: "Groww",
      name: text(row[cols.name]),
      isin: isin || null,
      schemeCode: null,
      assetClass: stockHint(isin),
      section,
      quantity,
      buyDate: parseReportDate(row[cols.buyDate]),
      sellDate: parseReportDate(row[cols.sellDate]),
      buyValue: sumRupees([buyValue]),
      sellValue: sumRupees([sellValue]),
      expenses: null,
      reportedGain: sumRupees([gain]),
      fmv31Jan2018: null,
    });
  }

  const line = (label: string) =>
    summary.find((s) => s.label === label)?.amount ?? null;
  const gains = (s: LotSection) =>
    lots.filter((l) => l.section === s).map((l) => l.reportedGain);
  const checks = [
    ...check("Intraday P&L", line("Intraday P&L"), gains("intraday")),
    ...check("Short Term P&L", line("Short Term P&L"), gains("shortTerm")),
    ...check("Long Term P&L", line("Long Term P&L"), gains("longTerm")),
    ...check("Buyback P&L", line("Buyback P&L"), gains("buyback")),
    ...check(
      "charges total",
      chargesTotal,
      chargeItems.map((c) => c.amount),
    ),
    ...lotChecks(lots),
  ];
  for (const label of ["Intraday P&L", "Short Term P&L", "Long Term P&L"]) {
    if (line(label) === null) {
      warnings.push(
        `the summary line "${label}" was not found, so its section could not be checked against it`,
      );
    }
  }
  return finish({
    kind: "growwStocks",
    broker: "Groww",
    periodFrom: parseReportDate(title[1]),
    periodTo: parseReportDate(title[2]),
    lots,
    summary,
    charges:
      chargesTotal === null
        ? null
        : {
            items: chargeItems,
            total: chargesTotal,
            stt: sumRupees(
              chargeItems.filter((c) => c.label === "STT").map((c) => c.amount),
            ),
          },
    checks,
    scheduleFa: null,
    warnings,
  });
}

/** Sale value less cost less the lot's own expenses against the printed gain,
 * over all lots: one check, so a shifted column cannot pass unseen. */
function lotChecks(lots: BrokerLot[]): ReportCheck[] {
  if (lots.length === 0) return [];
  const off = lots.filter(
    (l) =>
      Math.abs(l.sellValue - l.buyValue - (l.expenses ?? 0) - l.reportedGain) >
      0.03,
  );
  return [
    {
      check: "rows where sale value less cost equals the printed gain",
      reported: lots.length,
      computed: lots.length - off.length,
      ok: off.length === 0,
    },
  ];
}

const MF_COLUMNS = {
  name: "Scheme Name",
  code: "Scheme Code",
  quantity: "Matched Quantity",
  buyDate: "Purchase Date",
  buyPrice: "Purchase Price",
  sellDate: "Redeem Date",
  sellPrice: "Redeem Price",
  fmv: "Grandfathered Nav",
  short: "Short Term-Capital Gain",
  long: "Long Term-Capital Gain",
};

/** Groww's own category names. "Specified" is its label for a s.50AA fund. */
const MF_CATEGORIES: { label: string; hint: AssetClassHint }[] = [
  { label: "Equity", hint: "equityFund" },
  { label: "Debt (Specified - Other than Equity)", hint: "specifiedFund" },
  { label: "Debt (Unspecified - Other than Equity)", hint: "otherFund" },
];

function parseGrowwMutualFunds(
  rows: Cell[][],
  title: RegExpExecArray,
): BrokerReport {
  const warnings: string[] = [];
  const summary: SummaryLine[] = [];
  const lots: BrokerLot[] = [];
  let summaryCols: { label: number; short: number; long: number } | null = null;
  let category: (typeof MF_CATEGORIES)[number] | null = null;
  let cols: Record<keyof typeof MF_COLUMNS, number> | null = null;

  for (const [i, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const label = text(row[0]);
    const head = columns(row, {
      label: "Asset Class / Category",
      short: "Taxable Short Term",
      long: "Taxable Long Term",
    });
    if (head) {
      summaryCols = head;
      continue;
    }
    if (isBlank(row.slice(1)) && / Category$/.test(label)) {
      const name = label.replace(/ Category$/, "");
      category = MF_CATEGORIES.find((c) => c.label === name) ?? null;
      summaryCols = null;
      cols = null;
      if (!category) {
        warnings.push(
          `row ${i + 1} starts a fund category this parser does not know; its rows were not read`,
        );
      }
      continue;
    }
    if (/^note:?$/i.test(label)) break;
    if (summaryCols) {
      const short = number(row[summaryCols.short]);
      const long = number(row[summaryCols.long]);
      const name = text(row[summaryCols.label]);
      if (name && short !== null && long !== null) {
        summary.push({ label: `${name}: Short Term`, amount: short });
        summary.push({ label: `${name}: Long Term`, amount: long });
      }
      continue;
    }
    if (!category) continue;
    if (!cols) {
      cols = columns(row, MF_COLUMNS);
      if (!cols) {
        warnings.push(
          `row ${i + 1}: expected the fund column headings (Scheme Name, Matched Quantity, ...); the category was not read`,
        );
        category = null;
      }
      continue;
    }
    const quantity = number(row[cols.quantity]);
    const buyPrice = number(row[cols.buyPrice]);
    const sellPrice = number(row[cols.sellPrice]);
    const short = number(row[cols.short]) ?? 0;
    const long = number(row[cols.long]) ?? 0;
    if (quantity === null || buyPrice === null || sellPrice === null) {
      warnings.push(
        `row ${i + 1} has no readable quantity or price and was skipped`,
      );
      continue;
    }
    const fmv = number(row[cols.fmv]);
    lots.push({
      id: `growwMutualFunds:${i + 1}`,
      broker: "Groww",
      name: text(row[cols.name]),
      isin: null,
      schemeCode: text(row[cols.code]) || null,
      assetClass: category.hint,
      section: long !== 0 ? "longTerm" : "shortTerm",
      quantity,
      buyDate: parseReportDate(row[cols.buyDate]),
      sellDate: parseReportDate(row[cols.sellDate]),
      buyValue: sumRupees([quantity * buyPrice]),
      sellValue: sumRupees([quantity * sellPrice]),
      expenses: null,
      reportedGain: sumRupees([short + long]),
      fmv31Jan2018: fmv !== null && fmv > 0 ? fmv : null,
    });
  }

  const checks = MF_CATEGORIES.flatMap((c) =>
    (["shortTerm", "longTerm"] as const).flatMap((s) => {
      const label = `${c.label}: ${s === "shortTerm" ? "Short Term" : "Long Term"}`;
      return check(
        label,
        summary.find((l) => l.label === label)?.amount ?? null,
        lots
          .filter((l) => l.assetClass === c.hint && l.section === s)
          .map((l) => l.reportedGain),
      );
    }),
  );
  if (checks.length === 0) {
    warnings.push(
      "the summary by category was not found, so the rows could not be checked against it",
    );
  }
  const start = Number(title[1]);
  return finish({
    kind: "growwMutualFunds",
    broker: "Groww",
    periodFrom: `${start}-04-01`,
    periodTo: `${start + 1}-03-31`,
    lots,
    summary,
    charges: null,
    checks: [...checks, ...lotChecks(lots)],
    scheduleFa: null,
    warnings,
  });
}

function parseIndmoney(sheets: WorkbookSheet[]): BrokerReport {
  const rows = sheets.find((s) => s.sheet === "US Stocks")?.data ?? [];
  const warnings: string[] = [];
  const summary: SummaryLine[] = [];
  const lots: BrokerLot[] = [];
  let fy: string | null = null;
  let inSummary = false;
  let section: LotSection | null = null;
  let payments: string | null = null;
  const notRead = new Set<string>();
  let cols: Record<
    "sell" | "buy" | "quantity" | "inr" | "expense" | "gain",
    number
  > | null = null;
  const totals: Partial<Record<LotSection, number>> = {};

  for (const [i, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const label = text(row[0]);
    if (/^financial year:?$/i.test(label)) fy = text(row[1]);
    if (/^us stocks summary$/i.test(label)) inSummary = true;
    else if (/^quarterly break/i.test(label)) inSummary = false;
    if (inSummary) {
      const amount = number(row[1]) ?? number(row[2]);
      if (amount !== null) {
        summary.push({ label: label.replace(/^- /, ""), amount });
      }
      continue;
    }
    if (/^(short|long)-term \(/i.test(label)) {
      section = /^short/i.test(label) ? "shortTerm" : "longTerm";
      payments = null;
      cols = null;
      continue;
    }
    const paid = /^(dividend|interest) \(/i.exec(label)?.[1];
    if (paid) {
      section = null;
      payments = paid.toLowerCase();
      continue;
    }
    if (!section) {
      if (payments && /^total$/i.test(label)) payments = null;
      else if (payments && row.some((c) => (number(c) ?? 0) !== 0)) {
        notRead.add(payments);
      }
      continue;
    }
    if (/^name of stock$/i.test(label)) {
      // Each of these heads two columns, the sale side first (the row below
      // names them), so the purchase side is the next column.
      cols = columns(row, {
        sell: "Sell date",
        buy: "Purchase date",
        quantity: "Qty sold",
        inr: "Total (in INR)",
        expense: "Expense (in INR)",
        gain: "Taxable Gains/Losses",
      });
      if (!cols) {
        warnings.push(
          `row ${i + 1}: the columns of the ${section} section are not the ones this parser knows; the section was not read`,
        );
        section = null;
      }
      continue;
    }
    if (!cols || !label || /^(gains|losses|-)$/i.test(label)) continue;
    const gain = number(row[cols.gain]);
    if (/^total$/i.test(label)) {
      if (gain !== null) totals[section] = gain;
      section = null;
      continue;
    }
    const quantity = number(row[cols.quantity]);
    const sellValue = number(row[cols.inr]);
    const buyValue = number(row[cols.inr + 1]);
    if (
      quantity === null ||
      sellValue === null ||
      buyValue === null ||
      gain === null
    ) {
      warnings.push(
        `row ${i + 1} of the ${section} section has no readable quantity, rupee value or gain and was skipped`,
      );
      continue;
    }
    lots.push({
      id: `indmoneyUsStocks:${i + 1}`,
      broker: "INDmoney",
      name: label,
      isin: null,
      schemeCode: null,
      assetClass: "foreignShare",
      section,
      quantity,
      buyDate: parseReportDate(row[cols.buy]),
      sellDate: parseReportDate(row[cols.sell]),
      buyValue: sumRupees([buyValue]),
      sellValue: sumRupees([sellValue]),
      expenses: sumRupees([
        number(row[cols.expense]) ?? 0,
        number(row[cols.expense + 1]) ?? 0,
      ]),
      reportedGain: sumRupees([gain]),
      fmv31Jan2018: null,
    });
  }

  const gains = (s: LotSection) =>
    lots.filter((l) => l.section === s).map((l) => l.reportedGain);
  const line = (label: string) =>
    summary.find((s) => s.label === label)?.amount ?? null;
  const checks = [
    ...check("Short-term summary", line("Short-term"), gains("shortTerm")),
    ...check("Long-term summary", line("Long-term"), gains("longTerm")),
    ...check(
      "Short-term section total",
      totals.shortTerm ?? null,
      gains("shortTerm"),
    ),
    ...check(
      "Long-term section total",
      totals.longTerm ?? null,
      gains("longTerm"),
    ),
    ...lotChecks(lots),
  ];
  if (line("Short-term") === null || line("Long-term") === null) {
    warnings.push(
      "the US Stocks Summary lines were not found, so the sale rows could not be checked against them",
    );
  }
  if (notRead.size > 0) {
    warnings.push(
      `the report also lists ${[...notRead].join(" and ")} from US stocks, which this parser does not read. It is income from other sources (Schedule OS), and tax withheld abroad is claimed through Schedule FSI and TR`,
    );
  }
  warnings.push(
    "INDmoney converts sale and cost to rupees at the rates of the trade dates. The rupee figures here are the report's and were not recomputed: check that the income-tax rules want those dates' rates before you file",
  );
  const m = /^(\d{4})-\d{2}$/.exec(fy ?? "");
  const start = m ? Number(m[1]) : null;
  const fa = sheets.find((s) => s.sheet === "Schedule FA");
  if (!fa) {
    warnings.push("the workbook has no Schedule FA sheet");
  }
  return finish({
    kind: "indmoneyUsStocks",
    broker: "INDmoney",
    periodFrom: start === null ? null : `${start}-04-01`,
    periodTo: start === null ? null : `${start + 1}-03-31`,
    lots,
    summary,
    charges: null,
    checks,
    scheduleFa: fa ? parseIndmoneyScheduleFa(fa.data, warnings) : null,
    warnings,
  });
}

const FA_A2_COLUMNS = {
  country: "Country Name",
  code: "Country Code",
  name: "Name of financial institution",
  address: "Address of financial institution",
  zip: "ZIP Code",
  account: "Account Number",
  status: "Status",
  opened: "Account Opening date",
  peak: "Peak Balance During the Period",
  closing: "Closing Balance",
  gross: "Gross amount paid/credited to the account during the period",
};

const FA_A3_COLUMNS = {
  country: "Country Name",
  code: "Country Code",
  name: "Name of the entity",
  address: "Address of the entity",
  zip: "ZIP Code",
  nature: "Nature of entity",
  acquired: "Date of acquiring interest",
  initial: "Initial value of investment",
  peak: "Peak value of investment",
  closing: "Closing Balance",
  paid: "Total gross amount paid/credited to the holding during the period",
  proceeds:
    "Total gross proceeds from sale or redemption of investment during the period",
};

function parseIndmoneyScheduleFa(
  rows: Cell[][],
  warnings: string[],
): ReportedScheduleFa {
  const out: ReportedScheduleFa = {
    asOn: null,
    custodialAccounts: [],
    equityInterests: [],
  };
  let a2: Record<keyof typeof FA_A2_COLUMNS, number> | null = null;
  let a3: Record<keyof typeof FA_A3_COLUMNS, number> | null = null;

  for (const [i, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const label = text(row[0]);
    if (/^report as on date:?$/i.test(label)) {
      out.asOn = parseReportDate(row[1]);
      continue;
    }
    if (/^disclaimer/i.test(label)) break;
    const equityHead = columns(row, FA_A3_COLUMNS);
    const custodialHead = columns(row, FA_A2_COLUMNS);
    if (equityHead || custodialHead) {
      a3 = equityHead;
      a2 = custodialHead;
      continue;
    }
    if (!label || label === "-" || isBlank(row.slice(1))) continue;
    if (a2) {
      const nature = text(row[a2.gross]);
      out.custodialAccounts.push({
        countryName: label,
        countryCode: text(row[a2.code]),
        institutionName: text(row[a2.name]),
        institutionAddress: text(row[a2.address]),
        zipCode: text(row[a2.zip]),
        accountNumber: text(row[a2.account]),
        status: text(row[a2.status]),
        openDate: parseReportDate(row[a2.opened]),
        peakBalance: number(row[a2.peak]),
        closingBalance: number(row[a2.closing]),
        natureOfAmount: nature && nature !== "-" ? nature : null,
        grossAmount: number(row[a2.gross + 1]),
      });
    } else if (a3) {
      out.equityInterests.push({
        countryName: label,
        countryCode: text(row[a3.code]),
        entityName: text(row[a3.name]),
        entityAddress: text(row[a3.address]),
        zipCode: text(row[a3.zip]),
        natureOfEntity: text(row[a3.nature]),
        acquiredOn: parseReportDate(row[a3.acquired]),
        initialValue: number(row[a3.initial]),
        peakValue: number(row[a3.peak]),
        closingValue: number(row[a3.closing]),
        grossPaid: number(row[a3.paid]),
        grossProceeds: number(row[a3.proceeds]),
      });
    } else if (row.filter((c) => text(c) !== "").length > 3) {
      warnings.push(
        `Schedule FA row ${i + 1} stands under no heading this parser knows and was not read`,
      );
    }
  }
  if (out.custodialAccounts.length + out.equityInterests.length > 0) {
    warnings.push(
      "the Schedule FA rows are INDmoney's own and are not checked here. Its country and address columns can be wrong: it lists an ADR under the United States although the entity is in another country",
    );
  }
  return out;
}

/** Recognise and parse a workbook already read into rows. Throws only when it
 * is none of the supported reports. */
export function parseBrokerSheets(sheets: WorkbookSheet[]): BrokerReport {
  if (
    sheets.some(
      (s) =>
        s.sheet === "US Stocks" && findCell(s.data, /^US Stocks Summary$/i),
    )
  ) {
    return parseIndmoney(sheets);
  }
  for (const { data } of sheets) {
    const stocks = findCell(data, STOCKS_TITLE_RE);
    if (stocks) return parseGrowwStocks(data, stocks);
    const funds = findCell(data, MF_TITLE_RE);
    if (funds && data.some((r) => columns(r, MF_COLUMNS))) {
      return parseGrowwMutualFunds(data, funds);
    }
  }
  throw new Error(
    `this workbook is not a broker report this tool reads. Supported: ${SUPPORTED_BROKER_REPORTS.join("; ")}. Download one of those, unedited, and pass its path`,
  );
}

/** Open an .xlsx and parse it. */
export async function parseBrokerReport(xlsx: Buffer): Promise<BrokerReport> {
  let sheets: WorkbookSheet[];
  try {
    sheets = await readXlsxFile(xlsx);
  } catch {
    throw new Error(
      "could not open the file as an .xlsx workbook. Download the report again as Excel (not PDF or .xls), and remove any password first",
    );
  }
  return parseBrokerSheets(sheets);
}
