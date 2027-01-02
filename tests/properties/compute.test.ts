import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeTax,
  slabsFor,
  slabTax,
  type TaxBreakdown,
  type TaxInput,
} from "../../src/engine/compute.js";
import { ageBand, packs, regime, rupees, steady, taxInput } from "./shared.js";

const HEADS = [
  "salaryIncome",
  "otherIncome",
  "stcg111A",
  "ltcg112A",
] as const satisfies (keyof TaxInput)[];

/** Income moves in whole tens where two incomes are compared: s.288A rounds
 * the total to ten, so a smaller step can move the rounding and nothing else.
 * Half the steps are small, since a missing relief shows just past a limit. */
const tens = fc
  .oneof(
    fc.integer({ min: 1, max: 100 }),
    fc.integer({ min: 1, max: 1_000_000 }),
  )
  .map((n) => n * 10);

/** Equal but for parts that were each rounded to a rupee on their own. */
const near = (a: number, b: number, off: number) =>
  expect(Math.abs(a - b)).toBeLessThanOrEqual(off);

/** KNOWN GAP, pinned by the `it.fails` tests at the end. With next to no
 * normal income, s.288A can round the total to just below the gains. The
 * engine then reports the rounded total but tests the s.87A and surcharge
 * limits on the unrounded one. The rules below leave only that case out. */
const roundedBelowGains = (r: TaxBreakdown, input: TaxInput) =>
  r.totalIncome < input.stcg111A + input.ltcg112A;

