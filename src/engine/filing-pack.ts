import { type Regime, roundToNearest, type TaxBreakdown } from "./compute.js";
import { parseIsoDate } from "./dates.js";
import { computeHouseProperty, type HouseInput } from "./house-property.js";
import type { ItrForm } from "./itr-form.js";
import { computePresumptiveIncome } from "./presumptive.js";
import { DEFAULT_FY, loadRulePack, type RulePack } from "./rulepack.js";

/** What a person types into the income tax portal, schedule by schedule, for
 * ITR-1 to ITR-4 of AY 2026-27. It arranges figures the person already has;
 * it does not work out tax. Every line comes from `PACK_FIELDS`, whose paths
 * are walked in the tests against the department's schemas in
 * data/schemas/ay2026-27/. Item numbers and labels are the ones quoted in the
 * notified forms, the CBDT validation rules, the schemas and the ITR-2 utility
 * for AY 2026-27; a line whose number none of them quotes has no `item`. */

/** Where a figure goes on one form. `[]` in a path stands for a row. */
export interface PackField {
  schedule: string;
  item?: string;
  label: string;
  /** "type": the person enters it. "check": the portal works it out (or fills
   * it from another schedule) and the person compares. */
  enter: "type" | "check";
  path: string;
}

export interface PackEntry extends PackField {
  /** Whole rupees, or text for a name, a code, a date or a flag. */
  value: number | string;
}

export interface PackEmployer {
  name: string;
  /** Needed when `tds` is above zero. */
  tan?: string | undefined;
  /** s.17(1), Form 16 Part B item 1(a). */
  salary17_1: number;
  /** s.17(2). */
  perquisites17_2?: number | undefined;
  /** s.17(3). */
  profits17_3?: number | undefined;
  /** Exempt allowances keyed by the schema's code, e.g. "10(13A)". */
  exemptAllowances?: Record<string, number> | undefined;
  tds?: number | undefined;
  /** The income shown against this TAN in the salary TDS table (Form 26AS). */
  incomeReportedForTds?: number | undefined;
}

export interface PackHouse {
  use: "selfOccupied" | "letOut" | "deemedLetOut";
  /** Rent for the whole house, before the owner's share is taken. */
  grossRent?: number | undefined;
  unrealisedRent?: number | undefined;
  municipalTaxes?: number | undefined;
  /** The filer's share of the house in percent. Default 100. */
  ownershipPct?: number | undefined;
  /** The filer's own s.24(b) interest for the year. */
  interest?: number | undefined;
  /** See HouseInput: false for an older or a repair loan. Default true. */
  loanQualifiesForHigherCap?: boolean | undefined;
}

export interface PackGain {
  saleValue: number;
  cost: number;
  expenses?: number | undefined;
}

export interface PackLtcg112A extends PackGain {
  /** Any of it bought on or before 31 January 2018. Those shares need a row
   * each in Schedule 112A, which this pack cannot build from totals. */
  boughtBefore1Feb2018: boolean;
}

export interface PackTds {
  deductorName: string;
  tan: string;
  /** The schema code ("94A") or the Form 26AS spelling ("194A"). */
  section: string;
  amountPaid: number;
  tdsDeducted: number;
  /** Credit taken this year; the rest is carried forward. Default: all. */
  tdsClaimed?: number | undefined;
  headOfIncome: "HP" | "BP" | "CG" | "OS" | "EI" | "NA";
}

export interface PackChallan {
  bsrCode: string;
  /** YYYY-MM-DD. */
  date: string;
  serial: number;
  amount: number;
}

export interface PackPresumptive {
  s44AD?:
    | {
        bankReceipts: number;
        cashReceipts?: number | undefined;
        otherModeReceipts?: number | undefined;
        /** Declared where higher than the minimum on that part. */
        profitOnBankReceipts?: number | undefined;
        profitOnOtherReceipts?: number | undefined;
      }
    | undefined;
  s44ADA?:
    | {
        bankReceipts: number;
        cashReceipts?: number | undefined;
        otherModeReceipts?: number | undefined;
        profit?: number | undefined;
      }
    | undefined;
  s44AE?:
    | {
        registrationNumber: string;
        held: "OWN" | "LEASE" | "HIRED";
        /** Gross vehicle weight in whole tons. */
        tons: number;
        months: number;
        profit?: number | undefined;
      }[]
    | undefined;
}

export interface FilingPackInput {
  form: ItrForm;
  regime: Regime;
  employers?: PackEmployer[] | undefined;
  professionalTax?: number | undefined;
  houses?: PackHouse[] | undefined;
  stcg111A?: PackGain | undefined;
  ltcg112A?: PackLtcg112A | undefined;
  otherSources?:
    | {
        savingsInterest?: number | undefined;
        depositInterest?: number | undefined;
        taxRefundInterest?: number | undefined;
        dividend?: number | undefined;
        other?: { nature: string; amount: number }[] | undefined;
      }
    | undefined;
  /** Keyed by section as printed, e.g. "80C", "80CCD(1B)". */
  chapterVIA?: Record<string, number> | undefined;
  tdsOther?: PackTds[] | undefined;
  taxPayments?: PackChallan[] | undefined;
  presumptive?: PackPresumptive | undefined;
  /** From compute_tax, for the lines the portal works out itself. */
  breakdown?: TaxBreakdown | undefined;
}

export interface FilingPack {
  form: ItrForm;
  regime: Regime;
  ay: string;
  entries: PackEntry[];
  /** Parts of this return the pack says nothing about. */
  notCovered: string[];
  warnings: string[];
  notes: string[];
  disclaimers: string[];
}

const FORMS: ItrForm[] = ["ITR-1", "ITR-2", "ITR-3", "ITR-4"];

const DISCLAIMERS = [
  "Not tax advice. Arranges the figures supplied; the portal's own validation and a qualified practitioner have the last word.",
  "This is not the whole return: read notCovered before submitting.",
];

/* ---------------------------------------------------------------- codes -- */

/** Schema code -> section as Form 26AS prints it (enum of TDSSection; the
 * 92x codes are salary and belong in the salary table). */
export const TDS_SECTION_CODES: Record<string, string> = {
  "192A": "192A",
  "193": "193",
  "194": "194",
  "94A": "194A",
  "94B": "194B",
  "94BA": "194BA",
  "4BB": "194BB",
  "94C": "194C",
  "94D": "194D",
  "4DA": "194DA",
  "94E": "194E",
  "4EE": "194EE",
  "4F": "194F",
  "4G": "194G",
  "4H": "194H",
  "4-IA": "194I(a)",
  "4-IB": "194I(b)",
  "4IA": "194IA",
  "4IB": "194IB",
  "4IC": "194IC",
  "94J-A": "194J(a)",
  "94J-B": "194J(b)",
  "94K": "194K",
  "4LA": "194LA",
  "4LB": "194LB",
  "4LC1": "194LC",
  "4LC2": "194LC",
  "4LC3": "194LC",
  "4BA1": "194LBA(a)",
  "4BA2": "194LBA(b)",
  LBA1: "194LBA(a)",
  LBA2: "194LBA(b)",
  LBA3: "194LBA(c)",
  LBB: "194LBB",
  "94R": "194R",
  "94S": "194S",
  "94B-P": "194B",
  "94R-P": "194R",
  "94S-P": "194S",
  LBC: "194LBC",
  "4LD": "194LD",
  "94M": "194M",
  "94N": "194N",
  "94N-F": "194N",
  "94N-C": "194N",
  "94N-FT": "194N",
  "94O": "194O",
  "94P": "194P",
  "94Q": "194Q",
  "195": "195",
  "96A": "196A",
  "96B": "196B",
  "96C": "196C",
  "96D": "196D",
  "96DA": "196D(1A)",
  "94BA-P": "194BA(2)",
  "94T": "194T",
};

/** Exempt allowance codes (enum of SalNatureDesc) and the regime that bars
 * each: ITR-2 validation rules 53 to 55, ITR-3 rule 198, ITR-4 rules 198 on. */
export const EXEMPT_ALLOWANCES: Record<string, Regime | null> = {
  "10(5)": "new",
  "10(6)": null,
  "10(7)": null,
  "10(10)": null,
  "10(10A)": null,
  "10(10AA)": null,
  "10(10B)(i)": null,
  "10(10B)(ii)": null,
  "10(10C)": null,
  "10(10CC)": null,
  "10(13A)": "new",
  "10(14)(i)": "new",
  "10(14)(ii)": "new",
  "10(14)(i)(115BAC)": "old",
  "10(14)(ii)(115BAC)": "old",
  EIC: null,
  "10(17)": "new",
};

interface ViaSection {
  section: string;
  label: string;
  key: string;
  /** Item letter in Schedule VI-A of ITR-2 and of ITR-3. */
  itr2: string;
  itr3: string;
  /** Filled by the portal from a schedule of its own. */
  schedule?: string;
  forms?: ItrForm[];
}

