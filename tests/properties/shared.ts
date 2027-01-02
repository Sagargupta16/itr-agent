import * as fc from "fast-check";
import { expect } from "vitest";
import type { AgeBand, Regime, TaxInput } from "../../src/engine/compute.js";
import {
  availableYears,
  loadRulePack,
  type RulePack,
} from "../../src/engine/rulepack.js";

/** What the property tests share: the rule packs, and generators of made-up
 * amounts. A property states a rule that holds for ANY input, and fast-check
 * looks for an input that breaks it, then shrinks it to the smallest one.
 *
 * `fc.assert` returns a promise, so every test hands it back
 * (`it(name, () => fc.assert(...))`). Left alone, it passes whatever happens.
 * A failure prints its seed and path: pass both to `fc.assert` to replay it. */
fc.configureGlobal({ numRuns: 1000 });

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** Every year's pack, frozen: an engine that writes to it throws. */
export const packs: RulePack[] = availableYears().map((fy) =>
  deepFreeze(loadRulePack(fy)),
);

/** Calls the engine twice on a frozen input. One that changes its input
 * throws, and one that remembers the last call gives a different answer. */
export function steady<I, R>(engine: (input: I) => R, input: I): R {
  deepFreeze(input);
  const result = engine(input);
  expect(engine(input)).toEqual(result);
  return result;
}

export const sum = (values: number[]): number =>
  values.reduce((total, v) => total + v, 0);

/** Salary meets a limit on income one standard deduction later. */
const edges = (limitsOf: (pack: RulePack) => number[]): number[] => [
  ...new Set(
    packs.flatMap((pack) =>
      limitsOf(pack).flatMap((limit) => [
        limit,
        limit + pack.newRegime.standardDeduction,
        limit + pack.oldRegime.standardDeduction,
      ]),
    ),
  ),
];

/** At an edge to within the s.288A rounding, or some way past it. Random
 * amounts almost never land there, and that is where the mistakes are. */
const near = (amounts: number[]) =>
  fc
    .tuple(
      fc.constantFrom(...amounts),
      fc.oneof(
        fc.integer({ min: -10, max: 10 }),
        fc.integer({ min: 0, max: 200_000 }),
      ),
    )
    .map(([edge, off]) => edge + off);

/** The limits that total income is tested against: s.87A and surcharge. */
const TOTAL_INCOME_EDGES = edges((pack) => [
  pack.newRegime.rebate87A.incomeThreshold,
  pack.oldRegime.rebate87A.incomeThreshold,
  ...pack.surcharge.slabs.map((band) => band.above),
]);

const SLAB_AND_CAP_EDGES = edges((pack) => [
  ...[
    pack.newRegime.slabs,
    pack.oldRegime.slabs,
    pack.oldRegime.slabsSenior,
    pack.oldRegime.slabsSuperSenior,
  ].flatMap((slabs) => slabs.flatMap((slab) => slab.upTo ?? [])),
  pack.capitalGains.ltcg112AExemption,
  ...Object.values(pack.oldRegime.deductionCaps),
]);

/** Whole rupees from nil to 10 crore, often at or just past an edge. */
export const rupees: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 0, max: 100_000_000 }),
  near(SLAB_AND_CAP_EDGES),
  near(TOTAL_INCOME_EDGES),
);

/** An amount that is often not there at all. */
export const maybeRupees: fc.Arbitrary<number> = fc.oneof(
  fc.constant(0),
  rupees,
);

export const regime: fc.Arbitrary<Regime> = fc.constantFrom("new", "old");
export const ageBand: fc.Arbitrary<AgeBand> = fc.constantFrom(
  "below60",
  "senior",
  "superSenior",
);

/** One income split over the heads, so that the TOTAL is what lands on an
 * edge, and half the time on one of the few that test the total. */
export const incomeByHead = fc
  .tuple(
    fc.oneof(near(TOTAL_INCOME_EDGES), rupees),
    maybeRupees,
    maybeRupees,
    maybeRupees,
  )
  .map(([total, stcg, ltcg, salary]) => {
    const stcg111A = Math.min(stcg, total);
    const ltcg112A = Math.min(ltcg, total - stcg111A);
    const salaryIncome = Math.min(salary, total - stcg111A - ltcg112A);
    const otherIncome = total - stcg111A - ltcg112A - salaryIncome;
    return { salaryIncome, otherIncome, stcg111A, ltcg112A };
  });

export const taxInput: fc.Arbitrary<TaxInput> = fc
  .tuple(
    incomeByHead,
    fc.record({
      regime,
      ageBand,
      deductions: maybeRupees,
      employerNps80CCD2: maybeRupees,
      governmentEmployer: fc.boolean(),
      housePropertyLoss: maybeRupees,
      housePropertyType: fc.constantFrom("selfOccupied", "letOut"),
    }),
  )
  .map(([income, rest]) => ({ ...income, ...rest }));