describe.each(packs)("tax rules for any income, FY $fy", (pack) => {
  const compute = (input: TaxInput) =>
    steady((i: TaxInput) => computeTax(i, pack), input);
  const rules = (input: TaxInput) =>
    input.regime === "new" ? pack.newRegime : pack.oldRegime;

  it("slab tax is each band's rate step on the income above that band", () =>
    fc.assert(
      fc.property(rupees, regime, ageBand, (income, r, age) => {
        const slabs = slabsFor(r, age, pack);
        const expected = slabs.reduce((tax, slab, i) => {
          const before = slabs[i - 1];
          const above = Math.max(0, income - (before?.upTo ?? 0));
          return tax + above * (slab.rate - (before?.rate ?? 0));
        }, 0);
        expect(slabTax(income, slabs)).toBeCloseTo(expected, 2);
      }),
    ));

  it("nothing is negative, and the tax is below the income", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const r = compute(input);
        for (const [field, value] of Object.entries(r)) {
          if (typeof value === "number")
            expect(value, field).toBeGreaterThanOrEqual(0);
        }
        expect(r.totalTax).toBeLessThanOrEqual(r.totalIncome);
      }),
    ));

  it("the heads add up to total income, which is a multiple of ten (s.288A)", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const r = compute(input);
        fc.pre(!roundedBelowGains(r, input));
        expect(r.totalIncome % pack.rounding.income288A).toBe(0);
        expect(r.taxableNormalIncome + input.stcg111A + input.ltcg112A).toBe(
          r.totalIncome,
        );
      }),
    ));

  it("the parts add up to the total after rounding (s.288B)", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const r = compute(input);
        const gainsTax =
          r.taxableStcg111A * pack.capitalGains.stcg111A +
          r.taxableLtcg112A * pack.capitalGains.ltcg112A;
        // Each part is rounded to a rupee on its own, and the total to ten.
        near(r.slabTax + gainsTax - r.rebate87A, r.taxBeforeSurcharge, 1.5);
        near((r.taxBeforeSurcharge + r.surcharge) * pack.cess, r.cess, 1);
        near(r.taxBeforeSurcharge + r.surcharge + r.cess, r.totalTax, 6.5);
        expect(r.totalTax % pack.rounding.taxPayable288B).toBe(0);
      }),
    ));

  it("up to the s.87A limit the rebate is the tax it may reduce, up to its maximum", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const r = compute(input);
        const { rebate87A } = rules(input);
        fc.pre(r.totalIncome <= rebate87A.incomeThreshold);
        fc.pre(!roundedBelowGains(r, input));
        const stcgTax = rebate87A.allowAgainst111A
          ? r.taxableStcg111A * pack.capitalGains.stcg111A
          : 0;
        const most = Math.min(rebate87A.maxRebate, r.slabTax + stcgTax);
        near(r.rebate87A, most, 1);
        // Slab tax alone never outgrows the rebate below the limit.
        expect(r.rebate87A).toBeGreaterThanOrEqual(r.slabTax);
      }),
    ));

  /** The same person before and after `more` income under one head, or a skip
   * where either side is the known gap. Employer NPS is left out: its
   * s.80CCD(2) cap is a share of salary, so there more salary rightly brings
   * a larger deduction. */
  const raise = (given: TaxInput, head: (typeof HEADS)[number], more: number) =>
    [0, more].map((extra) => {
      const input = {
        ...given,
        employerNps80CCD2: 0,
        [head]: given[head] + extra,
      };
      const r = compute(input);
      fc.pre(!roundedBelowGains(r, input));
      return r;
    }) as [TaxBreakdown, TaxBreakdown];

  it("more income of any kind never means less tax", () =>
    fc.assert(
      fc.property(
        taxInput,
        fc.constantFrom(...HEADS),
        tens,
        (input, head, more) => {
          const [before, after] = raise(input, head, more);
          expect(after.totalTax).toBeGreaterThanOrEqual(before.totalTax);
        },
      ),
    ));

  // The s.87A relief and the surcharge relief both cap the extra tax at the
  // extra income; cess comes on top. Gains are left out: surcharge relief
  // rolls normal income back first (see `reduceMix`), so a gain can take the
  // place of income taxed at a lower rate and cost slightly more.
  it("a raise never costs more tax than it brings in", () =>
    fc.assert(
      fc.property(
        taxInput,
        fc.constantFrom("salaryIncome", "otherIncome"),
        tens,
        (input, head, more) => {
          const [before, after] = raise(input, head, more);
          // The one documented cliff: the old regime's rebate has no relief
          // and stops dead at its limit.
          const { rebate87A } = rules(input);
          const cliff =
            !rebate87A.marginalRelief &&
            before.totalIncome <= rebate87A.incomeThreshold &&
            after.totalIncome > rebate87A.incomeThreshold;
          const most = more + (cliff ? rebate87A.maxRebate : 0);
          expect(after.totalTax - before.totalTax).toBeLessThanOrEqual(
            most * (1 + pack.cess) + pack.rounding.taxPayable288B,
          );
        },
      ),
    ));

  it("more deductions never mean more tax, and never matter in the new regime", () =>
    fc.assert(
      fc.property(taxInput, rupees, (input, more) => {
        const before = compute(input).totalTax;
        const after = compute({
          ...input,
          deductions: input.deductions + more,
        }).totalTax;
        if (input.regime === "new") expect(after).toBe(before);
        else expect(after).toBeLessThanOrEqual(before);
      }),
    ));

  it("age never raises the tax, and never matters in the new regime", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const at = (age: TaxInput["ageBand"]) =>
          compute({ ...input, ageBand: age }).totalTax;
        const [young, senior, oldest] = [
          at("below60"),
          at("senior"),
          at("superSenior"),
        ];
        if (input.regime === "new") {
          expect([senior, oldest]).toEqual([young, young]);
        } else {
          expect(senior).toBeLessThanOrEqual(young);
          expect(oldest).toBeLessThanOrEqual(senior);
        }
      }),
    ));

  it("every rupee of a house-property loss is set off, carried or disallowed", () =>
    fc.assert(
      fc.property(taxInput, (input) => {
        const r = compute(input);
        expect(
          r.housePropertyLossSetOff +
            r.housePropertyLossCarriedForward +
            r.housePropertyLossDisallowed,
        ).toBe(input.housePropertyLoss);
        // s.115BAC(2): no set-off against another head in the new regime.
        if (input.regime === "new") expect(r.housePropertyLossSetOff).toBe(0);
      }),
    ));

  describe("known gap: total income rounded to below the gains", () => {
    const gainsOnly = (stcg111A: number): TaxInput => ({
      regime: "old",
      salaryIncome: 0,
      otherIncome: 0,
      stcg111A,
      ltcg112A: 0,
      deductions: 0,
      ageBand: "below60",
    });

    // `it.fails` passes while the rule is broken and goes red once it holds.
    // Then delete this block and `roundedBelowGains`.
    it.fails("s.87A: one rupee that s.288A rounds away keeps the rebate", () => {
      const limit = pack.oldRegime.rebate87A.incomeThreshold;
      const r = compute(gainsOnly(limit + 1));
      expect(r.rebate87A > 0).toBe(r.totalIncome <= limit);
    });

    it.fails("one rupee that s.288A rounds away brings no surcharge", () => {
      const limit = pack.surcharge.slabs[0]?.above ?? 0;
      const r = compute(gainsOnly(limit + 1));
      expect(r.surcharge > 0).toBe(r.totalIncome > limit);
    });
  });
});
