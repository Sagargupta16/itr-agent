import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeTax } from "../src/engine/compute.js";
import {
  buildFilingPack,
  EXEMPT_ALLOWANCES,
  type FilingPack,
  type FilingPackInput,
  PACK_FIELDS,
  TDS_HEADS,
  TDS_SECTION_CODES,
} from "../src/engine/filing-pack.js";
import type { ItrForm } from "../src/engine/itr-form.js";
import { loadRulePack } from "../src/engine/rulepack.js";

const pack = loadRulePack("2025-26");
const FORMS: ItrForm[] = ["ITR-1", "ITR-2", "ITR-3", "ITR-4"];

/* The department's schemas, walked with $ref and allOf resolved. */

interface Node {
  $ref?: string;
  allOf?: Node[];
  properties?: Record<string, Node>;
  items?: Node;
  type?: string;
  enum?: (string | number)[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  description?: string;
  definitions?: Record<string, Node>;
}

const schemas = new Map<ItrForm, Node>(
  FORMS.map((form) => [
    form,
    JSON.parse(
      readFileSync(
        new URL(
          `../data/schemas/ay2026-27/${form.toLowerCase()}.json`,
          import.meta.url,
        ),
        "utf8",
      ).replace(/^\uFEFF/, ""),
    ) as Node,
  ]),
);

/** The node and everything it refers to, outermost first. */
function parts(root: Node, node: Node): Node[] {
  const ref = node.$ref?.split("/").pop();
  const target = ref ? root.definitions?.[ref] : undefined;
  return [
    node,
    ...(target ? parts(root, target) : []),
    ...(node.allOf ?? []).flatMap((n) => parts(root, n)),
  ];
}

/** The schema's leaf for a path, or null when the form has no such field. */
function leaf(form: ItrForm, path: string): Node[] | null {
  const root = schemas.get(form) as Node;
  let at = parts(root, root);
  for (const step of path.split(".")) {
    const [, name, row] = /^([^[]+)(\[\d*\])?$/.exec(step) ?? [];
    const next = at.map((n) => n.properties?.[name ?? ""]).find((n) => n);
    if (!next) return null;
    at = parts(root, next);
    const items = at.map((n) => n.items).find((n) => n);
    if (Boolean(items) !== Boolean(row)) return null;
    if (items) at = parts(root, items);
  }
  return at.some((n) => n.properties) ? null : at;
}

/** What the schema has against each value of a pack; empty when it fits. */
function violations(result: FilingPack): string[] {
  return result.entries.flatMap(({ path, value }) => {
    const nodes = leaf(result.form, path);
    if (!nodes) return [`${path}: no such field`];
    const bad: string[] = [];
    for (const n of nodes) {
      const isText = typeof value === "string";
      if (n.type === "string" && !isText) bad.push("not text");
      if (n.type === "integer" && !Number.isInteger(value)) bad.push("integer");
      if (n.type === "number" && isText) bad.push("number");
      if (n.enum && !n.enum.includes(value)) bad.push("enum");
      if (isText) {
        if (n.pattern && !new RegExp(`^(?:${n.pattern})$`, "u").test(value)) {
          bad.push("pattern");
        }
        if (value.length > (n.maxLength ?? Infinity)) bad.push("length");
      } else {
        if (value < (n.minimum ?? -Infinity)) bad.push("minimum");
        if (value > (n.maximum ?? Infinity)) bad.push("maximum");
      }
    }
    return bad.map((b) => `${path}: ${b}`);
  });
}

const at = (r: FilingPack, path: string) =>
  r.entries.find((e) => e.path === path)?.value;

// The schemas list the area codes a TAN may start with, so these use a real one
// with a zero-filled number.
const EMPLOYER = {
  name: "Example Employer",
  tan: "HYDZ00000Z",
  salary17_1: 1000000,
  tds: 50000,
  incomeReportedForTds: 1000000,
};
const FD_TDS = {
  deductorName: "Example Bank",
  tan: "HYDZ00001Z",
  section: "194A",
  amountPaid: 60000,
  tdsDeducted: 6000,
  headOfIncome: "OS" as const,
};
const ADVANCE = {
  bsrCode: "0510308",
  date: "2025-12-15",
  serial: 123,
  amount: 10000,
};

/** One return per form with every kind of input the form holds. */
const FULL: Record<ItrForm, FilingPackInput> = {
  "ITR-1": {
    form: "ITR-1",
    regime: "old",
    employers: [
      {
        ...EMPLOYER,
        perquisites17_2: 5000,
        profits17_3: 1000,
        exemptAllowances: { "10(13A)": 90000, "10(5)": 10000 },
      },
    ],
    professionalTax: 2400,
    houses: [
      { use: "selfOccupied", interest: 250000 },
      {
        use: "letOut",
        grossRent: 240000,
        municipalTaxes: 10000,
        ownershipPct: 50,
        interest: 30000,
      },
    ],
    ltcg112A: { saleValue: 200000, cost: 120000, boughtBefore1Feb2018: false },
    otherSources: {
      savingsInterest: 4000,
      depositInterest: 60000,
      taxRefundInterest: 300,
      dividend: 2000,
      other: [{ nature: "Casual fee", amount: 1000 }],
    },
    chapterVIA: { "80C": 150000, "80D": 25000, "80GGA": 1000, "80TTA": 4000 },
    tdsOther: [FD_TDS],
    taxPayments: [ADVANCE, { ...ADVANCE, date: "2026-07-10", amount: 500 }],
  },
  "ITR-2": {
    form: "ITR-2",
    regime: "old",
    employers: [
      { ...EMPLOYER, exemptAllowances: { "10(13A)": 90000 } },
      { name: "Second Employer", salary17_1: 200000 },
    ],
    professionalTax: 2400,
    houses: [{ use: "deemedLetOut", grossRent: 120000, interest: 500000 }],
    stcg111A: { saleValue: 100000, cost: 80000, expenses: 100 },
    ltcg112A: {
      saleValue: 500000,
      cost: 300000,
      expenses: 1000,
      boughtBefore1Feb2018: false,
    },
    otherSources: {
      savingsInterest: 4000,
      depositInterest: 60000,
      dividend: 2000,
      other: [{ nature: "Casual fee", amount: 1000 }],
    },
    chapterVIA: { "80C": 150000, "80QQB": 1000, "80RRB": 1000, "80U": 75000 },
    tdsOther: [{ ...FD_TDS, tdsClaimed: 5000 }],
    taxPayments: [ADVANCE],
  },
  "ITR-3": {
    form: "ITR-3",
    regime: "new",
    employers: [
      { ...EMPLOYER, exemptAllowances: { "10(14)(i)(115BAC)": 1000 } },
    ],
    houses: [{ use: "letOut", grossRent: 120000, interest: 20000 }],
    stcg111A: { saleValue: 100000, cost: 120000 },
    ltcg112A: { saleValue: 500000, cost: 600000, boughtBefore1Feb2018: true },
    otherSources: { dividend: 2000 },
    chapterVIA: { "80CCD(2)": 50000, "80CCH": 1000 },
    tdsOther: [{ ...FD_TDS, section: "94T", headOfIncome: "BP" }],
    taxPayments: [ADVANCE],
    presumptive: {
      s44AD: {
        bankReceipts: 1000000,
        cashReceipts: 20000,
        otherModeReceipts: 5000,
      },
      s44ADA: { bankReceipts: 800000, profit: 500000 },
      s44AE: [
        { registrationNumber: "KA01AB1234", held: "OWN", tons: 16, months: 12 },
        { registrationNumber: "KA01AB1235", held: "HIRED", tons: 5, months: 6 },
      ],
    },
  },
  "ITR-4": {
    form: "ITR-4",
    regime: "new",
    employers: [EMPLOYER],
    otherSources: { savingsInterest: 1000 },
    chapterVIA: { "80CCD(2)": 50000 },
    tdsOther: [{ ...FD_TDS, tdsClaimed: 4000 }],
    taxPayments: [ADVANCE],
    ltcg112A: { saleValue: 200000, cost: 120000, boughtBefore1Feb2018: true },
    houses: [{ use: "selfOccupied" }],
    presumptive: {
      s44AD: { bankReceipts: 1000000, cashReceipts: 20000 },
      s44ADA: { bankReceipts: 800000 },
      s44AE: [
        { registrationNumber: "KA01AB1234", held: "OWN", tons: 16, months: 12 },
      ],
    },
  },
};

describe("filing pack fields against the AY 2026-27 schemas", () => {
  it.each(FORMS)("%s: every path the pack can emit exists", (form) => {
    const paths = Object.values(PACK_FIELDS[form]).map((f) => f.path);
    expect(paths.length).toBeGreaterThan(60);
    expect(paths.filter((p) => leaf(form, p) === null)).toEqual([]);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("the walk fails on a path that does not exist", () => {
    expect(leaf("ITR-2", "ITR.ITR2.ScheduleS.TotalGrossSalary")).not.toBeNull();
    expect(leaf("ITR-2", "ITR.ITR2.ScheduleS.TotalGrossSalry")).toBeNull();
    // A row given as a field, a field given as a row, and a section.
    expect(
      leaf("ITR-2", "ITR.ITR2.ScheduleS.Salaries.TANofEmployer"),
    ).toBeNull();
    expect(leaf("ITR-2", "ITR.ITR2.ScheduleS.NetSalary[]")).toBeNull();
    expect(leaf("ITR-2", "ITR.ITR2.ScheduleS")).toBeNull();
    // Another form's field.
    expect(leaf("ITR-1", "ITR.ITR2.ScheduleS.NetSalary")).toBeNull();
  });

  it.each(FORMS)("%s: every value of a full return fits the schema", (form) => {
    const input = FULL[form];
    const breakdown = computeTax(
      {
        regime: input.regime,
        salaryIncome: 1000000,
        otherIncome: 60000,
        stcg111A: 0,
        ltcg112A: 0,
        deductions: 0,
        ageBand: "below60",
      },
      pack,
    );
    const r = buildFilingPack({ ...input, breakdown }, pack);
    expect(violations(r)).toEqual([]);
    // The full return reaches all but the lines named here.
    const seen = new Set(r.entries.map((e) => e.path.replace(/\[\d+\]/, "[]")));
    const unseen = Object.entries(PACK_FIELDS[form])
      .filter(([, f]) => !seen.has(f.path))
      .map(([key]) => key)
      .filter((key) => !key.startsWith("via.") && !key.startsWith("112A."));
    const optional: Record<ItrForm, string[]> = {
      "ITR-1": [],
      "ITR-2": ["hp.share"],
      "ITR-3": ["s.ptax", "hp.share", "os.nature", "os.amount"],
      "ITR-4": [
        "s.allowance.code",
        "s.allowance.amount",
        "s.allowance.total",
        "s.ptax",
        "hp.share",
        "os.nature",
      ],
    };
    expect(unseen).toEqual(optional[form]);
  });

  it("the value check fires on a bad code and a bad amount", () => {
    const r = buildFilingPack(FULL["ITR-1"], pack);
    const first = (path: string, value: string | number): FilingPack => ({
      ...r,
      entries: r.entries
        .filter((e) => e.path.endsWith(path))
        .slice(0, 1)
        .map((e) => ({ ...e, value })),
    });
    expect(violations(first("TDSSection", "194A"))[0]).toContain("enum");
    expect(violations(first("TotalTDSSal", 1.5))[0]).toContain("integer");
    expect(violations(first("LongCap112A", 125001))[0]).toContain("maximum");
  });

  it("the TDS sections and allowances are exactly the forms' lists", () => {
    const list = (form: ItrForm, path: string) =>
      leaf(form, path)?.find((n) => n.enum)?.enum as string[];
    const tds: Record<ItrForm, string> = {
      "ITR-1": "ITR.ITR1.TDSonOthThanSals.TDSonOthThanSal[].TDSSection",
      "ITR-2": "ITR.ITR2.ScheduleTDS2.TDSOthThanSalaryDtls[].TDSSection",
      "ITR-3": "ITR.ITR3.ScheduleTDS2.TDSOthThanSalaryDtls[].TDSSection",
      "ITR-4": "ITR.ITR4.TDSonOthThanSals.TDSonOthThanSalDtls[].TDSSection",
    };
    for (const form of FORMS) {
      const offered = list(form, tds[form]).filter((c) => !/^92/.test(c));
      const codes = Object.keys(TDS_SECTION_CODES).filter(
        (c) => c !== "94T" || form === "ITR-3",
      );
      expect(codes.sort()).toEqual(offered.sort());
      expect(Object.keys(EXEMPT_ALLOWANCES).sort()).toEqual(
        list(form, PACK_FIELDS[form]["s.allowance.code"]?.path ?? "").sort(),
      );
      const head = PACK_FIELDS[form]["tds2.head"]?.path;
      if (head) {
        expect([...TDS_HEADS[form]].sort()).toEqual(list(form, head).sort());
      }
    }
    // Each code's printed section is the one its description gives.
    const node = leaf("ITR-3", tds["ITR-3"])?.find((n) => n.enum);
    for (const [code, printed] of Object.entries(TDS_SECTION_CODES)) {
      const said = node?.description
        ?.split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith(`${code}:`));
      expect(said, code).toContain(printed);
    }
  });
});

describe("buildFilingPack", () => {
  it("a new-regime salary return on ITR-1, to the rupee", () => {
    const breakdown = computeTax(
      {
        regime: "new",
        salaryIncome: 1500000,
        otherIncome: 64000,
        stcg111A: 0,
        ltcg112A: 0,
        deductions: 0,
        employerNps80CCD2: 100000,
        ageBand: "below60",
      },
      pack,
    );
    const r = buildFilingPack(
      {
        form: "ITR-1",
        regime: "new",
        employers: [{ ...EMPLOYER, salary17_1: 1500000, tds: 80000 }],
        otherSources: { savingsInterest: 4000.4, depositInterest: 59999.6 },
        chapterVIA: { "80CCD(2)": 100000 },
        tdsOther: [FD_TDS],
        taxPayments: [ADVANCE, { ...ADVANCE, date: "2026-04-01", amount: 700 }],
        breakdown,
      },
      pack,
    );
    const i = "ITR.ITR1.ITR1_IncomeDeductions.";
    const t = "ITR.ITR1.ITR1_TaxComputation.";
    // s.16(ia) 75,000 leaves 14,25,000; with 64,000 of interest and less
    // 1,00,000 u/s 80CCD(2), total income is 13,89,000. Slabs of s.115BAC(1A)
    // (Finance Act 2025): 20,000 + 40,000 + 15% of 1,89,000 = 88,350, and 4%
    // cess is 3,534.
    expect(at(r, `${i}DeductionUs16ia`)).toBe(75000);
    expect(at(r, `${i}IncomeFromSal`)).toBe(1425000);
    expect(at(r, `${i}IncomeOthSrc`)).toBe(64000);
    expect(at(r, `${i}DeductUndChapVIA.TotalChapVIADeductions`)).toBe(100000);
    expect(at(r, `${i}TotalIncome`)).toBe(1389000);
    expect(at(r, `${t}TotalTaxPayable`)).toBe(88350);
    expect(at(r, `${t}EducationCess`)).toBe(3534);
    expect(at(r, `${t}GrossTaxLiability`)).toBe(91884);
    // Paid by 31 March is advance tax, from 1 April self-assessment tax
    // (ITR-2 validation rule 520).
    const paid = "ITR.ITR1.TaxPaid.TaxesPaid.";
    expect(at(r, `${paid}AdvanceTax`)).toBe(10000);
    expect(at(r, `${paid}SelfAssessmentTax`)).toBe(700);
    expect(at(r, `${paid}TDS`)).toBe(86000);
    expect(at(r, "ITR.ITR1.FilingStatus.OptOutNewTaxRegime")).toBe("N");
    expect(r.warnings).toEqual([]);
  });

  it("an old-regime ITR-2: allowances, house share, gains, in order", () => {
    const r = buildFilingPack(FULL["ITR-2"], pack);
    // 12,00,000 - 90,000 HRA = 11,10,000; less 50,000 u/s 16(ia) and 2,400.
    expect(at(r, "ITR.ITR2.ScheduleS.NetSalary")).toBe(1110000);
    expect(at(r, "ITR.ITR2.ScheduleS.TotIncUnderHeadSalaries")).toBe(1057600);
    // 1,20,000 less 30% = 84,000, less 5,00,000 interest (no cap if deemed let).
    expect(at(r, "ITR.ITR2.ScheduleHP.TotalIncomeChargeableUnHP")).toBe(
      -416000,
    );
    expect(at(r, "ITR.ITR2.Schedule112A.Balance112A")).toBe(199000);
    const carried = r.entries.find((e) => e.path.endsWith("AmtCarriedFwd"));
    expect(carried).toMatchObject({
      value: 1000,
      item: "col 13",
      enter: "check",
      path: "ITR.ITR2.ScheduleTDS2.TDSOthThanSalaryDtls[0].AmtCarriedFwd",
    });
    expect(r.entries.find((e) => e.value === 200000)).toMatchObject({
      schedule: "Schedule S",
      item: "1a",
      enter: "type",
      path: "ITR.ITR2.ScheduleS.Salaries[1].Salarys.Salary",
    });
    expect([...new Set(r.entries.map((e) => e.schedule))]).toEqual([
      "Part A - General",
      "Schedule S",
      "Schedule HP",
      "Schedule CG",
      "Schedule 112A",
      "Schedule OS",
      "Schedule VI-A",
      "Schedule TDS1",
      "Schedule TDS2",
      "Schedule IT",
      "Part B-TTI",
    ]);
  });

  it("takes the owner's share and caps self-occupied interest", () => {
    const r = buildFilingPack(FULL["ITR-1"], pack);
    const h = "ITR.ITR1.ITR1_IncomeDeductions.PropertyDetails";
    // s.24(b) second proviso: 2,50,000 of interest is allowed to 2,00,000.
    expect(at(r, `${h}[0].Rentdetails.IntOnBorwCap`)).toBe(200000);
    // 2,40,000 - 10,000 = 2,30,000; half is 1,15,000; 30% is 34,500.
    expect(at(r, `${h}[1].Rentdetails.BalanceALV`)).toBe(230000);
    expect(at(r, `${h}[1].Rentdetails.AnnualOfPropOwned`)).toBe(115000);
    expect(at(r, `${h}[1].Rentdetails.IncomeOfHP`)).toBe(50500);
    expect(r.notes.join()).toContain("houses[0].interest is above the s.24(b)");
  });

  it("presumptive income on ITR-3 and ITR-4", () => {
    const three = buildFilingPack(FULL["ITR-3"], pack);
    // s.44AD: 6% of 10,00,000 and 8% of 25,000. s.44AE: 16 tons x 1,000 x 12
    // and 7,500 x 6.
    const d =
      "ITR.ITR3.ITR3ScheduleBP.BusinessIncOthThanSpec.DeemedProfitBusUs.";
    expect(at(three, `${d}Section44AD`)).toBe(62000);
    expect(at(three, `${d}Section44ADA`)).toBe(500000);
    expect(at(three, `${d}Section44AE`)).toBe(237000);
    const four = buildFilingPack(FULL["ITR-4"], pack);
    // 61,600 + 50% of 8,00,000 + 1,92,000.
    expect(at(four, "ITR.ITR4.IncomeDeductions.IncomeFromBusinessProf")).toBe(
      653600,
    );
  });

  it("refuses a profit above the receipts and professional tax above Rs 5,000", () => {
    const base = { form: "ITR-4", regime: "new" } as const;
    // CBDT ITR-4 rules 8 and 13.
    expect(() =>
      buildFilingPack(
        {
          ...base,
          presumptive: {
            s44AD: { bankReceipts: 1000000, profitOnBankReceipts: 2000000 },
          },
        } as FilingPackInput,
        pack,
      ),
    ).toThrow(/more than the receipts/);
    expect(() =>
      buildFilingPack(
        {
          ...base,
          presumptive: { s44ADA: { bankReceipts: 800000, profit: 900000 } },
        } as FilingPackInput,
        pack,
      ),
    ).toThrow(/more than the receipts/);
    // CBDT ITR-2 rule 37.
    expect(() =>
      buildFilingPack(
        {
          form: "ITR-1",
          regime: "old",
          employers: [{ name: "Example", salary17_1: 900000 }],
          professionalTax: 6000,
        },
        pack,
      ),
    ).toThrow(/up to Rs 5000/);
  });

  // Less the standard deduction of 75,000 these are 50,00,001 and 50,00,004,
  // a total income of 50,00,000 under s.288A. 50,00,005 rounds up and is
  // refused below. The form's limit leaves the s.112A gain out, and the gain's
  // own rounding does not count as income.
  it.each<[number, number]>([
    [5075001, 0],
    [5075004, 0],
    [5075004, 100000],
    [5075000, 100005],
  ])(
    "takes salary %i and s.112A gains %i on ITR-1, at the limit",
    (salary, gain) => {
      const input: FilingPackInput = {
        form: "ITR-1",
        regime: "new",
        employers: [{ ...EMPLOYER, salary17_1: salary }],
        ...(gain > 0 && {
          ltcg112A: {
            saleValue: gain + 1,
            cost: 1,
            boughtBefore1Feb2018: false,
          },
        }),
      };
      expect(buildFilingPack(input, pack).form).toBe("ITR-1");
    },
  );

  it("warns when the breakdown was run on other figures", () => {
    const breakdown = computeTax(
      {
        regime: "new",
        salaryIncome: 900000,
        otherIncome: 0,
        stcg111A: 0,
        ltcg112A: 0,
        deductions: 0,
        ageBand: "below60",
      },
      pack,
    );
    const input: FilingPackInput = {
      form: "ITR-1",
      regime: "new",
      employers: [EMPLOYER],
      breakdown,
    };
    expect(buildFilingPack(input, pack).warnings.join()).toContain(
      "does not follow from the figures given",
    );
    expect(() => buildFilingPack({ ...input, regime: "old" }, pack)).toThrow(
      /breakdown is for FY 2025-26, new regime/,
    );
  });

  it("says what it leaves out", () => {
    const text = (f: ItrForm) =>
      buildFilingPack(FULL[f], pack).notCovered.join("\n");
    expect(text("ITR-3")).toMatch(/balance sheet/);
    expect(text("ITR-3")).toMatch(/Schedule AL/);
    expect(text("ITR-3")).toMatch(/Schedules FSI, TR, FA/);
    expect(text("ITR-3")).toMatch(/one row per share/);
    expect(text("ITR-3")).toMatch(/Form 10-IEA/);
    expect(text("ITR-1")).toMatch(/10\(13A\) table/);
    expect(text("ITR-1")).not.toMatch(/Schedule AL|balance sheet/);
    const untold = buildFilingPack(
      {
        form: "ITR-1",
        regime: "new",
        employers: [{ ...EMPLOYER, incomeReportedForTds: undefined }],
      },
      pack,
    );
    expect(untold.notCovered.join()).toContain("incomeReportedForTds");
    expect(untold.entries.some((e) => e.path.endsWith("IncChrgSal"))).toBe(
      false,
    );
  });

  const base = (
    form: ItrForm,
    regime: "new" | "old",
    more: Partial<FilingPackInput>,
  ): FilingPackInput => ({ form, regime, employers: [EMPLOYER], ...more });
  const small = {
    saleValue: 200000,
    cost: 100000,
    boughtBefore1Feb2018: false,
  };

  it.each<[string, FilingPackInput, RegExp]>([
    [
      "111A on ITR-1",
      base("ITR-1", "new", { stcg111A: { saleValue: 2, cost: 1 } }),
      /ITR-1 cannot hold short-term gains u\/s 111A; use ITR-2 or ITR-3$/,
    ],
    [
      "111A on ITR-4",
      base("ITR-4", "new", { stcg111A: { saleValue: 2, cost: 1 } }),
      /ITR-4 cannot hold short-term gains u\/s 111A; use ITR-3$/,
    ],
    [
      "112A over the ITR-1 cap",
      base("ITR-1", "new", { ltcg112A: { ...small, saleValue: 225001 } }),
      /112A above Rs 1,25,000; use ITR-2 or ITR-3/,
    ],
    [
      "a 112A loss on ITR-1",
      base("ITR-1", "new", { ltcg112A: { ...small, saleValue: 1 } }),
      /a loss u\/s 112A; use ITR-2/,
    ],
    [
      "112A expenses on ITR-1",
      base("ITR-1", "new", { ltcg112A: { ...small, expenses: 10 } }),
      /expenses of sale u\/s 112A; use ITR-2/,
    ],
    [
      "business income on ITR-2",
      base("ITR-2", "new", { presumptive: { s44ADA: { bankReceipts: 1 } } }),
      /ITR-2 cannot hold business income; use ITR-3 or ITR-4/,
    ],
    [
      "three houses on ITR-1",
      base("ITR-1", "new", {
        houses: [1, 2, 3].map(() => ({ use: "letOut", grossRent: 1 })),
      }),
      /more than 2 houses; use ITR-2/,
    ],
    [
      "a house loss to carry on ITR-1",
      base("ITR-1", "new", {
        houses: [{ use: "letOut", grossRent: 1000, interest: 90000 }],
      }),
      /a house property loss to carry forward; use ITR-2/,
    ],
    [
      "income above 50 lakh on ITR-1",
      base("ITR-1", "new", {
        employers: [{ ...EMPLOYER, salary17_1: 5075005 }],
      }),
      /a total income above Rs 50,00,000; use ITR-2/,
    ],
    [
      "80GGA on ITR-4",
      base("ITR-4", "old", { chapterVIA: { "80GGA": 1 } }),
      /ITR-4 cannot hold a deduction u\/s 80GGA; use ITR-3$/,
    ],
    [
      "TDS on business income on ITR-1",
      base("ITR-1", "new", { tdsOther: [{ ...FD_TDS, headOfIncome: "BP" }] }),
      /the head BP; use ITR-3 or ITR-4/,
    ],
    [
      "TDS to carry forward on ITR-1",
      base("ITR-1", "new", { tdsOther: [{ ...FD_TDS, tdsClaimed: 1 }] }),
      /TDS credit to carry forward; use ITR-2 or ITR-3$/,
    ],
    [
      "80C in the new regime",
      base("ITR-1", "new", { chapterVIA: { "80C": 1 } }),
      /80C cannot be claimed under the new regime/,
    ],
    [
      "HRA in the new regime",
      base("ITR-2", "new", {
        employers: [{ ...EMPLOYER, exemptAllowances: { "10(13A)": 1 } }],
      }),
      /10\(13A\) cannot be claimed under the new regime/,
    ],
    [
      "a 115BAC allowance in the old regime",
      base("ITR-2", "old", {
        employers: [
          { ...EMPLOYER, exemptAllowances: { "10(14)(i)(115BAC)": 1 } },
        ],
      }),
      /cannot be claimed under the old regime/,
    ],
    [
      "professional tax in the new regime",
      base("ITR-2", "new", { professionalTax: 2400 }),
      /professionalTax: the new regime/,
    ],
    [
      "self-occupied interest in the new regime",
      base("ITR-2", "new", { houses: [{ use: "selfOccupied", interest: 1 }] }),
      /no interest on a self-occupied house/,
    ],
    [
      "three self-occupied houses",
      base("ITR-2", "old", {
        houses: [1, 2, 3].map(() => ({ use: "selfOccupied" })),
      }),
      /only 2 can be selfOccupied/,
    ],
    [
      "rent on a self-occupied house",
      base("ITR-2", "old", { houses: [{ use: "selfOccupied", grossRent: 1 }] }),
      /takes no rent/,
    ],
    [
      "a let-out house without rent",
      base("ITR-2", "old", { houses: [{ use: "letOut" }] }),
      /grossRent is needed/,
    ],
    [
      "municipal taxes above the rent",
      base("ITR-2", "old", {
        houses: [{ use: "letOut", grossRent: 1, municipalTaxes: 2 }],
      }),
      /no negative annual value/,
    ],
    [
      "turnover above the 44AD ceiling",
      base("ITR-4", "new", {
        presumptive: { s44AD: { bankReceipts: 0, cashReceipts: 20000001 } },
      }),
      /s44AD is above the presumptive ceiling.*use ITR-3/,
    ],
    [
      "profit below the presumptive minimum",
      base("ITR-4", "new", {
        presumptive: { s44ADA: { bankReceipts: 100, profit: 49 } },
      }),
      /s44ADA\.profit is below the presumptive minimum/,
    ],
    [
      "TDS with no TAN",
      base("ITR-1", "new", { employers: [{ ...EMPLOYER, tan: undefined }] }),
      /employers\[0\]\.tan must be a TAN/,
    ],
    [
      "a TDS section with two entries",
      base("ITR-1", "new", { tdsOther: [{ ...FD_TDS, section: "194J" }] }),
      /pass one of the codes 94J-A, 94J-B/,
    ],
    [
      "a salary TDS section in tdsOther",
      base("ITR-1", "new", { tdsOther: [{ ...FD_TDS, section: "192" }] }),
      /not in the form's list of TDS sections/,
    ],
    [
      "claiming more TDS than was deducted",
      base("ITR-2", "new", { tdsOther: [{ ...FD_TDS, tdsClaimed: 6001 }] }),
      /tdsClaimed is more than was deducted/,
    ],
    [
      "a challan of the year before",
      base("ITR-1", "new", {
        taxPayments: [{ ...ADVANCE, date: "2025-03-31" }],
      }),
      /belongs to an earlier year/,
    ],
    [
      "a date that does not exist",
      base("ITR-1", "new", {
        taxPayments: [{ ...ADVANCE, date: "2025-02-30" }],
      }),
      /real date/,
    ],
    [
      "a short BSR code",
      base("ITR-1", "new", { taxPayments: [{ ...ADVANCE, bsrCode: "51030" }] }),
      /bsrCode must be the 7 characters/,
    ],
    [
      "a negative amount",
      base("ITR-1", "new", { otherSources: { dividend: -5 } }),
      /^otherSources\.dividend must be a non-negative amount in rupees$/,
    ],
    [
      "an unknown section",
      base("ITR-1", "old", { chapterVIA: { "80CCD1B": 1 } }),
      /80CCD1B is not a section this pack knows/,
    ],
  ])("refuses %s", (_, input, message) => {
    expect(() => buildFilingPack(input, pack)).toThrow(message);
  });

  it("refuses another year's rule pack", () => {
    expect(() =>
      buildFilingPack(base("ITR-1", "new", {}), loadRulePack("2026-27")),
    ).toThrow(/AY 2026-27 forms/);
  });
});
