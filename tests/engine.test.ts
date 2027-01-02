import { describe, expect, it } from "vitest";
import { scheduleAdvanceTax } from "../src/engine/advance-tax.js";
import { computeTax, slabTax } from "../src/engine/compute.js";
import { interestMonths, start234A, start234B } from "../src/engine/dates.js";
import { loadRulePack } from "../src/engine/rulepack.js";

const pack = loadRulePack("2025-26");

const base = {
  regime: "new" as const,
  salaryIncome: 0,
  otherIncome: 0,
  stcg111A: 0,
  ltcg112A: 0,
  deductions: 0,
  ageBand: "below60" as const,
};

describe("new regime slab tax (FY 2025-26)", () => {
  // Cumulative checkpoints published on incometax.gov.in
  it.each([
    [1200000, 60000],
    [1600000, 120000],
    [2000000, 200000],
    [2400000, 300000],
  ])("slab tax on %i is %i", (income, expected) => {
    expect(slabTax(income, pack.newRegime.slabs)).toBe(expected);
  });
});

describe("computeTax new regime", () => {
  it("12L salary pays zero (87A rebate, after 75K standard deduction)", () => {
    const r = computeTax({ ...base, salaryIncome: 1200000 }, pack);
    expect(r.taxableNormalIncome).toBe(1125000);
    expect(r.totalTax).toBe(0);
  });

  it("12.75L salary pays zero (standard deduction brings it to 12L)", () => {
    const r = computeTax({ ...base, salaryIncome: 1275000 }, pack);
    expect(r.taxableNormalIncome).toBe(1200000);
    expect(r.rebate87A).toBe(60000);
    expect(r.totalTax).toBe(0);
  });

  it("12,10,000 taxable income pays 10,000 + cess via marginal relief", () => {
    // Golden case from published worked examples: slab tax 61,500 but
    // marginal relief caps payable at income - 12L = 10,000 (plus 4% cess).
    const r = computeTax({ ...base, otherIncome: 1210000 }, pack);
    expect(r.taxableNormalIncome).toBe(1210000);
    expect(r.slabTax).toBe(61500);
    expect(r.taxBeforeSurcharge).toBe(10000);
    expect(r.totalTax).toBe(10400);
  });

  it("marginal relief exhausts at 12,70,588 (exact crossover, both sides pinned)", () => {
    // Relief binds while slab tax exceeds the income above 12L:
    //   60,000 + 0.15x = x  ->  x = 70,588.24, i.e. income 12,70,588.24.
    // s.288A rounds income to a multiple of ten, so the last binding income is
    // 12,70,580 and the first non-binding one is 12,70,590.
    const binding = computeTax({ ...base, otherIncome: 1270580 }, pack);
    expect(binding.taxableNormalIncome).toBe(1270580);
    expect(binding.slabTax).toBe(70587); // 60,000 + 15% of 70,580
    expect(binding.rebate87A).toBe(7); // relief shaves it to the excess
    expect(binding.taxBeforeSurcharge).toBe(70580);

    const past = computeTax({ ...base, otherIncome: 1270590 }, pack);
    expect(past.slabTax).toBe(70589); // 70,588.50 rounded for display
    expect(past.rebate87A).toBe(0);
    expect(past.taxBeforeSurcharge).toBe(70589);
    // s.288B: 70,588.50 + 4% cess = 73,412.04, rounded to the nearest ten.
    expect(past.totalTax).toBe(73410);
  });

  it("s.288A/288B round income and tax payable to the nearest ten", () => {
    // 15,00,007 of income rounds to 15,00,010 before the slabs are applied.
    const r = computeTax({ ...base, otherIncome: 1500007 }, pack);
    expect(r.taxableNormalIncome).toBe(1500010);
    expect(r.totalIncome).toBe(1500010);
    // 60,000 + 15% of 3,00,010 = 1,05,001.50; +4% cess = 1,09,201.56.
    expect(r.slabTax).toBe(105002);
    expect(r.totalTax).toBe(109200);
    expect(r.totalTax % 10).toBe(0);
  });

  it("s.288A rounds TOTAL income, absorbing the odd rupees in the normal head", () => {
    // 10,00,004 normal + 1,00,003 STCG = 11,00,007 total -> 11,00,010. The
    // gains stay as reported (broker figure), so normal becomes 10,00,007.
    const r = computeTax(
      { ...base, otherIncome: 1000004, stcg111A: 100003 },
      pack,
    );
    expect(r.totalIncome).toBe(1100010);
    expect(r.taxableNormalIncome).toBe(1000007);
  });

  // s.288A (s.516 of the 2025 Act): the rounded amount "shall be deemed to be
  // the total income", so the limits test it even when gains are the only
  // income and no normal income absorbs the rounding. Hand-worked; no published
  // example sits this close to a limit.
  it.each([
    // Old regime, s.111A gains only, less the 2,50,000 exemption, at 20%:
    // 2,50,001 -> 50,000.20 - 12,500 rebate = 37,500.20, + 4% = 39,000.21.
    [500001, 500000, 12500, 39000],
    // 2,50,004 -> 50,000.80 - 12,500 = 37,500.80, + 4% = 39,000.83.
    [500004, 500000, 12500, 39000],
    // Rounds up to 5,00,010, past the limit: no rebate.
    // 2,50,010 -> 50,002, + 4% = 52,002.08.
    [500005, 500010, 0, 52000],
  ])(
    "s.87A: gains of %i are a total income of %i, rebate %i, tax %i",
    (stcg111A, totalIncome, rebate87A, totalTax) => {
      const r = computeTax({ ...base, regime: "old", stcg111A }, pack);
      expect(r).toMatchObject({ totalIncome, rebate87A, totalTax });
    },
  );

  it.each([
    [5000004, 5000000, 0, 0],
    // Tax is 9,50,002 here and 9,50,000 at 50 lakh. Relief holds tax plus
    // surcharge to the Rs 10 of income above it, which leaves 8.
    [5000005, 5000010, 10, 8],
  ])(
    "surcharge: gains of %i are a total income of %i, %i%%, Rs %i",
    (stcg111A, totalIncome, surchargeRatePct, surcharge) => {
      const r = computeTax({ ...base, regime: "old", stcg111A }, pack);
      expect(r).toMatchObject({ totalIncome, surchargeRatePct, surcharge });
    },
  );

  it("87A rebate never offsets capital gains tax", () => {
    // 8L normal + 3L LTCG = 11L total income, inside the 12L threshold:
    // the slab tax is rebated, the 112A tax is untouched (second proviso).
    const r = computeTax(
      { ...base, otherIncome: 800000, ltcg112A: 300000 },
      pack,
    );
    expect(r.totalIncome).toBe(1100000);
    expect(r.rebate87A).toBe(20000);
    // LTCG: (3,00,000 - 1,25,000) * 12.5% = 21,875
    expect(r.ltcgTax).toBe(21875);
    expect(r.taxBeforeSurcharge).toBe(21875);
  });

  it("87A threshold tests TOTAL income: gains past 12L deny the rebate", () => {
    // s.87A first proviso clause (a): "where the total income does not exceed
    // twelve lakh rupees". 8L normal + 5L LTCG is 13L, so no rebate under (a),
    // and clause (b) relief is nil because tax on total income (20,000 +
    // 46,875) is below the 1L excess. Pack 1.3.0 tested normal income only and
    // rebated the 20,000 here; the filing-season worked examples do not.
    const r = computeTax(
      { ...base, otherIncome: 800000, ltcg112A: 500000 },
      pack,
    );
    expect(r.totalIncome).toBe(1300000);
    expect(r.rebate87A).toBe(0);
    expect(r.slabTax).toBe(20000);
    expect(r.ltcgTax).toBe(46875);
    expect(r.taxBeforeSurcharge).toBe(66875);
    expect(r.disclaimers.some((d) => d.includes("TOTAL income"))).toBe(true);
  });

  it("87A: 12L salary-equivalent plus 1.25L exempt LTCG still loses the rebate", () => {
    // The published FY 2025-26 example: net salary 12,00,000 + LTCG 1,25,000
    // (within the 112A exemption, so LTCG tax is nil) = total 13,25,000.
    // Clause (b): tax on total income 60,000 < excess 1,25,000 -> rebate 0,
    // payable 60,000 + 4% cess = 62,400.
    const r = computeTax(
      { ...base, salaryIncome: 1275000, ltcg112A: 125000 },
      pack,
    );
    expect(r.totalIncome).toBe(1325000);
    expect(r.rebate87A).toBe(0);
    expect(r.ltcgTax).toBe(0);
    expect(r.totalTax).toBe(62400);
  });

  it("87A marginal relief with gains measures excess from total income", () => {
    // 12.1L normal + 1L STCG = 13.1L total. Tax on total = 61,500 + 20,000 =
    // 81,500; excess over 12L = 1,10,000; 81,500 < 1,10,000 -> no relief.
    const r = computeTax(
      { ...base, otherIncome: 1210000, stcg111A: 100000 },
      pack,
    );
    expect(r.rebate87A).toBe(0);
    expect(r.taxBeforeSurcharge).toBe(81500);
  });

  it("a pack on the contrary normalIncome reading still works", () => {
    // Kept as an explicit, documented alternative rather than deleted.
    const alt = structuredClone(pack);
    alt.newRegime.rebate87A.thresholdBasis = "normalIncome";
    const r = computeTax(
      { ...base, otherIncome: 800000, ltcg112A: 500000 },
      alt,
    );
    expect(r.rebate87A).toBe(20000);
    expect(r.ltcgTax).toBe(46875);
  });

  it("applies 111A at 20% and 112A at 12.5% above the 1.25L exemption", () => {
    const r = computeTax(
      { ...base, otherIncome: 2000000, stcg111A: 100000, ltcg112A: 225000 },
      pack,
    );
    expect(r.stcgTax).toBe(20000);
    expect(r.taxableLtcg112A).toBe(100000);
    expect(r.ltcgTax).toBe(12500);
  });
});