const VIA: ViaSection[] = [
  {
    section: "80C",
    label:
      "80C - Life insurance premium, deferred annuity, contributions to provident fund, subscription to certain equity shares or debentures, etc.",
    key: "Section80C",
    itr2: "a",
    itr3: "a",
  },
  {
    section: "80CCC",
    label: "80CCC - Payment in respect Pension Fund",
    key: "Section80CCC",
    itr2: "b",
    itr3: "b",
  },
  {
    section: "80CCD(1)",
    label: "80CCD(1) - Contribution to pension scheme of Central Government",
    key: "Section80CCDEmployeeOrSE",
    itr2: "c",
    itr3: "c",
  },
  {
    section: "80CCD(1B)",
    label: "80CCD(1B) - Contribution to pension scheme of Central Government",
    key: "Section80CCD1B",
    itr2: "d",
    itr3: "d",
  },
  {
    section: "80CCD(2)",
    label:
      "80CCD(2) - Contribution to pension scheme of Central Government by the Employer",
    key: "Section80CCDEmployer",
    itr2: "e",
    itr3: "e",
  },
  {
    section: "80D",
    label: "80D",
    key: "Section80D",
    itr2: "f",
    itr3: "f",
    schedule: "80D",
  },
  {
    section: "80DD",
    label:
      "80DD - Maintenance including medical treatment of a dependant who is a person with disability",
    key: "Section80DD",
    itr2: "g",
    itr3: "g",
    schedule: "80DD",
  },
  {
    section: "80DDB",
    label: "80DDB - Medical treatment of specified disease",
    key: "Section80DDB",
    itr2: "h",
    itr3: "h",
  },
  {
    section: "80E",
    label: "80E - Interest on loan taken for higher education",
    key: "Section80E",
    itr2: "i",
    itr3: "i",
  },
  {
    section: "80EE",
    label: "80EE - Interest on loan taken for residential house property",
    key: "Section80EE",
    itr2: "j",
    itr3: "j",
  },
  {
    section: "80EEA",
    label:
      "80EEA - Deduction in respect of interest on loan taken for certain house property",
    key: "Section80EEA",
    itr2: "k",
    itr3: "k",
  },
  {
    section: "80EEB",
    label: "80EEB - Deduction in respect of purchase of electric vehicle",
    key: "Section80EEB",
    itr2: "l",
    itr3: "l",
  },
  {
    section: "80G",
    label: "80G - Donations to certain funds, charitable institutions, etc",
    key: "Section80G",
    itr2: "m",
    itr3: "m",
    schedule: "80G",
  },
  {
    section: "80GG",
    label: "80GG - Rent paid (Please furnish form 10BA to claim the deduction)",
    key: "Section80GG",
    itr2: "n",
    itr3: "n",
  },
  {
    section: "80GGA",
    label:
      "80GGA - Certain donations for scientific research or rural development",
    key: "Section80GGA",
    itr2: "o",
    itr3: "o",
    schedule: "80GGA",
    forms: ["ITR-1", "ITR-2", "ITR-3"],
  },
  {
    section: "80GGC",
    label: "80GGC - Donation to Political party",
    key: "Section80GGC",
    itr2: "p",
    itr3: "o(i)",
    schedule: "80GGC",
  },
  {
    section: "80QQB",
    label: "80QQB - Royalty income of authors of certain books",
    key: "Section80QQB",
    itr2: "q",
    itr3: "w",
    forms: ["ITR-2", "ITR-3"],
  },
  {
    section: "80RRB",
    label: "80RRB - Royalty on patents",
    key: "Section80RRB",
    itr2: "r",
    itr3: "x",
    forms: ["ITR-2", "ITR-3"],
  },
  {
    section: "80TTA",
    label:
      "80TTA - Interest on saving bank Accounts in case of other than Resident senior citizens",
    key: "Section80TTA",
    itr2: "s",
    itr3: "3(i)",
  },
  {
    section: "80TTB",
    label: "80TTB - Interest on deposits in case of Resident senior citizens",
    key: "Section80TTB",
    itr2: "t",
    itr3: "3(ii)",
  },
  {
    section: "80U",
    label: "80U - In case of a person with disability",
    key: "Section80U",
    itr2: "u",
    itr3: "3(iii)",
    schedule: "80U",
  },
  {
    section: "80CCH",
    label: "80CCH - Contribution to Agnipath Scheme",
    key: "AnyOthSec80CCH",
    itr2: "ua",
    itr3: "3(iv)",
  },
];

/** The only Chapter VI-A deductions the new regime keeps for these forms
 * (ITR-1 rule 146, ITR-4 part C rule: "other than 80CCD (2) and 80CCH"). */
const VIA_NEW_REGIME = new Set(["80CCD(2)", "80CCH"]);

/* --------------------------------------------------------------- fields -- */

type Fields = Record<string, PackField>;
type Row = [
  key: string,
  item: string,
  label: string,
  enter: PackField["enter"],
  path: string,
];

function fields(schedule: string, prefix: string, rows: Row[]): Fields {
  return Object.fromEntries(
    rows.map(([key, item, label, enter, path]) => [
      key,
      {
        schedule,
        ...(item ? { item } : {}),
        label,
        enter,
        path: `ITR.${prefix}${path}`,
      },
    ]),
  );
}

/** The house rows are the same on every form; only the 1a, 1e, 1f and 1k
 * numbers are quoted for ITR-2 and ITR-3 alone. */
// biome-ignore format: a table reads best with one line per field
function houseFields(prefix: string, full: boolean): Fields {
  const n = (item: string) => (full ? item : "");
  const p = "PropertyDetails[].";
  const r = `${p}Rentdetails.`;
  return fields("Schedule HP", prefix, [
    ["hp.use", "", "Type of House property (L let out, D deemed let out, S self occupied)", "type", `${p}ifLetOut`],
    ["hp.share", "", "Your percentage share in the property", "type", `${p}AsseseeShareProperty`],
    ["hp.rent", n("1a"), "Gross rent received or receivable or lettable value", "type", `${r}AnnualLetableValue`],
    ["hp.unrealised", "1b", "The amount of rent which cannot be realized", "type", `${r}RentNotRealized`],
    ["hp.tax", "1c", "Tax paid to local authorities", "type", `${r}LocalTaxes`],
    ["hp.less", "1d", "Total (1b + 1c)", "check", `${r}TotalUnrealizedAndTax`],
    ["hp.annual", n("1e"), "Annual value (1a - 1d)", "check", `${r}BalanceALV`],
    ["hp.owned", n("1f"), "Annual value of the property owned (own percentage share x 1e)", "check", `${r}AnnualOfPropOwned`],
    ["hp.std", "1g", "30% of the annual value of the property owned", "check", `${r}ThirtyPercentOfBalance`],
    ["hp.interest", "1h", "Interest payable on borrowed capital", "type", `${r}IntOnBorwCap`],
    ["hp.deduct", "1i", "Total (1g + 1h)", "check", `${r}TotalDeduct`],
    ["hp.income", n("1k"), "Income from house property", "check", `${r}IncomeOfHP`],
    ["hp.total", n("3"), "Income under the head 'Income from house property'", "check", "TotalIncomeChargeableUnHP"],
  ]);
}

/** ITR-1 and ITR-4. `b` is the salary block's number: B1 on ITR-1, B2 on
 * ITR-4 (whose B1 is business income). */
