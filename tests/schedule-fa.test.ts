import { readFileSync } from "node:fs";
import { Validator } from "@cfworker/json-schema";
import { describe, expect, it } from "vitest";
import { loadRulePack } from "../src/engine/rulepack.js";
import {
  buildScheduleFa,
  type FaCustodialAccount,
  type FaHolding,
  type FaRate,
} from "../src/engine/schedule-fa.js";
import type { ReportedScheduleFa } from "../src/parsers/broker.js";

const pack = loadRulePack("2025-26");

const schemas = ["itr-2", "itr-3"].map(
  (form) =>
    JSON.parse(readFileSync(`data/schemas/ay2026-27/${form}.json`, "utf8"))
      .definitions,
);
/** Errors of a row against the official definition, in ITR-2 and ITR-3. */
function errors(table: string, row: unknown): string[] {
  return schemas.flatMap((definitions) =>
    new Validator({ definitions, $ref: `#/definitions/${table}` }, "4", false)
      .validate(row)
      .errors.map((e) => `${e.instanceLocation} ${e.error}`),
  );
}

// Invented rates.
const rates: FaRate[] = [
  { currency: "USD", date: "2025-02-10", inrPerUnit: 80 },
  { currency: "USD", date: "2025-06-02", inrPerUnit: 81.5 },
  { currency: "USD", date: "2025-09-01", inrPerUnit: 82 },
  { currency: "USD", date: "2025-10-15", inrPerUnit: 83.25 },
  { currency: "USD", date: "2025-12-31", inrPerUnit: 85 },
];

function holding(over: Partial<FaHolding> = {}): FaHolding {
  return {
    entityName: "Example Inc.",
    entityAddress: "2 Demo Street, Demo City",
    zipCode: "10002",
    countryName: "UNITED STATES OF AMERICA",
    countryCode: "2",
    natureOfEntity: "Listed company",
    currency: "USD",
    acquisitionDate: "2025-02-10",
    quantity: 10,
    costPerShare: 100.5,
    acquiredBy: "purchase",
    peak: { price: 150, date: "2025-10-15" },
    closingPrice: 140,
    ...over,
  };
}

function account(over: Partial<FaCustodialAccount> = {}): FaCustodialAccount {
  return {
    institutionName: "Demo Securities LLC",
    institutionAddress: "1 Demo Street",
    zipCode: "10001",
    countryName: "UNITED STATES OF AMERICA",
    countryCode: "2",
    accountNumber: "D-1",
    status: "OWNER",
    openDate: "2024-08-15",
    currency: "USD",
    peak: { amount: 1500, date: "2025-10-15" },
    closingBalance: 1400,
    credits: [{ date: "2025-06-02", amount: 10, nature: "D" }],
    ...over,
  };
}

const build = (h: Partial<FaHolding> = {}) =>
  buildScheduleFa({ rates, holdings: [holding(h)] }, pack);
const first = (h: Partial<FaHolding> = {}) =>
  build(h).scheduleFA.DtlsForeignEquityDebtInterest[0];

