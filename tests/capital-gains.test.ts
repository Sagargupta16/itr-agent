import { readFileSync } from "node:fs";
import { Validator } from "@cfworker/json-schema";
import { describe, expect, it } from "vitest";
import {
  type ClassifyGainsInput,
  classifyGains,
  isLongTerm,
} from "../src/engine/capital-gains.js";
import { computeLossSetoff } from "../src/engine/loss-setoff.js";
import { loadRulePack } from "../src/engine/rulepack.js";
import type { BrokerLot, BrokerReport } from "../src/parsers/broker.js";

const pack = loadRulePack("2025-26");

let next = 0;
function lot(over: Partial<BrokerLot> = {}): BrokerLot {
  next += 1;
  const buyValue = over.buyValue ?? 1000;
  const sellValue = over.sellValue ?? 1100;
  return {
    id: `growwStocks:${next}`,
    broker: "Groww",
    name: "BETA LTD.",
    isin: "INE000B01018",
    schemeCode: null,
    assetClass: "equityShare",
    section: "shortTerm",
    quantity: 10,
    buyDate: "2025-04-10",
    sellDate: "2025-07-01",
    buyValue,
    sellValue,
    expenses: null,
    reportedGain: sellValue - buyValue,
    fmv31Jan2018: null,
    ...over,
  };
}

function report(
  lots: BrokerLot[],
  over: Partial<BrokerReport> = {},
): BrokerReport {
  return {
    kind: "growwStocks",
    broker: "Groww",
    periodFrom: "2025-04-01",
    periodTo: "2026-03-31",
    lots,
    summary: [],
    charges: null,
    checks: [],
    scheduleFa: null,
    warnings: [],
    ...over,
  };
}

const run = (
  lots: BrokerLot[],
  over: Omit<Partial<ClassifyGainsInput>, "reports"> = {},
) => classifyGains({ reports: [report(lots)], ...over }, pack);

const ETF = { isin: "INF000K01AB1", assetClass: "fundUnit" } as const;
const FOREIGN = { isin: null, assetClass: "foreignShare" } as const;

describe("holding period (s.2(42A): held for more than the period immediately preceding the transfer)", () => {
  it("the anniversary is still short term, the day after is long term", () => {
    expect(isLongTerm("2024-06-10", "2025-06-10", 12)).toBe(false);
    expect(isLongTerm("2024-06-10", "2025-06-11", 12)).toBe(true);
    expect(isLongTerm("2024-02-29", "2025-02-28", 12)).toBe(false);
    expect(isLongTerm("2024-02-29", "2025-03-01", 12)).toBe(true);
  });

  it("12 months for a listed share, 24 for a foreign one", () => {
    const dates = { buyDate: "2024-05-01", sellDate: "2025-06-02" };
    const r = run([
      lot({ ...dates, section: "longTerm" }),
      lot({ ...dates, ...FOREIGN }),
    ]);
    expect(r.lots.map((l) => l.bucket)).toEqual(["ltcg112A", "stcgOther"]);
    expect(r.disagreements).toEqual([]);
  });

  it("flags a report label the dates contradict and follows the dates", () => {
    const r = run([
      lot({
        buyDate: "2024-06-10",
        sellDate: "2025-06-10",
        section: "longTerm",
      }),
    ]);
    expect(r.lots[0]?.bucket).toBe("stcg111A");
    expect(r.disagreements).toMatchObject([
      { report: "long", computed: "short" },
    ]);
  });
});

