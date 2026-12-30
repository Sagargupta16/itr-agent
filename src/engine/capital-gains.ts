import type {
  BrokerLot,
  BrokerReport,
  SummaryLine,
} from "../parsers/broker.js";
import { sumRupees } from "../parsers/form26as.js";
import { parseIsoDate } from "./dates.js";
import type { LossSetoffInput } from "./loss-setoff.js";
import type { RulePack, SecuritiesRules } from "./rulepack.js";

/** Classifies the sale lots of broker reports and totals them for one FY,
 * resident individual:
 * - intraday trades are speculative business income (s.43(5)), not gains;
 * - equity shares and equity-oriented units with STT paid: s.111A short term,
 *   s.112A long term;
 * - everything else: slab rates short term, s.112 long term; a specified
 *   mutual fund or a market-linked debenture is short term however long it was
 *   held (s.50AA).
 * The term comes from the dates (s.2(42A)), not from the report. Whether a
 * fund is equity-oriented or specified is not in a stocks report, so lots
 * whose nature nobody stated come back in `needsClassification`, outside every
 * total. */

export type GainBucket =
  | "stcg111A"
  | "stcgOther"
  | "ltcg112A"
  | "ltcgOther"
  | "speculative";

/** What the caller confirms about an asset, by ISIN or, where the report has
 * none, by scheme code. A listing here wins over the report's own label. */
export interface AssetConfirmations {
  /** Equity-oriented fund units (and other units s.111A/112A name). */
  equityOriented?: string[];
  /** Confirmed NOT equity-oriented and not a specified fund: gold, silver,
   * overseas and similar funds, ordinary listed bonds. */
  notEquityOriented?: string[];
  /** Confirmed specified mutual funds under s.50AA. */
  specifiedFund?: string[];
  /** Market-linked debentures: s.50AA whatever the purchase date. */
  marketLinkedDebenture?: string[];
}

export interface ClassifyGainsInput {
  reports: BrokerReport[];
  confirmed?: AssetConfirmations;
  /** Price or NAV on 31 January 2018 by ISIN or scheme code, for lots bought
   * on or before that day where the report prints none. */
  fmv31Jan2018?: Record<string, number>;
  /** Transfer charges per lot, for reports that print them only as one lump.
   * STT must be left out on every lot but an intraday one. */
  lotExpenses?: { lotId: string; amount: number }[];
}

export interface ClassifiedLot {
  id: string;
  name: string;
  key: string | null;
  bucket: GainBucket;
  term: "short" | "long" | null;
  buyDate: string;
  sellDate: string;
  sellValue: number;
  /** Cost deducted: the s.55(2)(ac) cost for a grandfathered lot. */
  cost: number;
  expenses: number;
  gain: number;
  grandfathered: boolean;
  basis: string;
}

export interface PendingGroup {
  key: string | null;
  name: string;
  reason: string;
  lotIds: string[];
  /** The report's own gain on these lots, in none of the totals. */
  reportedGain: number;
}

export interface TermDisagreement {
  lotId: string;
  report: string;
  computed: string;
  why: string;
}

/** The five date ranges of Schedule CG table F, named as the schema does. */
export type CgRange =
  | "Upto15Of6"
  | "Upto15Of9"
  | "Up16Of9To15Of12"
  | "Up16Of12To15Of3"
  | "Up16Of3To31Of3";

const RANGES: CgRange[] = [
  "Upto15Of6",
  "Upto15Of9",
  "Up16Of9To15Of12",
  "Up16Of12To15Of3",
  "Up16Of3To31Of3",
];

/** One Schedule CG item in whole rupees: consideration - cost - expenses. */
export interface CgItem {
  fullConsideration: number;
  costOfAcquisition: number;
  expenditure: number;
  balance: number;
}

type CapitalBucket = Exclude<GainBucket, "speculative">;

export interface Schedule112ARows {
  /** Short names of the 14 columns, in the order of the official CSV. */
  columns: string[];
  /** "" is a cell the official instructions leave blank. */
  rows: (string | number)[][];
  /** The same rows as CSV lines, without a header. */
  csv: string;
  totals: {
    fullConsideration: number;
    costWithoutIndexation: number;
    costOfAcquisition: number;
    lowerOfSaleAndFmv: number;
    totalFmv: number;
    expenditure: number;
    totalDeductions: number;
    balance: number;
  };
  notes: string[];
}

