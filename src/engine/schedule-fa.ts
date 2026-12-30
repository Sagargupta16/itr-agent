import type { ReportedScheduleFa } from "../parsers/broker.js";
import { sumRupees } from "../parsers/form26as.js";
import { parseIsoDate } from "./dates.js";
import type { RulePack } from "./rulepack.js";

/** Schedule FA tables A2 (foreign custodial accounts) and A3 (foreign equity
 * and debt interest), in the schema's own field names. The schedule runs on
 * the CALENDAR year ending inside the FY: FY 2025-26 reports what was held at
 * any time from 1 January to 31 December 2025.
 * Every price and every exchange rate comes from the caller. A missing one is
 * an error that names the date; nothing is looked up, carried over from a
 * nearby day or assumed. */

export interface FaRate {
  currency: string;
  /** ISO date the rate is used for. */
  date: string;
  /** SBI telegraphic transfer buying rate, rupees per unit of currency. */
  inrPerUnit: number;
}

export interface FaHolding {
  entityName: string;
  entityAddress: string;
  zipCode: string;
  countryName: string;
  /** The form's own code ("2" is the United States), not an ISO code. */
  countryCode: string;
  natureOfEntity: string;
  currency: string;
  acquisitionDate: string;
  /** Units acquired in this lot. */
  quantity: number;
  costPerShare: number;
  acquiredBy: "purchase" | "rsuVest";
  /** Required for `rsuVest`: whether `quantity` is what was left after shares
   * were sold on the vest date to pay the tax, or everything that vested. */
  rsuQuantity?: "keptAfterSellToCover" | "allVested";
  /** Highest price in the calendar year while the lot was held. */
  peak?: { price: number; date: string };
  /** Closing price on 31 December; needed when units were still held. */
  closingPrice?: number;
  sales?: { date: string; quantity: number; pricePerShare: number }[];
  /** Gross dividends on this lot, before tax withheld abroad. */
  dividends?: { date: string; amount: number }[];
}

/** I interest, D dividend, S sale or redemption proceeds, O other, N none. */
export type NatureOfAmount = "I" | "D" | "S" | "O" | "N";
export type CustodialStatus = "OWNER" | "BENEFICIAL_OWNER" | "BENIFICIARY";

export interface FaCustodialAccount {
  institutionName: string;
  institutionAddress: string;
  zipCode: string;
  countryName: string;
  countryCode: string;
  accountNumber: string;
  status: CustodialStatus;
  openDate: string;
  currency: string;
  /** Highest value of the account in the calendar year, and its date. */
  peak?: { amount: number; date: string };
  /** Value on 31 December; 0 when nothing was left. */
  closingBalance?: number;
  credits?: { date: string; amount: number; nature: "I" | "D" | "S" | "O" }[];
  /** Needed when the credits are of more than one nature: the form takes one. */
  natureOfAmount?: NatureOfAmount;
}

/** A row of table A3: DtlsForeignEquityDebtInterest in the ITR-2/3 schema. */
export interface FaEquityRow {
  CountryName: string;
  CountryCodeExcludingIndia: string;
  NameOfEntity: string;
  AddressOfEntity: string;
  ZipCode: string;
  NatureOfEntity: string;
  InterestAcquiringDate: string;
  InitialValOfInvstmnt: number;
  PeakBalanceDuringPeriod: number;
  ClosingBalance: number;
  TotGrossAmtPaidCredited: number;
  TotGrossProceeds: number;
}

/** A row of table A2: DtlsForeignCustodialAcc in the ITR-2/3 schema. */
export interface FaCustodialRow {
  CountryName: string;
  CountryCodeExcludingIndia: string;
  FinancialInstName: string;
  FinancialInstAddress: string;
  ZipCode: string;
  AccountNumber: string;
  Status: CustodialStatus;
  AccOpenDate: string;
  PeakBalanceDuringPeriod: number;
  ClosingBalance: number;
  GrossAmtPaidCredited: number;
  NatureOfAmount: NatureOfAmount;
}