describe("table A3", () => {
  it("converts each value at its own date (hand-worked)", () => {
    // initial 10 x 100.50 x 80 = 80,400
    // peak    6 x 150 x 83.25  = 74,925 (4 of the 10 were sold on 1 September)
    // closing 6 x 140 x 85     = 71,400
    // dividend 5.55 x 81.5     = 452.325 -> 452
    // sale    4 x 120 x 82     = 39,360
    const r = build({
      sales: [{ date: "2025-09-01", quantity: 4, pricePerShare: 120 }],
      dividends: [{ date: "2025-06-02", amount: 5.55 }],
    });
    const row = r.scheduleFA.DtlsForeignEquityDebtInterest[0];
    expect(row).toEqual({
      CountryName: "UNITED STATES OF AMERICA",
      CountryCodeExcludingIndia: "2",
      NameOfEntity: "Example Inc.",
      AddressOfEntity: "2 Demo Street, Demo City",
      ZipCode: "10002",
      NatureOfEntity: "Listed company",
      InterestAcquiringDate: "2025-02-10",
      InitialValOfInvstmnt: 80400,
      PeakBalanceDuringPeriod: 74925,
      ClosingBalance: 71400,
      TotGrossAmtPaidCredited: 452,
      TotGrossProceeds: 39360,
    });
    expect(errors("DtlsForeignEquityDebtInterest", row)).toEqual([]);
    expect(r.rows[0]?.working).toContainEqual({
      field: "TotGrossProceeds",
      amount: 480,
      currency: "USD",
      rateDate: "2025-09-01",
      rate: 82,
      inr: 39360,
    });
    expect(r.rows[0]?.notes.join(" ")).toContain("before the peak-price date");
    expect(r.disclaimers).toContain(
      "conversion dates per CBDT's ITR instructions as quoted by secondary sources; check the instructions for your form",
    );
  });

  it("the schema check itself rejects a wrong row", () => {
    const row = { ...first(), ClosingBalance: 1.5 };
    expect(errors("DtlsForeignEquityDebtInterest", row)).not.toEqual([]);
  });

  it("a missing rate is an error that names the date and the field", () => {
    expect(() =>
      buildScheduleFa(
        { rates: rates.slice(0, 4), holdings: [holding()] },
        pack,
      ),
    ).toThrow(/no USD rate for 2025-12-31, needed for ClosingBalance/);
    expect(() => build({ currency: "EUR" })).toThrow(
      /no EUR rate for 2025-02-10/,
    );
  });

  it("a missing price is an error that names the date", () => {
    const { closingPrice: _c, ...noClosing } = holding();
    expect(() =>
      buildScheduleFa({ rates, holdings: [noClosing] }, pack),
    ).toThrow(/still held on 2025-12-31/);
    const { peak: _p, ...noPeak } = holding();
    expect(() => buildScheduleFa({ rates, holdings: [noPeak] }, pack)).toThrow(
      /between 2025-02-10 and 2025-12-31/,
    );
  });

  it("two rates for one date are refused", () => {
    expect(() =>
      buildScheduleFa(
        {
          rates: [
            ...rates,
            { currency: "usd", date: "2025-12-31", inrPerUnit: 86 },
          ],
        },
        pack,
      ),
    ).toThrow(/two different rates for USD 2025-12-31/);
  });

  it("reports only what was held in calendar year 2025", () => {
    const r = buildScheduleFa(
      {
        rates,
        holdings: [
          holding({ acquisitionDate: "2026-01-01" }),
          holding({
            acquisitionDate: "2024-02-10",
            sales: [{ date: "2024-12-31", quantity: 10, pricePerShare: 1 }],
          }),
        ],
      },
      pack,
    );
    expect(r.scheduleFA.DtlsForeignEquityDebtInterest).toEqual([]);
    expect(r.notReported.map((n) => n.reason)).toEqual([
      expect.stringContaining("next year's return"),
      expect.stringContaining("sold before 2025-01-01"),
    ]);
  });

  it("a lot sold on 1 January is reported, one bought on 31 December too", () => {
    const sold = buildScheduleFa(
      {
        rates: [
          { currency: "USD", date: "2024-02-10", inrPerUnit: 80 },
          { currency: "USD", date: "2025-01-01", inrPerUnit: 80 },
        ],
        holdings: [
          holding({
            acquisitionDate: "2024-02-10",
            peak: { price: 110, date: "2025-01-01" },
            sales: [{ date: "2025-01-01", quantity: 10, pricePerShare: 110 }],
          }),
        ],
      },
      pack,
    ).scheduleFA.DtlsForeignEquityDebtInterest[0];
    // 10 x 110 x 80 = 88,000 at the peak and as proceeds, nothing at year end
    expect(sold).toMatchObject({
      PeakBalanceDuringPeriod: 88000,
      ClosingBalance: 0,
      TotGrossProceeds: 88000,
    });
    expect(
      first({
        acquisitionDate: "2025-12-31",
        peak: { price: 140, date: "2025-12-31" },
      }),
    ).toMatchObject({ InitialValOfInvstmnt: 85425, ClosingBalance: 119000 });
  });

  it("refuses a peak outside the holding, a peak below the close and an oversale", () => {
    expect(() => build({ peak: { price: 150, date: "2025-01-15" } })).toThrow(
      /peak.date must fall between 2025-02-10/,
    );
    expect(() => build({ closingPrice: 151 })).toThrow(/above the peak price/);
    expect(() =>
      build({
        sales: [{ date: "2025-09-01", quantity: 11, pricePerShare: 1 }],
      }),
    ).toThrow(/more than the quantity acquired/);
    expect(() => build({ countryCode: "US" })).toThrow(/numeric country code/);
  });

  it("vested shares must say what the quantity is", () => {
    expect(() => build({ acquiredBy: "rsuVest" })).toThrow(/rsuQuantity/);
    const kept = build({
      acquiredBy: "rsuVest",
      rsuQuantity: "keptAfterSellToCover",
    });
    expect(kept.rows[0]?.notes.join(" ")).toContain("not in this row");
    const all = build({ acquiredBy: "rsuVest", rsuQuantity: "allVested" });
    expect(all.rows[0]?.notes.join(" ")).toContain("add that sale");
  });
});