export interface CapitalGainsResult {
  fy: string;
  ay: string;
  lots: ClassifiedLot[];
  /** Per bucket: gains and losses apart, in rupees and paise. */
  buckets: Record<
    GainBucket,
    { lots: number; gains: number; losses: number; net: number }
  >;
  scheduleCg: Record<CapitalBucket, CgItem>;
  /** Net gain per sale-date range, before any set-off between buckets. A range
   * can be negative. */
  quarters: Record<CapitalBucket, Record<CgRange, number>>;
  schedule112A: Schedule112ARows;
  needsClassification: PendingGroup[];
  disagreements: TermDisagreement[];
  /** Lots sold outside the FY, in none of the totals. */
  outsideYear: { lotId: string; sellDate: string }[];
  /** Lump-sum charges printed by a report. `deducted` is what the caller
   * allocated to lots; the rest reduces nothing. */
  charges: {
    report: string;
    items: SummaryLine[];
    total: number;
    stt: number;
    otherThanStt: number;
    deducted: number;
  }[];
  /** compute_loss_setoff's own field names. */
  forLossSetoff: Required<
    Pick<LossSetoffInput, "speculative" | "capitalGains">
  >;
  notes: string[];
  warnings: string[];
  disclaimers: string[];
}

const DISCLAIMERS = [
  "Not tax advice. Check Schedule CG and Schedule 112A in the official utility before filing.",
  "Assumes a resident individual who holds the shares as investments, and that STT was paid as s.111A and s.112A require. Not modelled: s.94(7)/(8) stripping, bonus, rights, split and gifted holdings beyond the dates and costs the report prints.",
];

const COLUMNS_112A = [
  "1a Share/Unit acquired (BE/AE)",
  "2 ISIN Code",
  "3 Name of the Share/Unit",
  "4 No. of Shares/Units",
  "5 Sale-price per Share/Unit",
  "6 Full Value of Consideration",
  "7 Cost of acquisition without indexation (higher of 8 or 9)",
  "8 Cost of acquisition",
  "9 If acquired before 01.02.2018, lower of 6 and 11",
  "10 Fair Market Value per share/unit as on 31st January, 2018",
  "11 Total Fair Market Value (4*10)",
  "12 Expenditure wholly and exclusively in connection with transfer",
  "13 Total deductions (7+12)",
  "14 Balance (6-13)",
];

const SECTION_LABEL = {
  intraday: "intraday",
  shortTerm: "short",
  longTerm: "long",
  buyback: "buyback",
} as const;

