import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scheduleAdvanceTax } from "../../src/engine/advance-tax.js";
import { interestMonths } from "../../src/engine/dates.js";
import {
  type Interest234BInput,
  type Interest234CInput,
  interest234A,
  interest234B,
  interest234C,
} from "../../src/engine/interest.js";
import { maybeRupees, packs, rupees, steady, sum } from "./shared.js";

const months = fc.integer({ min: 0, max: 24 });
const payment = fc.record({
  monthsFromApril: fc.integer({ min: 1, max: 24 }),
  amount: maybeRupees,
});
const day = fc
  .date({
    min: new Date("2025-04-01"),
    max: new Date("2028-03-31"),
    noInvalidDate: true,
  })
  .map((d) => d.toISOString().slice(0, 10));

describe.each(packs)("interest and advance tax, FY $fy", (pack) => {
  it("234A is simple interest on a whole-hundred part of the tax due", () =>
    fc.assert(
      fc.property(rupees, months, (due, n) => {
        const at = (m: number) =>
          interest234A({ taxOnTotalIncomeNetOfPrepaid: due, months: m }, pack);
        const r = at(n);
        expect(r.interest).toBe(n * at(1).interest);
        if (!r.applies) return;
        // Rule 119A(c) drops the part below the step, and never rounds up.
        const step = pack.rounding.interestBase119A;
        expect(r.base % step).toBe(0);
        expect(due - r.base).toBeGreaterThanOrEqual(0);
        expect(due - r.base).toBeLessThan(step);
      }),
    ));

  const input234B: fc.Arbitrary<Interest234BInput> = fc.record({
    assessedTax: rupees,
    advanceTaxPaid: maybeRupees,
    months,
    selfAssessmentPayments: fc.array(payment, { maxLength: 4 }),
  });
  const run234B = (input: Interest234BInput) =>
    steady((i: Interest234BInput) => interest234B(i, pack), input);

  it("234B: the periods cover each month once and add up to the interest", () =>
    fc.assert(
      fc.property(input234B, (input) => {
        const r = run234B(input);
        expect(r.interest).toBe(sum(r.segments.map((s) => s.interest)));
        expect(sum(r.segments.map((s) => s.months))).toBe(r.months);
        r.segments.forEach((s, i) => {
          expect(s.fromMonth).toBe((r.segments[i - 1]?.toMonth ?? 0) + 1);
          expect(s.interest).toBeGreaterThanOrEqual(0);
        });
      }),
    ));

  it("234B: paying more, or paying at all, never raises the interest", () =>
    fc.assert(
      fc.property(input234B, rupees, payment, (input, more, extra) => {
        const { interest } = run234B(input);
        const paid = input.selfAssessmentPayments ?? [];
        expect(
          run234B({ ...input, advanceTaxPaid: input.advanceTaxPaid + more })
            .interest,
        ).toBeLessThanOrEqual(interest);
        expect(
          run234B({ ...input, selfAssessmentPayments: [...paid, extra] })
            .interest,
        ).toBeLessThanOrEqual(interest);
        expect(
          run234B({ ...input, selfAssessmentPayments: paid.toReversed() })
            .interest,
        ).toBe(interest);
      }),
    ));

  const input234C: fc.Arbitrary<Interest234CInput> = fc
    .tuple(
      rupees,
      fc.tuple(maybeRupees, maybeRupees, maybeRupees, maybeRupees),
      fc.boolean(),
    )
    .map(([taxDueOnReturnedIncome, [a, b, c, d], presumptive]) => ({
      taxDueOnReturnedIncome,
      cumulativePaid: [a, a + b, a + b + c, a + b + c + d],
      presumptive,
    }));
  const run234C = (input: Interest234CInput) =>
    steady((i: Interest234CInput) => interest234C(i, pack), input);

  it("234C: the instalments add up, and paying more never raises the interest", () =>
    fc.assert(
      fc.property(input234C, rupees, (input, more) => {
        const r = run234C(input);
        expect(r.totalInterest).toBe(
          sum(r.installments.map((i) => i.interest)),
        );
        const [a, b, c, d] = input.cumulativePaid;
        const later = run234C({
          ...input,
          cumulativePaid: [a + more, b + more, c + more, d + more],
        });
        expect(later.totalInterest).toBeLessThanOrEqual(r.totalInterest);
        const full = input.taxDueOnReturnedIncome;
        expect(
          run234C({ ...input, cumulativePaid: [full, full, full, full] })
            .totalInterest,
        ).toBe(0);
      }),
    ));

  it("the advance tax instalments add up to the net liability", () =>
    fc.assert(
      fc.property(
        rupees,
        maybeRupees,
        fc.array(maybeRupees, { maxLength: 4 }),
        (estimatedTax, tdsExpected, paidSoFar) => {
          const r = scheduleAdvanceTax(
            { estimatedTax, tdsExpected, paidSoFar },
            pack,
          );
          expect(r.netLiability).toBe(Math.max(0, estimatedTax - tdsExpected));
          if (!r.advanceTaxApplicable) {
            expect(r.netLiability).toBeLessThan(pack.advanceTax.threshold);
            return;
          }
          expect(sum(r.installments.map((i) => i.installmentAmount))).toBe(
            r.netLiability,
          );
          for (const i of r.installments) {
            expect(i.installmentAmount).toBeGreaterThanOrEqual(0);
            expect(i.shortfall).toBe(
              Math.max(0, i.cumulativeDue - i.paidCumulative),
            );
          }
        },
      ),
    ));
});

describe("months of interest (Rule 119A(b))", () => {
  it("a part month counts as one, and a later end never counts fewer", () =>
    fc.assert(
      fc.property(day, day, day, (a, b, c) => {
        const [start, end, later] = [a, b, c].sort() as [
          string,
          string,
          string,
        ];
        const full = interestMonths(start, end, true);
        const whole = interestMonths(start, end, false);
        expect(full).toBeGreaterThanOrEqual(1);
        expect([whole, whole + 1]).toContain(full);
        expect(interestMonths(start, later, true)).toBeGreaterThanOrEqual(full);
      }),
    ));

  it("from the 1st, it is the number of calendar months touched", () =>
    fc.assert(
      fc.property(day, (end) => {
        const [y, m] = end.split("-").map(Number) as [number, number];
        expect(interestMonths("2025-04-01", end, true)).toBe(
          (y - 2025) * 12 + m - 3,
        );
      }),
    ));
});
