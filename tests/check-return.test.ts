import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkReturn,
  checkReturnJson,
  type ReturnCheck,
  regimeOf,
} from "../src/engine/check-return.js";
import {
  expandPath,
  isObject,
  type JsonObject,
  numberAt,
  parseItrJson,
  rowsAt,
  valueAt,
} from "../src/parsers/itr-json.js";

// Synthetic returns. Each starts as the smallest document the official schema
// accepts (required fields only) and gets its figures by path; an optional
// schedule is added, again with its required fields, the first time a figure
// inside it is set.

type FormNumber = 1 | 2 | 3 | 4;

interface Node {
  $ref?: string;
  allOf?: Node[];
  type?: string;
  enum?: unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  minItems?: number;
  required?: string[];
  properties?: Record<string, Node>;
  items?: Node;
}

const schemas = new Map<
  FormNumber,
  Node & { definitions: Node["properties"] }
>();

function schemaOf(form: FormNumber) {
  const cached = schemas.get(form);
  if (cached) return cached;
  const schema = JSON.parse(
    readFileSync(`data/schemas/ay2026-27/itr-${form}.json`, "utf8"),
  );
  schemas.set(form, schema);
  return schema as Node & { definitions: Node["properties"] };
}

class Draft {
  readonly body: JsonObject;
  private readonly bodyNode: Node;

  constructor(readonly form: FormNumber) {
    const root = this.resolve(schemaOf(form)).properties?.ITR ?? {};
    const node = this.resolve(root).properties?.[`ITR${form}`];
    if (!node) throw new Error(`no ITR${form} in its schema`);
    this.bodyNode = node;
    this.body = this.minimal(node) as JsonObject;
  }

  private resolve(node: Node): Node {
    if (node.$ref) {
      const name = node.$ref.split("/").pop() ?? "";
      const { $ref: _, ...own } = node;
      const target = schemaOf(this.form).definitions?.[name] ?? {};
      return this.resolve({ ...target, ...own });
    }
    if (node.allOf) {
      const { allOf, ...own } = node;
      return Object.assign({}, ...allOf.map((n) => this.resolve(n)), own);
    }
    return node;
  }

  private minimal(raw: Node): unknown {
    const node = this.resolve(raw);
    if (node.enum) return node.enum[0];
    if (node.properties) {
      return Object.fromEntries(
        (node.required ?? []).map((key) => [
          key,
          this.minimal(node.properties?.[key] ?? {}),
        ]),
      );
    }
    if (node.type === "array") {
      return node.minItems ? [this.minimal(node.items ?? {})] : [];
    }
    if (node.type !== "string") return Math.max(0, node.minimum ?? 0);
    const samples = [
      `ITR-${this.form}`,
      "Ver1.0",
      "2026",
      "2026-07-20",
      "2026-07-31",
      "2026-08-31",
      "AAAPZ1234C",
      "ABCD12345E",
      "MUMA12345E",
      "a@example.com",
      "N",
      "1234567",
      "INE000A01010",
      "SW12345678",
      "1",
    ];
    const pattern = new RegExp(node.pattern ?? "", "u");
    return samples.find(
      (s) =>
        pattern.test(s) &&
        s.length >= (node.minLength ?? 0) &&
        s.length <= (node.maxLength ?? 1000),
    );
  }

  /** Set the value at a path such as "ScheduleIT.TaxPayment[0].Amt". */
  put(path: string, value: unknown): this {
    let node = this.resolve(this.bodyNode);
    let at: JsonObject = this.body;
    const steps = path.split(".");
    steps.forEach((step, i) => {
      const [, key = "", index] = /^(.*?)(?:\[(\d+)\])?$/.exec(step) ?? [];
      const child = node.properties?.[key];
      if (!child) throw new Error(`${path}: ${key} is not in the schema`);
      node = this.resolve(child);
      if (index === undefined && i === steps.length - 1) {
        at[key] = value;
        return;
      }
      at[key] ??= this.minimal(node);
      let next = at[key];
      if (index !== undefined) {
        const list = next as unknown[];
        node = this.resolve(node.items ?? {});
        list[Number(index)] ??= this.minimal(node);
        next = list[Number(index)];
      }
      at = next as JsonObject;
    });
    return this;
  }

  /** Same figure at several paths. */
  same(value: number, ...paths: string[]): this {
    for (const path of paths) this.put(path, value);
    return this;
  }

  add(path: string, amount: number): this {
    return this.put(path, numberAt(this.body, path) + amount);
  }

  drop(path: string): this {
    const cut = path.lastIndexOf(".");
    const parent = cut < 0 ? this.body : valueAt(this.body, path.slice(0, cut));
    delete (parent as JsonObject)[path.slice(cut + 1)];
    return this;
  }

  text(): string {
    return JSON.stringify({ ITR: { [`ITR${this.form}`]: this.body } });
  }

  check(): ReturnCheck {
    return checkReturnJson(this.text());
  }
}

/** One head carried through Schedules CYLA and BFLA with no loss set off. */
function carry(d: Draft, head: string, income: number): void {
  d.same(
    income,
    `ScheduleCYLA.${head}.IncCYLA.IncOfCurYrUnderThatHead`,
    `ScheduleCYLA.${head}.IncCYLA.IncOfCurYrAfterSetOff`,
    `ScheduleBFLA.${head}.IncBFLA.IncOfCurYrUndHeadFromCYLA`,
    `ScheduleBFLA.${head}.IncBFLA.IncOfCurYrAfterSetOffBFLosses`,
  );
}

/** ITR-1, new regime, below 60.
 * Salary 15,00,000 - 75,000 (s.16(ia)) = 14,25,000; interest 25,000; total
 * income 14,50,000. s.115BAC(1A) slabs: 4-8 lakh 5% 20,000 + 8-12 lakh 10%
 * 40,000 + 2,50,000 at 15% 37,500 = 97,500; cess 4% 3,900; total 1,01,400. */
function itr1(): Draft {
  const inc = "ITR1_IncomeDeductions";
  const tax = "ITR1_TaxComputation";
  return new Draft(1)
    .put("PersonalInfo.DOB", "1990-06-15")
    .put("PersonalInfo.EmployerCategory", "OTH")
    .put("FilingStatus.OptOutNewTaxRegime", "N")
    .same(
      1_500_000,
      `${inc}.GrossSalary`,
      `${inc}.Salary`,
      `${inc}.NetSalary`,
      "TDSonSalaries.TDSonSalary[0].IncChrgSal",
    )
    .same(75_000, `${inc}.DeductionUs16`, `${inc}.DeductionUs16ia`)
    .put(`${inc}.IncomeFromSal`, 1_425_000)
    .put(`${inc}.OthersInc.OthersIncDtlsOthSrc[0].OthSrcNatureDesc`, "SAV")
    .put(`${inc}.OthersInc.OthersIncDtlsOthSrc[0].OthSrcOthAmount`, 10_000)
    .put(`${inc}.OthersInc.OthersIncDtlsOthSrc[1].OthSrcNatureDesc`, "IFD")
    .put(`${inc}.OthersInc.OthersIncDtlsOthSrc[1].OthSrcOthAmount`, 15_000)
    .put(`${inc}.IncomeOthSrc`, 25_000)
    .same(
      1_450_000,
      `${inc}.GrossTotIncome`,
      `${inc}.GrossTotIncomeIncLTCG112A`,
      `${inc}.TotalIncome`,
    )
    .same(97_500, `${tax}.TotalTaxPayable`, `${tax}.TaxPayableOnRebate`)
    .put(`${tax}.EducationCess`, 3_900)
    .same(
      101_400,
      `${tax}.GrossTaxLiability`,
      `${tax}.NetTaxLiability`,
      `${tax}.TotTaxPlusIntrstPay`,
      "TDSonSalaries.TDSonSalary[0].TotalTDSSal",
      "TDSonSalaries.TotalTDSonSalaries",
      "TaxPaid.TaxesPaid.TDS",
      "TaxPaid.TaxesPaid.TotalTaxesPaid",
    );
}

