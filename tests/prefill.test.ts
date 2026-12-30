import { describe, expect, it } from "vitest";
import { parsePrefill } from "../src/parsers/prefill.js";

/** Invented pre-filled data in the layout of an AY 2025-26 download, with the
 * sections that were null there filled by their 2021 schema names on request. */

const PAN = "AAAPZ1234C";
const TAN = "ABCD12345E";
const ACCOUNT = "000111222333";

const employer = (salary: number, tan = TAN) => ({
  nameOfEmployer: "Example Employer",
  tanOfEmployer: tan,
  salarys: { salary, valueOfPerquisites: 0, profitsinLieuOfSalary: 0 },
});

const deductor = (tan: string, name: string) => ({
  employerOrDeductorOrCollectDetl: {
    tan,
    employerOrDeductorOrCollecterName: name,
  },
});

// biome-ignore lint/suspicious/noExplicitAny: tests reshape the file freely
function file(change: (root: any) => void = () => {}): string {
  const root = {
    personalInfo: {
      pan: PAN,
      dob: "1990-01-01",
      assesseeName: {
        firstName: "ASHA",
        middleName: null,
        surNameOrOrgName: "TESTER",
      },
    },
    filingStatus: { residentialStatus: "RES", receiptNo: null },
    insights: {
      intrstFrmSavingBank: 1200,
      scheduleOS: { incOthThanOwnRaceHorse: { dividendGross: 500 } },
      incomeDeductionsOthersInc: [
        { othSrcNatureDesc: "SAV", othSrcOthAmount: 1200 },
        { othSrcNatureDesc: "DIV", othSrcOthAmount: 500 },
      ],
      cumulativeSalary: {
        salary: 1000000,
        perquisitesValue: 0,
        profitsInSalary: 0,
      },
      salaries: { salary: [employer(1000000)] },
      scheduleHP: null,
    },
    form24q: {
      incomeDeductions: {
        salary: 1000000,
        perquisitesValue: 0,
        profitsInSalary: 0,
        deductionUs16Ia: 75000,
        professionalTaxUs16Iii: 2400,
        entertainmentAlw16Ii: 0,
      },
      salaries: { salary: [employer(1000000)] },
      allwncExemptUs10DtlsType: [
        { salNatureDesc: "10(13A)", salOthAmount: 90000 },
      ],
      usrDeductUndChapVIAType: { section80C: 150000, section80D: 0 },
    },
    form26as: {
      tdsOnSalaries: {
        tdsOnSalary: [
          {
            ...deductor(TAN, "Example Employer"),
            incChrgSal: 1000000,
            totalTDSSal: 52500.5,
          },
        ],
      },
      tdsOnOthThanSals: { tdSonOthThanSal: null },
      scheduleTCS: { tcs: null },
      taxPayments: null,
    },
    bankAccountDtls: [
      {
        addtnlBankDetails: [{ bankAccountNo: ACCOUNT }, { bankAccountNo: "9" }],
      },
    ],
    scheduleCFL: null,
    lastFiledITR: null,
    form3CD: null,
  };
  change(root);
  return JSON.stringify(root);
}

