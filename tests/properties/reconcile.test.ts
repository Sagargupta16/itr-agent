import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ReconcileInput,
  reconcile,
  type TdsSummaryEntry,
} from "../../src/engine/reconcile.js";
import { sumRupees } from "../../src/parsers/form26as.js";
import { packs, steady } from "./shared.js";

const paise = fc.integer({ min: 0, max: 100_000_000 }).map((n) => n / 100);
const row: fc.Arbitrary<TdsSummaryEntry> = fc.record({
  tan: fc.constantFrom("BLRA00000A", "MUMB00000B"),
  section: fc.constantFrom("192", "194A", "194", "206CQ", "999Z", undefined),
  amountPaid: paise,
  tdsDeposited: paise,
  status: fc.constantFrom("F", "P", "U", "O", null),
});
const rows = fc.array(row, { minLength: 1, maxLength: 12 });
const isTds = (r: TdsSummaryEntry) => !r.section?.startsWith("206C");

describe.each(packs)("26AS against the return, FY $fy", (pack) => {
  const run = (i: ReconcileInput) =>
    steady((x: ReconcileInput) => reconcile(x, pack), i);

  it("TDS by head drops nothing, and never counts TCS", () =>
    fc.assert(
      fc.property(rows, (form26asTds) => {
        const r = run({ form26asTds });
        expect(sumRupees(r.tdsByHead.map((h) => h.tdsDeposited))).toBe(
          sumRupees(form26asTds.filter(isTds).map((x) => x.tdsDeposited)),
        );
      }),
    ));

  it("a claim is flagged only past the final rows plus the tolerance", () =>
    fc.assert(
      fc.property(
        rows,
        fc.integer({ min: -3000, max: 3000 }),
        (form26asTds, off) => {
          fc.pre(form26asTds.some(isTds));
          const final = form26asTds.filter(
            (x) => isTds(x) && (x.status === "F" || x.status === null),
          );
          const creditable = sumRupees(final.map((x) => x.tdsDeposited));
          const { pass } = pack.reconcile.toleranceRupees;
          // A whole paisa off the line, so float noise cannot cross it.
          fc.pre(off !== pass * 100);
          const tdsClaimed = sumRupees([creditable, off / 100]);
          const r = run({ form26asTds, return: { tdsClaimed } });
          expect(r.findings.some((f) => f.id === "H1")).toBe(off > pass * 100);
        },
      ),
    ));
});