/** ITR-2, new regime.
 * Salary 20,75,000 - 75,000 = 20,00,000: slab tax 20,000 + 40,000 + 60,000 +
 * 80,000 = 2,00,000. s.111A gain 1,00,000 at 20% = 20,000. s.112A gain
 * 2,25,000, of which 1,25,000 is free, at 12.5% = 12,500. Tax 2,32,500; cess
 * 9,300; total 2,41,800; TDS 2,50,000; refund 8,200. */
function itr2(): Draft {
  const d = new Draft(2);
  const cg = "ScheduleCGFor23";
  const st = `${cg}.ShortTermCapGainFor23`;
  const lt = `${cg}.LongTermCapGain23`;
  const e = `${cg}.CurrYrLosses`;
  const ti = "PartB-TI";
  const c0 = "PartB_TTI.ComputationOfTaxLiability";
  d.put("PartA_GEN1.PersonalInfo.DOB", "1985-06-15")
    .put("PartA_GEN1.FilingStatus.OptOutNewTaxRegime", "N")
    .put("PartB_TTI.AssetOutIndiaFlag", "NO")
    .same(
      2_075_000,
      "ScheduleS.Salaries[0].Salarys.GrossSalary",
      "ScheduleS.Salaries[0].Salarys.Salary",
      "ScheduleS.Salaries[0].Salarys.NatureOfSalary.OthersIncDtls[0].OthAmount",
      "ScheduleS.TotalGrossSalary",
      "ScheduleS.NetSalary",
      "ScheduleTDS1.TDSonSalary[0].IncChrgSal",
    )
    .put("ScheduleS.Salaries[0].NatureOfEmployment", "OTH")
    .same(
      75_000,
      "ScheduleS.DeductionUS16",
      "ScheduleS.DeductionUnderSection16ia",
    )
    .same(2_000_000, "ScheduleS.TotIncUnderHeadSalaries", `${ti}.Salaries`);

  // Shares held since before 31-01-2018: 100 x 2,000 = 2,00,000; value on
  // that day 100 x 900 = 90,000, above the actual cost of 50,000.
  const old = "Schedule112A.Schedule112ADtls[0]";
  const later = "Schedule112A.Schedule112ADtls[1]";
  d.put(`${old}.ShareOnOrBefore`, "BE")
    .put(`${old}.NumSharesUnits`, 100)
    .put(`${old}.SalePricePerShareUnit`, 2_000)
    .put(`${old}.TotSaleValue`, 200_000)
    .put(`${old}.AcquisitionCost`, 50_000)
    .put(`${old}.FairMktValuePerShareunit`, 900)
    .same(
      90_000,
      `${old}.CostAcqWithoutIndx`,
      `${old}.LTCGBeforelowerB1B2`,
      `${old}.TotFairMktValueCapAst`,
      `${old}.TotalDeductions`,
    )
    .put(`${old}.Balance`, 110_000)
    .put(`${later}.ShareOnOrBefore`, "AE")
    .put(`${later}.TotSaleValue`, 315_000)
    .same(
      200_000,
      `${later}.AcquisitionCost`,
      `${later}.CostAcqWithoutIndx`,
      `${later}.TotalDeductions`,
    )
    .put(`${later}.Balance`, 115_000)
    .put("Schedule112A.SaleValue112A", 515_000)
    .put("Schedule112A.CostAcqWithoutIndx112A", 290_000)
    .put("Schedule112A.AcquisitionCost112A", 250_000)
    .put("Schedule112A.LTCGBeforelowerB1B2112A", 90_000)
    .put("Schedule112A.FairMktValueCapAst112A", 90_000)
    .put("Schedule112A.Deductions112A", 290_000)
    .same(
      225_000,
      "Schedule112A.Balance112A",
      "Schedule112A.TotalBalance112A",
      `${lt}.SaleOfEquityShareUs112A.BalanceCG`,
      `${lt}.SaleOfEquityShareUs112A.CapgainonAssets`,
      `${lt}.TotalLTCG`,
      `${e}.InLtcg12_5Per.CurrYearIncome`,
      `${e}.InLtcg12_5Per.CurrYrCapGain`,
      `${ti}.CapGain.LongTerm.LongTerm12_5Per`,
      `${ti}.CapGain.LongTerm.TotalLongTerm`,
      "ScheduleSI.SplCodeRateTax[1].SplRateInc",
    );

  const sale = `${st}.EquityMFonSTT[0]`;
  d.put(`${sale}.MFSectionCode`, "1A")
    .put(`${sale}.EquityMFonSTTDtls.FullConsideration`, 400_000)
    .same(
      300_000,
      `${sale}.EquityMFonSTTDtls.DeductSec48.AquisitCost`,
      `${sale}.EquityMFonSTTDtls.DeductSec48.TotalDedn`,
    )
    .same(
      100_000,
      `${sale}.EquityMFonSTTDtls.BalanceCG`,
      `${sale}.EquityMFonSTTDtls.CapgainonAssets`,
      `${st}.TotalSTCG`,
      `${e}.InStcg20Per.CurrYearIncome`,
      `${e}.InStcg20Per.CurrYrCapGain`,
      `${ti}.CapGain.ShortTerm.ShortTerm20Per`,
      `${ti}.CapGain.ShortTerm.TotalShortTerm`,
      "ScheduleSI.SplCodeRateTax[0].SplRateInc",
    )
    .same(
      325_000,
      `${cg}.SumOfCGIncm`,
      `${cg}.TotScheduleCGFor23`,
      `${ti}.CapGain.ShortTermLongTermTotal`,
      `${ti}.CapGain.TotalCapGains`,
      `${ti}.IncChargeTaxSplRate111A112`,
      `${ti}.IncChargeableTaxSplRates`,
      "ScheduleSI.TotSplRateInc",
    )
    .put("ScheduleSI.SplCodeRateTax[0].SecCode", "1A")
    .put("ScheduleSI.SplCodeRateTax[0].SplRatePercent", 20)
    .put("ScheduleSI.SplCodeRateTax[0].SplRateIncTax", 20_000)
    .put("ScheduleSI.SplCodeRateTax[1].SecCode", "2A")
    .put("ScheduleSI.SplCodeRateTax[1].SplRatePercent", 12.5)
    .put("ScheduleSI.SplCodeRateTax[1].SplRateIncTax", 12_500);

  carry(d, "Salary", 2_000_000);
  carry(d, "STCG20Per", 100_000);
  carry(d, "LTCG12_5Per", 225_000);
  return d
    .same(
      2_325_000,
      "ScheduleBFLA.IncomeOfCurrYrAftCYLABFLA",
      `${ti}.TotalTI`,
      `${ti}.BalanceAfterSetoffLosses`,
      `${ti}.GrossTotalIncome`,
      `${ti}.TotalIncome`,
    )
    .put(`${ti}.AggregateIncome`, 2_000_000)
    .put(`${c0}.TaxPayableOnTI.TaxAtNormalRatesOnAggrInc`, 200_000)
    .same(
      32_500,
      `${c0}.TaxPayableOnTI.TaxAtSpecialRates`,
      "ScheduleSI.TotSplRateIncTax",
    )
    .same(
      232_500,
      `${c0}.TaxPayableOnTI.TaxPayableOnTotInc`,
      `${c0}.TaxPayableOnRebate`,
    )
    .put(`${c0}.EducationCess`, 9_300)
    .same(
      241_800,
      `${c0}.GrossTaxLiability`,
      `${c0}.GrossTaxPayable`,
      `${c0}.TaxPayAfterCreditUs115JD`,
      `${c0}.NetTaxLiability`,
      `${c0}.AggregateTaxInterestLiability`,
    )
    .same(
      250_000,
      "ScheduleTDS1.TDSonSalary[0].TotalTDSSal",
      "ScheduleTDS1.TotalTDSonSalaries",
      "PartB_TTI.TaxPaid.TaxesPaid.TDS",
      "PartB_TTI.TaxPaid.TaxesPaid.TotalTaxesPaid",
    )
    .put("PartB_TTI.Refund.RefundDue", 8_200);
}