describe("parsePrefill", () => {
  it("reads who it is for, salary, TDS and the employer's deductions", () => {
    const r = parsePrefill(file());
    expect(r.taxpayer).toEqual({
      pan: PAN,
      name: "ASHA TESTER",
      dob: "1990-01-01",
      residentialStatus: "RES",
    });
    expect(r.tdsOnSalary).toEqual({
      rows: [
        {
          tan: TAN,
          employer: "Example Employer",
          income: 1000000,
          tds: 52500.5,
        },
      ],
      total: 52500.5,
    });
    expect(r.employerDeductions).toMatchObject({
      standardDeduction16ia: 75000,
      professionalTax16iii: 2400,
      exemptAllowances: [{ section: "10(13A)", amount: 90000 }],
      chapterVIA: { "80C": 150000 },
    });
    expect(r.warnings).toEqual([]);
    expect(r.uninterpretedSections).toEqual([]);
  });

  it("does not drop a figure that sits under a less usual name", () => {
    const r = parsePrefill(
      file((f) => {
        f.insights.scheduleOS = {
          incOthThanOwnRaceHorse: { DividendOthThan22e: 700 },
          incFromOwnHorse: { receipts: 9000 },
        };
        f.insights.scheduleHP = { propertyDetails: [{ ifLetOut: "Y" }] };
        f.insights.grossRent = 300000;
        f.form24q.usrDeductUndChapVIAType.AnyOthSec80CCH = 1500;
      }),
    );
    expect(r.otherIncome[0]?.dividend).toBe(700);
    expect(r.warnings.join()).toContain("incFromOwnHorse");
    expect(r.houseProperty[0]?.houses).toEqual([
      { type: "Y", grossRent: 300000 },
    ]);
    expect(r.employerDeductions?.chapterVIA).toMatchObject({
      AnyOthSec80CCH: 1500,
    });
  });

  it("keeps each source apart and never adds them", () => {
    const r = parsePrefill(file());
    expect(r.salary.map((s) => [s.source, s.total?.salary17_1])).toEqual([
      ["insights", 1000000],
      ["form24q", 1000000],
    ]);
    expect(r.otherIncome).toEqual([
      {
        source: "insights",
        savingsInterest: 1200,
        depositInterest: null,
        dividend: 500,
        rows: [
          { nature: "SAV", amount: 1200 },
          { nature: "DIV", amount: 500 },
        ],
      },
    ]);
    expect(r.disagreements).toEqual([]);
  });

  it("flags where the sources disagree, in total and per employer", () => {
    const r = parsePrefill(
      file((f) => {
        f.form26as.tdsOnSalaries.tdsOnSalary[0].incChrgSal = 940000;
        f.form26as.intrstFrmSavingBank = 1300;
      }),
    );
    expect(r.disagreements.map((d) => [d.what, d.tan])).toEqual([
      ["salary total", null],
      ["salary from one employer", TAN],
      ["savings interest", null],
    ]);
    expect(r.disagreements[0]?.figures).toEqual([
      { source: "insights", amount: 1000000 },
      { source: "form24q", amount: 1000000 },
      { source: "form26as", amount: 940000 },
    ]);
    expect(r.warnings.join()).toContain("the sources disagree on 3 figure(s)");
  });

  it("compares an employer listed twice on the sum of its rows", () => {
    const r = parsePrefill(
      file((f) => {
        f.form24q.salaries.salary = [employer(400000), employer(600000)];
      }),
    );
    expect(r.disagreements).toEqual([]);
  });

  it("counts bank accounts and never returns a number", () => {
    const text = file();
    const out = JSON.stringify(parsePrefill(text));
    expect(text).toContain(ACCOUNT);
    expect(out).not.toContain(ACCOUNT);
    expect(parsePrefill(text).bankAccountCount).toBe(2);
  });

  it("reads the sections known only from the 2021 schema and says so", () => {
    const r = parsePrefill(
      file((f) => {
        f.form26as.tdsOnOthThanSals.tdSonOthThanSal = [
          {
            ...deductor("ABCD54321E", "Example Bank"),
            amtForTaxDeduct: 60000,
            totTDSOnAmtPaid: 6000,
            claimOutOfTotTDSOnAmtPaid: 6000,
            deductedYr: "2024",
          },
        ];
        f.form26as.scheduleTDS3Dtls = {
          tds3Details: [
            {
              panOfTenant: "AAAPZ9876C",
              nameOfTenant: "Example Tenant",
              grsRcptToTaxDeduct: 720000,
              tdsDeducted: 14400,
              tdsClaimed: 14400,
            },
          ],
        };
        f.form26as.scheduleTCS.tcs = [
          { ...deductor("ABCD11111E", "Example Dealer"), totalTCS: 12000 },
        ];
        f.form26as.taxPayments = {
          taxPayment: [
            {
              bsrCode: "0510308",
              dateDep: "2025-06-14",
              srlNoOfChaln: 123,
              amt: 15000,
            },
          ],
        };
        f.insights.scheduleHP = {
          propertyDetails: [{ ifLetOut: "L", grossRent: 720000 }],
        };
        f.scheduleCFL = {
          carryFwdLossDetail: [
            {
              assessmentYear: "2023-24",
              dateOfFiling: "2023-07-20",
              totalSTCGPTILossCF: 40000,
              totalLTCGPTILossCF: 0,
            },
          ],
        };
        f.filingStatus.origRetFiledDate = "2024-07-15";
        f.lastFiledITR = { employerCategory: "OTH", scheduleAL: { cash: 1 } };
        f.itba = { intrstFrmIncmTaxRefund: 310 };
      }),
    );
    expect(r.tdsOnOtherIncome.total).toBe(20400);
    expect(
      r.tdsOnOtherIncome.rows.map((t) => [t.deductorId, t.grossAmount]),
    ).toEqual([
      ["ABCD54321E", 60000],
      ["AAAPZ9876C", 720000],
    ]);
    expect(r.tcs.total).toBe(12000);
    expect(r.taxPayments).toEqual({
      rows: [
        {
          bsrCode: "0510308",
          date: "2025-06-14",
          challanSerial: "123",
          amount: 15000,
        },
      ],
      total: 15000,
    });
    expect(r.houseProperty).toEqual([
      {
        source: "insights",
        houses: [{ type: "L", grossRent: 720000 }],
        netIncome: null,
      },
    ]);
    expect(r.broughtForwardLosses).toEqual([
      {
        assessmentYear: "2023-24",
        filedOn: "2023-07-20",
        losses: { totalSTCGPTILossCF: 40000 },
      },
    ]);
    expect(r.lastFiledReturn).toMatchObject({
      originalReturnFiledOn: "2024-07-15",
      employerCategory: "OTH",
      sections: ["scheduleAL"],
    });
    expect(r.refundInterest).toBe(310);
    const stale = r.warnings.find((w) => w.includes("2021 pre-fill schema"));
    for (const path of [
      "form26as.tdsOnOthThanSals.tdSonOthThanSal",
      "form26as.scheduleTDS3Dtls",
      "form26as.scheduleTCS.tcs",
      "form26as.taxPayments",
      "insights.scheduleHP",
      "scheduleCFL",
      "lastFiledITR",
      "itba.intrstFrmIncmTaxRefund",
    ]) {
      expect(stale).toContain(path);
    }
  });

  it("lists sections that hold data it does not read", () => {
    const r = parsePrefill(
      file((f) => {
        f.form3CD = { clause: "x" };
        f.form24q.somethingNew = [{ a: 1 }];
        f.emptyNew = { a: null, b: 0, c: [] };
      }),
    );
    expect(r.uninterpretedSections).toEqual([
      "form24q.somethingNew",
      "form3CD",
    ]);
  });

  it("reports a value of the wrong type by path, not by value", () => {
    const r = parsePrefill(
      file((f) => {
        f.form26as.tdsOnSalaries.tdsOnSalary[0].totalTDSSal = "about 5000";
        f.form26as.scheduleTCS = "none";
        f.insights.salaries.salary = { tan: TAN };
      }),
    );
    const text = r.warnings.join("\n");
    expect(text).toContain(
      "form26as.tdsOnSalaries.tdsOnSalary[0].totalTDSSal is not a number",
    );
    expect(text).toContain("form26as.scheduleTCS is not an object");
    expect(text).toContain("insights.salaries.salary is not a list");
    expect(text).not.toContain("5000");
    expect(text).not.toContain(TAN);
    expect(r.tdsOnSalary.total).toBe(0);
  });

  it("sends a return JSON to check_return", () => {
    expect(() => parsePrefill(JSON.stringify({ ITR: { ITR1: {} } }))).toThrow(
      /RETURN JSON.*check_return/,
    );
  });

  it("refuses other files, naming the download", () => {
    expect(() => parsePrefill("%PDF-1.7")).toThrow(/not JSON.*Pre-filled Data/);
    expect(() => parsePrefill('{"hello":1}')).toThrow(
      /none of the pre-filled data sections.*Pre-filled Data/,
    );
  });
});