/** `iso` moved forward by whole months, the day clamped to the target month. */
function addMonths(iso: string, months: number): string {
  const d = parseIsoDate(iso);
  if (!d) throw new Error(`not a date: ${iso}`);
  const index = d.m - 1 + months;
  const y = d.y + Math.floor(index / 12);
  const m = (index % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(d.d, last)).padStart(2, "0")}`;
}

/** s.2(42A) counts the period immediately preceding the date of transfer, so a
 * sale on the anniversary has been held for exactly the period, which is not
 * more than it: long term starts the day after. */
export function isLongTerm(
  buyDate: string,
  sellDate: string,
  months: number,
): boolean {
  return sellDate > addMonths(buyDate, months);
}

/** Schedule CG range of a sale date, from the pack's advance-tax due dates. */
function rangeOf(sellDate: string, pack: RulePack): CgRange {
  const start = Number(pack.fy.slice(0, 4));
  const at = pack.advanceTax.installments.findIndex(({ dueDate }) => {
    const year = Number(dueDate.slice(0, 2)) >= 4 ? start : start + 1;
    return sellDate <= `${year}-${dueDate}`;
  });
  return RANGES[at === -1 ? RANGES.length - 1 : at] as CgRange;
}

type Nature = "equity" | "listedOther" | "unlistedOther" | "specified";

interface Named {
  nature: Nature;
  basis: string;
}

/** What the lot is, or the reason it cannot be said. */
function natureOf(
  lot: BrokerLot,
  confirmed: Map<string, keyof AssetConfirmations>,
  rules: SecuritiesRules,
): Named | string {
  if (lot.assetClass === "foreignShare") {
    return { nature: "unlistedOther", basis: "share not listed in India" };
  }
  // A stocks report covers trades on an Indian exchange; units redeemed with
  // the fund are not listed securities.
  const other: Nature = lot.schemeCode ? "unlistedOther" : "listedOther";
  const said = confirmed.get(lot.isin ?? lot.schemeCode ?? "");
  if (said === "equityOriented") {
    return { nature: "equity", basis: "caller confirmed equity-oriented" };
  }
  if (said === "notEquityOriented") {
    return { nature: other, basis: "caller confirmed not equity-oriented" };
  }
  if (said === "specifiedFund") {
    return (lot.buyDate ?? "") >= rules.specifiedFundsFrom
      ? { nature: "specified", basis: "caller confirmed specified fund" }
      : {
          nature: other,
          basis: `specified fund, but bought before ${rules.specifiedFundsFrom}, so s.50AA does not apply`,
        };
  }
  if (said === "marketLinkedDebenture") {
    return {
      nature: "specified",
      basis: "caller confirmed market-linked debenture",
    };
  }
  if (lot.assetClass === "equityShare") {
    return { nature: "equity", basis: "equity share by ISIN" };
  }
  if (lot.assetClass === "equityFund") {
    return { nature: "equity", basis: "the statement's Equity category" };
  }
  if (lot.assetClass === "fundUnit") {
    return "fund or ETF unit: the report does not say whether it is equity-oriented. Confirm it as equityOriented, notEquityOriented (gold, silver, overseas and similar) or specifiedFund (s.50AA)";
  }
  if (lot.assetClass === "specifiedFund" || lot.assetClass === "otherFund") {
    return `the statement calls it ${lot.assetClass === "specifiedFund" ? "a specified" : "an unspecified"} fund other than equity. Confirm it as specifiedFund (s.50AA) or notEquityOriented`;
  }
  return "not an equity share by its ISIN. Confirm it as equityOriented (a business-trust unit) notEquityOriented (an ordinary listed bond, a preference share) or marketLinkedDebenture (s.50AA)";
}

function confirmationMap(
  confirmed: AssetConfirmations,
): Map<string, keyof AssetConfirmations> {
  const map = new Map<string, keyof AssetConfirmations>();
  for (const list of [
    "equityOriented",
    "notEquityOriented",
    "specifiedFund",
    "marketLinkedDebenture",
  ] as const) {
    for (const raw of confirmed[list] ?? []) {
      const key = raw.trim().toUpperCase();
      const before = map.get(key);
      if (before && before !== list) {
        throw new Error(
          `${key} is in both ${before} and ${list}. Keep it in one list`,
        );
      }
      map.set(key, list);
    }
  }
  return map;
}

function sameReport(a: BrokerReport, b: BrokerReport): boolean {
  return a.lots.length > 0 && JSON.stringify(a.lots) === JSON.stringify(b.lots);
}

/** One sale as printed, whatever row it is on. */
function saleKey(lot: BrokerLot): string {
  return JSON.stringify({ ...lot, id: null });
}

/** How often each sale of `report` was already in an earlier report of the same
 * kind: a December export and the full-year one share nine months of rows. */
function repeatedSales(
  report: BrokerReport,
  earlier: BrokerReport[],
): Map<string, number> {
  const repeated = new Map<string, number>();
  for (const e of earlier) {
    if (e.kind !== report.kind) continue;
    const count = new Map<string, number>();
    for (const lot of e.lots) {
      const key = saleKey(lot);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    for (const [key, n] of count) {
      repeated.set(key, Math.max(n, repeated.get(key) ?? 0));
    }
  }
  return repeated;
}

export function classifyGains(
  input: ClassifyGainsInput,
  pack: RulePack,
): CapitalGainsResult {
  const rules = pack.capitalGains.securities;
  if (!rules) {
    throw new Error(
      `capital gains reports are not supported for FY ${pack.fy} yet: its return forms are not notified and the buyback rule changed`,
    );
  }
  const start = Number(pack.fy.slice(0, 4));
  const from = `${start}-04-01`;
  const to = `${start + 1}-03-31`;
  const confirmed = confirmationMap(input.confirmed ?? {});
  const warnings: string[] = [];
  const lots: ClassifiedLot[] = [];
  const pending = new Map<string, PendingGroup>();
  const disagreements: TermDisagreement[] = [];
  const outsideYear: CapitalGainsResult["outsideYear"] = [];
  const charges: CapitalGainsResult["charges"] = [];
  const grandfatheredRows: (string | number)[][] = [];

  const expenses = new Map<string, number>();
  for (const e of input.lotExpenses ?? []) {
    if (!(e.amount >= 0) || expenses.has(e.lotId)) {
      throw new Error(
        `lotExpenses: ${e.lotId} needs one entry with an amount of zero or more`,
      );
    }
    expenses.set(e.lotId, e.amount);
  }
  const keysSeen = new Set<string>();

  for (const [n, report] of input.reports.entries()) {
    if (input.reports.slice(0, n).some((r) => sameReport(r, report))) {
      throw new Error(
        `reports[${n}] has the same lots as an earlier report. Pass each report once, or its gains count twice`,
      );
    }
    const failed = report.checks.filter((c) => !c.ok).map((c) => c.check);
    if (failed.length > 0) {
      warnings.push(
        `reports[${n}] does not tie to its own totals (${failed.join(", ")}): treat every figure below as unreliable until that is explained`,
      );
    }
    // Two accounts at one broker print the same row numbers.
    const nth = input.reports
      .slice(0, n)
      .filter((r) => r.kind === report.kind).length;
    const repeated = repeatedSales(report, input.reports.slice(0, n));
    let onCapital = 0;
    let onAll = 0;

    for (const lot of report.lots) {
      const id = nth === 0 ? lot.id : `${lot.id}#${nth + 1}`;
      const key = lot.isin ?? lot.schemeCode;
      if (key) keysSeen.add(key);
      const hold = (reason: string) => {
        const at = `${key ?? lot.name}|${reason}`;
        const group = pending.get(at) ?? {
          key,
          name: lot.name,
          reason,
          lotIds: [],
          reportedGain: 0,
        };
        group.lotIds.push(id);
        group.reportedGain = sumRupees([group.reportedGain, lot.reportedGain]);
        pending.set(at, group);
      };

      const already = repeated.get(saleKey(lot)) ?? 0;
      if (already > 0) {
        repeated.set(saleKey(lot), already - 1);
        hold(
          "the same sale is in an earlier report of this call, so it is left out here and not counted twice. If it is a separate sale in a second account, run that account's report on its own and add the results",
        );
        continue;
      }
      const { buyDate, sellDate } = lot;
      if (!buyDate || !sellDate) {
        hold("a trade date could not be read from the report");
        continue;
      }
      if (sellDate < from || sellDate > to) {
        outsideYear.push({ lotId: id, sellDate });
        continue;
      }
      if (sellDate < buyDate) {
        hold("the sale is dated before the purchase");
        continue;
      }
      if (lot.section === "buyback") {
        hold(
          "buyback: the money received is a deemed dividend (s.2(22)(f)) and the cost is a capital loss, so it is not totalled as a sale. Schedule OS needs the dividend when the loss is claimed (CBDT ITR-2 rule 600)",
        );
        continue;
      }
      if (lot.section === "intraday" && sellDate !== buyDate) {
        hold(
          "listed as intraday, but bought and sold on different days, so it was delivered",
        );
        continue;
      }

      let expense = lot.expenses ?? 0;
      const allocated = expenses.get(id);
      if (allocated !== undefined) {
        if (lot.expenses !== null) {
          throw new Error(
            `lotExpenses: the report already prints the charges of ${id}`,
          );
        }
        expense = allocated;
      }

      if (lot.section === "intraday") {
        expenses.delete(id);
        onAll += allocated ?? 0;
        lots.push({
          id,
          name: lot.name,
          key,
          bucket: "speculative",
          term: null,
          buyDate,
          sellDate,
          sellValue: lot.sellValue,
          cost: lot.buyValue,
          expenses: expense,
          gain: sumRupees([lot.sellValue, -lot.buyValue, -expense]),
          grandfathered: false,
          basis: "intraday trade, settled without delivery (s.43(5))",
        });
        continue;
      }

      const named = natureOf(lot, confirmed, rules);
      if (typeof named === "string") {
        hold(named);
        continue;
      }
      const months =
        named.nature === "unlistedOther"
          ? rules.holdingMonths.other
          : rules.holdingMonths.listedOrEquityOriented;
      const long =
        named.nature !== "specified" && isLongTerm(buyDate, sellDate, months);
      const term = long ? "long" : "short";
      const bucket: CapitalBucket =
        named.nature === "equity"
          ? long
            ? "ltcg112A"
            : "stcg111A"
          : long
            ? "ltcgOther"
            : "stcgOther";

      let cost = lot.buyValue;
      const grandfathered =
        bucket === "ltcg112A" && buyDate <= rules.grandfatheredUpTo;
      if (grandfathered) {
        const fmv =
          input.fmv31Jan2018?.[key ?? ""] ?? lot.fmv31Jan2018 ?? undefined;
        if (fmv === undefined) {
          hold(
            `bought on or before ${rules.grandfatheredUpTo}: its price or NAV on that day is needed for the s.55(2)(ac) cost. Pass it in fmv31Jan2018`,
          );
          continue;
        }
        const row = row112A(lot, fmv, expense);
        grandfatheredRows.push(row.cells);
        cost = row.cost;
        if (!lot.isin) {
          warnings.push(
            `${id}: Schedule 112A column 2 is blank because the report has no ISIN; take it from the fund's account statement`,
          );
        }
        if (lot.schemeCode && lot.fmv31Jan2018 !== null) {
          warnings.push(
            `${id}: Groww says its acquisition value for such units is already the grandfathered one, so check that the purchase price is what was paid`,
          );
        }
      }

      if (sellDate === buyDate) {
        disagreements.push({
          lotId: id,
          report: SECTION_LABEL[lot.section],
          computed: "same-day trade",
          why: "kept as delivered because the report lists it so; if it was squared off without delivery it is speculative (s.43(5))",
        });
      } else if (SECTION_LABEL[lot.section] !== term) {
        disagreements.push({
          lotId: id,
          report: SECTION_LABEL[lot.section],
          computed: term,
          why:
            named.nature === "specified"
              ? "s.50AA: short term whatever the holding period"
              : `s.2(42A): long term only when held for more than ${months} months`,
        });
      }
      expenses.delete(id);
      onAll += allocated ?? 0;
      onCapital += allocated ?? 0;
      lots.push({
        id,
        name: lot.name,
        key,
        bucket,
        term,
        buyDate,
        sellDate,
        sellValue: lot.sellValue,
        cost,
        expenses: expense,
        gain: sumRupees([lot.sellValue, -cost, -expense]),
        grandfathered,
        basis: named.basis,
      });
    }

    if (report.charges) {
      const { items, total, stt } = report.charges;
      const otherThanStt = sumRupees([total, -stt]);
      if (sumRupees([onCapital]) > otherThanStt || sumRupees([onAll]) > total) {
        throw new Error(
          `lotExpenses for reports[${n}] add up to more than its charges other than STT. STT is not deductible from capital gains (s.48), so leave it out`,
        );
      }
      charges.push({
        report: nth === 0 ? report.kind : `${report.kind}#${nth + 1}`,
        items,
        total,
        stt,
        otherThanStt,
        deducted: sumRupees([onAll]),
      });
    }
  }

  if (expenses.size > 0) {
    throw new Error(
      `lotExpenses: no classified lot has the id ${[...expenses.keys()].join(", ")}. Use the ids in \`lots\`, and settle needsClassification first`,
    );
  }
  for (const key of confirmed.keys()) {
    if (!keysSeen.has(key)) {
      warnings.push(`${key} was confirmed but no lot carries it: check it`);
    }
  }
  if (outsideYear.length > 0) {
    warnings.push(
      `${outsideYear.length} lot(s) were sold outside FY ${pack.fy} (${from} to ${to}) and are in no total. They belong to the return of the year of sale, under that year's rates`,
    );
  }
  const needsClassification = [...pending.values()];
  if (needsClassification.length > 0) {
    const count = needsClassification.reduce((s, g) => s + g.lotIds.length, 0);
    warnings.push(
      `the totals are INCOMPLETE: ${count} lot(s) in ${needsClassification.length} group(s) are in needsClassification and counted nowhere`,
    );
  }

  const inBucket = (b: GainBucket) => lots.filter((l) => l.bucket === b);
  const bucketTotals = (b: GainBucket) => {
    const gains = inBucket(b).map((l) => l.gain);
    return {
      lots: gains.length,
      gains: sumRupees(gains.filter((g) => g > 0)),
      losses: sumRupees(gains.filter((g) => g < 0).map((g) => -g)),
      net: sumRupees(gains),
    };
  };
  const quarter = (b: CapitalBucket) => {
    const out = {} as Record<CgRange, number>;
    for (const range of RANGES) {
      out[range] = sumRupees(
        inBucket(b)
          .filter((l) => rangeOf(l.sellDate, pack) === range)
          .map((l) => l.gain),
      );
    }
    return out;
  };
  const item = (b: CapitalBucket): CgItem => {
    const sum = (pick: (l: ClassifiedLot) => number) =>
      Math.round(sumRupees(inBucket(b).map(pick)));
    const fullConsideration = sum((l) => l.sellValue);
    const costOfAcquisition = sum((l) => l.cost);
    const expenditure = sum((l) => l.expenses);
    return {
      fullConsideration,
      costOfAcquisition,
      expenditure,
      balance: fullConsideration - costOfAcquisition - expenditure,
    };
  };

  const schedule112A = build112A(
    grandfatheredRows,
    inBucket("ltcg112A").filter((l) => !l.grandfathered),
  );
  const scheduleCg = {
    stcg111A: item("stcg111A"),
    stcgOther: item("stcgOther"),
    // B3a is the column 14 total of Schedule 112A (CBDT ITR-2 rule 134).
    ltcg112A: {
      fullConsideration: schedule112A.totals.fullConsideration,
      costOfAcquisition: schedule112A.totals.costWithoutIndexation,
      expenditure: schedule112A.totals.expenditure,
      balance: schedule112A.totals.balance,
    },
    ltcgOther: item("ltcgOther"),
  };
  const gain = (b: CapitalBucket) => Math.max(0, scheduleCg[b].balance);
  const loss = (b: CapitalBucket) => Math.max(0, -scheduleCg[b].balance);
  const speculative = bucketTotals("speculative");

  const notes = [
    "forLossSetoff nets each Schedule CG item first, as the form does, and passes what is left. Give it to compute_loss_setoff with the other heads; its forComputeTax block then goes to compute_tax",
    "ltcg112A is before the exemption: compute_tax applies it",
    "quarters are before set-off between the buckets. Schedule CG table F wants the amounts left after set-off and takes no negative figure",
  ];
  if (scheduleCg.ltcgOther.balance > 0) {
    notes.push(
      `long-term gains under s.112 are taxed at ${rules.ltcg112 * 100}%. compute_tax does not model them: the tax on ltcgOther comes on top of its result`,
    );
  }
  if (charges.some((c) => c.deducted < c.total)) {
    notes.push(
      "charges are printed as one lump for every trade, intraday included, so they are NOT deducted except where lotExpenses allocates them. Brokerage and similar charges on a transfer are deductible, STT is not (s.48)",
    );
  }
  if (speculative.lots > 0) {
    notes.push(
      "intraday trades are speculative business income, so the return is ITR-3, not ITR-2",
    );
  }

  return {
    fy: pack.fy,
    ay: pack.ay,
    lots,
    buckets: {
      stcg111A: bucketTotals("stcg111A"),
      stcgOther: bucketTotals("stcgOther"),
      ltcg112A: bucketTotals("ltcg112A"),
      ltcgOther: bucketTotals("ltcgOther"),
      speculative,
    },
    scheduleCg,
    quarters: {
      stcg111A: quarter("stcg111A"),
      stcgOther: quarter("stcgOther"),
      ltcg112A: quarter("ltcg112A"),
      ltcgOther: quarter("ltcgOther"),
    },
    schedule112A,
    needsClassification,
    disagreements,
    outsideYear,
    charges,
    forLossSetoff: {
      speculative: Math.round(speculative.net),
      capitalGains: {
        stcg111A: gain("stcg111A"),
        stcgOther: gain("stcgOther"),
        ltcg112A: gain("ltcg112A"),
        ltcgOther: gain("ltcgOther"),
        shortTermLoss: loss("stcg111A") + loss("stcgOther"),
        longTermLoss: loss("ltcg112A") + loss("ltcgOther"),
      },
    },
    notes,
    warnings,
    disclaimers: [...DISCLAIMERS],
  };
}