/** ITR-3, old regime (Form 10-IEA this year), below 60.
 * Business 10,00,000 + savings interest 10,000 = 10,10,000; less 80C 1,50,000
 * and 80TTA 10,000 = 8,50,000. First Schedule: 2.5-5 lakh 5% 12,500 +
 * 3,50,000 at 20% 70,000 = 82,500; cess 3,300; total 85,800, paid as 80,000
 * of advance tax and 5,800 of self-assessment tax. */
function itr3(): Draft {
  const d = new Draft(3);
  const bp = "ITR3ScheduleBP";
  const b = `${bp}.BusinessIncOthThanSpec`;
  const os = "ScheduleOS.IncOthThanOwnRaceHorse";
  const ti = "PartB-TI";
  const c0 = "PartB_TTI.ComputationOfTaxLiability";
  const on = `${c0}.TaxPayableOnTI`;
  const paid = "PartB_TTI.TaxPaid.TaxesPaid";
  d.put("PartA_GEN1.PersonalInfo.DOB", "1980-06-15")
    .put("PartA_GEN1.FilingStatus.IncFrmBusOrProf", "Y")
    .put("PartA_GEN1.FilingStatus.Form10IEAEarlierAYOldRegime", "N")
    .put("PartA_GEN1.FilingStatus.F10IEACurrAYOldRegime", "Y")
    .put("PartB_TTI.AssetOutIndiaFlag", "NO")
    .same(
      1_000_000,
      ...[
        "ProfBfrTaxPL",
        "BalancePLOthThanSpecBus",
        "AdjustedPLOthThanSpecBus",
        "AdjustPLAfterDeprOthSpecInc",
        "PLAftAdjDedBusOthThanSpec",
        "NetPLAftAdjBusOthThanSpec",
        "IncomeOtherThanRule",
        "NetPLBusOthThanSpec7A7B7C",
      ].map((k) => `${b}.${k}`),
      `${bp}.IncChrgUnHdProftGain`,
      `${ti}.ProfBusGain.ProfGainNoSpecBus`,
      `${ti}.ProfBusGain.TotProfBusGain`,
    )
    .same(
      10_000,
      `${os}.IntrstFrmSavingBank`,
      `${os}.InterestGross`,
      `${os}.GrossIncChrgblTaxAtAppRate`,
      `${os}.BalanceNoRaceHorse`,
      "ScheduleOS.TotOthSrcNoRaceHorse",
      "ScheduleOS.IncChargeable",
      `${ti}.IncFromOS.OtherSrcThanOwnRaceHorse`,
      `${ti}.IncFromOS.TotIncFromOS`,
      "ScheduleVIA.UsrDeductUndChapVIA.Section80TTA",
      "ScheduleVIA.DeductUndChapVIA.Section80TTA",
      "ScheduleVIA.DeductUndChapVIA.TotPartCAandDchapterVIA",
    )
    .same(
      150_000,
      "Schedule80C.Schedule80CDtls[0].Amount",
      "Schedule80C.TotalAmt",
      "ScheduleVIA.UsrDeductUndChapVIA.Section80C",
      "ScheduleVIA.DeductUndChapVIA.Section80C",
      "ScheduleVIA.DeductUndChapVIA.TotPartBchapterVIA",
    )
    .same(
      160_000,
      "ScheduleVIA.UsrDeductUndChapVIA.TotalChapVIADeductions",
      "ScheduleVIA.DeductUndChapVIA.TotalChapVIADeductions",
      `${ti}.DeductionsUndSchVIADtl.PartBchapterVIA`,
      `${ti}.DeductionsUndSchVIADtl.TotDeductUndSchVIA`,
    );
  carry(d, "BusProfExclSpecProf", 1_000_000);
  carry(d, "OthSrcExclRaceHorse", 10_000);
  return d
    .same(
      1_010_000,
      "ScheduleBFLA.IncomeOfCurrYrAftCYLABFLA",
      `${ti}.TotalTI`,
      `${ti}.BalanceAfterSetoffLosses`,
      `${ti}.GrossTotalIncome`,
    )
    .same(850_000, `${ti}.TotalIncome`, `${ti}.AggregateIncome`)
    .same(
      82_500,
      `${on}.TaxAtNormalRatesOnAggrInc`,
      `${on}.TaxPayableOnTotInc`,
      `${on}.TaxPayableOnRebate`,
    )
    .put(`${on}.EducationCess`, 3_300)
    .same(
      85_800,
      `${on}.GrossTaxLiability`,
      `${c0}.GrossTaxPayable`,
      `${c0}.TaxPayAfterCreditUs115JD`,
      `${c0}.NetTaxLiability`,
      `${c0}.AggregateTaxInterestLiability`,
      "ScheduleIT.TotalTaxPayments",
      `${paid}.TotalTaxesPaid`,
    )
    .put("ScheduleIT.TaxPayment[0].DateDep", "2026-03-10")
    .same(80_000, "ScheduleIT.TaxPayment[0].Amt", `${paid}.AdvanceTax`)
    .put("ScheduleIT.TaxPayment[1].DateDep", "2026-07-20")
    .same(5_800, "ScheduleIT.TaxPayment[1].Amt", `${paid}.SelfAssessmentTax`);
}

/** ITR-4, new regime. s.44ADA: receipts 30,00,000, income 50% = 15,00,000.
 * Slab tax 20,000 + 40,000 + 3,00,000 at 15% 45,000 = 1,05,000; cess 4,200;
 * total 1,09,200, paid as advance tax. */
function itr4(): Draft {
  const inc = "IncomeDeductions";
  const tax = "TaxComputation";
  const ada = "ScheduleBP.PersumptiveInc44ADA";
  return new Draft(4)
    .put("PersonalInfo.DOB", "1988-06-15")
    .put("PersonalInfo.EmployerCategory", "OTH")
    .put("FilingStatus.Form10IEAEarlierAYOldRegime", "N")
    .put("FilingStatus.F10IEACurrAYOldRegime", "N")
    .same(3_000_000, `${ada}.GrsReceipt`, `${ada}.GrsTrnOverBank44ADA`)
    .same(
      1_500_000,
      `${ada}.TotPersumptiveInc44ADA`,
      "ScheduleBP.PersumptiveInc44AE.IncChargeableUnderBus",
      `${inc}.IncomeFromBusinessProf`,
      `${inc}.GrossTotIncome`,
      `${inc}.GrossTotIncomeIncLTCG112A`,
      `${inc}.TotalIncome`,
    )
    .same(105_000, `${tax}.TotalTaxPayable`, `${tax}.TaxPayableOnRebate`)
    .put(`${tax}.EducationCess`, 4_200)
    .put("ScheduleIT.TaxPayment[0].DateDep", "2026-03-10")
    .same(
      109_200,
      `${tax}.GrossTaxLiability`,
      `${tax}.NetTaxLiability`,
      `${tax}.TotTaxPlusIntrstPay`,
      "ScheduleIT.TaxPayment[0].Amt",
      "ScheduleIT.TotalTaxPayments",
      "TaxPaid.TaxesPaid.AdvanceTax",
      "TaxPaid.TaxesPaid.TotalTaxesPaid",
    );
}

const builders = { 1: itr1, 2: itr2, 3: itr3, 4: itr4 };

const fired = (r: ReturnCheck) => r.rules.findings.flatMap((f) => f.rules);

