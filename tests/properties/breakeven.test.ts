import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { regimeBreakeven } from "../../src/engine/breakeven.js";
import { computeTax } from "../../src/engine/compute.js";
import { packs, steady, taxInput } from "./shared.js";

describe.each(packs)("old or new regime, FY $fy", (pack) => {
  const given = taxInput.map(({ regime: _, ...input }) => input);
  const breakeven = (input: Parameters<typeof regimeBreakeven>[0]) =>
    steady(
      (i: Parameters<typeof regimeBreakeven>[0]) => regimeBreakeven(i, pack),
      input,
    );

  it("recommends the regime that compute_tax makes cheaper", () =>
    fc.assert(
      fc.property(given, (input) => {
        const r = breakeven(input);
        const tax = {
          new: computeTax({ ...input, regime: "new" }, pack).totalTax,
          old: computeTax({ ...input, regime: "old" }, pack).totalTax,
        };
        expect(tax[r.recommendedAtGiven]).toBe(Math.min(tax.new, tax.old));
        expect(r.savings).toBe(Math.abs(tax.new - tax.old));
      }),
    ));

  it("the break-even is enough, and one rupee less is not", () =>
    fc.assert(
      fc.property(given, (input) => {
        const r = breakeven(input);
        const oldTax = (deductions: number) =>
          computeTax({ ...input, regime: "old", deductions }, pack).totalTax;
        const at = r.breakEvenDeductions;
        if (at === null) {
          // No amount helps, not even one above every income in the input.
          expect(oldTax(1e10)).toBeGreaterThan(r.newRegimeTax);
          return;
        }
        expect(oldTax(at)).toBeLessThanOrEqual(r.newRegimeTax);
        if (at > 0) expect(oldTax(at - 1)).toBeGreaterThan(r.newRegimeTax);
        expect(r.additionalDeductionsNeeded).toBe(
          Math.max(0, at - input.deductions),
        );
      }),
    ));
});