// biome-ignore format: a table reads best with one line per field
function simpleForm(root: string, income: string, b: "B1" | "B2"): Fields {
  const itr4 = b === "B2";
  const inc = `${root}.${income}.`;
  const gti = "Part B - Gross Total Income";
  return {
    ...fields(
      "Filing status",
      `${root}.`,
      itr4
        ? []
        : [
            ["optOut", "", "Do you wish to exercise the option u/s 115BAC(6) of Opting out of new tax regime?", "type", "FilingStatus.OptOutNewTaxRegime"],
          ],
    ),
    ...fields(gti, inc, [
      ["s.salary", itr4 ? "B2(i)(a)" : "B1(ia)", "Salary as per section 17(1)", "type", "Salary"],
      ["s.perquisites", itr4 ? "B2(i)(b)" : "", "Value of perquisites as per section 17(2)", "type", "PerquisitesValue"],
      ["s.profits", itr4 ? "B2(i)(c)" : "", "Profit in lieu of salary as per section 17(3)", "type", "ProfitsInSalary"],
      ["s.gross", "", "Gross Salary", "check", "GrossSalary"],
      ["s.allowance.code", "", "Nature of the exempt allowance u/s 10", "type", "AllwncExemptUs10.AllwncExemptUs10Dtls[].SalNatureDesc"],
      ["s.allowance.amount", "", "Amount of that allowance exempt u/s 10", "type", "AllwncExemptUs10.AllwncExemptUs10Dtls[].SalOthAmount"],
      ["s.allowance.total", "", "Total of all allowances to the extent exempt u/s 10", "check", "AllwncExemptUs10.TotalAllwncExemptUs10"],
      ["s.net", `${b}(iii)`, "Net salary", "check", "NetSalary"],
      ["s.ded16", `${b}(iv)`, "Deductions u/s 16", "check", "DeductionUs16"],
      ["s.std", "", "Standard deduction u/s 16(ia)", "check", "DeductionUs16ia"],
      ["s.ptax", "", "Professional tax u/s 16(iii)", "type", "ProfessionalTaxUs16iii"],
      ["s.head", `${b}(v)`, "Income chargeable under 'Salaries'", "check", "IncomeFromSal"],
    ]),
    ...houseFields(inc, false),
    ...fields(gti, inc, [
      ["os.code", "", "Income from other sources: nature (SAV savings bank interest, IFD deposit interest, TAX income tax refund interest, DIV dividend, OTH any other)", "type", "OthersInc.OthersIncDtlsOthSrc[].OthSrcNatureDesc"],
      ["os.nature", "", "Description of the other income", "type", "OthersInc.OthersIncDtlsOthSrc[].OthSrcOthNatOfInc"],
      ["os.amount", "", "Amount of that income", "type", "OthersInc.OthersIncDtlsOthSrc[].OthSrcOthAmount"],
      ["os.gross", "", "Income from Other Sources", "check", "IncomeOthSrc"],
    ]),
    ...viaFields(
      itr4 ? "ITR-4" : "ITR-1",
      "Part C - Deductions and Taxable Total Income",
      inc,
    ),
    ...fields("Part C - Deductions and Taxable Total Income", inc, [
      ["via.total", "", "Total deductions", "check", "DeductUndChapVIA.TotalChapVIADeductions"],
      ["totalIncome", "", "Total income", "check", "TotalIncome"],
    ]),
    ...fields(itr4 ? "Schedule EI" : "Exempt Income", `${root}.LTCG112A.`, [
      ["simple112A.sale", "i", "Long term capital gains as per sec 112A: total sale consideration", "type", "TotSaleCnsdrn"],
      ["simple112A.cost", "ii", "Long term capital gains as per sec 112A: total cost of acquisition", "type", "TotCstAcqisn"],
      ["simple112A.gain", "iii", "Long term capital gains as per sec 112A (i - ii)", "check", "LongCap112A"],
    ]),
    ...fields(
      "Part D - Tax computation",
      `${root}.${itr4 ? "" : "ITR1_"}TaxComputation.`,
      [
        ["tax.total", "", "Tax payable on total income", "check", "TotalTaxPayable"],
        ["tax.rebate", "", "Rebate u/s 87A", "check", "Rebate87A"],
        ["tax.afterRebate", "", "Tax after Rebate", "check", "TaxPayableOnRebate"],
        ["tax.cess", "", "Health and Education Cess", "check", "EducationCess"],
        ["tax.gross", "", "Total Tax & Cess", "check", "GrossTaxLiability"],
      ],
    ),
    ...fields("Schedule TDS1", `${root}.TDSonSalaries.`, [
      ["tds1.tan", "", "Tax Deduction Account Number (TAN) of the Employer", "type", "TDSonSalary[].EmployerOrDeductorOrCollectDetl.TAN"],
      ["tds1.name", "", "Name of the Employer", "type", "TDSonSalary[].EmployerOrDeductorOrCollectDetl.EmployerOrDeductorOrCollecterName"],
      ["tds1.income", "", "Income chargeable under Salaries", "type", "TDSonSalary[].IncChrgSal"],
      ["tds1.tds", itr4 ? "col 4" : "col 5", "Total tax deducted", "type", "TDSonSalary[].TotalTDSSal"],
      ["tds1.total", itr4 ? "col 4 total" : "col 5 total", "Total tax deducted, all employers", "check", "TotalTDSonSalaries"],
    ]),
    ...fields(
      "Schedule TDS2",
      `${root}.TDSonOthThanSals.`,
      itr4
        ? [
            ["tds2.tan", "", "TAN of the Deductor", "type", "TDSonOthThanSalDtls[].TANOfDeductor"],
            ["tds2.section", "", "Section under which TDS is deducted", "type", "TDSonOthThanSalDtls[].TDSSection"],
            ["tds2.deducted", "col 5", "TDS deducted", "type", "TDSonOthThanSalDtls[].TDSDeducted"],
            ["tds2.claimed", "col 6", "TDS credit claimed this year", "type", "TDSonOthThanSalDtls[].TDSClaimed"],
            ["tds2.paid", "col 7", "Gross Amount", "type", "TDSonOthThanSalDtls[].GrossAmount"],
            ["tds2.head", "col 8", "Head of Income", "type", "TDSonOthThanSalDtls[].HeadOfIncome"],
            ["tds2.carried", "", "TDS credit being carried forward", "check", "TDSonOthThanSalDtls[].TDSCreditCarriedFwd"],
            ["tds2.total", "", "Total TDS credit claimed this year", "check", "TotalTDSonOthThanSals"],
          ]
        : [
            ["tds2.tan", "", "TAN of the Deductor", "type", "TDSonOthThanSal[].EmployerOrDeductorOrCollectDetl.TAN"],
            ["tds2.name", "", "Name of the Deductor", "type", "TDSonOthThanSal[].EmployerOrDeductorOrCollectDetl.EmployerOrDeductorOrCollecterName"],
            ["tds2.section", "", "Section under which TDS is deducted", "type", "TDSonOthThanSal[].TDSSection"],
            ["tds2.paid", "", "Gross payment on which tax was deducted", "type", "TDSonOthThanSal[].AmtForTaxDeduct"],
            ["tds2.year", "", "Year of tax deduction (2025 is FY 2025-26)", "type", "TDSonOthThanSal[].DeductedYr"],
            ["tds2.deducted", "col 5", "Tax deducted", "type", "TDSonOthThanSal[].TotTDSOnAmtPaid"],
            ["tds2.claimed", "col 6", "TDS Credit out of (5) claimed this year", "type", "TDSonOthThanSal[].ClaimOutOfTotTDSOnAmtPaid"],
            ["tds2.total", "col 6 total", "Total TDS credit claimed this year", "check", "TotalTDSonOthThanSals"],
          ],
    ),
    ...challanFields(
      itr4 ? `${root}.ScheduleIT.` : `${root}.TaxPayments.`,
      false,
    ),
    ...fields("Taxes Paid and Verification", `${root}.TaxPaid.TaxesPaid.`, [
      ["paid.advance", "", "Advance Tax", "check", "AdvanceTax"],
      ["paid.tds", "", "TDS", "check", "TDS"],
      ["paid.self", "", "Self Assessment Tax", "check", "SelfAssessmentTax"],
    ]),
  };
}

// biome-ignore format: a table reads best with one line per field
function challanFields(prefix: string, full: boolean): Fields {
  const n = (item: string) => (full ? item : "");
  return fields("Schedule IT", prefix, [
    ["it.bsr", n("col 2"), "BSR Code", "type", "TaxPayment[].BSRCode"],
    ["it.date", n("col 3"), "Date of Deposit", "type", "TaxPayment[].DateDep"],
    ["it.serial", n("col 4"), "Serial Number of Challan", "type", "TaxPayment[].SrlNoOfChaln"],
    ["it.amount", full ? "col 5" : "col 4", full ? "Amount" : "Tax Paid", "type", "TaxPayment[].Amt"],
    ["it.total", full ? "col 5 total" : "col 4 total", "Total of advance tax and self assessment tax", "check", "TotalTaxPayments"],
  ]);
}

function viaFields(form: ItrForm, schedule: string, prefix: string): Fields {
  const full = form === "ITR-2" || form === "ITR-3";
  return fields(
    schedule,
    prefix,
    VIA.filter((v) => !v.forms || v.forms.includes(form)).map((v) => [
      `via.${v.section}`,
      full ? (form === "ITR-2" ? v.itr2 : v.itr3) : "",
      v.label,
      v.schedule ? "check" : "type",
      `UsrDeductUndChapVIA.${v.key}`,
    ]),
  );
}

/** ITR-2 and ITR-3 share these schedules; Schedule CG and Part B number them
 * one apart. */