describe("computeTax old regime", () => {
  it("uses old slabs, 50K standard deduction, and deductions", () => {
    const r = computeTax(
      { ...base, regime: "old", salaryIncome: 1000000, deductions: 150000 },
      pack,
    );
    // taxable = 10,00,000 - 50,000 - 1,50,000 = 8,00,000
    expect(r.taxableNormalIncome).toBe(800000);
    // old slabs: 2.5L nil + 2.5L@5% (12,500) + 3L@20% (60,000) = 72,500
    expect(r.slabTax).toBe(72500);
    expect(r.totalTax).toBe(Math.round(72500 * 1.04));
  });

  it("87A under old regime: 5L total income pays zero", () => {
    const r = computeTax({ ...base, regime: "old", otherIncome: 500000 }, pack);
    expect(r.rebate87A).toBe(12500);
    expect(r.totalTax).toBe(0);
  });

  it("old regime has no marginal relief on 87A", () => {
    const r = computeTax({ ...base, regime: "old", otherIncome: 510000 }, pack);
    expect(r.rebate87A).toBe(0);
    expect(r.slabTax).toBe(14500);
  });
});

describe("s.80CCD(2) employer NPS", () => {
  it("reduces income under the NEW regime, capped at 14% of salary", () => {
    // 18L salary, 50K employer NPS (within 14% = 2.52L): 18L - 75K - 50K = 16.75L
    const r = computeTax(
      { ...base, salaryIncome: 1800000, employerNps80CCD2: 50000 },
      pack,
    );
    expect(r.employerNps80CCD2Allowed).toBe(50000);
    expect(r.taxableNormalIncome).toBe(1675000);
    // 60,000 + 15% of 4,00,000 + 20% of 75,000 = 1,35,000
    expect(r.slabTax).toBe(135000);
  });

  it("caps at the pack percentage: 10% private / 14% government in the old regime", () => {
    const priv = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 1000000,
        employerNps80CCD2: 140000,
      },
      pack,
    );
    expect(priv.employerNps80CCD2Allowed).toBe(100000);
    const govt = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 1000000,
        employerNps80CCD2: 140000,
        governmentEmployer: true,
      },
      pack,
    );
    expect(govt.employerNps80CCD2Allowed).toBe(140000);
    const newRegime = computeTax(
      { ...base, salaryIncome: 1000000, employerNps80CCD2: 200000 },
      pack,
    );
    expect(newRegime.employerNps80CCD2Allowed).toBe(140000);
  });
});

