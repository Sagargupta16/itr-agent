import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeTaxSummary,
  type TaxSummaryInput,
} from "../../src/engine/summary.js";
import { maybeRupees, packs, rupees, steady, taxInput } from "./shared.js";

const dayFrom = (from: string, days: number) =>
  fc
    .integer({ min: 0, max: days })
    .map((n) =>
      new Date(Date.parse(from) + n * 86_400_000).toISOString().slice(0, 10),
    );

describe.each(packs)("what is left to pay, FY $fy", (pack) => {
  const year = Number(pack.fy.slice(0, 4));
  const payments = (from: string) =>
    fc.array(fc.record({ date: dayFrom(from, 364), amount: rupees }), {
      maxLength: 3,
    });
  const input: fc.Arbitrary<TaxSummaryInput> = fc.record({
    tax: taxInput,
    tdsCredit: maybeRupees,
    tcsCredit: maybeRupees,
    advanceTaxPayments: payments(`${year}-04-01`),
    selfAssessmentPayments: payments(`${year + 1}-04-01`),
    filingDate: dayFrom(`${year + 1}-04-01`, 364),
    dueDate: fc.constant(`${year + 1}-07-31`),
    presumptive: fc.boolean(),
    advanceTaxExempt: fc.boolean(),
  });
  const run = (i: TaxSummaryInput) =>
    steady((x: TaxSummaryInput) => computeTaxSummary(x, pack), i);

  it("tax, interest and fee less every credit is the payable or the refund", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        const due =
          r.totalTax +
          r.s234A.interest +
          r.s234B.interest +
          r.s234C.totalInterest +
          r.fee234F -
          r.tdsCredit -
          r.tcsCredit -
          r.advanceTaxPaid -
          r.selfAssessmentPaid;
        const step = pack.rounding.taxPayable288B;
        expect(r.netBeforeRounding).toBe(due);
        expect(Math.abs(r.net - due)).toBeLessThanOrEqual(step / 2);
        expect(Math.abs(r.net % step)).toBe(0);
        expect(r.payable - r.refund).toBe(r.net);
        expect(Math.min(r.payable, r.refund)).toBe(0);
      }),
    ));

  it("more TDS lowers what is left to pay by at least that much", () =>
    fc.assert(
      fc.property(input, fc.integer({ min: 1, max: 100_000 }), (i, tens) => {
        const more = tens * 10;
        expect(
          run({ ...i, tdsCredit: i.tdsCredit + more }).net,
        ).toBeLessThanOrEqual(run(i).net - more);
      }),
    ));

  it("filing later never costs less", () =>
    fc.assert(
      fc.property(input, dayFrom(`${year + 1}-04-01`, 364), (i, other) => {
        const [first, second] = [i.filingDate, other].sort() as [
          string,
          string,
        ];
        expect(run({ ...i, filingDate: second }).net).toBeGreaterThanOrEqual(
          run({ ...i, filingDate: first }).net,
        );
      }),
    ));
});