// biome-ignore format: a table reads best with one line per field
function fullForm(root: "ITR2" | "ITR3"): Fields {
  const itr3 = root === "ITR3";
  const st = itr3 ? "A3" : "A2";
  const lt = itr3 ? "B4" : "B3";
  const tti = `${root}.PartB_TTI.`;
  const onTI = "ComputationOfTaxLiability.TaxPayableOnTI.";
  const after = itr3 ? onTI : "ComputationOfTaxLiability.";
  const n = (itr2Item: string, itr3Item: string) =>
    itr3 ? itr3Item : itr2Item;
  return {
    ...fields(
      "Part A - General",
      `${root}.`,
      itr3
        ? []
        : [
            ["optOut", "", "Do you wish to exercise the option u/s 115BAC(6) of Opting out of new tax regime?", "type", "PartA_GEN1.FilingStatus.OptOutNewTaxRegime"],
          ],
    ),
    ...fields("Schedule S", `${root}.ScheduleS.`, [
      ["e.name", "", "Name of Employer", "type", "Salaries[].NameOfEmployer"],
      ["e.tan", "", "TAN of Employer (mandatory if tax is deducted)", "type", "Salaries[].TANofEmployer"],
      ["e.gross", "1", "Gross Salary", "check", "Salaries[].Salarys.GrossSalary"],
      ["e.salary", "1a", "Salary as per section 17(1)", "type", "Salaries[].Salarys.Salary"],
      ["e.perquisites", "1b", "Value of perquisites as per section 17(2)", "type", "Salaries[].Salarys.ValueOfPerquisites"],
      ["e.profits", "1c", "Profit in lieu of salary as per section 17(3)", "type", "Salaries[].Salarys.ProfitsinLieuOfSalary"],
      ["s.gross", "2", "Total gross salary (from all employers)", "check", "TotalGrossSalary"],
      ["s.allowance.code", "3", "Nature of the exempt allowance u/s 10", "type", "AllwncExemptUs10.AllwncExemptUs10Dtls[].SalNatureDesc"],
      ["s.allowance.amount", "3", "Amount of that allowance exempt u/s 10", "type", "AllwncExemptUs10.AllwncExemptUs10Dtls[].SalOthAmount"],
      ["s.allowance.total", "3", "Allowances to the extent exempt u/s 10", "check", "AllwncExtentExemptUs10"],
      ["s.net", "4", "Net Salary", "check", "NetSalary"],
      ["s.ded16", "5", "Deduction u/s 16", "check", "DeductionUS16"],
      ["s.std", "5a", "Standard deduction u/s 16(ia)", "check", "DeductionUnderSection16ia"],
      ["s.ptax", "5c", "Professional tax u/s 16(iii)", "type", "ProfessionalTaxUs16iii"],
      ["s.head", "6", "Income chargeable under the Head 'Salaries'", "check", "TotIncUnderHeadSalaries"],
    ]),
    ...houseFields(`${root}.ScheduleHP.`, true),
    ...fields("Schedule CG", `${root}.ScheduleCGFor23.ShortTermCapGainFor23.`, [
      ["st.section", st, "Section of the equity share or equity oriented mutual fund gain (1A is 111A)", "type", "EquityMFonSTT[].MFSectionCode"],
      ["st.sale", `${st}a`, "Full value of consideration", "type", "EquityMFonSTT[].EquityMFonSTTDtls.FullConsideration"],
      ["st.cost", `${st}b(i)`, "Cost of acquisition without indexation", "type", "EquityMFonSTT[].EquityMFonSTTDtls.DeductSec48.AquisitCost"],
      ["st.expenses", `${st}b(iii)`, "Expenditure wholly and exclusively in connection with transfer", "type", "EquityMFonSTT[].EquityMFonSTTDtls.DeductSec48.ExpOnTrans"],
      ["st.deduct", `${st}b(iv)`, "Total (i + ii + iii)", "check", "EquityMFonSTT[].EquityMFonSTTDtls.DeductSec48.TotalDedn"],
      ["st.balance", `${st}c`, "Balance", "check", "EquityMFonSTT[].EquityMFonSTTDtls.BalanceCG"],
      ["st.gain", `${st}e`, "Short-term capital gain on equity share or equity oriented mutual fund (STT paid)", "check", "EquityMFonSTT[].EquityMFonSTTDtls.CapgainonAssets"],
    ]),
    ...fields("Schedule 112A", `${root}.Schedule112A.`, [
      ["112A.when", "1a", "Share/Unit acquired (AE is after 31st January 2018)", "type", "Schedule112ADtls[].ShareOnOrBefore"],
      ["112A.isin", "2", "ISIN Code", "type", "Schedule112ADtls[].ISINCode"],
      ["112A.name", "3", "Name of the Share/Unit", "type", "Schedule112ADtls[].ShareUnitName"],
      ["112A.sale", "6", "Full Value of Consideration", "type", "Schedule112ADtls[].TotSaleValue"],
      ["112A.costUsed", "7", "Cost of acquisition without indexation (higher of 8 or 9)", "check", "Schedule112ADtls[].CostAcqWithoutIndx"],
      ["112A.cost", "8", "Cost of acquisition", "type", "Schedule112ADtls[].AcquisitionCost"],
      ["112A.expenses", "12", "Expenditure wholly and exclusively in connection with transfer", "type", "Schedule112ADtls[].ExpExclCnctTransfer"],
      ["112A.deduct", "13", "Total deductions (7+12)", "check", "Schedule112ADtls[].TotalDeductions"],
      ["112A.balance", "14", "Balance (6-13)", "check", "Schedule112ADtls[].Balance"],
      ["112A.saleTotal", "6 total", "Full Value of Consideration, all rows", "check", "SaleValue112A"],
      ["112A.deductTotal", "13 total", "Total deductions, all rows", "check", "Deductions112A"],
      ["112A.total", "14 total", "Balance, all rows", "check", "Balance112A"],
    ]),
    ...fields(
      "Schedule CG",
      `${root}.ScheduleCGFor23.LongTermCapGain23.SaleOfEquityShareUs112A.`,
      [
        ["lt.balance", `${lt}a`, "LTCG u/s 112A (column 14 of Schedule 112A)", "check", "BalanceCG"],
        ["lt.gain", `${lt}c`, `Long-term Capital Gains on assets at ${lt} above`, "check", "CapgainonAssets"],
      ],
    ),
    ...fields("Schedule OS", `${root}.ScheduleOS.IncOthThanOwnRaceHorse.`, [
      ["os.gross", "1", "Gross income chargeable to tax at normal applicable rates", "check", "GrossIncChrgblTaxAtAppRate"],
      ["os.dividendGross", "1a", "Dividends, Gross", "check", "DividendGross"],
      ["os.dividend", "1ai", "Dividend income [other than (ii) and (iii)]", "type", "DividendOthThan22e"],
      ["os.interestGross", "1b", "Interest, Gross", "check", "InterestGross"],
      ["os.savings", "1bi", "From Savings Bank", "type", "IntrstFrmSavingBank"],
      ["os.deposit", "1bii", "From Deposit (Bank/ Post Office/ Co-operative)", "type", "IntrstFrmTermDeposit"],
      ["os.refund", "1biii", "From Income Tax refund", "type", "IntrstFrmIncmTaxRefund"],
      ["os.otherGross", "1e", "Any other income", "check", "AnyOtherIncome"],
      ["os.nature", "1e", "Nature of the other income", "type", "OthersInc.OthersIncDtls[].OthNatOfInc"],
      ["os.amount", "1e", "Amount of that income", "type", "OthersInc.OthersIncDtls[].OthAmount"],
    ]),
    ...viaFields(
      itr3 ? "ITR-3" : "ITR-2",
      "Schedule VI-A",
      `${root}.ScheduleVIA.`,
    ),
    ...fields("Part B-TI", `${root}.PartB-TI.`, [
      ["via.total", n("11", "12c"), "Deductions under Chapter VI-A", "check", itr3 ? "DeductionsUndSchVIADtl.TotDeductUndSchVIA" : "DeductionsUnderScheduleVIA"],
      ["totalIncome", n("12", "14"), "Total income", "check", "TotalIncome"],
    ]),
    ...fields("Part B-TTI", tti, [
      ["tax.normal", "2a", `Tax at normal rates on ${n("15", "17")} of Part B-TI`, "check", `${onTI}TaxAtNormalRatesOnAggrInc`],
      ["tax.special", "2b", "Tax at special rates (total of col (ii) of Schedule-SI)", "check", `${onTI}TaxAtSpecialRates`],
      ["tax.total", "2d", "Tax Payable on Total Income (2a + 2b - 2c)", "check", `${onTI}TaxPayableOnTotInc`],
      ["tax.rebate", n("3", "2e"), "Rebate under section 87A", "check", `${after}Rebate87A`],
      ["tax.afterRebate", n("4", "2f"), `Tax payable after rebate (2d - ${n("3", "2e")})`, "check", `${after}TaxPayableOnRebate`],
      ["tax.surcharge", n("5iv", "2giv"), "Surcharge", "check", `${after}TotalSurcharge`],
      ["tax.cess", n("6", "2h"), "Health and Education cess", "check", `${after}EducationCess`],
      ["tax.gross", n("7", "2i"), "Gross tax liability", "check", `${after}GrossTaxLiability`],
    ]),
    ...fields("Schedule TDS1", `${root}.ScheduleTDS1.`, [
      ["tds1.tan", "col 2", "Tax Deduction Account Number (TAN) of the Employer", "type", "TDSonSalary[].EmployerOrDeductorOrCollectDetl.TAN"],
      ["tds1.name", "col 3", "Name of Employer", "type", "TDSonSalary[].EmployerOrDeductorOrCollectDetl.EmployerOrDeductorOrCollecterName"],
      ["tds1.income", "col 4", "Income chargeable under Salaries", "type", "TDSonSalary[].IncChrgSal"],
      ["tds1.tds", "col 5", "Total tax deducted", "type", "TDSonSalary[].TotalTDSSal"],
      ["tds1.total", "col 5 total", "Total tax deducted, all employers", "check", "TotalTDSonSalaries"],
    ]),
    ...fields("Schedule TDS2", `${root}.ScheduleTDS2.`, [
      ["tds2.credit", "", "TDS credit relating to self or other person (S is self)", "type", "TDSOthThanSalaryDtls[].TDSCreditName"],
      ["tds2.tan", n("col 4", ""), "TAN of the Deductor", "type", "TDSOthThanSalaryDtls[].TANOfDeductor"],
      ["tds2.section", "", "Section under which TDS is deducted", "type", "TDSOthThanSalaryDtls[].TDSSection"],
      ["tds2.deducted", n("col 7", ""), "TDS of the current FY: deducted in own hands", "type", "TDSOthThanSalaryDtls[].TaxDeductCreditDtls.TaxDeductedOwnHands"],
      ["tds2.claimed", "col 9", "TDS credit being claimed this year: in own hands", "type", "TDSOthThanSalaryDtls[].TaxDeductCreditDtls.TaxClaimedOwnHands"],
      ["tds2.paid", n("col 11", ""), "Gross Amount", "type", "TDSOthThanSalaryDtls[].GrossAmount"],
      ["tds2.head", n("col 12", ""), "Head of Income", "type", "TDSOthThanSalaryDtls[].HeadOfIncome"],
      ["tds2.carried", "col 13", "TDS credit being carried forward", "check", "TDSOthThanSalaryDtls[].AmtCarriedFwd"],
      ["tds2.total", "col 9 total", "Total TDS credit claimed this year", "check", "TotalTDSonOthThanSals"],
    ]),
    ...challanFields(`${root}.ScheduleIT.`, true),
    ...fields("Part B-TTI", tti, [
      ["paid.advance", n("15a", "10a"), "Advance Tax", "check", "TaxPaid.TaxesPaid.AdvanceTax"],
      ["paid.tds", n("15b", "10b"), "TDS", "check", "TaxPaid.TaxesPaid.TDS"],
      ["paid.self", n("15d", "10d"), "Self Assessment Tax", "check", "TaxPaid.TaxesPaid.SelfAssessmentTax"],
    ]),
  };
}

/** The presumptive blocks: Schedule BP on ITR-4, Part A-P&L on ITR-3. The
 * paths match except for the block's root and the 44AD receipts total. */