describe("house-property loss", () => {
  it("old regime, let-out: set off against other heads up to Rs 2L (s.71(3A)), rest carried forward", () => {
    const r = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 1500000,
        housePropertyLoss: 250000,
        housePropertyType: "letOut",
      },
      pack,
    );
    expect(r.housePropertyLossDisallowed).toBe(0);
    expect(r.housePropertyLossSetOff).toBe(200000);
    expect(r.housePropertyLossCarriedForward).toBe(50000);
    // 15L - 50K SD - 2L = 12.5L
    expect(r.taxableNormalIncome).toBe(1250000);
  });

  it("new regime, let-out: no inter-head set-off (s.115BAC(2)(ii)(b)), whole loss carried forward", () => {
    const r = computeTax(
      {
        ...base,
        salaryIncome: 1500000,
        housePropertyLoss: 150000,
        housePropertyType: "letOut",
      },
      pack,
    );
    expect(r.housePropertyLossSetOff).toBe(0);
    expect(r.housePropertyLossCarriedForward).toBe(150000);
    expect(r.taxableNormalIncome).toBe(1425000);
  });

  it("an omitted type is treated as let-out for direct engine callers", () => {
    const r = computeTax(
      { ...base, salaryIncome: 1500000, housePropertyLoss: 150000 },
      pack,
    );
    expect(r.housePropertyLossCarriedForward).toBe(150000);
  });

  // s.24(b) second proviso: interest on a self-occupied house is deductible up
  // to Rs 2 lakh, so a 3 lakh interest bill is a 2 lakh loss, not a 3 lakh one,
  // and the extra lakh is never carried forward.
  it("old regime, self-occupied: interest above the s.24(b) cap is disallowed, not carried forward", () => {
    const r = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 1500000,
        housePropertyLoss: 300000,
        housePropertyType: "selfOccupied",
      },
      pack,
    );
    expect(r.housePropertyLossDisallowed).toBe(100000);
    expect(r.housePropertyLossSetOff).toBe(200000);
    expect(r.housePropertyLossCarriedForward).toBe(0);
    // 15L - 50K SD - 2L = 12.5L, same tax as before; only the carry-forward moved.
    expect(r.taxableNormalIncome).toBe(1250000);
    expect(r.notes.some((n) => n.includes("s.24(b)"))).toBe(true);
  });

  it("old regime, self-occupied within the cap: all of it is set off", () => {
    const r = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 1500000,
        housePropertyLoss: 150000,
        housePropertyType: "selfOccupied",
      },
      pack,
    );
    expect(r.housePropertyLossDisallowed).toBe(0);
    expect(r.housePropertyLossSetOff).toBe(150000);
    expect(r.housePropertyLossCarriedForward).toBe(0);
    expect(r.notes).toEqual([]);
  });

  // incometax.gov.in new-regime FAQ: "Interest on borrowed capital for
  // Self-occupied property is not allowed as a deduction ... as per the
  // provision of Section 115BAC". There is no loss, so nothing carries forward.
  it("new regime, self-occupied: the interest is not deductible at all", () => {
    const r = computeTax(
      {
        ...base,
        salaryIncome: 1500000,
        housePropertyLoss: 300000,
        housePropertyType: "selfOccupied",
      },
      pack,
    );
    expect(r.housePropertyLossDisallowed).toBe(300000);
    expect(r.housePropertyLossSetOff).toBe(0);
    expect(r.housePropertyLossCarriedForward).toBe(0);
    expect(r.taxableNormalIncome).toBe(1425000);
    expect(r.notes.some((n) => n.includes("s.115BAC(2)(i)"))).toBe(true);
  });
});