describe("what the asset is", () => {
  it("a fund unit nobody classified is in no total", () => {
    const r = run([lot(), lot(ETF), lot({ ...ETF, sellValue: 1300 })]);
    expect(r.buckets.stcg111A.net).toBe(100);
    expect(r.needsClassification).toHaveLength(1);
    expect(r.needsClassification[0]).toMatchObject({
      key: "INF000K01AB1",
      reportedGain: 400,
    });
    expect(r.warnings.join(" ")).toContain("INCOMPLETE: 2 lot(s)");
  });

  it("the caller's lists decide between s.111A, slab, s.112 and s.50AA", () => {
    const long = {
      ...ETF,
      buyDate: "2024-05-01",
      sellDate: "2025-06-02",
      section: "longTerm",
    } as const;
    const bucket = (confirmed: ClassifyGainsInput["confirmed"], l = lot(ETF)) =>
      run([l], { confirmed: confirmed ?? {} }).lots[0]?.bucket;
    const isin = [ETF.isin];
    expect(bucket({ equityOriented: isin })).toBe("stcg111A");
    expect(bucket({ notEquityOriented: isin })).toBe("stcgOther");
    expect(bucket({ equityOriented: isin }, lot(long))).toBe("ltcg112A");
    // A listed ETF needs 12 months, not 24.
    expect(bucket({ notEquityOriented: isin }, lot(long))).toBe("ltcgOther");
    expect(bucket({ specifiedFund: isin }, lot(long))).toBe("stcgOther");
    // Bought before 1-Apr-2023: s.50AA does not reach it.
    expect(
      bucket(
        { specifiedFund: isin },
        lot({ ...long, buyDate: "2023-03-31", sellDate: "2025-06-02" }),
      ),
    ).toBe("ltcgOther");
  });

  it("a market-linked debenture is short term whenever it was bought", () => {
    const mld = { isin: "INE000B07018", assetClass: "unknown" } as const;
    const r = run(
      [lot({ ...mld, buyDate: "2022-05-01", sellDate: "2025-06-02" })],
      { confirmed: { marketLinkedDebenture: [mld.isin] } },
    );
    expect(r.lots[0]?.bucket).toBe("stcgOther");
  });

  it("a part-year report beside the full-year one is not counted twice", () => {
    const sale = lot();
    // Two fills of one order can print the same row twice in one report.
    const early = [sale, { ...sale, id: "growwStocks:900" }];
    const full = [
      ...early.map((l, i) => ({ ...l, id: `growwStocks:${i + 40}` })),
      lot({ sellDate: "2026-01-05", sellValue: 1500 }),
    ];
    const alone = classifyGains({ reports: [report(full)] }, pack);
    const both = classifyGains(
      { reports: [report(early), report(full)] },
      pack,
    );
    expect(both.buckets).toEqual(alone.buckets);
    expect(both.forLossSetoff).toEqual(alone.forLossSetoff);
    expect(both.needsClassification[0]?.lotIds).toHaveLength(2);
    expect(both.needsClassification[0]?.reason).toContain("not counted twice");
  });

  it("s.50AA against a long-term label is a disagreement that names s.50AA", () => {
    const r = run(
      [lot({ ...ETF, buyDate: "2024-01-01", section: "longTerm" })],
      { confirmed: { specifiedFund: [ETF.isin] } },
    );
    expect(r.disagreements[0]?.why).toContain("s.50AA");
  });

  it("units redeemed with a fund house need 24 months when not equity", () => {
    const mf = {
      isin: null,
      schemeCode: "100002",
      assetClass: "otherFund",
      buyDate: "2024-05-01",
      sellDate: "2025-06-02",
    } as const;
    expect(run([lot(mf)]).needsClassification).toHaveLength(1);
    const r = run([lot(mf)], { confirmed: { notEquityOriented: ["100002"] } });
    expect(r.lots[0]?.bucket).toBe("stcgOther");
  });

  it("a buyback, a bond and an undated lot wait for the caller", () => {
    const r = run([
      lot({ section: "buyback" }),
      lot({ isin: "INE000B07015", assetClass: "unknown" }),
      lot({ buyDate: null }),
    ]);
    expect(r.lots).toEqual([]);
    expect(r.needsClassification.map((g) => g.reason).join(" ")).toMatch(
      /buyback.*bond.*could not be read/,
    );
  });

  it("refuses an ISIN in two lists and warns on one no lot has", () => {
    expect(() =>
      run([lot(ETF)], {
        confirmed: {
          equityOriented: [ETF.isin],
          notEquityOriented: [ETF.isin],
        },
      }),
    ).toThrow(/both equityOriented and notEquityOriented/);
    expect(
      run([lot()], {
        confirmed: { equityOriented: ["INF000K01ZZ9"] },
      }).warnings.join(" "),
    ).toContain("INF000K01ZZ9");
  });
});

describe("intraday (s.43(5))", () => {
  it("is speculative income, whatever was traded, and in no capital-gains figure", () => {
    const day = {
      section: "intraday",
      buyDate: "2025-05-05",
      sellDate: "2025-05-05",
    } as const;
    const r = run([lot({ ...day, sellValue: 940 }), lot({ ...day, ...ETF })]);
    expect(r.buckets.speculative).toEqual({
      lots: 2,
      gains: 100,
      losses: 60,
      net: 40,
    });
    expect(r.forLossSetoff.speculative).toBe(40);
    expect(r.scheduleCg.stcg111A.balance).toBe(0);
    expect(r.notes.join(" ")).toContain("ITR-3");
  });

  it("an intraday row with two dates is held back, a same-day delivery row flagged", () => {
    const r = run([
      lot({ section: "intraday" }),
      lot({ buyDate: "2025-07-01", sellDate: "2025-07-01" }),
    ]);
    expect(r.needsClassification[0]?.reason).toContain("different days");
    expect(r.disagreements[0]?.why).toContain("s.43(5)");
  });
});