// biome-ignore format: a table reads best with one line per field
function presumptiveFields(itr3: boolean): Fields {
  const n = (itr4Item: string, itr3Item: string) =>
    itr3 ? itr3Item : itr4Item;
  return {
    ...fields(
      itr3 ? "Part A-P&L" : "Schedule BP",
      itr3 ? "ITR3.PARTA_PL." : "ITR4.ScheduleBP.",
      [
        ["44AD.total", n("E1", "61(i)"), "Gross Turnover or Gross Receipts u/s 44AD", "check", `PersumptiveInc44AD.${itr3 ? "GrsTrnOverOrReceipt" : "GrsTotalTrnOver"}`],
        ["44AD.bank", n("E1a", "61(i)A"), "Received through a/c payee cheque or a/c payee bank draft or bank electronic clearing system or prescribed electronic modes", "type", "PersumptiveInc44AD.GrsTrnOverBank"],
        ["44AD.cash", n("E1b", "61(i)B"), "Receipts in cash", "type", "PersumptiveInc44AD.GrsTotalTrnOverInCash"],
        ["44AD.other", n("E1c", "61(i)C"), "Receipts in any mode other than those two", "type", "PersumptiveInc44AD.GrsTrnOverAnyOthMode"],
        ["44AD.six", n("", "61(ii)A"), "6% of the bank and electronic receipts, or the higher amount earned", "type", "PersumptiveInc44AD.PersumptiveInc44AD6Per"],
        ["44AD.eight", n("", "61(ii)B"), "8% of the cash and other receipts, or the higher amount earned", "type", "PersumptiveInc44AD.PersumptiveInc44AD8Per"],
        ["44AD.income", n("", "61(ii)"), "Presumptive Income under section 44AD", "check", "PersumptiveInc44AD.TotPersumptiveInc44AD"],
        ["44ADA.total", n("E3", "62(i)"), "Gross Receipts u/s 44ADA", "check", "PersumptiveInc44ADA.GrsReceipt"],
        ["44ADA.bank", n("E3a", "62(i)a"), "Received through a/c payee cheque or a/c payee bank draft or bank electronic clearing system or prescribed electronic modes", "type", "PersumptiveInc44ADA.GrsTrnOverBank44ADA"],
        ["44ADA.cash", n("E3b", "62(i)b"), "Receipts in cash", "type", "PersumptiveInc44ADA.GrsTotalTrnOverInCash44ADA"],
        ["44ADA.other", n("E3c", "62(i)c"), "Receipts in any mode other than those two", "type", "PersumptiveInc44ADA.GrsTrnOverAnyOthMode44ADA"],
        ["44ADA.income", n("", "62(ii)"), "Presumptive Income under section 44ADA", "type", "PersumptiveInc44ADA.TotPersumptiveInc44ADA"],
        ["44AE.reg", n("", "63(i)"), "Registration No. of goods carriage", "type", "GoodsDtlsUs44AE[].RegNumberGoodsCarriage"],
        ["44AE.held", n("", "63(i)"), "Whether owned, leased or hired", "type", "GoodsDtlsUs44AE[].OwnedLeasedHiredFlag"],
        ["44AE.tons", n("", "63(i)"), "Tonnage capacity of goods carriage (in MT)", "type", "GoodsDtlsUs44AE[].TonnageCapacity"],
        ["44AE.months", n("", "63(i)"), "Number of months the goods carriage was held", "type", "GoodsDtlsUs44AE[].HoldingPeriod"],
        ["44AE.profit", n("", "63(i)"), "Presumptive income u/s 44AE for the goods carriage", "type", "GoodsDtlsUs44AE[].PresumptiveIncome"],
      ],
    ),
    ...(itr3
      ? fields(
          "Schedule BP",
          "ITR3.ITR3ScheduleBP.BusinessIncOthThanSpec.DeemedProfitBusUs.",
          [
            ["bp.44AD", "35(i)", "Section 44AD", "check", "Section44AD"],
            ["bp.44ADA", "35(ii)", "Section 44ADA (62(ii) of schedule P&L)", "check", "Section44ADA"],
            ["bp.44AE", "35(iii)", "Section 44AE (63(ii) of schedule P&L)", "check", "Section44AE"],
          ],
        )
      : {
          ...fields("Schedule BP", "ITR4.ScheduleBP.", [
            ["bp.44AE", "E5", "Presumptive Income from Goods Carriage under section 44AE", "check", "PersumptiveInc44AE.TotPersumInc44AE"],
            ["bp.total", "", "Income chargeable under Business or Profession", "check", "PersumptiveInc44AE.IncChargeableUnderBus"],
          ]),
          ...fields("Part B - Gross Total Income", "ITR4.IncomeDeductions.", [
            ["bp.head", "", "Income from Business & Profession", "check", "IncomeFromBusinessProf"],
          ]),
        }),
  };
}

/** Every line the pack can emit, per form. */
export const PACK_FIELDS: Record<ItrForm, Fields> = {
  "ITR-1": simpleForm("ITR1", "ITR1_IncomeDeductions", "B1"),
  "ITR-2": fullForm("ITR2"),
  "ITR-3": { ...fullForm("ITR3"), ...presumptiveFields(true) },
  "ITR-4": {
    ...simpleForm("ITR4", "IncomeDeductions", "B2"),
    ...presumptiveFields(false),
  },
};

/** Heads each form's TDS2 table offers. ITR-1 prints no such column, so a row
 * from a head it has no income for cannot be claimed there. */
export const TDS_HEADS: Record<ItrForm, string[]> = {
  "ITR-1": ["HP", "OS", "EI", "NA"],
  "ITR-2": ["HP", "CG", "OS", "EI", "NA"],
  "ITR-3": ["HP", "BP", "CG", "OS", "EI", "NA"],
  "ITR-4": ["BP", "HP", "OS", "EI", "NA"],
};

/* --------------------------------------------------------------- inputs -- */

const TAN_RE = /^[A-Z]{4}\d{5}[A-Z]$/;
const BSR_RE = /^\d{3}[0-9A-Z]{4}$/;

/** Whole rupees. The error names the field, never the figure. */
function rupees(name: string, v: number | undefined): number {
  if (v === undefined) return 0;
  if (!Number.isFinite(v) || v < 0) {
    throw new Error(`${name} must be a non-negative amount in rupees`);
  }
  return Math.round(v);
}

function sum(values: number[]): number {
  return values.reduce((s, v) => s + v, 0);
}

function tan(name: string, v: string | undefined): string {
  const t = v?.trim().toUpperCase() ?? "";
  if (!TAN_RE.test(t)) {
    throw new Error(
      `${name} must be a TAN (4 letters, 5 digits, 1 letter); copy it from Form 26AS`,
    );
  }
  return t;
}

function text(name: string, v: string): string {
  const t = v.trim();
  if (t === "") throw new Error(`${name} is empty`);
  return t;
}