export interface ScheduleFaInput {
  rates?: FaRate[];
  holdings?: FaHolding[];
  custodialAccounts?: FaCustodialAccount[];
  /** Ready rupee rows of a broker's own Schedule FA sheet
   * (`BrokerReport.scheduleFa`), passed through unverified. */
  reported?: ReportedScheduleFa;
  /** Corrections to single fields of the reported rows, by table and position. */
  reportedCorrections?: (
    | { table: "A2"; index: number; fields: Partial<FaCustodialRow> }
    | { table: "A3"; index: number; fields: Partial<FaEquityRow> }
  )[];
}

export interface FaWorkingLine {
  field: string;
  /** Amount in the asset's currency. */
  amount: number;
  currency: string;
  rateDate: string;
  rate: number;
  inr: number;
}

export interface FaRowInfo {
  table: "A2" | "A3";
  /** Position in the table's rows below. */
  row: number;
  /** Input the row was made from, for example `holdings[0]`. */
  source: string;
  /** True for rows taken from a broker's sheet: nothing in them was checked. */
  unverified: boolean;
  working: FaWorkingLine[];
  notes: string[];
}

export interface ScheduleFaResult {
  fy: string;
  ay: string;
  calendarYear: number;
  /** Keys and rows as `ScheduleFA` holds them. */
  scheduleFA: {
    DtlsForeignCustodialAcc: FaCustodialRow[];
    DtlsForeignEquityDebtInterest: FaEquityRow[];
  };
  rows: FaRowInfo[];
  notReported: { source: string; reason: string }[];
  /** Reported rows that lack a field the schema requires. */
  needsInput: { source: string; fields: string[]; why: string }[];
  warnings: string[];
  disclaimers: string[];
}

const DISCLAIMERS = [
  "conversion dates per CBDT's ITR instructions as quoted by secondary sources; check the instructions for your form",
  "Not tax advice. Compare every row with the broker's statement before filing.",
];

interface Conversion {
  line(
    field: string,
    amount: number,
    currency: string,
    date: string,
  ): FaWorkingLine;
}

function conversion(rates: FaRate[]): Conversion {
  const table = new Map<string, number>();
  for (const [i, r] of rates.entries()) {
    const at = `${r.currency.trim().toUpperCase()} ${r.date}`;
    if (!parseIsoDate(r.date) || !(r.inrPerUnit > 0)) {
      throw new Error(
        `rates[${i}] needs a real date as YYYY-MM-DD and a rate above zero`,
      );
    }
    const before = table.get(at);
    if (before !== undefined && before !== r.inrPerUnit) {
      throw new Error(`rates: two different rates for ${at}. Keep one`);
    }
    table.set(at, r.inrPerUnit);
  }
  return {
    line(field, amount, currency, date) {
      const code = currency.trim().toUpperCase();
      const rate = table.get(`${code} ${date}`);
      if (rate === undefined) {
        throw new Error(
          `no ${code} rate for ${date}, needed for ${field}. Add the SBI telegraphic transfer buying rate for that date to \`rates\``,
        );
      }
      return {
        field,
        amount,
        currency: code,
        rateDate: date,
        rate,
        inr: sumRupees([amount * rate]),
      };
    },
  };
}

function requireDate(value: string, label: string): void {
  if (!parseIsoDate(value)) {
    throw new Error(`${label} must be a real date as YYYY-MM-DD`);
  }
}

function requireAmount(value: number, label: string): void {
  if (!(value >= 0)) throw new Error(`${label} must be zero or more`);
}

/** The schema lists codes without leading zeros; brokers print "002". */
function countryCode(code: string, label: string): string {
  const digits = code.trim();
  if (!/^\d+$/.test(digits)) {
    throw new Error(
      `${label} must be the form's numeric country code (2 for the United States), not a name or an ISO code`,
    );
  }
  return String(Number(digits));
}