function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/** One "BE" row, with the arithmetic of CBDT ITR-2 rules 84 to 89 and the
 * rounding of the utility's CSV instructions: columns 6, 7, 9, 11, 13 and 14 in
 * whole rupees, quantities and prices to four decimals. */
function row112A(
  lot: BrokerLot,
  fmvPerUnit: number,
  expense: number,
): { cells: (string | number)[]; cost: number } {
  const quantity = round4(lot.quantity);
  const price = round4(lot.sellValue / lot.quantity);
  const fmv = round4(fmvPerUnit);
  const full = Math.round(quantity * price);
  const totalFmv = Math.round(quantity * fmv);
  const lower = Math.min(full, totalFmv);
  const higher = Math.max(Math.round(lot.buyValue), lower);
  const deductions = Math.round(higher + expense);
  return {
    // s.55(2)(ac) on the lot itself, to the paisa.
    cost: Math.max(
      lot.buyValue,
      Math.min(sumRupees([lot.quantity * fmvPerUnit]), lot.sellValue),
    ),
    cells: [
      "BE",
      lot.isin ?? "",
      // The instructions allow letters, digits and spaces only.
      lot.name.replace(/[^A-Za-z0-9]+/g, " ").trim(),
      quantity,
      price,
      full,
      higher,
      lot.buyValue,
      lower,
      fmv,
      totalFmv,
      expense,
      deductions,
      full - deductions,
    ],
  };
}