describe("a consistent return", () => {
  it.each([
    [1, "new", 349, 101_400],
    [2, "new", 790, 241_800],
    [3, "old", 1086, 85_800],
    [4, "new", 424, 109_200],
  ] as const)(
    "ITR-%i passes all three layers",
    (form, regime, rulesInDocument, tax) => {
      const r = builders[form]().check();
      expect(r.form).toBe(`ITR-${form}`);
      expect(r.assessmentYear).toBe("2026-27");
      expect(r.regime).toBe(regime);
      expect(r.schema.missingRequired).toEqual([]);
      expect(r.schema.invalid).toEqual([]);
      expect(r.schema.valid).toBe(true);
      expect(r.rules.findings).toEqual([]);
      expect(r.rules.rulesInDocument).toBe(rulesInDocument);
      expect(r.engine).toMatchObject({
        status: "match",
        reasons: [],
        taxInReturn: tax,
        taxComputed: tax,
        difference: 0,
      });
    },
  );

  it("names the schema, its source and the limits of the check", () => {
    const r = itr2().check();
    const sources = JSON.parse(
      readFileSync("data/schemas/ay2026-27/sources.json", "utf8"),
    );
    expect(r.schema.version).toBe(sources.forms["ITR-2"].version);
    expect(r.schema.url).toBe(sources.forms["ITR-2"].url);
    expect(r.schema.retrieved).toBe(sources.retrieved);
    expect(r.notice).toMatch(/portal's own validation.*final.*newer schema/);
    expect(r.engine.notCompared.join(" ")).toMatch(/234A.*234F/);

    const { rulesChecked, rulesCheckedCount, rulesInDocument, note } = r.rules;
    expect(rulesCheckedCount).toBe(Object.values(rulesChecked).flat().length);
    expect(rulesCheckedCount).toBeLessThan(rulesInDocument);
    expect(note).toContain(`${rulesCheckedCount} of the 790 rules`);
  });

  it("does not change the return", () => {
    const itr = parseItrJson(itr3().text());
    const before = JSON.stringify(itr.document);
    checkReturn(itr);
    expect(JSON.stringify(itr.document)).toBe(before);
  });
});

describe("schema layer", () => {
  it("keeps missing fields apart from wrong ones", () => {
    const r = itr2()
      .drop("PartB-TI.TotalIncome")
      .put("PartB-TI.Salaries", "20,00,000")
      .put("Form_ITR2.SchemaVer", "Ver9")
      .put("PartA_GEN1.FilingStatus.ReturnFileSec", 15)
      .check();
    expect(r.schema.valid).toBe(false);
    expect(r.schema.missingRequired).toEqual([
      {
        path: "ITR.ITR2.PartB-TI.TotalIncome",
        keyword: "required",
        problem: "required field is missing",
      },
    ]);
    expect(
      r.schema.invalid.map((p) => `${p.path} ${p.keyword}`).sort(),
    ).toEqual([
      "ITR.ITR2.Form_ITR2.SchemaVer pattern",
      "ITR.ITR2.PartA_GEN1.FilingStatus.ReturnFileSec enum",
      "ITR.ITR2.PartB-TI.Salaries type",
    ]);
  });

  it("points at the row of a list and at an unknown field", () => {
    const d = itr3().put("ScheduleIT.TaxPayment[1].BSRCode", "12");
    (d.body["PartB-TI"] as JsonObject).NotInTheForm = 1;
    const { invalid } = d.check().schema;
    expect(invalid).toContainEqual(
      expect.objectContaining({
        path: "ITR.ITR3.ScheduleIT.TaxPayment[1].BSRCode",
        keyword: "pattern",
      }),
    );
    expect(invalid).toContainEqual(
      expect.objectContaining({
        path: "ITR.ITR3.PartB-TI.NotInTheForm",
        problem: "this field is not in the schema",
      }),
    );
  });

  it("cuts long lists and says how many more there are", () => {
    const d = itr3();
    for (const key of Object.keys(d.body.PARTA_BS as JsonObject)) {
      (d.body.PARTA_BS as JsonObject)[key] = {};
    }
    d.put("PARTA_PL", {});
    d.put("ITR3ScheduleBP.BusinessIncOthThanSpec", {});
    const { schema } = d.check();
    expect(schema.missingRequired).toHaveLength(25);
    expect(schema.missingRequiredTotal).toBeGreaterThan(25);
    expect(schema.note).toBe(
      `${schema.missingRequiredTotal - 25} more schema problems are not listed.`,
    );
  });

  it("never repeats a value from the return", () => {
    const r = itr1()
      .put("PersonalInfo.PAN", "BADPAN77")
      .put("Refund.RefundDue", "RUPEES88")
      .put("PersonalInfo.AssesseeName.SurNameOrOrgName", ["NAME99"])
      .check();
    expect(r.schema.invalidTotal).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(r)).not.toMatch(/BADPAN77|RUPEES88|NAME99/);
  });

  it("only validates the shape of the digest", () => {
    const r = itr1().drop("CreationInfo.Digest").check();
    expect(r.schema.missingRequired.map((p) => p.path)).toEqual([
      "ITR.ITR1.CreationInfo.Digest",
    ]);
  });
});