/** A code printed in a broker's sheet: anything but digits counts as blank, so
 * the caller is asked for it and can correct it. */
function printedCode(code: string): string | undefined {
  return /^\d+$/.test(code.trim()) ? code : undefined;
}

function rupees(lines: FaWorkingLine[]): number {
  return Math.round(sumRupees(lines.map((l) => l.inr)));
}

interface Window {
  from: string;
  to: string;
  year: number;
}

function equityRow(
  h: FaHolding,
  at: string,
  window: Window,
  fx: Conversion,
): { row: FaEquityRow; working: FaWorkingLine[]; notes: string[] } | string {
  const notes: string[] = [];
  requireDate(h.acquisitionDate, `${at}.acquisitionDate`);
  requireAmount(h.costPerShare, `${at}.costPerShare`);
  if (!(h.quantity > 0)) throw new Error(`${at}.quantity must be above zero`);
  if (h.acquisitionDate > window.to) {
    return `acquired after ${window.to}: it belongs to the next year's return`;
  }
  if (h.acquiredBy === "rsuVest") {
    if (!h.rsuQuantity) {
      throw new Error(
        `${at}.rsuQuantity is needed for vested shares: say whether the quantity is what was kept after shares were sold for tax (keptAfterSellToCover) or everything that vested (allVested)`,
      );
    }
    if (h.rsuQuantity === "keptAfterSellToCover") {
      notes.push(
        "the quantity is what was kept: shares sold on the vest date for tax, and their proceeds, are not in this row",
      );
    } else if (!(h.sales ?? []).some((s) => s.date === h.acquisitionDate)) {
      notes.push(
        "the quantity is everything that vested and no sale on the vest date is listed: if shares were sold for tax that day, add that sale",
      );
    } else {
      notes.push(
        "the quantity is everything that vested; the sale on the vest date is in the proceeds",
      );
    }
  }

  const sales = [...(h.sales ?? [])].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  let left = h.quantity;
  for (const [i, s] of sales.entries()) {
    requireDate(s.date, `${at}.sales[${i}].date`);
    requireAmount(s.pricePerShare, `${at}.sales[${i}].pricePerShare`);
    if (s.date < h.acquisitionDate || !(s.quantity > 0)) {
      throw new Error(
        `${at}.sales: a sale on ${s.date} needs a quantity above zero and a date on or after the acquisition`,
      );
    }
    left -= s.quantity;
    // Fractional shares leave float dust, not a short position.
    if (left < -1e-9) {
      throw new Error(`${at}.sales add up to more than the quantity acquired`);
    }
  }
  const soldBefore = (date: string) =>
    sales.filter((s) => s.date < date).reduce((t, s) => t + s.quantity, 0);
  const heldOn = (date: string) => {
    const n = h.quantity - soldBefore(date);
    return n > 1e-9 ? n : 0;
  };
  const opening = heldOn(window.from);
  if (opening === 0) {
    return `sold before ${window.from}: not held at any time in calendar year ${window.year}`;
  }
  if (opening !== h.quantity) {
    notes.push(
      `part of the lot was sold before ${window.from}; the initial value covers the ${opening} unit(s) still held in the calendar year`,
    );
  }
  const inYear = sales.filter(
    (s) => s.date >= window.from && s.date <= window.to,
  );
  if (sales.some((s) => s.date > window.to)) {
    notes.push(
      `sales after ${window.to} are not in this row; they belong to the next year's return`,
    );
  }
  const closingUnits =
    heldOn(window.to) -
    inYear
      .filter((s) => s.date === window.to)
      .reduce((t, s) => t + s.quantity, 0);
  const stillHeld = closingUnits > 1e-9;
  const lastHeld = stillHeld
    ? window.to
    : (inYear[inYear.length - 1]?.date ?? window.to);
  const firstHeld =
    h.acquisitionDate > window.from ? h.acquisitionDate : window.from;

  if (!h.peak) {
    throw new Error(
      `${at}.peak is missing: give the highest price between ${firstHeld} and ${lastHeld} and its date`,
    );
  }
  requireDate(h.peak.date, `${at}.peak.date`);
  requireAmount(h.peak.price, `${at}.peak.price`);
  if (h.peak.date < firstHeld || h.peak.date > lastHeld) {
    throw new Error(
      `${at}.peak.date must fall between ${firstHeld} and ${lastHeld}, when the lot was held`,
    );
  }
  if (stillHeld && h.closingPrice === undefined) {
    throw new Error(
      `${at}.closingPrice is missing: units were still held on ${window.to}, so give that day's closing price`,
    );
  }
  const closingPrice = stillHeld ? (h.closingPrice ?? 0) : 0;
  requireAmount(closingPrice, `${at}.closingPrice`);
  if (closingPrice > h.peak.price) {
    throw new Error(
      `${at}: the closing price on ${window.to} is above the peak price, so the peak price or its date is wrong`,
    );
  }
  const { currency } = h;
  const initial = fx.line(
    "InitialValOfInvstmnt",
    opening * h.costPerShare,
    currency,
    h.acquisitionDate,
  );
  const peak = fx.line(
    "PeakBalanceDuringPeriod",
    heldOn(h.peak.date) * h.peak.price,
    currency,
    h.peak.date,
  );
  const closing = stillHeld
    ? [
        fx.line(
          "ClosingBalance",
          closingUnits * closingPrice,
          currency,
          window.to,
        ),
      ]
    : [];
  const proceeds = inYear.map((s) =>
    fx.line("TotGrossProceeds", s.quantity * s.pricePerShare, currency, s.date),
  );
  const paid: FaWorkingLine[] = [];
  for (const [i, d] of (h.dividends ?? []).entries()) {
    requireDate(d.date, `${at}.dividends[${i}].date`);
    requireAmount(d.amount, `${at}.dividends[${i}].amount`);
    if (d.date < window.from || d.date > window.to) {
      notes.push(
        `a dividend dated ${d.date} is outside the calendar year and was left out`,
      );
      continue;
    }
    paid.push(fx.line("TotGrossAmtPaidCredited", d.amount, currency, d.date));
  }
  const peakDate = h.peak.date;
  if (inYear.some((s) => s.date < peakDate)) {
    notes.push(
      "units were sold before the peak-price date, so the holding may have been worth more earlier: check the peak value",
    );
  }
  if (peak.inr < (closing[0]?.inr ?? 0)) {
    notes.push(
      "the peak value in rupees is below the closing value because the exchange rate rose after the peak-price date: check which day the holding peaked in rupees",
    );
  }
  return {
    row: {
      CountryName: h.countryName,
      CountryCodeExcludingIndia: countryCode(
        h.countryCode,
        `${at}.countryCode`,
      ),
      NameOfEntity: h.entityName,
      AddressOfEntity: h.entityAddress,
      ZipCode: h.zipCode,
      NatureOfEntity: h.natureOfEntity,
      InterestAcquiringDate: h.acquisitionDate,
      InitialValOfInvstmnt: rupees([initial]),
      PeakBalanceDuringPeriod: rupees([peak]),
      ClosingBalance: rupees(closing),
      TotGrossAmtPaidCredited: rupees(paid),
      TotGrossProceeds: rupees(proceeds),
    },
    working: [initial, peak, ...closing, ...paid, ...proceeds],
    notes,
  };
}

