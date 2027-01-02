import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  computeHouseProperty,
  type HouseInput,
} from "../../src/engine/house-property.js";
import { maybeRupees, packs, regime, rupees, steady, sum } from "./shared.js";

const label = (start: number) =>
  `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
const house: fc.Arbitrary<HouseInput> = fc.record({
  use: fc.constantFrom("selfOccupied", "letOut"),
  grossAnnualValue: maybeRupees,
  municipalTaxesPaid: maybeRupees,
  interestPayable: maybeRupees,
  preConstructionInterest: maybeRupees,
  constructionCompletedFy: fc.integer({ min: 2018, max: 2028 }).map(label),
  loanQualifiesForHigherCap: fc.boolean(),
});
const houses = fc.array(house, { maxLength: 4 });

describe.each(packs)("income from house property, FY $fy", (pack) => {
  const hp = (input: HouseInput[], r: "old" | "new") =>
    steady((h: HouseInput[]) => computeHouseProperty(h, pack, r), input);

  it("each house and the head add up, and no interest is lost", () =>
    fc.assert(
      fc.property(houses, regime, (input, r) => {
        const { houses: each, totals, forComputeTax } = hp(input, r);
        for (const h of each) {
          expect(h.income).toBe(
            h.grossAnnualValue -
              h.municipalTaxes -
              h.standardDeduction -
              h.interestAllowed,
          );
          expect(h.interestAllowed).toBeGreaterThanOrEqual(0);
          expect(h.interestDisallowed).toBeGreaterThanOrEqual(0);
          expect(h.interestAllowed + h.interestDisallowed).toBe(
            h.interestClaimed,
          );
        }
        expect(totals.income).toBe(sum(each.map((h) => h.income)));
        expect(
          forComputeTax.otherIncome - forComputeTax.housePropertyLoss,
        ).toBe(totals.income);
      }),
    ));

  it("self-occupied interest stays within its caps, and is nil in the new regime", () =>
    fc.assert(
      fc.property(houses, regime, (input, r) => {
        const result = hp(input, r);
        const own = result.houses.filter((h) => h.treatedAs === "selfOccupied");
        expect(own.length).toBeLessThanOrEqual(
          pack.houseProperty.maxSelfOccupied,
        );
        expect(sum(own.map((h) => h.interestAllowed))).toBeLessThanOrEqual(
          result.selfOccupiedInterestCap ?? 0,
        );
        const older = result.houses.filter(
          (h, i) =>
            h.treatedAs === "selfOccupied" &&
            !input[i]?.loanQualifiesForHigherCap,
        );
        expect(sum(older.map((h) => h.interestAllowed))).toBeLessThanOrEqual(
          pack.houseProperty.selfOccupiedInterestCapOlder,
        );
      }),
    ));

  it("the order of the houses does not change the head", () =>
    fc.assert(
      fc.property(houses, regime, (input, r) => {
        // Past the s.23(4) limit the order IS the owner's choice of which
        // houses stay self-occupied.
        const own = input.filter((h) => h.use === "selfOccupied").length;
        fc.pre(own <= pack.houseProperty.maxSelfOccupied);
        expect(hp(input.toReversed(), r).totals).toEqual(hp(input, r).totals);
      }),
    ));

  it("the new regime never gives a lower income than the old one", () =>
    fc.assert(
      fc.property(houses, (input) => {
        expect(hp(input, "new").totals.income).toBeGreaterThanOrEqual(
          hp(input, "old").totals.income,
        );
      }),
    ));

  it("the pre-construction instalments add up to the whole interest", () =>
    fc.assert(
      fc.property(rupees, (total) => {
        const thisYear = Number(pack.fy.slice(0, 4));
        const n = pack.houseProperty.preConstructionInstallments;
        // A house finished k years ago is on instalment k + 1 now, so the
        // years from 1 ahead to n back show every instalment and both ends.
        const instalments = Array.from({ length: n + 2 }, (_, k) => {
          const input: HouseInput = {
            use: "letOut",
            preConstructionInterest: total,
            constructionCompletedFy: label(thisYear + 1 - k),
          };
          return hp([input], "old").totals.interestAllowed;
        });
        expect(sum(instalments)).toBe(total);
        expect([instalments[0], instalments[n + 1]]).toEqual([0, 0]);
        const due = instalments.slice(1, n + 1);
        expect(Math.max(...due) - Math.min(...due)).toBeLessThanOrEqual(1);
      }),
    ));
});