describe("CBDT rules fire on a wrong figure", () => {
  // Each row changes one figure of the consistent return by 1,000.
  it.each([
    [1, "ITR1_IncomeDeductions.GrossSalary", 59],
    [1, "ITR1_IncomeDeductions.NetSalary", 60],
    [1, "ITR1_IncomeDeductions.DeductionUs16", 61],
    [1, "ITR1_IncomeDeductions.IncomeFromSal", 62],
    [1, "ITR1_IncomeDeductions.IncomeOthSrc", 52],
    [1, "ITR1_IncomeDeductions.GrossTotIncomeIncLTCG112A", 174],
    [1, "ITR1_IncomeDeductions.TotalIncome", 24],
    [1, "ITR1_TaxComputation.TaxPayableOnRebate", 25],
    [1, "ITR1_TaxComputation.EducationCess", 26],
    [1, "ITR1_TaxComputation.TotTaxPlusIntrstPay", 27],
    [1, "ITR1_TaxComputation.TotalIntrstPay", 28],
    [1, "TDSonSalaries.TotalTDSonSalaries", 100],
    [1, "TaxPaid.TaxesPaid.TDS", 108],
    [1, "TaxPaid.TaxesPaid.AdvanceTax", 110],
    [1, "TaxPaid.TaxesPaid.TotalTaxesPaid", 104],
    [1, "Refund.RefundDue", 105],
    [1, "TaxPaid.BalTaxPayable", 106],
    [2, "ScheduleS.TotalGrossSalary", 23],
    [2, "ScheduleS.TotIncUnderHeadSalaries", 27],
    [2, "PartB-TI.Salaries", 494],
    [2, "Schedule112A.Schedule112ADtls[0].TotSaleValue", 84],
    [2, "Schedule112A.Schedule112ADtls[1].CostAcqWithoutIndx", 85],
    [2, "Schedule112A.Schedule112ADtls[0].LTCGBeforelowerB1B2", 86],
    [2, "Schedule112A.Schedule112ADtls[0].TotFairMktValueCapAst", 87],
    [2, "Schedule112A.Schedule112ADtls[1].TotalDeductions", 88],
    [2, "Schedule112A.Schedule112ADtls[1].Balance", 89],
    [2, "Schedule112A.Balance112A", 90],
    [
      2,
      "ScheduleCGFor23.LongTermCapGain23.SaleOfEquityShareUs112A.BalanceCG",
      134,
    ],
    [2, "ScheduleCGFor23.ShortTermCapGainFor23.TotalSTCG", 98],
    [2, "ScheduleCGFor23.LongTermCapGain23.TotalLTCG", 99],
    [2, "ScheduleCGFor23.CurrYrLosses.InStcg20Per.CurrYearIncome", 574],
    [2, "PartB-TI.CapGain.TotalCapGains", 515],
    [2, "PartB-TI.TotalTI", 492],
    [2, "PartB-TI.GrossTotalIncome", 505],
    [2, "PartB-TI.IncChargeTaxSplRate111A112", 374],
    [2, "PartB-TI.TotalIncome", 506],
    [2, "ScheduleSI.TotSplRateIncTax", 377],
    [
      2,
      "PartB_TTI.ComputationOfTaxLiability.TaxPayableOnTI.TaxPayableOnTotInc",
      523,
    ],
    [2, "PartB_TTI.ComputationOfTaxLiability.EducationCess", 525],
    [2, "PartB_TTI.ComputationOfTaxLiability.TotalSurcharge", 525],
    [2, "PartB_TTI.ComputationOfTaxLiability.NetTaxLiability", 541],
    [2, "PartB_TTI.ComputationOfTaxLiability.IntrstPay.TotalIntrstPay", 529],
    [
      2,
      "PartB_TTI.ComputationOfTaxLiability.AggregateTaxInterestLiability",
      530,
    ],
    [2, "PartB_TTI.TaxPaid.TaxesPaid.TotalTaxesPaid", 531],
    [2, "PartB_TTI.TaxPaid.TaxesPaid.TotalTaxesPaid", 493],
    [2, "PartB_TTI.Refund.RefundDue", 536],
    [2, "PartB_TTI.TaxPaid.BalTaxPayable", 537],
    [3, "ITR3ScheduleBP.BusinessIncOthThanSpec.AdjustedPLOthThanSpecBus", 246],
    [3, "ITR3ScheduleBP.BusinessIncOthThanSpec.NetPLAftAdjBusOthThanSpec", 264],
    [3, "ITR3ScheduleBP.IncChrgUnHdProftGain", 269],
    [3, "PartB-TI.ProfBusGain.ProfGainNoSpecBus", 922],
    [3, "PartB-TI.ProfBusGain.TotProfBusGain", 914],
    [3, "ScheduleOS.IncOthThanOwnRaceHorse.InterestGross", 525],
    [3, "PartB-TI.IncFromOS.OtherSrcThanOwnRaceHorse", 927],
    [
      3,
      "ScheduleCYLA.BusProfExclSpecProf.IncCYLA.IncOfCurYrUnderThatHead",
      561,
    ],
    [
      3,
      "ScheduleBFLA.BusProfExclSpecProf.IncBFLA.IncOfCurYrUndHeadFromCYLA",
      595,
    ],
    [3, "Schedule80C.TotalAmt", 695],
    [3, "ScheduleVIA.DeductUndChapVIA.Section80C", 750],
    [3, "ScheduleVIA.DeductUndChapVIA.TotPartBchapterVIA", 790],
    [3, "PartB-TI.DeductionsUndSchVIADtl.PartBchapterVIA", 942],
    [3, "PartB-TI.TotalIncome", 935],
    [
      3,
      "PartB_TTI.ComputationOfTaxLiability.TaxPayableOnTI.EducationCess",
      965,
    ],
    [3, "PartB_TTI.TaxPaid.TaxesPaid.TotalTaxesPaid", 971],
    [3, "PartB_TTI.Refund.RefundDue", 976],
    [4, "ScheduleBP.PersumptiveInc44ADA.GrsReceipt", 239],
    [4, "IncomeDeductions.IncomeFromBusinessProf", 2],
    [4, "ScheduleBP.PersumptiveInc44AE.IncChargeableUnderBus", 1],
    [4, "IncomeDeductions.GrossTotIncomeIncLTCG112A", 196],
    [4, "IncomeDeductions.TotalIncome", 46],
    [4, "TaxComputation.TaxPayableOnRebate", 52],
    [4, "TaxComputation.EducationCess", 53],
    [4, "TaxComputation.TotTaxPlusIntrstPay", 54],
    [4, "ScheduleIT.TotalTaxPayments", 110],
    [4, "TaxPaid.TaxesPaid.AdvanceTax", 133],
    [4, "TaxPaid.TaxesPaid.TotalTaxesPaid", 127],
  ] as const)("ITR-%i %s: rule %i", (form, path, rule) => {
    const r = builders[form]().add(path, 1_000).check();
    expect(fired(r)).toContain(rule);
  });

  it("reports the form, category, paths and both figures", () => {
    const r = itr1().add("ITR1_TaxComputation.EducationCess", 1_000).check();
    expect(r.rules.findings).toEqual([
      {
        form: "ITR-1",
        rules: [26],
        category: "A",
        rule: "Total tax and cess is the tax after rebate plus cess",
        paths: [
          "ITR.ITR1.ITR1_TaxComputation.GrossTaxLiability",
          "ITR.ITR1.ITR1_TaxComputation.TaxPayableOnRebate",
          "ITR.ITR1.ITR1_TaxComputation.EducationCess",
        ],
        inReturn: 101_400,
        expected: 102_400,
        comparison: "must equal",
        fieldMissing: false,
      },
    ]);
  });

  it("allows the rounding of ss.288A and 288B and no more", () => {
    const refund = "PartB_TTI.Refund.RefundDue";
    expect(fired(itr2().add(refund, 5).check())).toEqual([]);
    expect(fired(itr2().add(refund, 6).check())).toEqual([536]);
    const income = "ITR1_IncomeDeductions.TotalIncome";
    expect(fired(itr1().add(income, 5).check())).toEqual([]);
    expect(fired(itr1().add(income, 6).check())).toEqual([24]);
    const cess = "ITR1_TaxComputation.EducationCess";
    expect(fired(itr1().add(cess, 1).check())).toEqual([]);
    expect(fired(itr1().add(cess, 2).check())).toEqual([26]);
  });

  it("marks a finding on a field that is not filled in yet", () => {
    const r = itr2().drop("PartB-TI.TotalIncome").check();
    expect(r.rules.findings).toContainEqual(
      expect.objectContaining({
        rules: [506],
        inReturn: 0,
        expected: 2_325_000,
        fieldMissing: true,
      }),
    );
  });

  it("sorts challans into advance and self-assessment tax by date", () => {
    const late = itr4().put("ScheduleIT.TaxPayment[0].DateDep", "2026-04-01");
    expect(fired(late.check())).toEqual([133, 134]);
    const last = itr4().put("ScheduleIT.TaxPayment[0].DateDep", "2026-03-31");
    expect(fired(last.check())).toEqual([]);
  });

  it("holds s.44ADA income to half of the receipts", () => {
    const low = itr4().add(
      "ScheduleBP.PersumptiveInc44ADA.TotPersumptiveInc44ADA",
      -10_000,
    );
    expect(low.check().rules.findings).toContainEqual(
      expect.objectContaining({
        rules: [14],
        inReturn: 1_490_000,
        expected: 1_500_000,
        comparison: "must be at least",
      }),
    );
  });

  it.each([
    [1, 195, 197],
    [4, 243, 245],
  ] as const)(
    "ITR-%i keeps the two rules on Schedule 80GGC totals apart",
    (form, across, down) => {
      const at = "Schedule80GGC";
      const row = `${at}.Schedule80GGCDetails[0]`;
      const build = () =>
        builders[form]().same(
          5_000,
          `${row}.DonationAmtOtherMode`,
          `${row}.DonationAmt`,
          `${at}.TotalDonationAmtOtherMode80GGC`,
          `${at}.TotalDonationsUs80GGC`,
        );
      expect(fired(build().check())).toEqual([]);
      // The totals still add up across, but no longer agree with the row.
      const rows = build().same(
        6_000,
        `${at}.TotalDonationAmtOtherMode80GGC`,
        `${at}.TotalDonationsUs80GGC`,
      );
      expect(new Set(fired(rows.check()))).toEqual(new Set([down]));
      const total = build().add(`${at}.TotalDonationsUs80GGC`, 1_000);
      expect(fired(total.check())).toEqual([across, down]);
    },
  );

  it("limits the TCS claim to what was collected and brought forward", () => {
    const tcs = "ScheduleTCS.TCS[0]";
    const r = itr3()
      .put(`${tcs}.TCSCurrFYDtls.TCSAmtCollOwnHand`, 1_000)
      .put(`${tcs}.TCSClaimedThisYearDtls.TCSAmtCollOwnHand`, 1_500)
      .check();
    expect(fired(r)).toEqual(expect.arrayContaining([1025, 1029]));
  });

  it("gives a possible defect its own category", () => {
    const r = itr1().put("TDSonSalaries.TotalTDSonSalaries", 1_600_000).check();
    expect(r.rules.findings).toContainEqual(
      expect.objectContaining({ rules: [9], category: "B" }),
    );
  });
});