describe("interest month counting (Rule 119A(b))", () => {
  it.each([
    // 1 April to 20 July is 3 months 20 days: the part month counts, so 4.
    ["2026-04-01", "2026-07-20", 4],
    ["2026-04-01", "2026-07-31", 4],
    ["2026-04-01", "2026-08-01", 5],
    // 234A for a 31 July due date runs from 1 August.
    ["2026-08-01", "2026-08-31", 1],
    ["2026-08-01", "2026-09-15", 2],
    // Filed on the due date: the period has not started.
    ["2026-08-01", "2026-07-31", 0],
  ])("%s to %s is %i month(s)", (start, end, months) => {
    expect(interestMonths(start, end, true)).toBe(months);
  });

  it("counts whole months only when the pack turns the part-month rule off", () => {
    expect(interestMonths("2026-04-01", "2026-07-20", false)).toBe(3);
  });

  it("starts 234A the day after the due date and 234B on 1 April of the AY", () => {
    expect(start234A("2026-07-31", pack)).toBe("2026-08-01");
    expect(start234A("2026-12-31", pack)).toBe("2027-01-01");
    expect(start234B(pack)).toBe("2026-04-01");
  });

  it("rejects an impossible date", () => {
    expect(() => interestMonths("2026-04-01", "2026-02-30", true)).toThrow(
      /real date/,
    );
  });
});

