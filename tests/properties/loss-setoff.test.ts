import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeTax, roundToNearest } from "../../src/engine/compute.js";
import {
  computeLossSetoff,
  type IncomeBucket,
  type LossKind,
  type LossSetoffInput,
} from "../../src/engine/loss-setoff.js";
import { maybeRupees, packs, regime, steady, sum } from "./shared.js";

const KINDS: LossKind[] = [
  "houseProperty",
  "business",
  "speculative",
  "shortTermCapital",
  "longTermCapital",
];
const LTCG: IncomeBucket[] = ["ltcg112A", "ltcgOther"];
const GAINS: IncomeBucket[] = ["stcg111A", "stcgOther", ...LTCG];

const profitOrLoss = fc
  .tuple(maybeRupees, fc.boolean())
  .map(([amount, loss]) => (loss && amount > 0 ? -amount : amount));
const input: fc.Arbitrary<LossSetoffInput> = fc.record({
  regime,
  filedByDueDate: fc.boolean(),
  salaryIncome: maybeRupees,
  houseProperty: profitOrLoss,
  housePropertyType: fc.constantFrom("selfOccupied", "letOut"),
  business: profitOrLoss,
  speculative: profitOrLoss,
  otherSources: maybeRupees,
  capitalGains: fc.record({
    stcg111A: maybeRupees,
    stcgOther: maybeRupees,
    ltcg112A: maybeRupees,
    ltcgOther: maybeRupees,
    shortTermLoss: maybeRupees,
    longTermLoss: maybeRupees,
  }),
  broughtForward: fc.array(
    fc.record({
      kind: fc.constantFrom(...KINDS),
      originFy: fc
        .integer({ min: 2014, max: 2024 })
        .map((y) => `${y}-${String((y + 1) % 100).padStart(2, "0")}`),
      amount: maybeRupees,
    }),
    { maxLength: 6 },
  ),
});

describe.each(packs)("set-off and carry forward of losses, FY $fy", (pack) => {
  const run = (i: LossSetoffInput) =>
    steady((x: LossSetoffInput) => computeLossSetoff(x, pack), i);

  it("every rupee of loss is used, carried, expired or forfeited", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        for (const kind of KINDS) {
          const of = (rows: { kind: LossKind; amount: number }[] = []) =>
            sum(rows.filter((x) => x.kind === kind).map((x) => x.amount));
          const used = sum(
            r.steps.filter((s) => s.loss === kind).map((s) => s.amount),
          );
          expect(
            used + of(r.carryForward) + of(r.expired) + of(r.forfeited),
            kind,
          ).toBe(r.currentYearLosses[kind] + of(i.broughtForward));
        }
      }),
    ));

  it("each head falls by exactly what was set off against it, never below nil", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        for (const { head } of r.schedules.cyla.rows) {
          const used = sum(
            r.steps.filter((s) => s.against === head).map((s) => s.amount),
          );
          expect(r.incomeAfterSetoff[head], head).toBe(
            r.incomeBeforeSetoff[head] - used,
          );
          expect(r.incomeAfterSetoff[head], head).toBeGreaterThanOrEqual(0);
        }
      }),
    ));

  it("no loss reaches income its section bars (ss.70 to 74, 115BAC)", () =>
    fc.assert(
      fc.property(input, (i) => {
        const { steps } = run(i);
        for (const { loss, against, stage } of steps) {
          if (loss === "business") expect(against).not.toBe("salary");
          if (loss === "speculative") expect(against).toBe("speculative");
          if (loss === "shortTermCapital") expect(GAINS).toContain(against);
          if (loss === "longTermCapital") expect(LTCG).toContain(against);
          if (loss === "houseProperty" && stage === "broughtForward")
            expect(against).toBe("houseProperty");
        }
        const acrossHeads = sum(
          steps
            .filter(
              (s) => s.loss === "houseProperty" && s.stage === "interHead",
            )
            .map((s) => s.amount),
        );
        expect(acrossHeads).toBeLessThanOrEqual(
          i.regime === "new"
            ? 0
            : (pack.oldRegime.deductionCaps.housePropertyLossSetOff ?? 0),
        );
      }),
    ));

  it("Schedule CFL: brought forward - used - lapsed + this year = carried", () =>
    fc.assert(
      fc.property(input, (i) => {
        const { cfl } = run(i).schedules;
        for (const kind of KINDS) {
          expect(
            cfl.totalBroughtForward[kind] -
              cfl.adjustedInBfla[kind] -
              cfl.lapsedAtYearEnd[kind] +
              cfl.currentYear[kind],
            kind,
          ).toBe(cfl.carriedToFuture[kind]);
        }
      }),
    ));

  it("the order the old losses are listed in does not matter", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        const turned = run({
          ...i,
          broughtForward: i.broughtForward?.toReversed() ?? [],
        });
        expect(turned.incomeAfterSetoff).toEqual(r.incomeAfterSetoff);
        expect(turned.carryForwardTotals).toEqual(r.carryForwardTotals);
      }),
    ));

  it("compute_tax reads the same total income from forComputeTax", () =>
    fc.assert(
      fc.property(input, (i) => {
        const r = run(i);
        const tax = computeTax(
          { ...r.forComputeTax, deductions: 0, ageBand: "below60" },
          pack,
        );
        expect(tax.totalIncome).toBe(
          roundToNearest(
            r.incomeAfterSetoff.grossTotalIncome -
              r.outsideComputeTax.ltcgOther,
            pack.rounding.income288A,
          ),
        );
      }),
    ));
});
