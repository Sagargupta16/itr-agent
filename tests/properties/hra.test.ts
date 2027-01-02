import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  compute80GG,
  computeHra,
  type HraPeriod,
} from "../../src/engine/hra.js";
import { maybeRupees, packs, rupees, steady, sum } from "./shared.js";

const period: fc.Arbitrary<HraPeriod> = fc.record({
  months: fc.integer({ min: 1, max: 12 }),
  basic: rupees,
  daRetirement: maybeRupees,
  turnoverCommission: maybeRupees,
  hraReceived: maybeRupees,
  rentPaid: maybeRupees,
  isMetro: fc.boolean(),
});
const periods = fc.array(period, { minLength: 1, maxLength: 4 });

describe.each(packs)("HRA and s.80GG, FY $fy", (pack) => {
  const hra = (input: HraPeriod[]) =>
    steady((p: HraPeriod[]) => computeHra(p, pack), input);

  it("the exemption is within all three limits, and the rest is taxable", () =>
    fc.assert(
      fc.property(periods, (input) => {
        const r = hra(input);
        for (const p of r.periods) {
          expect(p.exempt).toBe(Math.min(p.limbA, p.limbB, p.limbC));
          expect(p.exempt).toBeGreaterThanOrEqual(0);
        }
        expect(r.totalExempt).toBe(sum(r.periods.map((p) => p.exempt)));
        expect(r.totalExempt + r.totalTaxable).toBe(
          sum(input.map((p) => p.hraReceived)),
        );
      }),
    ));

  it("more rent or a metro home never lowers the exemption", () =>
    fc.assert(
      fc.property(period, rupees, (p, more) => {
        const { totalExempt } = hra([p]);
        expect(
          hra([{ ...p, rentPaid: p.rentPaid + more }]).totalExempt,
        ).toBeGreaterThanOrEqual(totalExempt);
        expect(
          hra([{ ...p, isMetro: true }]).totalExempt,
        ).toBeGreaterThanOrEqual(totalExempt);
      }),
    ));

  it("the new regime exempts nothing", () =>
    fc.assert(
      fc.property(periods, (input) => {
        const r = computeHra(input, pack, "new");
        expect(r.totalExempt).toBe(0);
        expect(r.totalTaxable).toBe(sum(input.map((p) => p.hraReceived)));
      }),
    ));

  it("80GG is within its limits, grows with rent and is nil beside HRA", () =>
    fc.assert(
      fc.property(
        fc.record({
          rentPaid: maybeRupees,
          adjustedTotalIncome: maybeRupees,
          months: fc.integer({ min: 1, max: 12 }),
        }),
        rupees,
        (input, more) => {
          const r = compute80GG(input, pack);
          expect(r.deduction).toBe(Math.min(...Object.values(r.limbs)));
          expect(r.deduction).toBeGreaterThanOrEqual(0);
          expect(r.deduction).toBeLessThanOrEqual(
            pack.deduction80GG.capPerYear,
          );
          expect(
            compute80GG({ ...input, rentPaid: input.rentPaid + more }, pack)
              .deduction,
          ).toBeGreaterThanOrEqual(r.deduction);
          expect(
            compute80GG({ ...input, hraReceivedAnyMonth: true }, pack)
              .deduction,
          ).toBe(0);
          expect(compute80GG(input, pack, "new").deduction).toBe(0);
        },
      ),
    ));
});