/** Lots bought after 31 January 2018 make ONE row: the utility's instructions
 * want INNOTREQUIRD and CONSOLIDATED for "AE" with columns 4, 5 and 10 blank,
 * and rule 173 refuses a value above zero in columns 4, 5, 10 and 11. */
function build112A(
  grandfathered: (string | number)[][],
  later: ClassifiedLot[],
): Schedule112ARows {
  const rows = [...grandfathered];
  if (later.length > 0) {
    const full = Math.round(sumRupees(later.map((l) => l.sellValue)));
    const cost = sumRupees(later.map((l) => l.cost));
    const expense = sumRupees(later.map((l) => l.expenses));
    const deductions = Math.round(Math.round(cost) + expense);
    rows.push([
      "AE",
      "INNOTREQUIRD",
      "CONSOLIDATED",
      "",
      "",
      full,
      Math.round(cost),
      cost,
      0,
      "",
      0,
      expense,
      deductions,
      full - deductions,
    ]);
  }
  const total = (column: number) =>
    Math.round(sumRupees(rows.map((r) => Number(r[column - 1]))));
  return {
    columns: COLUMNS_112A,
    rows,
    csv: rows.map((r) => r.join(",")).join("\n"),
    totals: {
      fullConsideration: total(6),
      costWithoutIndexation: total(7),
      costOfAcquisition: total(8),
      lowerOfSaleAndFmv: total(9),
      totalFmv: total(11),
      expenditure: total(12),
      totalDeductions: total(13),
      balance: total(14),
    },
    notes:
      rows.length === 0
        ? []
        : [
            "Columns and codes are those of CSV_112A.csv in the offline ITR-2 utility: column 1a is BE (on or before 31 January 2018) or AE (after). Paste the rows under the header of the template you download, and check first that its columns and column 1a values are the same",
            "AE lots are one consolidated row because the official instructions and validation rule 173 leave no room for a quantity or price on an AE row; BE lots are one row each",
          ],
  };
}