describe("the year", () => {
  it("keeps sales of another FY out of every total and says so", () => {
    const r = run([
      lot({ buyDate: "2024-04-01", sellDate: "2024-08-01" }),
      lot({ sellDate: "2026-04-01" }),
    ]);
    expect(r.lots).toEqual([]);
    expect(r.outsideYear).toHaveLength(2);
    expect(r.warnings.join(" ")).toContain("outside FY 2025-26");
  });

  it("splits by the five Schedule CG date ranges, boundaries included", () => {
    const sold = (sellDate: string, sellValue: number) =>
      lot({ sellDate, sellValue });
    const r = run([
      sold("2025-06-15", 1001),
      sold("2025-06-16", 1002),
      sold("2025-09-15", 1002),
      sold("2025-09-16", 1008),
      sold("2025-12-16", 1016),
      sold("2026-03-15", 1016),
      sold("2026-03-16", 900),
      sold("2026-03-31", 1032),
    ]);
    expect(r.quarters.stcg111A).toEqual({
      Upto15Of6: 1,
      Upto15Of9: 4,
      Up16Of9To15Of12: 8,
      Up16Of12To15Of3: 32,
      Up16Of3To31Of3: -68,
    });
  });
});

describe("charges", () => {
  const charged = (lots: BrokerLot[]) =>
    report(lots, {
      charges: {
        items: [
          { label: "STT", amount: 40 },
          { label: "Brokerage", amount: 60 },
        ],
        total: 100,
        stt: 40,
      },
    });
  const a = lot();

  it("a lump is returned and not deducted", () => {
    const r = classifyGains({ reports: [charged([a])] }, pack);
    expect(r.buckets.stcg111A.net).toBe(100);
    expect(r.charges[0]).toMatchObject({ otherThanStt: 60, deducted: 0 });
    expect(r.notes.join(" ")).toContain("NOT deducted");
  });

  it("an allocation is deducted up to the charges other than STT", () => {
    const at = (amount: number) =>
      classifyGains(
        {
          reports: [charged([a])],
          lotExpenses: [{ lotId: a.id, amount }],
        },
        pack,
      );
    expect(at(60).buckets.stcg111A.net).toBe(40);
    expect(at(60).charges[0]?.deducted).toBe(60);
    expect(() => at(60.01)).toThrow(/STT is not deductible/);
  });

  it("refuses an allocation to a lot that does not exist or has its own", () => {
    expect(() =>
      run([lot()], { lotExpenses: [{ lotId: "growwStocks:0", amount: 1 }] }),
    ).toThrow(/no classified lot/);
    const own = lot({ ...FOREIGN, expenses: 7 });
    expect(run([own]).buckets.stcgOther.net).toBe(93);
    expect(() =>
      run([own], { lotExpenses: [{ lotId: own.id, amount: 1 }] }),
    ).toThrow(/already prints/);
  });
});