describe("rules that depend on the regime", () => {
  it("bars Chapter VI-A and s.16(iii) in the new regime", () => {
    const via = "ITR1_IncomeDeductions.DeductUndChapVIA";
    const user = "ITR1_IncomeDeductions.UsrDeductUndChapVIA";
    const r = itr1()
      .same(50_000, `${via}.Section80C`, `${user}.Section80C`)
      .put("ITR1_IncomeDeductions.ProfessionalTaxUs16iii", 2_400)
      .check();
    expect(fired(r)).toEqual(expect.arrayContaining([146, 153, 168]));
  });

  it("does not bar the employer's NPS contribution in the new regime", () => {
    // 14,50,000 - 50,000 = 14,00,000: 20,000 + 40,000 + 30,000 = 90,000;
    // cess 3,600; total 93,600.
    const inc = "ITR1_IncomeDeductions";
    const tax = "ITR1_TaxComputation";
    const r = itr1()
      .same(
        50_000,
        `${inc}.UsrDeductUndChapVIA.Section80CCDEmployer`,
        `${inc}.UsrDeductUndChapVIA.TotalChapVIADeductions`,
        `${inc}.DeductUndChapVIA.Section80CCDEmployer`,
        `${inc}.DeductUndChapVIA.TotalChapVIADeductions`,
      )
      .put(`${inc}.TotalIncome`, 1_400_000)
      .same(90_000, `${tax}.TotalTaxPayable`, `${tax}.TaxPayableOnRebate`)
      .put(`${tax}.EducationCess`, 3_600)
      .same(
        93_600,
        `${tax}.GrossTaxLiability`,
        `${tax}.NetTaxLiability`,
        `${tax}.TotTaxPlusIntrstPay`,
      )
      .put("Refund.RefundDue", 7_800)
      .check();
    expect(r.schema.valid).toBe(true);
    expect(r.rules.findings).toEqual([]);
    expect(r.engine).toMatchObject({ status: "match", taxComputed: 93_600 });
  });

  it.each([
    ["Section80DD", "Schedule80DD", 248],
    ["Section80U", "Schedule80U", 249],
  ] as const)(
    "wants both columns of %s to agree with its schedule in ITR-4",
    (key, schedule, rule) => {
      const fires = (entered: number, eligible: number) =>
        itr4()
          .put(`${schedule}.DeductionAmount`, 75_000)
          .put(`IncomeDeductions.UsrDeductUndChapVIA.${key}`, entered)
          .put(`IncomeDeductions.DeductUndChapVIA.${key}`, eligible)
          .check()
          .rules.findings.some((f) => f.rules.includes(rule));
      expect(fires(75_000, 75_000)).toBe(false);
      expect(fires(75_000, 50_000)).toBe(true);
      expect(fires(50_000, 75_000)).toBe(true);
    },
  );

  it("limits the ITR-2 deduction to the income taxed at normal rates", () => {
    // 22,25,000 of gross total income less 2,25,000 at special rates.
    const fires = (claimed: number) =>
      itr2()
        .put("ScheduleVIA.DeductUndChapVIA.TotalChapVIADeductions", 2_100_000)
        .put("PartB-TI.DeductionsUnderScheduleVIA", claimed)
        .check()
        .rules.findings.some((f) => f.rules.includes(509));
    expect(fires(2_000_000)).toBe(false);
    expect(fires(2_100_000)).toBe(true);
  });

  it("holds the old regime to its own limits", () => {
    const r = itr1().put("FilingStatus.OptOutNewTaxRegime", "Y").check();
    expect(r.regime).toBe("old");
    // s.16(ia): 75,000 is the new-regime figure, the old one is 50,000.
    expect(r.rules.findings).toEqual([
      expect.objectContaining({
        rules: [112],
        inReturn: 75_000,
        expected: 50_000,
        comparison: "must not exceed",
      }),
    ]);
    // Old slabs on 14,75,000 (standard deduction 50,000): 1,12,500 +
    // 4,75,000 at 30% 1,42,500 = 2,55,000; cess 10,200.
    expect(r.engine).toMatchObject({
      status: "differs",
      taxInReturn: 101_400,
      taxComputed: 265_200,
      difference: -163_800,
    });
  });

  it("refuses the s.87A rebate above the old-regime income limit", () => {
    const on = "PartB_TTI.ComputationOfTaxLiability.TaxPayableOnTI";
    const r = itr3().put(`${on}.Rebate87A`, 12_500).check();
    expect(fired(r)).toEqual(expect.arrayContaining([964, 975]));
    expect(fired(r)).not.toContain(957);
  });

  it("does not guess the regime when the answers are missing", () => {
    const d = itr3().drop(
      "PartA_GEN1.FilingStatus.Form10IEAEarlierAYOldRegime",
    );
    const r = d.check();
    expect(r.regime).toBeNull();
    expect(r.engine.status).toBe("not_comparable");
    expect(r.engine.reasons.join(" ")).toMatch(/115BAC/);
    expect(r.rules.findings).toEqual([]);
  });

  it.each([
    [{ Form10IEAEarlierAYOldRegime: "N", F10IEACurrAYOldRegime: "N" }, "new"],
    [{ Form10IEAEarlierAYOldRegime: "N", F10IEACurrAYOldRegime: "Y" }, "old"],
    [{ Form10IEAEarlierAYOldRegime: "N" }, null],
    [{ Form10IEAEarlierAYOldRegime: "NA" }, null],
    [
      { Form10IEAEarlierAYOldRegime: "Y", F10IEAEarlierAYNewRegime: "Y" },
      "new",
    ],
    [
      {
        Form10IEAEarlierAYOldRegime: "Y",
        F10IEAEarlierAYNewRegime: "N",
        F10IEACurrAYNewRegime: "Y",
      },
      "new",
    ],
    [
      {
        Form10IEAEarlierAYOldRegime: "Y",
        F10IEAEarlierAYNewRegime: "N",
        F10IEACurrAYNewRegime: "N",
      },
      "old",
    ],
    [{ Form10IEAEarlierAYOldRegime: "Y" }, null],
  ])("reads the Form 10-IEA answers %o as %s", (answers, regime) => {
    const d = itr4().put("FilingStatus", answers);
    expect(regimeOf(parseItrJson(d.text()))).toBe(regime);
  });

  it("reads ITR-3 without business income from its own question", () => {
    const d = itr3()
      .put("PartA_GEN1.FilingStatus.IncFrmBusOrProf", "N")
      .put("PartA_GEN1.FilingStatus.OptOldRegimeCurrAY", "N");
    expect(regimeOf(parseItrJson(d.text()))).toBe("new");
  });
});