function custodialRow(
  a: FaCustodialAccount,
  at: string,
  window: Window,
  fx: Conversion,
): { row: FaCustodialRow; working: FaWorkingLine[]; notes: string[] } | string {
  const notes: string[] = [];
  requireDate(a.openDate, `${at}.openDate`);
  if (a.openDate > window.to) {
    return `opened after ${window.to}: it belongs to the next year's return`;
  }
  const first = a.openDate > window.from ? a.openDate : window.from;
  if (!a.peak) {
    throw new Error(
      `${at}.peak is missing: give the account's highest value between ${first} and ${window.to} and its date`,
    );
  }
  requireDate(a.peak.date, `${at}.peak.date`);
  requireAmount(a.peak.amount, `${at}.peak.amount`);
  if (a.peak.date < first || a.peak.date > window.to) {
    throw new Error(
      `${at}.peak.date must fall between ${first} and ${window.to}`,
    );
  }
  if (a.closingBalance === undefined) {
    throw new Error(
      `${at}.closingBalance is missing: give the account's value on ${window.to}, 0 if nothing was left`,
    );
  }
  requireAmount(a.closingBalance, `${at}.closingBalance`);
  if (a.closingBalance > a.peak.amount) {
    throw new Error(
      `${at}: the balance on ${window.to} is above the peak, so the peak or its date is wrong`,
    );
  }
  const peak = fx.line(
    "PeakBalanceDuringPeriod",
    a.peak.amount,
    a.currency,
    a.peak.date,
  );
  const closing =
    a.closingBalance > 0
      ? [fx.line("ClosingBalance", a.closingBalance, a.currency, window.to)]
      : [];
  const credits: FaWorkingLine[] = [];
  const natures = new Set<NatureOfAmount>();
  for (const [i, c] of (a.credits ?? []).entries()) {
    requireDate(c.date, `${at}.credits[${i}].date`);
    requireAmount(c.amount, `${at}.credits[${i}].amount`);
    if (c.date < window.from || c.date > window.to) {
      notes.push(
        `a credit dated ${c.date} is outside the calendar year and was left out`,
      );
      continue;
    }
    natures.add(c.nature);
    credits.push(
      fx.line(
        `GrossAmtPaidCredited (${c.nature})`,
        c.amount,
        a.currency,
        c.date,
      ),
    );
  }
  if (natures.size > 1) {
    if (!a.natureOfAmount) {
      throw new Error(
        `${at}.natureOfAmount is needed: the credits are of ${natures.size} natures (${[...natures].join(", ")}) and the form takes one`,
      );
    }
    notes.push(
      `the amount adds credits of ${natures.size} natures (${[...natures].join(", ")}) under the one nature given; the working lists them apart`,
    );
  }
  const only = [...natures][0] ?? "N";
  if (a.natureOfAmount && natures.size < 2 && a.natureOfAmount !== only) {
    throw new Error(
      `${at}.natureOfAmount says ${a.natureOfAmount}, but the credits of the calendar year say ${only}`,
    );
  }
  if (peak.inr < (closing[0]?.inr ?? 0)) {
    notes.push(
      "the peak value in rupees is below the closing value because the exchange rate rose after the peak date: check which day the account peaked in rupees",
    );
  }
  return {
    row: {
      CountryName: a.countryName,
      CountryCodeExcludingIndia: countryCode(
        a.countryCode,
        `${at}.countryCode`,
      ),
      FinancialInstName: a.institutionName,
      FinancialInstAddress: a.institutionAddress,
      ZipCode: a.zipCode,
      AccountNumber: a.accountNumber,
      Status: a.status,
      AccOpenDate: a.openDate,
      PeakBalanceDuringPeriod: rupees([peak]),
      ClosingBalance: rupees(closing),
      GrossAmtPaidCredited: rupees(credits),
      NatureOfAmount: a.natureOfAmount ?? only,
    },
    working: [peak, ...closing, ...credits],
    notes,
  };
}