describe("table A2", () => {
  const custodial = (over: Partial<FaCustodialAccount> = {}) =>
    buildScheduleFa({ rates, custodialAccounts: [account(over)] }, pack);

  it("converts peak, closing and credits (hand-worked)", () => {
    // 1,500 x 83.25 = 1,24,875; 1,400 x 85 = 1,19,000; 10 x 81.5 = 815
    const row = custodial().scheduleFA.DtlsForeignCustodialAcc[0];
    expect(row).toMatchObject({
      PeakBalanceDuringPeriod: 124875,
      ClosingBalance: 119000,
      GrossAmtPaidCredited: 815,
      NatureOfAmount: "D",
    });
    expect(errors("DtlsForeignCustodialAcc", row)).toEqual([]);
  });

  it("no credits is N with nil", () => {
    expect(
      custodial({ credits: [] }).scheduleFA.DtlsForeignCustodialAcc[0],
    ).toMatchObject({ NatureOfAmount: "N", GrossAmtPaidCredited: 0 });
  });

  it("credits of two natures need the caller's choice", () => {
    const credits: FaCustodialAccount["credits"] = [
      { date: "2025-06-02", amount: 10, nature: "D" },
      { date: "2025-09-01", amount: 100, nature: "S" },
    ];
    expect(() => custodial({ credits })).toThrow(/natureOfAmount is needed/);
    expect(
      custodial({ credits, natureOfAmount: "S" }).scheduleFA
        .DtlsForeignCustodialAcc[0],
    ).toMatchObject({ NatureOfAmount: "S", GrossAmtPaidCredited: 9015 });
    expect(() => custodial({ natureOfAmount: "S" })).toThrow(/say D/);
  });

  it("an account opened next year is not reported", () => {
    expect(custodial({ openDate: "2026-01-01" }).notReported).toHaveLength(1);
  });

  it("an error never carries the account number", () => {
    expect(() => custodial({ closingBalance: 1501 })).toThrow(
      /^custodialAccounts\[0\]: the balance on 2025-12-31 is above the peak/,
    );
  });
});