describe("losses, rows and schedules a return must carry", () => {
  it("follows a brought-forward loss from Schedule CFL to total income", () => {
    // A short-term loss of 40,000 from last year against the s.111A gain of
    // 1,00,000 leaves 60,000: special-rate tax 12,000 + 12,500 = 24,500, tax
    // 2,24,500, cess 8,980, total 2,33,480, refund 16,520.
    const ti = "PartB-TI";
    const c0 = "PartB_TTI.ComputationOfTaxLiability";
    const own = "ScheduleBFLA.STCG20Per.IncBFLA";
    const used =
      "ScheduleCFL.AdjTotBFLossInBFLA.LossSummaryDetail.TotalSTCGPTILossCF";
    const build = () =>
      itr2()
        .same(
          40_000,
          "ScheduleCFL.LossCFFromPrevYrToAY.CarryFwdLossDetail.TotalSTCGPTILossCF",
          "ScheduleCFL.TotalOfBFLossesEarlierYrs.LossSummaryDetail.TotalSTCGPTILossCF",
          used,
          `${own}.BFlossPrevYrUndSameHeadSetoff`,
          "ScheduleBFLA.TotalBFLossSetOff.TotBFLossSetoff",
          `${ti}.BroughtFwdLossesSetoff`,
        )
        .same(
          60_000,
          `${own}.IncOfCurYrAfterSetOffBFLosses`,
          "ScheduleSI.SplCodeRateTax[0].SplRateInc",
        )
        .put("ScheduleSI.SplCodeRateTax[0].SplRateIncTax", 12_000)
        .same(
          285_000,
          "ScheduleSI.TotSplRateInc",
          `${ti}.IncChargeTaxSplRate111A112`,
          `${ti}.IncChargeableTaxSplRates`,
        )
        .same(
          2_285_000,
          "ScheduleBFLA.IncomeOfCurrYrAftCYLABFLA",
          `${ti}.GrossTotalIncome`,
          `${ti}.TotalIncome`,
        )
        .same(
          24_500,
          "ScheduleSI.TotSplRateIncTax",
          `${c0}.TaxPayableOnTI.TaxAtSpecialRates`,
        )
        .same(
          224_500,
          `${c0}.TaxPayableOnTI.TaxPayableOnTotInc`,
          `${c0}.TaxPayableOnRebate`,
        )
        .put(`${c0}.EducationCess`, 8_980)
        .same(
          233_480,
          `${c0}.GrossTaxLiability`,
          `${c0}.GrossTaxPayable`,
          `${c0}.TaxPayAfterCreditUs115JD`,
          `${c0}.NetTaxLiability`,
          `${c0}.AggregateTaxInterestLiability`,
        )
        .put("PartB_TTI.Refund.RefundDue", 16_520);
    const r = build().check();
    expect(r.schema.valid).toBe(true);
    expect(r.rules.findings).toEqual([]);
    expect(r.engine).toMatchObject({ status: "match", taxComputed: 233_480 });

    expect(fired(build().add(used, 1_000).check())).toEqual([247]);
    const more = build().add(`${own}.BFlossPrevYrUndSameHeadSetoff`, 1_000);
    expect(fired(more.check()).sort()).toEqual([236, 238, 247]);
  });

  it("checks the s.112A columns that belong to old holdings only", () => {
    const row = "Schedule112A.Schedule112ADtls[1]";
    const r = itr2().put(`${row}.FairMktValuePerShareunit`, 10).check();
    // ITR-2 has no such rule in its document; ITR-3 has it as 492.
    expect(fired(r)).toEqual([]);
    const three = itr3()
      .put(`${row.replace("[1]", "[0]")}.ShareOnOrBefore`, "AE")
      .put(`${row.replace("[1]", "[0]")}.FairMktValuePerShareunit`, 10)
      .check();
    expect(fired(three)).toEqual([492]);
  });

  it("wants Schedule FA when the foreign asset question says yes", () => {
    const flag = "PartB_TTI.AssetOutIndiaFlag";
    expect(fired(itr2().put(flag, "YES").check())).toEqual([746]);
    expect(fired(itr3().put(flag, "YES").check())).toEqual([901]);
    const filled = itr2()
      .put(flag, "YES")
      .put("ScheduleFA.DetailsForiegnBank[0].PeakBalanceDuringYear", 1_000);
    const r = filled.check();
    expect(fired(r)).toEqual([]);
    expect(r.rules.rulesChecked.A).toContain(746);
    // An empty table is not an answer.
    const empty = itr2().put(flag, "YES").put("ScheduleFA", {
      DetailsForiegnBank: [],
    });
    expect(fired(empty.check())).toEqual([746]);
  });

  it("wants Schedule AL above one crore of total income", () => {
    const at = "PartB-TI.TotalIncome";
    const above = fired(itr2().put(at, 10_000_010).check());
    expect(above).toContain(456);
    expect(fired(itr2().put(at, 10_000_000).check())).not.toContain(456);
  });

  it("checks a let-out house row by row", () => {
    // Rent 2,40,000 less tax 12,000 = 2,28,000; 30% 68,400; interest 50,000.
    const house = "ITR1_IncomeDeductions.PropertyDetails[0]";
    const rent = `${house}.Rentdetails`;
    const build = () =>
      itr1()
        .put(`${house}.ifLetOut`, "L")
        .put(`${house}.PropCoOwnedFlg`, "NO")
        .put(`${rent}.AnnualLetableValue`, 240_000)
        .same(12_000, `${rent}.LocalTaxes`, `${rent}.TotalUnrealizedAndTax`)
        .same(228_000, `${rent}.BalanceALV`, `${rent}.AnnualOfPropOwned`)
        .put(`${rent}.ThirtyPercentOfBalance`, 68_400)
        .same(
          50_000,
          `${rent}.IntOnBorwCap`,
          `${rent}.Section24B.TotalInterestUs24B`,
          `${rent}.Section24B.Section24BDtls[0].InterestUs24B`,
        )
        .put(`${rent}.TotalDeduct`, 118_400)
        .put(`${rent}.IncomeOfHP`, 109_600);
    // The house is not in the totals yet: 47 (head total) is all that fires.
    expect(fired(build().check())).toEqual([47]);
    for (const [field, rule] of [
      ["TotalUnrealizedAndTax", 298],
      ["BalanceALV", 46],
      ["ThirtyPercentOfBalance", 43],
      ["IntOnBorwCap", 240],
      ["TotalDeduct", 299],
    ] as const) {
      const r = build().add(`${rent}.${field}`, 1_000).check();
      expect(fired(r), field).toContain(rule);
    }
  });

  it("does not hold a capital gain total to the sum when land was sold", () => {
    const lt = "ScheduleCGFor23.LongTermCapGain23";
    const r = itr2()
      .put(`${lt}.SaleofLandBuild.SaleofLandBuildDtls`, [{}])
      .add(`${lt}.TotalLTCG`, 1_000)
      .check();
    expect(fired(r)).not.toContain(99);
  });
});