const STATUS: Record<string, CustodialStatus> = {
  owner: "OWNER",
  "beneficial owner": "BENEFICIAL_OWNER",
  beneficiary: "BENIFICIARY",
};

type Blank<T> = { [K in keyof T]: T[K] | undefined };

function whole(n: number | null): number | undefined {
  return n === null ? undefined : Math.round(n);
}

/** Fields of a reported row that are still empty. */
function missing(row: object): string[] {
  return Object.entries(row)
    .filter(([, v]) => v === undefined || v === "")
    .map(([k]) => k);
}

export function buildScheduleFa(
  input: ScheduleFaInput,
  pack: RulePack,
): ScheduleFaResult {
  if (pack.ay !== "2026-27") {
    throw new Error(
      `Schedule FA follows the AY 2026-27 form and cannot be built for AY ${pack.ay}`,
    );
  }
  const year = Number(pack.fy.slice(0, 4));
  const window: Window = { from: `${year}-01-01`, to: `${year}-12-31`, year };
  const fx = conversion(input.rates ?? []);
  const custodial: FaCustodialRow[] = [];
  const equity: FaEquityRow[] = [];
  const rows: FaRowInfo[] = [];
  const notReported: ScheduleFaResult["notReported"] = [];
  const needsInput: ScheduleFaResult["needsInput"] = [];
  const warnings: string[] = [];

  for (const [i, h] of (input.holdings ?? []).entries()) {
    const source = `holdings[${i}]`;
    const made = equityRow(h, source, window, fx);
    if (typeof made === "string") {
      notReported.push({ source, reason: made });
      continue;
    }
    equity.push(made.row);
    rows.push({
      table: "A3",
      row: equity.length - 1,
      source,
      unverified: false,
      working: made.working,
      notes: made.notes,
    });
  }
  for (const [i, a] of (input.custodialAccounts ?? []).entries()) {
    const source = `custodialAccounts[${i}]`;
    const made = custodialRow(a, source, window, fx);
    if (typeof made === "string") {
      notReported.push({ source, reason: made });
      continue;
    }
    custodial.push(made.row);
    rows.push({
      table: "A2",
      row: custodial.length - 1,
      source,
      unverified: false,
      working: made.working,
      notes: made.notes,
    });
  }

  const { reported } = input;
  const corrections = input.reportedCorrections ?? [];
  if (reported) {
    if (reported.asOn !== window.to) {
      throw new Error(
        `reported: the broker's Schedule FA sheet is not as on ${window.to}. FY ${pack.fy} needs calendar year ${year}, so download the report for that year`,
      );
    }
    for (const c of corrections) {
      const list =
        c.table === "A2"
          ? reported.custodialAccounts
          : reported.equityInterests;
      if (!list[c.index]) {
        throw new Error(
          `reportedCorrections: table ${c.table} has no reported row ${c.index}`,
        );
      }
    }
    const pass = (table: "A2" | "A3", source: string, row: number) => {
      const corrected = corrections
        .filter((c) => `${c.table} ${c.index}` === `${table} ${row}`)
        .flatMap((c) => Object.keys(c.fields));
      return {
        table,
        source,
        unverified: true,
        working: [],
        notes: [
          "taken from the broker's sheet as printed; the values, rates and dates in it were not checked",
          ...(corrected.length > 0
            ? [`corrected by the caller: ${corrected.join(", ")}`]
            : []),
        ],
      };
    };
    const merge = <T extends { CountryCodeExcludingIndia: string }>(
      table: "A2" | "A3",
      index: number,
      base: Blank<T>,
    ): Blank<T> => {
      const row = Object.assign(
        base,
        ...corrections
          .filter((c) => c.table === table && c.index === index)
          .map((c) => c.fields),
      );
      if (row.CountryCodeExcludingIndia) {
        row.CountryCodeExcludingIndia = countryCode(
          row.CountryCodeExcludingIndia,
          `reported ${table} row ${index}: CountryCodeExcludingIndia`,
        );
      }
      return row;
    };

    for (const [i, r] of reported.equityInterests.entries()) {
      const source = `reported.equityInterests[${i}]`;
      const row = merge<FaEquityRow>("A3", i, {
        CountryName: r.countryName,
        CountryCodeExcludingIndia: printedCode(r.countryCode),
        NameOfEntity: r.entityName,
        AddressOfEntity: r.entityAddress,
        ZipCode: r.zipCode,
        NatureOfEntity: r.natureOfEntity,
        InterestAcquiringDate: r.acquiredOn ?? undefined,
        InitialValOfInvstmnt: whole(r.initialValue),
        PeakBalanceDuringPeriod: whole(r.peakValue),
        ClosingBalance: whole(r.closingValue),
        TotGrossAmtPaidCredited: whole(r.grossPaid),
        TotGrossProceeds: whole(r.grossProceeds),
      });
      const fields = missing(row);
      if (fields.length > 0) {
        needsInput.push({
          source,
          fields,
          why: "the broker's sheet leaves them blank and the form requires them. Pass them in reportedCorrections",
        });
        continue;
      }
      equity.push(row as FaEquityRow);
      rows.push({ ...pass("A3", source, i), row: equity.length - 1 });
    }
    const sold = reported.equityInterests.some(
      (r) => (r.grossProceeds ?? 0) > 0,
    );
    for (const [i, r] of reported.custodialAccounts.entries()) {
      const source = `reported.custodialAccounts[${i}]`;
      const row = merge<FaCustodialRow>("A2", i, {
        CountryName: r.countryName,
        CountryCodeExcludingIndia: printedCode(r.countryCode),
        FinancialInstName: r.institutionName,
        FinancialInstAddress: r.institutionAddress,
        ZipCode: r.zipCode,
        AccountNumber: r.accountNumber,
        Status: STATUS[r.status.toLowerCase()],
        AccOpenDate: r.openDate ?? undefined,
        PeakBalanceDuringPeriod: whole(r.peakBalance),
        ClosingBalance: whole(r.closingBalance),
        GrossAmtPaidCredited: whole(r.grossAmount),
        NatureOfAmount: /^[IDSON]$/.test(r.natureOfAmount ?? "")
          ? (r.natureOfAmount as NatureOfAmount)
          : undefined,
      });
      const fields = missing(row);
      if (fields.length > 0) {
        needsInput.push({
          source,
          fields,
          why: `the broker's sheet leaves them blank and the form requires them. Pass them in reportedCorrections${sold ? "; the same sheet shows sale proceeds on the holdings, so the amount credited is probably not nil (N)" : ""}`,
        });
        continue;
      }
      custodial.push(row as FaCustodialRow);
      rows.push({ ...pass("A2", source, i), row: custodial.length - 1 });
    }
    warnings.push(
      "the broker's own rows are unverified. Check the country and address of each entity: a foreign company behind an ADR belongs under its own country, not the exchange's",
    );
  } else if (corrections.length > 0) {
    throw new Error("reportedCorrections needs `reported` rows to correct");
  }

  if (needsInput.length > 0) {
    warnings.push(
      `the schedule is INCOMPLETE: ${needsInput.length} reported row(s) lack a required field and were left out`,
    );
  }
  const seen = new Set<string>();
  for (const r of equity) {
    const at = `${r.NameOfEntity.toLowerCase()}|${r.InterestAcquiringDate}|${r.InitialValOfInvstmnt}`;
    if (seen.has(at)) {
      warnings.push(
        "two A3 rows have the same entity, acquisition date and initial value: check that one lot was not entered twice",
      );
      break;
    }
    seen.add(at);
  }

  return {
    fy: pack.fy,
    ay: pack.ay,
    calendarYear: year,
    scheduleFA: {
      DtlsForeignCustodialAcc: custodial,
      DtlsForeignEquityDebtInterest: equity,
    },
    rows,
    notReported,
    needsInput,
    warnings,
    disclaimers: [...DISCLAIMERS],
  };
}