describe("a broker's own rows", () => {
  const reported = (asOn = "2025-12-31"): ReportedScheduleFa => ({
    asOn,
    custodialAccounts: [
      {
        countryName: "United States of America",
        countryCode: "002",
        institutionName: "Demo Securities LLC",
        institutionAddress: "1 Demo Street",
        zipCode: "10001",
        accountNumber: "D-1",
        status: "Beneficial owner",
        openDate: "2025-02-10",
        peakBalance: 9000,
        closingBalance: 0,
        natureOfAmount: null,
        grossAmount: null,
      },
    ],
    equityInterests: [
      {
        countryName: "United States of America",
        countryCode: "002",
        entityName: "Example Group (ADR)",
        entityAddress: "Demo Road, Shanghai",
        zipCode: "200000",
        natureOfEntity: "Company",
        acquiredOn: "2025-04-08",
        initialValue: 7140,
        peakValue: 8900,
        closingValue: 0,
        grossPaid: 0,
        grossProceeds: 8600,
      },
    ],
  });

  it("pass through unverified and schema-valid; a blank field is asked for", () => {
    const r = buildScheduleFa({ reported: reported() }, pack);
    const row = r.scheduleFA.DtlsForeignEquityDebtInterest[0];
    expect(errors("DtlsForeignEquityDebtInterest", row)).toEqual([]);
    expect(row?.CountryCodeExcludingIndia).toBe("2");
    expect(r.rows).toMatchObject([{ table: "A3", unverified: true }]);
    expect(r.scheduleFA.DtlsForeignCustodialAcc).toEqual([]);
    expect(r.needsInput[0]?.fields).toEqual([
      "GrossAmtPaidCredited",
      "NatureOfAmount",
    ]);
    expect(r.needsInput[0]?.why).toContain("probably not nil");
    expect(r.warnings.join(" ")).toContain("INCOMPLETE");
  });

  it("refuses a year whose form is not out", () => {
    expect(() =>
      buildScheduleFa({ reported: reported() }, loadRulePack("2026-27")),
    ).toThrow(/AY 2026-27 form/);
  });

  it("asks for a country code the sheet prints badly and takes it", () => {
    const bad = reported();
    for (const r of bad.equityInterests) r.countryCode = "US";
    const asked = buildScheduleFa({ reported: bad }, pack);
    expect(asked.needsInput[0]?.fields).toEqual(["CountryCodeExcludingIndia"]);
    const given = buildScheduleFa(
      {
        reported: bad,
        reportedCorrections: [
          {
            table: "A3",
            index: 0,
            fields: { CountryCodeExcludingIndia: "002" },
          },
        ],
      },
      pack,
    );
    expect(
      given.scheduleFA.DtlsForeignEquityDebtInterest[0]
        ?.CountryCodeExcludingIndia,
    ).toBe("2");
  });

  it("takes corrections, marked as the caller's", () => {
    const r = buildScheduleFa(
      {
        reported: reported(),
        reportedCorrections: [
          {
            table: "A3",
            index: 0,
            fields: { CountryName: "CHINA", CountryCodeExcludingIndia: "86" },
          },
          {
            table: "A2",
            index: 0,
            fields: { NatureOfAmount: "S", GrossAmtPaidCredited: 8600 },
          },
        ],
      },
      pack,
    );
    expect(r.needsInput).toEqual([]);
    expect(
      errors(
        "DtlsForeignCustodialAcc",
        r.scheduleFA.DtlsForeignCustodialAcc[0],
      ),
    ).toEqual([]);
    expect(r.scheduleFA.DtlsForeignEquityDebtInterest[0]?.CountryName).toBe(
      "CHINA",
    );
    expect(r.rows[0]).toMatchObject({ unverified: true });
    expect(r.rows[0]?.notes[1]).toContain("CountryCodeExcludingIndia");
  });

  it("refuses a sheet for another calendar year and a correction with no row", () => {
    expect(() =>
      buildScheduleFa({ reported: reported("2024-12-31") }, pack),
    ).toThrow(/calendar year 2025/);
    expect(() =>
      buildScheduleFa(
        {
          reported: reported(),
          reportedCorrections: [{ table: "A3", index: 5, fields: {} }],
        },
        pack,
      ),
    ).toThrow(/no reported row 5/);
  });
});