describe("old regime age bands", () => {
  const old = { ...base, regime: "old" as const, otherIncome: 600000 };

  // The higher basic exemption for seniors is a WIDER NIL SLAB, not a deduction
  // from income. Pinning taxableNormalIncome catches a regression to the old
  // behaviour (which subtracted the exemption and so under-taxed by a slab).
  it.each([
    ["below60" as const, 32500, 33800], // 2.5L nil + 2.5L@5% + 1L@20%
    ["senior" as const, 30000, 31200], // 3L nil + 2L@5% + 1L@20%
    ["superSenior" as const, 20000, 20800], // 5L nil + 1L@20%
  ])(
    "%s pays %i slab tax on 6L without shrinking income",
    (ageBand, slab, total) => {
      const r = computeTax({ ...old, ageBand }, pack);
      expect(r.taxableNormalIncome).toBe(600000);
      expect(r.slabTax).toBe(slab);
      expect(r.totalTax).toBe(total);
    },
  );

  it("115BAC has one slab set for every age", () => {
    const young = computeTax({ ...base, otherIncome: 1600000 }, pack);
    const superSenior = computeTax(
      { ...base, otherIncome: 1600000, ageBand: "superSenior" },
      pack,
    );
    expect(young.slabTax).toBe(120000);
    expect(superSenior.totalTax).toBe(young.totalTax);
  });
});

describe("surcharge", () => {
  it("10% band above 50L, relief not binding", () => {
    const r = computeTax({ ...base, otherIncome: 6000000 }, pack);
    expect(r.slabTax).toBe(1380000);
    expect(r.surchargeRatePct).toBe(10);
    expect(r.surcharge).toBe(138000);
    expect(r.totalTax).toBe(1578720);
  });

  it("marginal relief caps tax + surcharge at the threshold figure + excess", () => {
    // Rs 10,000 past the 50L threshold: the whole surcharge collapses to the
    // Rs 10,000 of extra income (10,80,000 at 50L -> 10,90,000 here).
    const r = computeTax({ ...base, otherIncome: 5010000 }, pack);
    expect(r.slabTax).toBe(1083000);
    expect(r.surcharge).toBe(7000);
    expect(r.taxBeforeSurcharge + r.surcharge).toBe(1090000);
    expect(r.totalTax).toBe(1133600);
  });

  it("relief compares tax AND surcharge at the threshold, not surcharge alone", () => {
    // Old regime, Rs 1,00,000 past the 5cr / 37% threshold. At 5cr the figure is
    // 1,48,12,500 tax + 37,03,125 surcharge (25% band) = 1,85,15,625, so the
    // ceiling here is that + 1,00,000. Comparing surcharge alone would leave the
    // full 54,91,725 standing.
    const r = computeTax(
      { ...base, regime: "old", otherIncome: 50100000 },
      pack,
    );
    expect(r.surchargeRatePct).toBe(37);
    expect(r.slabTax).toBe(14842500);
    expect(r.surcharge).toBe(3773125);
    expect(r.taxBeforeSurcharge + r.surcharge).toBe(18615625);
    expect(r.totalTax).toBe(19360250);
  });

  it("25%/37% bands ignore 111A/112A income (First Schedule Para A)", () => {
    // 60L normal + 5cr of 112A gains = 5.6cr total, but the enhanced bands test
    // only the 60L, so the residual 15% clause applies -- not 37%.
    const r = computeTax(
      { ...base, regime: "old", otherIncome: 6000000, ltcg112A: 50000000 },
      pack,
    );
    expect(r.surchargeRatePct).toBe(15);
    expect(r.surcharge).toBe(1177031);
  });

  it("37% does apply when normal income alone crosses 5cr", () => {
    const r = computeTax(
      { ...base, regime: "old", otherIncome: 60000000 },
      pack,
    );
    expect(r.surchargeRatePct).toBe(37);
    expect(r.surcharge).toBe(6590625);
  });

  it("gains carry a 15% surcharge cap while normal income pays 25%", () => {
    // 7,312,500 normal tax @25% + 109,375 of LTCG tax @15% (not 25%).
    const r = computeTax(
      { ...base, regime: "old", otherIncome: 25000000, ltcg112A: 1000000 },
      pack,
    );
    expect(r.surchargeRatePct).toBe(25);
    expect(r.ltcgTax).toBe(109375);
    expect(r.surcharge).toBe(1844531);
  });

  it("115BAC caps surcharge at 25%, so the 37% band never bites", () => {
    const r = computeTax({ ...base, otherIncome: 60000000 }, pack);
    expect(r.surchargeRatePct).toBe(25);
    expect(r.surcharge).toBe(4395000);
  });
});

