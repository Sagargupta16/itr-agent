import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computePresumptiveIncome,
  type PresumptiveInput,
} from "../../src/engine/presumptive.js";
import { maybeRupees, packs, steady, sum } from "./shared.js";

const carriage = fc.record({
  type: fc.constantFrom("heavy", "other"),
  grossWeightTons: fc.integer({ min: 1, max: 49 }),
  monthsOwned: fc.integer({ min: 0, max: 12 }),
});

describe.each(packs)("presumptive income, FY $fy", (pack) => {
  const limits = pack.itrEligibility.presumptive;
  /** Often exactly a ceiling: one rupee more ends the scheme. */
  const receipts = fc.oneof(
    maybeRupees,
    fc.constantFrom(
      limits.turnoverCap44AD,
      limits.turnoverCap44ADDigital,
      limits.receiptsCap44ADA,
      limits.receiptsCap44ADADigital,
    ),
  );
  const declaredProfit = maybeRupees;
  const input: fc.Arbitrary<PresumptiveInput> = fc.oneof(
    fc.record({
      scheme: fc.constant("44AD"),
      digitalTurnover: receipts,
      otherTurnover: receipts,
      declaredProfit,
    }),
    fc.record({
      scheme: fc.constant("44ADA"),
      grossReceipts: receipts,
      cashReceiptsWithin5Pct: fc.boolean(),
      declaredProfit,
    }),
    fc.record({
      scheme: fc.constant("44AE"),
      carriages: fc.array(carriage, { maxLength: 12 }),
      declaredProfit,
    }),
  );
  const run = (i: PresumptiveInput) =>
    steady((x: PresumptiveInput) => computePresumptiveIncome(x, pack), i);

  it("the lines add up, and the income is the higher of deemed and declared", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        expect(sum(r.basis.map((line) => line.amount))).toBe(r.deemedIncome);
        expect(r.incomeToReport).toBe(
          Math.max(r.deemedIncome, i.declaredProfit ?? 0),
        );
        expect(r.forComputeTax.otherIncome).toBe(r.incomeToReport);
      }),
    ));

  it("the scheme ends exactly at its ceiling, and deems nothing past it", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        expect(r.eligible).toBe(r.ceiling.measured <= r.ceiling.applied);
        if (!r.eligible) expect(r.deemedIncome).toBe(0);
      }),
    ));

  it("44AD: more turnover deems more, and digital receipts deem less than cash", () => {
    // Whole hundreds under half the lower ceiling: 6% and 8% come out exact,
    // and both sides of each comparison stay inside the scheme.
    const hundreds = fc
      .integer({ min: 1, max: limits.turnoverCap44AD / 400 })
      .map((n) => n * 100);
    const deemed = (digitalTurnover: number, otherTurnover: number) =>
      run({ scheme: "44AD", digitalTurnover, otherTurnover }).deemedIncome;
    return fc.assert(
      fc.property(hundreds, hundreds, (a, b) => {
        expect(deemed(a + b, 0)).toBeGreaterThan(deemed(a, 0));
        expect(deemed(a + b, 0)).toBeLessThan(deemed(a, b));
        expect(deemed(a, b)).toBeLessThan(deemed(0, a + b));
      }),
    );
  });
});