describe("Schedule 112A (CBDT ITR-2 rules 84 to 90, 134 and 173)", () => {
  // 100 shares, cost Rs 100 each, bought 1-Jan-2017. Hand-worked from
  // s.55(2)(ac): cost = higher of 10,000 and the lower of FMV and sale value.
  const old = (sellValue: number) =>
    lot({
      quantity: 100,
      buyDate: "2017-01-01",
      sellDate: "2025-08-01",
      section: "longTerm",
      buyValue: 10000,
      sellValue,
    });
  const balance = (sellValue: number, fmv: number) =>
    run([old(sellValue)], { fmv31Jan2018: { INE000B01018: fmv } }).schedule112A
      .rows[0]?.[13];

  it("grandfathers the cost in all four cases", () => {
    expect(balance(25000, 200)).toBe(5000); // 25,000 - 20,000
    expect(balance(15000, 200)).toBe(0); // 15,000 - lower of 20,000 / 15,000
    expect(balance(15000, 50)).toBe(5000); // FMV 5,000 below cost 10,000
    expect(balance(5000, 200)).toBe(-5000); // a real loss stays a loss
  });

  it("writes the 14 columns in order, one BE row per lot and one AE row", () => {
    const later = (sellValue: number) =>
      lot({
        buyDate: "2024-05-01",
        sellDate: "2025-08-01",
        section: "longTerm",
        sellValue,
      });
    const be = old(25000);
    const r = run([be, later(1500.4), later(900.3)], {
      fmv31Jan2018: { INE000B01018: 200 },
      lotExpenses: [{ lotId: be.id, amount: 10.5 }],
    });
    expect(r.schedule112A.columns).toHaveLength(14);
    expect(r.schedule112A.rows).toEqual([
      [
        "BE",
        "INE000B01018",
        "BETA LTD",
        100,
        250,
        25000,
        20000,
        10000,
        20000,
        200,
        20000,
        10.5,
        20011,
        4989,
      ],
      // 1,500.40 + 900.30 = 2,400.70 -> 2,401; cost 2,000
      [
        "AE",
        "INNOTREQUIRD",
        "CONSOLIDATED",
        "",
        "",
        2401,
        2000,
        2000,
        0,
        "",
        0,
        0,
        2000,
        401,
      ],
    ]);
    expect(r.schedule112A.csv.split("\n")[1]).toBe(
      "AE,INNOTREQUIRD,CONSOLIDATED,,,2401,2000,2000,0,,0,0,2000,401",
    );
    // Rule 134: Schedule CG B3a is the column 14 total.
    expect(r.schedule112A.totals.balance).toBe(5390);
    expect(r.scheduleCg.ltcg112A.balance).toBe(5390);
    expect(r.forLossSetoff.capitalGains.ltcg112A).toBe(5390);
  });

  it("the columns are the ones of the official schema", () => {
    const schema = JSON.parse(
      readFileSync("data/schemas/ay2026-27/itr-2.json", "utf8"),
    );
    const names = Object.keys(
      schema.definitions.Schedule112A115ADType.properties,
    );
    const validator = new Validator(
      {
        definitions: schema.definitions,
        $ref: "#/definitions/Schedule112A115ADType",
      },
      "4",
      false,
    );
    const { rows } = run([old(25000)], {
      fmv31Jan2018: { INE000B01018: 200 },
    }).schedule112A;
    const asObject = Object.fromEntries(
      names.map((n, i) => [n, rows[0]?.[i] ?? 0]),
    );
    expect(names).toHaveLength(14);
    expect(validator.validate(asObject).errors).toEqual([]);
  });

  it("asks for the 31-Jan-2018 price instead of taxing the whole gain", () => {
    const r = run([old(25000)]);
    expect(r.schedule112A.rows).toEqual([]);
    expect(r.needsClassification[0]?.reason).toContain("fmv31Jan2018");
  });

  it("a printed 2018 NAV does not grandfather a later purchase", () => {
    const r = run([
      lot({
        buyDate: "2018-02-01",
        section: "longTerm",
        fmv31Jan2018: 500,
      }),
    ]);
    expect(r.lots[0]).toMatchObject({ grandfathered: false, cost: 1000 });
  });
});

describe("hand-over", () => {
  it("feeds compute_loss_setoff: nets each item, losses stay apart", () => {
    const r = run([
      lot({ sellValue: 1500 }), // 111A +500
      lot({ sellValue: 900 }), // 111A -100
      lot({ ...FOREIGN, sellValue: 750 }), // slab -250
      lot({
        ...FOREIGN,
        buyDate: "2023-01-01",
        section: "longTerm",
        sellValue: 1300,
      }), // s.112 +300
    ]);
    expect(r.forLossSetoff).toEqual({
      speculative: 0,
      capitalGains: {
        stcg111A: 400,
        stcgOther: 0,
        ltcg112A: 0,
        ltcgOther: 300,
        shortTermLoss: 250,
        longTermLoss: 0,
      },
    });
    expect(r.notes.join(" ")).toContain("12.5%");
    const set = computeLossSetoff(
      { regime: "new", filedByDueDate: true, ...r.forLossSetoff },
      pack,
    );
    // 400 + 300 - 250 whichever gain absorbs it.
    expect(set.incomeAfterSetoff.grossTotalIncome).toBe(450);
  });

  it("refuses the same report twice and keeps two accounts apart", () => {
    const lots = [lot()];
    expect(() =>
      classifyGains({ reports: [report(lots), report(lots)] }, pack),
    ).toThrow(/count twice/);
    const r = classifyGains(
      { reports: [report(lots), report([lot({ ...lots[0], sellValue: 1 })])] },
      pack,
    );
    expect(r.lots.map((l) => l.id)).toEqual([lots[0]?.id, `${lots[0]?.id}#2`]);
  });

  it("carries a failed report check into the result", () => {
    const r = classifyGains(
      {
        reports: [
          report([lot()], {
            checks: [
              {
                check: "Short Term P&L",
                reported: 1,
                computed: 100,
                ok: false,
              },
            ],
          }),
        ],
      },
      pack,
    );
    expect(r.warnings.join(" ")).toContain("unreliable");
  });
});