describe("87A vs 111A under the new regime (mutation guard)", () => {
  it("flipping allowAgainst111A changes the answer", () => {
    // 5L normal + 5L of 111A STCG. Finance Act 2025 bars 87A from touching the
    // STCG, so only the Rs 5,000 of slab tax is rebated. If the rule pack ever
    // says otherwise, 55,000 of the STCG tax disappears and this test fails --
    // which is what makes the CLAUDE.md "tests pin this" claim true.
    const input = { ...base, otherIncome: 500000, stcg111A: 500000 };
    const real = computeTax(input, pack);
    expect(real.rebate87A).toBe(5000);
    expect(real.stcgTax).toBe(100000);
    expect(real.taxBeforeSurcharge).toBe(100000);

    const mutated = structuredClone(pack);
    mutated.newRegime.rebate87A.allowAgainst111A = true;
    const wrong = computeTax(input, mutated);
    expect(wrong.rebate87A).toBe(60000);
    expect(wrong.stcgTax).toBe(45000);
    expect(wrong.taxBeforeSurcharge).not.toBe(real.taxBeforeSurcharge);
  });
});

describe("scheduleAdvanceTax", () => {
  it("splits 1L net liability into 15/45/75/100 installments", () => {
    const plan = scheduleAdvanceTax(
      { estimatedTax: 100000, tdsExpected: 0 },
      pack,
    );
    expect(plan.advanceTaxApplicable).toBe(true);
    expect(plan.installments.map((i) => i.cumulativeDue)).toEqual([
      15000, 45000, 75000, 100000,
    ]);
    expect(plan.installments.map((i) => i.installmentAmount)).toEqual([
      15000, 30000, 30000, 25000,
    ]);
    expect(plan.installments[0]?.dueDate).toBe("2025-06-15");
    expect(plan.installments[3]?.dueDate).toBe("2026-03-15");
  });

  it("not applicable below the 10K threshold", () => {
    const plan = scheduleAdvanceTax(
      { estimatedTax: 50000, tdsExpected: 45000 },
      pack,
    );
    expect(plan.advanceTaxApplicable).toBe(false);
    expect(plan.installments).toEqual([]);
  });

  it("tracks shortfalls against payments", () => {
    const plan = scheduleAdvanceTax(
      { estimatedTax: 100000, tdsExpected: 0, paidSoFar: [15000, 10000] },
      pack,
    );
    expect(plan.installments[0]?.shortfall).toBe(0);
    expect(plan.installments[1]?.shortfall).toBe(20000);
  });
});

describe("house-property set-off is limited to the income there is", () => {
  it("a let-out loss with no other income is carried forward whole (s.71B)", () => {
    // Old regime, 3,30,000 let-out loss, no salary or other income: nothing
    // exists to set it off against under s.71, so all of it is carried.
    const r = computeTax(
      {
        ...base,
        regime: "old",
        housePropertyLoss: 330000,
        housePropertyType: "letOut",
      },
      pack,
    );
    expect(r.housePropertyLossSetOff).toBe(0);
    expect(r.housePropertyLossCarriedForward).toBe(330000);
  });

  it("only the part normal income can absorb is set off", () => {
    // 1,50,000 salary - 50,000 standard deduction = 1,00,000 of normal
    // income: 1,00,000 of a 3,30,000 loss is set off, 2,30,000 carried.
    const r = computeTax(
      {
        ...base,
        regime: "old",
        salaryIncome: 150000,
        housePropertyLoss: 330000,
        housePropertyType: "letOut",
      },
      pack,
    );
    expect(r.housePropertyLossSetOff).toBe(100000);
    expect(r.housePropertyLossCarriedForward).toBe(230000);
  });
});
