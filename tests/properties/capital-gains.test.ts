import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ClassifyGainsInput,
  classifyGains,
  isLongTerm,
} from "../../src/engine/capital-gains.js";
import type { BrokerLot } from "../../src/parsers/broker.js";
import { sumRupees } from "../../src/parsers/form26as.js";
import { packs, steady } from "./shared.js";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (min: string, max: string) =>
  fc
    .date({ min: new Date(min), max: new Date(max), noInvalidDate: true })
    .map(iso);
/** Rupees and paise, as a broker prints them. */
const paise = fc.integer({ min: 1, max: 1_000_000_000 }).map((n) => n / 100);

describe("holding period (s.2(42A))", () => {
  it("is long term from the day after the anniversary, whatever the dates", () =>
    fc.assert(
      fc.property(
        day("2015-01-01", "2026-03-31"),
        fc.constantFrom(12, 24),
        fc.oneof(
          fc.integer({ min: -1, max: 1 }),
          fc.integer({ min: -300, max: 700 }),
        ),
        (bought, months, past) => {
          // The 29th to the 31st have no anniversary in some months.
          const start = new Date(bought);
          fc.pre(start.getUTCDate() <= 28);
          const anniversary = new Date(start);
          anniversary.setUTCMonth(start.getUTCMonth() + months);
          const sold = new Date(anniversary.getTime() + past * 86_400_000);
          expect(isLongTerm(bought, iso(sold), months)).toBe(past > 0);
        },
      ),
    ));
});

// A year whose securities rules are not in its pack refuses these reports.
describe.each(packs.filter((p) => p.capitalGains.securities))(
  "sale lots of any broker report, FY $fy",
  (pack) => {
    const year = Number(pack.fy.slice(0, 4));
    const lot: fc.Arbitrary<Omit<BrokerLot, "id">> = fc
      .record({
        kind: fc.constantFrom(
          { assetClass: "equityShare", isin: "INE000B01018" } as const,
          { assetClass: "fundUnit", isin: "INF000K01AB1" } as const,
          { assetClass: "foreignShare", isin: null } as const,
        ),
        section: fc.constantFrom("shortTerm", "longTerm", "intraday"),
        quantity: fc.integer({ min: 1, max: 1000 }),
        buyDate: day("2016-04-01", `${year + 1}-03-31`),
        sellDate: day(`${year}-03-01`, `${year + 1}-04-30`),
        buyValue: paise,
        sellValue: paise,
        expenses: fc.option(fc.integer({ min: 0, max: 50_000 }), {
          nil: null,
        }),
        fmv31Jan2018: fc.option(paise, { nil: null }),
      })
      .map(({ kind, ...rest }) => ({
        ...kind,
        ...rest,
        broker: "Groww",
        name: "BETA LTD.",
        schemeCode: null,
        reportedGain: sumRupees([rest.sellValue, -rest.buyValue]),
      }));
    const input: fc.Arbitrary<ClassifyGainsInput> = fc
      .array(lot, { minLength: 1, maxLength: 8 })
      .map((lots) => ({
        reports: [
          {
            kind: "growwStocks",
            broker: "Groww",
            periodFrom: `${year}-04-01`,
            periodTo: `${year + 1}-03-31`,
            lots: lots.map((l, i) => ({ ...l, id: `growwStocks:${i}` })),
            summary: [],
            charges: null,
            checks: [],
            scheduleFa: null,
            warnings: [],
          },
        ],
      }));
    const run = (i: ClassifyGainsInput) =>
      steady((x: ClassifyGainsInput) => classifyGains(x, pack), i);

    it("every lot is counted once, held back once or outside the year", () =>
      fc.assert(
        fc.property(input, (i) => {
          const r = run(i);
          const seen = [
            ...r.lots.map((l) => l.id),
            ...r.needsClassification.flatMap((g) => g.lotIds),
            ...r.outsideYear.map((l) => l.lotId),
          ];
          expect(seen.sort()).toEqual(
            i.reports.flatMap((x) => x.lots.map((l) => l.id)).sort(),
          );
        }),
      ));

    it("gains less losses, and the quarters, add up to each bucket", () =>
      fc.assert(
        fc.property(input, (i) => {
          const r = run(i);
          for (const [name, b] of Object.entries(r.buckets)) {
            expect(sumRupees([b.gains, -b.losses]), name).toBe(b.net);
          }
          for (const [name, q] of Object.entries(r.quarters)) {
            expect(sumRupees(Object.values(q)), name).toBe(
              r.buckets[name as keyof typeof r.quarters].net,
            );
          }
          for (const [name, c] of Object.entries(r.scheduleCg)) {
            expect(
              c.fullConsideration - c.costOfAcquisition - c.expenditure,
              name,
            ).toBe(c.balance);
          }
        }),
      ));

    it("the 31 January 2018 value never turns a gain into a loss, or adds to one", () =>
      fc.assert(
        fc.property(input, (i) => {
          const sold = new Map(
            i.reports.flatMap((x) => x.lots).map((l) => [l.id, l]),
          );
          for (const l of run(i).lots.filter((x) => x.grandfathered)) {
            const paid = sold.get(l.id)?.buyValue ?? 0;
            const plain = sumRupees([l.sellValue, -paid]);
            const gain = sumRupees([l.sellValue, -l.cost]);
            expect(gain).toBeLessThanOrEqual(Math.max(plain, 0));
            expect(gain).toBeGreaterThanOrEqual(Math.min(plain, 0));
          }
        }),
      ));
  },
);