describe("our own tax computation", () => {
  it("differs when the tax does not follow from the income", () => {
    const tax = "ITR1_TaxComputation";
    const r = itr1()
      .same(87_500, `${tax}.TotalTaxPayable`, `${tax}.TaxPayableOnRebate`)
      .put(`${tax}.EducationCess`, 3_500)
      .same(
        91_000,
        `${tax}.GrossTaxLiability`,
        `${tax}.NetTaxLiability`,
        `${tax}.TotTaxPlusIntrstPay`,
      )
      .put("Refund.RefundDue", 10_400)
      .check();
    // Every sum in the return agrees, so only this layer can see it.
    expect(r.rules.findings).toEqual([]);
    expect(r.engine).toMatchObject({
      status: "differs",
      taxInReturn: 91_000,
      taxComputed: 101_400,
      difference: -10_400,
    });
    expect(r.engine.components).toContainEqual({
      name: "Tax after rebate",
      inReturn: 87_500,
      computed: 97_500,
    });
    expect(r.engine.reasons).toHaveLength(1);
  });

  it("allows ten rupees of rounding", () => {
    const at = "ITR1_TaxComputation.GrossTaxLiability";
    expect(itr1().add(at, 10).check().engine.status).toBe("match");
    expect(itr1().add(at, 11).check().engine.status).toBe("differs");
  });

  const c0 = "PartB_TTI.ComputationOfTaxLiability";
  it.each<[string, Draft, RegExp]>([
    [
      "another special rate",
      itr2()
        .put("ScheduleSI.SplCodeRateTax[2].SecCode", "5BB")
        .put("ScheduleSI.SplCodeRateTax[2].SplRateInc", 10_000),
      /special rate other than ss\.111A and 112A/,
    ],
    [
      "virtual digital assets",
      itr2().put("PartB-TI.CapGain.CapGains30Per115BBH", 10_000),
      /virtual digital assets/,
    ],
    [
      "agricultural income",
      itr2().put("ScheduleEI.NetAgriIncOrOthrIncRule7", 6_000),
      /agricultural income/,
    ],
    ["a HUF", itr3().put("PartA_GEN1.PersonalInfo.Status", "H"), /of a HUF/],
    ["a firm", itr4().put("PersonalInfo.Status", "F"), /HUF or a firm/],
    [
      "a non-resident",
      itr2().put("PartA_GEN1.FilingStatus.ResidentialStatus", "NRI"),
      /non-resident/,
    ],
    [
      "relief u/s 90",
      itr2().put(`${c0}.TaxRelief.Section90`, 5_000),
      /relief u\/s 90/,
    ],
    [
      "relief u/s 89",
      itr1().put("ITR1_TaxComputation.Section89", 5_000),
      /relief u\/s 89/,
    ],
    [
      "alternate minimum tax",
      itr3().put(`${c0}.TaxPayableOnDeemedTI.TotalTax`, 90_000),
      /115JC/,
    ],
    [
      "s.80JJAA in the new regime",
      itr3()
        .put("PartA_GEN1.FilingStatus.Form10IEAEarlierAYOldRegime", "N")
        .put("PartA_GEN1.FilingStatus.F10IEACurrAYOldRegime", "N")
        .put("ScheduleVIA.DeductUndChapVIA.Section80JJAA", 300_000),
      /80JJAA/,
    ],
    ["no Schedule BFLA", itr2().drop("ScheduleBFLA"), /Schedule BFLA/],
    [
      "no date of birth in the old regime",
      itr3().drop("PartA_GEN1.PersonalInfo.DOB"),
      /date of birth/,
    ],
  ])("is not comparable with %s", (_, draft, reason) => {
    const { engine } = draft.check();
    expect(engine.status).toBe("not_comparable");
    expect(engine.reasons.join(" ")).toMatch(reason);
    expect(engine.taxComputed).toBeNull();
    expect(engine.difference).toBeNull();
  });

  it.each([
    [itr1(), "FilingStatus"],
    [itr2(), "PartA_GEN1.FilingStatus"],
    [itr3(), "PartA_GEN1.FilingStatus"],
    [itr4(), "FilingStatus"],
  ])("says what it leaves out of an updated return ($0.form)", (draft, at) => {
    expect(draft.check().engine.notCompared.join(" ")).not.toMatch(/139\(8A\)/);
    const { engine } = draft.put(`${at}.ReturnFileSec`, 21).check();
    expect(engine.status).toBe("match");
    expect(engine.notCompared.join(" ")).toMatch(/139\(8A\).*140B/);
  });

  it("does not call a return wrong over the employer NPS limit", () => {
    // Above compute_tax's ceiling of 14% of salary: 15,00,000 x 14% = 2,10,000.
    const inc = "ITR1_IncomeDeductions";
    const r = itr1()
      .same(
        220_000,
        `${inc}.DeductUndChapVIA.Section80CCDEmployer`,
        `${inc}.DeductUndChapVIA.TotalChapVIADeductions`,
      )
      .check();
    expect(r.engine.status).toBe("not_comparable");
    expect(r.engine.reasons.join(" ")).toMatch(/80CCD\(2\)/);
  });

  it("lists at most 25 findings of one rule and says how many more", () => {
    const d = itr3();
    const row = "Schedule112A.Schedule112ADtls";
    for (let i = 0; i < 40; i++) d.put(`${row}[${i}].Balance`, 1_000);
    const { findings, note } = d.check().rules;
    const perRule = new Map<string, number>();
    for (const f of findings) {
      const key = `${f.category} ${f.rules}|${f.rule}`;
      perRule.set(key, (perRule.get(key) ?? 0) + 1);
    }
    expect(Math.max(...perRule.values())).toBe(25);
    expect(note).toMatch(/\d+ more findings of the same rules are not listed/);
  });

  it("leaves open readings of s.87A next to the limit undecided", () => {
    // Salary income 11,50,000 and a s.112A gain of 1,00,000: total income
    // 12,50,000 passes the 12,00,000 limit only because of the gain.
    const inc = "ITR1_IncomeDeductions";
    const tax = "ITR1_TaxComputation";
    const r = itr1()
      .same(
        1_200_000,
        `${inc}.GrossSalary`,
        `${inc}.Salary`,
        `${inc}.NetSalary`,
      )
      .put(`${inc}.IncomeFromSal`, 1_125_000)
      .put(`${inc}.GrossTotIncome`, 1_150_000)
      .same(1_250_000, `${inc}.GrossTotIncomeIncLTCG112A`, `${inc}.TotalIncome`)
      .put("LTCG112A.TotSaleCnsdrn", 300_000)
      .put("LTCG112A.TotCstAcqisn", 200_000)
      .put("LTCG112A.LongCap112A", 100_000)
      .same(0, `${tax}.TotalTaxPayable`, `${tax}.TaxPayableOnRebate`)
      .same(0, `${tax}.EducationCess`, `${tax}.GrossTaxLiability`)
      .check();
    expect(r.engine.status).toBe("not_comparable");
    expect(r.engine.reasons.join(" ")).toMatch(/s\.87A/);
  });

  it.each([
    // First Schedule, FY 2025-26: the exemption is 3,00,000 from 60 and
    // 5,00,000 from 80. Someone born on 1 April turns that age on 31 March.
    ["1966-04-01", 80_000 * 1.04],
    ["1966-04-02", 82_500 * 1.04],
    ["1946-04-01", 70_000 * 1.04],
  ])("takes the age band from the date of birth %s", (dob, tax) => {
    const r = itr3().put("PartA_GEN1.PersonalInfo.DOB", dob).check();
    expect(r.engine.taxComputed).toBe(tax);
  });
});

describe("files that are not a return this tool can check", () => {
  const header = (form: string, year: unknown) =>
    JSON.stringify({
      ITR: { [form]: { [`Form_${form}`]: { AssessmentYear: year } } },
    });

  it.each([
    ["text", "PAN AAAPZ1234C", /not valid JSON/],
    ["a list", "[1]", /no "ITR" root/],
    ["a prefill file", '{"personalInfo":{}}', /prefill file, not a return/],
    ["ITR-5", header("ITR5", "2026"), /ITR-5 is not supported.*ITR-4/],
    ["ITR-7", header("ITR7", "2026"), /ITR-7 is not supported/],
    ["an unknown form", '{"ITR":{"X":{}}}', /No ITR-1, ITR-2/],
    ["an empty form", '{"ITR":{"ITR1":null}}', /ITR\.ITR1 is empty/],
    ["no year", '{"ITR":{"ITR1":{}}}', /No assessment year at/],
    [
      "AY 2025-26",
      header("ITR3", "2025"),
      /AY 2025-26, whose schema.*AY 2026-27/,
    ],
    ["AY 2027-28", header("ITR3", 2027), /AY 2027-28/],
  ])("refuses %s", (_, text, message) => {
    expect(() => checkReturnJson(text)).toThrow(message);
  });

  it("does not quote the text of a broken file", () => {
    let message = "";
    try {
      parseItrJson('{"PAN":AAAPZ1234C}');
    } catch (e) {
      message = String(e);
    }
    expect(message).toMatch(/not valid JSON/);
    expect(message).not.toContain("AAAPZ");
  });

  it("reads a file with a byte order mark", () => {
    expect(parseItrJson(`\uFEFF${itr1().text()}`).form).toBe("ITR-1");
  });

  // 22 digits took 4 s with the schema's own account-number pattern, and each
  // further digit more than doubled it. The e-mail pattern was cubic.
  it.each([
    [1, "PersonalInfo", "Refund"],
    [2, "PartA_GEN1.PersonalInfo", "PartB_TTI.Refund"],
    [3, "PartA_GEN1.PersonalInfo", "PartB_TTI.Refund"],
    [4, "PersonalInfo", "Refund"],
  ] as const)(
    "checks an overlong value in ITR-%i at once",
    (form, person, refund) => {
      const account = `${refund}.BankAccountDtls.AddtnlBankDetails[0].BankAccountNo`;
      const long = "a".repeat(1200);
      const d = new Draft(form)
        .put(`${person}.Address.EmailAddress`, `${long}@${long}`)
        .put(account, "9".repeat(22));
      const started = performance.now();
      const r = d.check();
      expect(performance.now() - started).toBeLessThan(1000);
      expect(r.schema.invalid).toContainEqual(
        expect.objectContaining({
          path: `ITR.ITR${form}.${account}`,
          keyword: "maxLength",
        }),
      );
    },
  );

  it("survives a return whose schedules have the wrong shape", () => {
    const d = itr3()
      .put("ScheduleIT", "x")
      .put("PartB-TI", null)
      .put("ScheduleCYLA", [])
      .put("Schedule112A", { Schedule112ADtls: [null, 1] });
    const r = d.check();
    expect(r.schema.valid).toBe(false);
    expect(r.schema.invalidTotal).toBeGreaterThan(0);
  });
});

describe("path helpers", () => {
  const body = {
    A: { B: [{ C: 1 }, { C: "2" }, { C: "x" }] },
  };
  it("reads values, rows and patterns", () => {
    expect(expandPath(body, "A.B[*].C")).toEqual([
      "A.B[0].C",
      "A.B[1].C",
      "A.B[2].C",
    ]);
    expect(numberAt(body, "A.B[1].C")).toBe(2);
    expect(numberAt(body, "A.B[2].C")).toBe(0);
    expect(numberAt(body, "A.Missing.C")).toBe(0);
    expect(valueAt(body, "A.B[9].C")).toBeUndefined();
    expect(rowsAt(body, "A.B")).toHaveLength(3);
    expect(rowsAt(body, "A")).toEqual([]);
    expect(isObject([])).toBe(false);
  });
});