function tdsCode(name: string, section: string): string {
  const s = section.replace(/\s+/g, "");
  const all = Object.entries(TDS_SECTION_CODES);
  const code = all.find(([c]) => c === s.toUpperCase());
  if (code) return code[0];
  const same = (a: string) => a.toUpperCase() === s.toUpperCase();
  let hits = all.filter(([, printed]) => same(printed));
  if (hits.length === 0) {
    hits = all.filter(([, printed]) => same(printed.replace(/\(.*$/, "")));
  }
  const [only] = hits;
  if (only && hits.length === 1) return only[0];
  throw new Error(
    hits.length > 1
      ? `${name}: section ${section} has more than one entry on the form; pass one of the codes ${hits.map(([c]) => c).join(", ")}`
      : `${name}: section ${section} is not in the form's list of TDS sections; salary TDS goes in employers`,
  );
}

/** Refuse, naming the forms that can hold it. */
function needs(form: ItrForm, what: string, can: ItrForm[]): void {
  if (can.includes(form)) return;
  // ITR-4 needs business income and ITR-1 and ITR-2 take none, so a business
  // return moves to ITR-3 and any other return never moves to ITR-4.
  const better =
    form === "ITR-4"
      ? can.filter((f) => f === "ITR-3")
      : can.filter((f) => f !== "ITR-4" || !can.includes("ITR-2"));
  throw new Error(`${form} cannot hold ${what}; use ${better.join(" or ")}`);
}

function formsWith(key: string): ItrForm[] {
  return FORMS.filter((f) => PACK_FIELDS[f][key] !== undefined);
}

const FULL_FORMS: ItrForm[] = ["ITR-2", "ITR-3"];

/* ---------------------------------------------------------------- build -- */

/** The ordered list of what to type for the figures given. Throws, naming the
 * field, on a figure the form or the regime does not allow. */
export function buildFilingPack(
  input: FilingPackInput,
  pack: RulePack = loadRulePack(DEFAULT_FY),
): FilingPack {
  const { form, regime } = input;
  if (pack.ay !== "2026-27") {
    throw new Error(
      `the filing pack follows the AY 2026-27 forms and cannot be built for AY ${pack.ay}`,
    );
  }
  const table = PACK_FIELDS[form];
  const full = FULL_FORMS.includes(form);
  const elig = pack.itrEligibility;
  const entries: PackEntry[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const notCovered: string[] = [];

  const put = (key: string, value: number | string, row = 0): void => {
    const field = table[key];
    if (!field) throw new Error(`${form} has no line for ${key}`);
    entries.push({
      ...field,
      path: field.path.replace("[]", `[${row}]`),
      value,
    });
  };

  const breakdown = input.breakdown;
  if (breakdown && (breakdown.regime !== regime || breakdown.fy !== pack.fy)) {
    throw new Error(
      `breakdown is for FY ${breakdown.fy}, ${breakdown.regime} regime; this pack is FY ${pack.fy}, ${regime} regime`,
    );
  }

  // The regime choice. ITR-3 and ITR-4 ask it through Form 10-IEA instead.
  if (table.optOut) {
    put("optOut", regime === "old" ? "Y" : "N");
  } else {
    notCovered.push(
      `Regime choice: ${form} asks about Form 10-IEA for this and earlier years${regime === "old" ? ", and the old regime needs that form's date and acknowledgement number" : ""}`,
    );
  }

  /* Business income first on ITR-4, as on the form. */
  const business = presumptive(input.presumptive);

  /* Salary */
  const employers = input.employers ?? [];
  const ptax = rupees("professionalTax", input.professionalTax);
  if (ptax > 0 && regime === "new") {
    throw new Error(
      "professionalTax: the new regime allows no deduction u/s 16(iii); leave it out or pick the old regime",
    );
  }
  if (ptax > pack.oldRegime.professionalTaxMax) {
    throw new Error(
      `professionalTax: the portal allows up to Rs ${pack.oldRegime.professionalTaxMax} u/s 16(iii)`,
    );
  }
  if (ptax > 0 && employers.length === 0) {
    throw new Error(
      "professionalTax is a deduction from salary; add employers",
    );
  }
  let salaryHead = 0;
  if (employers.length > 0) {
    const allowances = new Map<string, number>();
    const rows = employers.map((e, i) => {
      const at = `employers[${i}]`;
      for (const [code, v] of Object.entries(e.exemptAllowances ?? {})) {
        const bar = EXEMPT_ALLOWANCES[code];
        if (bar === undefined) {
          throw new Error(
            `${at}.exemptAllowances: ${code} is not on the form's list; use one of ${Object.keys(EXEMPT_ALLOWANCES).join(", ")}`,
          );
        }
        const amount = rupees(`${at}.exemptAllowances ${code}`, v);
        if (amount === 0) continue;
        if (bar === regime) {
          throw new Error(
            `${at}.exemptAllowances: ${code} cannot be claimed under the ${regime} regime`,
          );
        }
        allowances.set(code, (allowances.get(code) ?? 0) + amount);
      }
      const salary = rupees(`${at}.salary17_1`, e.salary17_1);
      const perquisites = rupees(`${at}.perquisites17_2`, e.perquisites17_2);
      const profits = rupees(`${at}.profits17_3`, e.profits17_3);
      return {
        salary,
        perquisites,
        profits,
        gross: salary + perquisites + profits,
      };
    });
    if (full) {
      rows.forEach((r, i) => {
        const e = employers[i] as PackEmployer;
        put("e.name", text(`employers[${i}].name`, e.name), i);
        if (e.tan !== undefined)
          put("e.tan", tan(`employers[${i}].tan`, e.tan), i);
        put("e.salary", r.salary, i);
        put("e.perquisites", r.perquisites, i);
        put("e.profits", r.profits, i);
        put("e.gross", r.gross, i);
      });
      notCovered.push(
        "Schedule S: the split of 17(1), 17(2) and 17(3) by nature (Form 16 Part B, Form 12BA), and each employer's category and address",
      );
    } else {
      put("s.salary", sum(rows.map((r) => r.salary)));
      put("s.perquisites", sum(rows.map((r) => r.perquisites)));
      put("s.profits", sum(rows.map((r) => r.profits)));
    }
    const gross = sum(rows.map((r) => r.gross));
    put("s.gross", gross);
    [...allowances].forEach(([code, amount], i) => {
      put("s.allowance.code", code, i);
      put("s.allowance.amount", amount, i);
    });
    const exempt = sum([...allowances.values()]);
    if (exempt > gross) {
      throw new Error("employers: exempt allowances exceed the gross salary");
    }
    if (exempt > 0) put("s.allowance.total", exempt);
    if (allowances.has("10(13A)")) {
      notCovered.push(
        "House rent allowance: the 10(13A) table (place of work, HRA received, rent paid, salary)",
      );
    }
    const net = gross - exempt;
    put("s.net", net);
    const rules = regime === "new" ? pack.newRegime : pack.oldRegime;
    const std = Math.min(rules.standardDeduction, net);
    put("s.std", std);
    if (ptax > 0) put("s.ptax", ptax);
    if (std + ptax > net) {
      throw new Error(
        "professionalTax is more than the salary left after the standard deduction",
      );
    }
    put("s.ded16", std + ptax);
    salaryHead = net - std - ptax;
    put("s.head", salaryHead);
  }

  const houseHead = houses(input.houses ?? []);
  const { stcg, ltcg } = gains();
  const otherSources = sources();
  const claims = deductions();

  /* Totals and tax the portal works out */
  const cap = pack.oldRegime.deductionCaps.housePropertyLossSetOff ?? 0;
  const houseSetOff = Math.max(houseHead, regime === "new" ? 0 : -cap);
  const income = Math.max(
    0,
    salaryHead + houseSetOff + business + otherSources - claims,
  );
  // CBDT rules 117 (ITR-1) and 267 (ITR-4) test total income without the
  // s.112A gain, and total income is the figure s.288A has rounded.
  const totalIncome = roundToNearest(
    income + stcg + ltcg,
    pack.rounding.income288A,
  );
  if (!full && totalIncome - ltcg > elig.simpleFormIncomeCap) {
    needs(
      form,
      `a total income above Rs ${elig.simpleFormIncomeCap.toLocaleString("en-IN")}`,
      FULL_FORMS,
    );
  }
  if (breakdown) {
    put("totalIncome", breakdown.totalIncome);
    const { slabTax, rebate87A, taxBeforeSurcharge, surcharge, cess } =
      breakdown;
    const total = taxBeforeSurcharge + rebate87A;
    if (full) {
      put("tax.normal", Math.round(slabTax));
      put("tax.special", Math.round(total - slabTax));
    }
    put("tax.total", Math.round(total));
    put("tax.rebate", Math.round(rebate87A));
    put("tax.afterRebate", Math.round(taxBeforeSurcharge));
    if (full) put("tax.surcharge", Math.round(surcharge));
    put("tax.cess", Math.round(cess));
    put("tax.gross", Math.round(taxBeforeSurcharge + surcharge + cess));
    notes.push(
      "total income is rounded to ten rupees here (s.288A); a return can carry it unrounded, so a difference of up to Rs 5, and the tax on it, is rounding and not an error",
    );
    // s.288A rounds total income to ten rupees, hence the tolerance. A loss
    // on shares is set off in ways totals cannot show, so no comparison then.
    if (
      stcg >= 0 &&
      ltcg >= 0 &&
      Math.abs(income + stcg + ltcg - breakdown.totalIncome) > 10
    ) {
      warnings.push(
        "the total income in breakdown does not follow from the figures given: a deduction may be above its limit, or compute_tax was run on different figures. Settle this before using the check lines for total income and tax.",
      );
    }
  } else {
    notCovered.push(
      "Total income and tax: pass the compute_tax result as breakdown to get these as check lines",
    );
  }

  taxesPaid();

  const totalIncomeKnown = breakdown?.totalIncome;
  finishNotCovered();

  return {
    form,
    regime,
    ay: pack.ay,
    entries,
    notCovered,
    warnings,
    notes,
    disclaimers: DISCLAIMERS,
  };

  /* ---- sections ---- */

  function presumptive(p: PackPresumptive | undefined): number {
    const scheme = elig.presumptive;
    const total = { "44AD": 0, "44ADA": 0, "44AE": 0 };
    if (!p || (!p.s44AD && !p.s44ADA && !p.s44AE?.length)) {
      if (form === "ITR-4") {
        warnings.push(
          "ITR-4 is for presumptive business income and none was given; a salary and interest return is ITR-1 or ITR-2",
        );
      }
      return 0;
    }
    needs(
      form,
      "business income",
      input.stcg111A ? ["ITR-3"] : formsWith("44AD.total"),
    );
    const ceiling = (what: string): never => {
      throw new Error(
        `${what} is above the presumptive ceiling, so it needs books of account${form === "ITR-4" ? "; use ITR-3, whose business schedules this pack does not cover" : ", which this pack does not cover; leave presumptive out"}`,
      );
    };
    /** The minimum unless a higher profit is declared, up to the receipts. */
    const profitOf = (
      name: string,
      min: number,
      receipts: number,
      v: number | undefined,
    ) => {
      if (v === undefined) return min;
      const profit = rupees(name, v);
      if (profit > receipts) {
        throw new Error(
          `${name} is more than the receipts it is earned on; the portal refuses that`,
        );
      }
      if (profit < min) {
        throw new Error(
          `${name} is below the presumptive minimum; declaring less needs books of account and an audit, which this pack does not cover (ITR-3)`,
        );
      }
      return profit;
    };

    if (p.s44AD) {
      const at = "presumptive.s44AD";
      const bank = rupees(`${at}.bankReceipts`, p.s44AD.bankReceipts);
      const cash = rupees(`${at}.cashReceipts`, p.s44AD.cashReceipts);
      const other = rupees(
        `${at}.otherModeReceipts`,
        p.s44AD.otherModeReceipts,
      );
      const turnover = bank + cash + other;
      const r = computePresumptiveIncome(
        {
          scheme: "44AD",
          digitalTurnover: bank,
          otherTurnover: cash + other,
          cashReceiptsWithin5Pct: cash <= turnover * scheme.cashShareLimit,
        },
        pack,
      );
      if (!r.eligible) ceiling(at);
      const six = profitOf(
        `${at}.profitOnBankReceipts`,
        r.basis[0]?.amount ?? 0,
        bank,
        p.s44AD.profitOnBankReceipts,
      );
      const eight = profitOf(
        `${at}.profitOnOtherReceipts`,
        r.basis[1]?.amount ?? 0,
        cash + other,
        p.s44AD.profitOnOtherReceipts,
      );
      put("44AD.bank", bank);
      put("44AD.cash", cash);
      put("44AD.other", other);
      put("44AD.total", turnover);
      put("44AD.six", six);
      put("44AD.eight", eight);
      total["44AD"] = six + eight;
      put("44AD.income", total["44AD"]);
    }
    if (p.s44ADA) {
      const at = "presumptive.s44ADA";
      const bank = rupees(`${at}.bankReceipts`, p.s44ADA.bankReceipts);
      const cash = rupees(`${at}.cashReceipts`, p.s44ADA.cashReceipts);
      const other = rupees(
        `${at}.otherModeReceipts`,
        p.s44ADA.otherModeReceipts,
      );
      const receipts = bank + cash + other;
      const r = computePresumptiveIncome(
        {
          scheme: "44ADA",
          grossReceipts: receipts,
          cashReceiptsWithin5Pct: cash <= receipts * scheme.cashShareLimit,
        },
        pack,
      );
      if (!r.eligible) ceiling(at);
      total["44ADA"] = profitOf(
        `${at}.profit`,
        r.deemedIncome,
        receipts,
        p.s44ADA.profit,
      );
      put("44ADA.bank", bank);
      put("44ADA.cash", cash);
      put("44ADA.other", other);
      put("44ADA.total", receipts);
      put("44ADA.income", total["44ADA"]);
    }
    if (p.s44AE?.length) {
      const at = "presumptive.s44AE";
      const r = computePresumptiveIncome(
        {
          scheme: "44AE",
          carriages: p.s44AE.map((c, i) => {
            if (!Number.isInteger(c.tons) || c.tons < 1) {
              throw new Error(
                `${at}[${i}].tons must be a whole number of tons`,
              );
            }
            return {
              type:
                c.tons > scheme.heavyVehicleAboveGrossWeightTons
                  ? "heavy"
                  : "other",
              grossWeightTons: c.tons,
              monthsOwned: c.months,
            };
          }),
        },
        pack,
      );
      if (!r.eligible) ceiling(at);
      p.s44AE.forEach((c, i) => {
        const profit = profitOf(
          `${at}[${i}].profit`,
          r.basis[i]?.amount ?? 0,
          Number.POSITIVE_INFINITY, // s.44AE does not ask for the receipts
          c.profit,
        );
        total["44AE"] += profit;
        put(
          "44AE.reg",
          text(`${at}[${i}].registrationNumber`, c.registrationNumber),
          i,
        );
        put("44AE.held", c.held, i);
        put("44AE.tons", c.tons, i);
        put("44AE.months", Math.ceil(c.months), i);
        put("44AE.profit", profit, i);
      });
    }
    const all = total["44AD"] + total["44ADA"] + total["44AE"];
    if (form === "ITR-3") {
      put("bp.44AD", total["44AD"]);
      put("bp.44ADA", total["44ADA"]);
      put("bp.44AE", total["44AE"]);
      notCovered.push(
        "Presumptive business: nature of business code and name, the balance sheet or no-account particulars, and the rest of Schedule BP",
      );
    } else {
      put("bp.44AE", total["44AE"]);
      put("bp.total", all);
      put("bp.head", all);
      notCovered.push(
        "Schedule BP: nature of business code and name, GSTIN turnover, and the financial particulars (cash, debtors, creditors, stock)",
      );
    }
    return all;
  }

  function houses(list: PackHouse[]): number {
    if (list.length === 0) return 0;
    if (!full && list.length > elig.maxHouseProperties) {
      needs(form, `more than ${elig.maxHouseProperties} houses`, FULL_FORMS);
    }
    const selfOccupied = list.filter((h) => h.use === "selfOccupied").length;
    if (selfOccupied > pack.houseProperty.maxSelfOccupied) {
      throw new Error(
        `houses: only ${pack.houseProperty.maxSelfOccupied} can be selfOccupied (s.23(4)); mark the others deemedLetOut with the rent they would fetch`,
      );
    }
    const drafts = list.map((h, i) => {
      const at = `houses[${i}]`;
      const rent = rupees(`${at}.grossRent`, h.grossRent);
      const unrealised = rupees(`${at}.unrealisedRent`, h.unrealisedRent);
      const tax = rupees(`${at}.municipalTaxes`, h.municipalTaxes);
      const interest = rupees(`${at}.interest`, h.interest);
      const share = h.ownershipPct ?? 100;
      if (!Number.isFinite(share) || share <= 0 || share > 100) {
        throw new Error(`${at}.ownershipPct must be above 0 and at most 100`);
      }
      if (h.use === "selfOccupied") {
        if (rent + unrealised + tax > 0) {
          throw new Error(
            `${at} is selfOccupied, so it takes no rent or municipal taxes (s.23(2)); a house let for part of the year is letOut`,
          );
        }
        if (interest > 0 && regime === "new") {
          throw new Error(
            `${at}.interest: the new regime allows no interest on a self-occupied house; leave it out`,
          );
        }
      } else if (rent === 0) {
        throw new Error(
          `${at}.grossRent is needed for a ${h.use} house: the rent received or receivable, or the rent it would fetch`,
        );
      }
      if (unrealised + tax > rent) {
        throw new Error(
          `${at}: unrealised rent and municipal taxes exceed the rent, and the form takes no negative annual value`,
        );
      }
      const annual = rent - unrealised - tax;
      const owned = Math.round((annual * share) / 100);
      return { h, rent, unrealised, tax, interest, share, annual, owned };
    });
    const computed = computeHouseProperty(
      drafts.map(
        (d): HouseInput => ({
          use: d.h.use === "selfOccupied" ? "selfOccupied" : "letOut",
          grossAnnualValue: d.owned,
          interestPayable: d.interest,
          loanQualifiesForHigherCap: d.h.loanQualifiesForHigherCap,
        }),
      ),
      pack,
      regime,
    );
    drafts.forEach((d, i) => {
      const r = computed.houses[i];
      if (!r) return;
      put(
        "hp.use",
        { selfOccupied: "S", letOut: "L", deemedLetOut: "D" }[d.h.use],
        i,
      );
      if (d.share < 100) put("hp.share", d.share, i);
      put("hp.rent", d.rent, i);
      put("hp.unrealised", d.unrealised, i);
      put("hp.tax", d.tax, i);
      put("hp.less", d.unrealised + d.tax, i);
      put("hp.annual", d.annual, i);
      put("hp.owned", d.owned, i);
      put("hp.std", r.standardDeduction, i);
      put("hp.interest", r.interestAllowed, i);
      put("hp.deduct", r.standardDeduction + r.interestAllowed, i);
      put("hp.income", r.income, i);
      if (r.interestDisallowed > 0) {
        notes.push(
          `houses[${i}].interest is above the s.24(b) limit; the line shows the part allowed`,
        );
      }
    });
    const head = computed.totals.income;
    const limit =
      regime === "new"
        ? 0
        : (pack.oldRegime.deductionCaps.housePropertyLossSetOff ?? 0);
    if (!full && head < -limit) {
      needs(form, "a house property loss to carry forward", FULL_FORMS);
    }
    put("hp.total", head);
    notCovered.push(
      "Schedule HP: each house's address, owner, co-owner and tenant details, the s.24(b) loan table behind the interest, and arrears of rent",
    );
    return head;
  }

  function gains(): { stcg: number; ltcg: number } {
    let short = 0;
    let long = 0;
    if (input.stcg111A) {
      needs(form, "short-term gains u/s 111A", formsWith("st.sale"));
      const g = gain("stcg111A", input.stcg111A);
      short = g.balance;
      put("st.section", "1A");
      put("st.sale", g.sale);
      put("st.cost", g.cost);
      put("st.expenses", g.expenses);
      put("st.deduct", g.cost + g.expenses);
      put("st.balance", short);
      put("st.gain", short);
    }
    if (input.ltcg112A) {
      const g = gain("ltcg112A", input.ltcg112A);
      long = g.balance;
      if (!full) {
        if (long < 0) needs(form, "a loss u/s 112A", FULL_FORMS);
        if (long > elig.ltcg112ASimpleFormCap) {
          needs(
            form,
            `gains u/s 112A above Rs ${elig.ltcg112ASimpleFormCap.toLocaleString("en-IN")}`,
            FULL_FORMS,
          );
        }
        if (g.expenses > 0)
          needs(form, "expenses of sale u/s 112A", FULL_FORMS);
        put("simple112A.sale", g.sale);
        put("simple112A.cost", g.cost);
        put("simple112A.gain", long);
      } else {
        if (input.ltcg112A.boughtBefore1Feb2018) {
          notCovered.push(
            "Schedule 112A rows: shares bought on or before 31 January 2018 need one row per share with ISIN and the 31-Jan-2018 price; only the totals are given here",
          );
        } else {
          put("112A.when", "AE");
          put("112A.isin", "INNOTREQUIRD");
          put("112A.name", "CONSOLIDATED");
          put("112A.sale", g.sale);
          put("112A.cost", g.cost);
          put("112A.costUsed", g.cost);
          put("112A.expenses", g.expenses);
          put("112A.deduct", g.cost + g.expenses);
          put("112A.balance", long);
        }
        put("112A.saleTotal", g.sale);
        put("112A.deductTotal", g.cost + g.expenses);
        put("112A.total", long);
        put("lt.balance", long);
        put("lt.gain", long);
      }
    }
    if (full) {
      notCovered.push(
        "Schedule CG: gains other than 111A and 112A, exemptions u/s 54 to 54F, and the set-off and quarter-wise tables",
      );
    }
    return { stcg: short, ltcg: long };
  }

  function gain(at: string, g: PackGain) {
    const sale = rupees(`${at}.saleValue`, g.saleValue);
    const cost = rupees(`${at}.cost`, g.cost);
    const expenses = rupees(`${at}.expenses`, g.expenses);
    return { sale, cost, expenses, balance: sale - cost - expenses };
  }

  function sources(): number {
    const os = input.otherSources;
    if (!os) return 0;
    const at = "otherSources";
    const savings = rupees(`${at}.savingsInterest`, os.savingsInterest);
    const deposit = rupees(`${at}.depositInterest`, os.depositInterest);
    const refund = rupees(`${at}.taxRefundInterest`, os.taxRefundInterest);
    const dividend = rupees(`${at}.dividend`, os.dividend);
    const other = (os.other ?? []).map((o, i) => ({
      nature: text(`${at}.other[${i}].nature`, o.nature),
      amount: rupees(`${at}.other[${i}].amount`, o.amount),
    }));
    const otherTotal = sum(other.map((o) => o.amount));
    const total = savings + deposit + refund + dividend + otherTotal;
    if (full) {
      put("os.dividend", dividend);
      put("os.dividendGross", dividend);
      put("os.savings", savings);
      put("os.deposit", deposit);
      put("os.refund", refund);
      put("os.interestGross", savings + deposit + refund);
      other.forEach((o, i) => {
        put("os.nature", o.nature, i);
        put("os.amount", o.amount, i);
      });
      put("os.otherGross", otherTotal);
    } else {
      const rows: { code: string; amount: number; nature?: string }[] = [
        { code: "SAV", amount: savings },
        { code: "IFD", amount: deposit },
        { code: "TAX", amount: refund },
        { code: "DIV", amount: dividend },
        ...other.map((o) => ({ code: "OTH", ...o })),
      ].filter((r) => r.amount > 0);
      rows.forEach((r, i) => {
        put("os.code", r.code, i);
        if (r.nature) put("os.nature", r.nature, i);
        put("os.amount", r.amount, i);
      });
    }
    put("os.gross", total);
    notCovered.push(
      `Other sources: deductions u/s 57${dividend > 0 ? ", and the quarter-wise split of dividend" : ""}${full ? ", and income taxed at special rates such as winnings" : ""}`,
    );
    return total;
  }

  function deductions(): number {
    const given = Object.entries(input.chapterVIA ?? {});
    for (const [section] of given) {
      if (!VIA.some((v) => v.section === section)) {
        throw new Error(
          `chapterVIA: ${section} is not a section this pack knows; use one of ${VIA.map((v) => v.section).join(", ")}`,
        );
      }
    }
    let total = 0;
    const fromSchedules: string[] = [];
    for (const v of VIA) {
      const amount = rupees(
        `chapterVIA ${v.section}`,
        input.chapterVIA?.[v.section],
      );
      if (amount === 0) continue;
      if (regime === "new" && !VIA_NEW_REGIME.has(v.section)) {
        throw new Error(
          `chapterVIA: ${v.section} cannot be claimed under the new regime, which keeps only 80CCD(2) and 80CCH`,
        );
      }
      needs(
        form,
        `a deduction u/s ${v.section}`,
        formsWith(`via.${v.section}`),
      );
      put(`via.${v.section}`, amount);
      if (v.schedule) fromSchedules.push(v.schedule);
      total += amount;
    }
    if (total > 0) {
      const allowed = breakdown
        ? breakdown.deductionsClaimed + breakdown.employerNps80CCD2Allowed
        : undefined;
      if (allowed === total) put("via.total", total);
      if (fromSchedules.length > 0) {
        notes.push(
          `the portal fills ${fromSchedules.join(", ")} from the schedule of the same name, so enter the details there`,
        );
      }
      notCovered.push(
        "Chapter VI-A: the supporting schedules and details (policy, PRAN, loan, donee and form acknowledgement numbers), and the limit on each section, which the portal applies",
      );
    }
    return total;
  }

  function taxesPaid(): void {
    /* TDS on salary */
    let rows = 0;
    let salaryTds = 0;
    employers.forEach((e, i) => {
      const at = `employers[${i}]`;
      const tds = rupees(`${at}.tds`, e.tds);
      if (tds === 0) return;
      put("tds1.tan", tan(`${at}.tan`, e.tan), rows);
      put("tds1.name", text(`${at}.name`, e.name), rows);
      if (e.incomeReportedForTds === undefined) {
        notCovered.push(
          `Schedule TDS1 row ${rows + 1}: income chargeable under Salaries, as Form 26AS shows it (incomeReportedForTds was not given)`,
        );
      } else {
        put(
          "tds1.income",
          rupees(`${at}.incomeReportedForTds`, e.incomeReportedForTds),
          rows,
        );
      }
      put("tds1.tds", tds, rows);
      salaryTds += tds;
      rows += 1;
    });
    if (rows > 0) put("tds1.total", salaryTds);

    /* TDS on other income */
    let otherTds = 0;
    (input.tdsOther ?? []).forEach((t, i) => {
      const at = `tdsOther[${i}]`;
      const deducted = rupees(`${at}.tdsDeducted`, t.tdsDeducted);
      const claimed =
        t.tdsClaimed === undefined
          ? deducted
          : rupees(`${at}.tdsClaimed`, t.tdsClaimed);
      if (claimed > deducted) {
        throw new Error(`${at}.tdsClaimed is more than was deducted`);
      }
      needs(
        form,
        `TDS on income under the head ${t.headOfIncome}`,
        FORMS.filter((f) => TDS_HEADS[f].includes(t.headOfIncome)),
      );
      const code = tdsCode(`${at}.section`, t.section);
      if (code === "94T") needs(form, "TDS u/s 194T", ["ITR-3"]);
      if (table["tds2.credit"]) put("tds2.credit", "S", i);
      put("tds2.tan", tan(`${at}.tan`, t.tan), i);
      if (table["tds2.name"]) {
        put("tds2.name", text(`${at}.deductorName`, t.deductorName), i);
      }
      put("tds2.section", code, i);
      if (table["tds2.year"]) put("tds2.year", pack.fy.slice(0, 4), i);
      put("tds2.deducted", deducted, i);
      put("tds2.claimed", claimed, i);
      put("tds2.paid", rupees(`${at}.amountPaid`, t.amountPaid), i);
      if (table["tds2.head"]) put("tds2.head", t.headOfIncome, i);
      if (table["tds2.carried"]) put("tds2.carried", deducted - claimed, i);
      else if (claimed < deducted) {
        needs(form, "TDS credit to carry forward", formsWith("tds2.carried"));
      }
      otherTds += claimed;
    });
    if (input.tdsOther?.length) put("tds2.total", otherTds);

    /* Challans: paid by 31 March is advance tax (ITR-2 rule 521). */
    const fyStart = `${pack.fy.slice(0, 4)}-04-01`;
    const fyEnd = `${Number(pack.fy.slice(0, 4)) + 1}-03-31`;
    let advance = 0;
    let self = 0;
    (input.taxPayments ?? []).forEach((c, i) => {
      const at = `taxPayments[${i}]`;
      const bsr = c.bsrCode.trim().toUpperCase();
      if (!BSR_RE.test(bsr)) {
        throw new Error(
          `${at}.bsrCode must be the 7 characters on the challan`,
        );
      }
      if (!parseIsoDate(c.date)) {
        throw new Error(`${at}.date must be a real date as YYYY-MM-DD`);
      }
      if (c.date < fyStart) {
        throw new Error(
          `${at}.date is before ${fyStart}, so the challan belongs to an earlier year`,
        );
      }
      if (!Number.isInteger(c.serial) || c.serial < 0 || c.serial > 99999) {
        throw new Error(
          `${at}.serial must be the challan number of up to 5 digits`,
        );
      }
      const amount = rupees(`${at}.amount`, c.amount);
      put("it.bsr", bsr, i);
      put("it.date", c.date, i);
      put("it.serial", c.serial, i);
      put("it.amount", amount, i);
      if (c.date <= fyEnd) advance += amount;
      else self += amount;
    });
    if (input.taxPayments?.length) put("it.total", advance + self);

    put("paid.advance", advance);
    put("paid.tds", salaryTds + otherTds);
    put("paid.self", self);
  }

  function finishNotCovered(): void {
    notCovered.push(
      "Personal details, filing section, bank accounts and verification",
      "TCS, and TDS reported against a PAN (Forms 16B, 16C, 16D, 16E)",
      "Interest and fees u/s 234A, 234B, 234C, 234F and 234-I, relief u/s 89, and the balance payable or refund",
      `Exempt income${full ? " (Schedule EI)" : " other than gains u/s 112A"}`,
    );
    if (!full) return;
    notCovered.push(
      "Losses brought forward or carried forward (Schedules CYLA, BFLA, CFL), and Schedule SI",
      "Foreign income, tax relief and foreign assets (Schedules FSI, TR, FA), virtual digital assets, clubbed income and pass-through income",
    );
    if (
      totalIncomeKnown === undefined ||
      totalIncomeKnown > elig.scheduleALIncomeThreshold
    ) {
      notCovered.push(
        `Assets and liabilities (Schedule AL), required above a total income of Rs ${elig.scheduleALIncomeThreshold.toLocaleString("en-IN")}`,
      );
    }
    if (form === "ITR-3") {
      notCovered.push(
        "Books of account: balance sheet, trading and profit and loss accounts, depreciation, other information, and business income computed from them",
      );
    }
  }
}
