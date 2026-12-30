import { describe, expect, it } from "vitest";
import {
  type Cell,
  parseBrokerReport,
  parseBrokerSheets,
  parseReportDate,
} from "../src/parsers/broker.js";

// Rows shaped as read-excel-file returns them, in the layouts of the real
// reports. Every name, ISIN, date and amount is invented.

const STOCK_HEAD = [
  "Stock name",
  "ISIN",
  "Quantity",
  "Buy date",
  "Buy price",
  "Buy value",
  "Sell date",
  "Sell price",
  "Sell value",
  "Realised P&L",
  "Remark",
];

function stocks(over: { shortTerm?: number; extra?: Cell[][] } = {}): Cell[][] {
  return [
    ["Name", "Asha Test", null],
    ["Unique Client Code", 1234567890, null],
    [null, null, null],
    ["Capital Gains Statement for stocks from 01-04-2025 To 31-03-2026", null],
    ["Summary", null],
    ["Charges", null],
    ["STT", 40.5],
    ["Brokerage", 59.5],
    ["Total", 100],
    ["Realised P&L", null],
    ["Intraday P&L", -50],
    ["Short Term P&L", over.shortTerm ?? 200.25],
    ["Long Term P&L", 0],
    ["Turnover", null],
    ["Intraday", 50],
    ["Others", null],
    ["Dividends", 12],
    ["Buyback P&L", 0],
    ["Realised trades", null],
    ["Intraday trades", null],
    STOCK_HEAD,
    row("ALPHA LTD", "INE000A01010", 10, "05-05-2025", 1000, "05-05-2025", 950),
    [null, null],
    ["Short Term trades", null],
    STOCK_HEAD,
    row("BETA LTD", "INE000B01018", 5, "03-04-2025", 500, "04-05-2025", 700.25),
    row("GOLD ETF", "INF000K01AB1", 1, "03-04-2025", 100, "10-02-2026", 100),
    row("BETA BOND", "INE000B07015", 1, "03-04-2025", 90, "10-02-2026", 90),
    ...(over.extra ?? []),
    ["Long Term trades", null],
    STOCK_HEAD,
    ["Buyback trades", null],
    STOCK_HEAD,
    ["Disclaimer:", null],
    ["This report is provided at your request.", null],
  ];
}

function row(
  name: string,
  isin: string,
  quantity: number,
  buyDate: Cell,
  buy: number,
  sellDate: Cell,
  sell: number,
  gain = sell - buy,
): Cell[] {
  return [
    name,
    isin,
    quantity,
    buyDate,
    buy / quantity,
    buy,
    sellDate,
    sell / quantity,
    sell,
    gain,
    null,
  ];
}

const sheet = (data: Cell[][], name = "Sheet1") => [{ sheet: name, data }];

describe("report dates", () => {
  it("reads the three printed formats and spreadsheet dates exactly", () => {
    expect(parseReportDate("03-04-2025")).toBe("2025-04-03");
    expect(parseReportDate("2025-04-03")).toBe("2025-04-03");
    expect(parseReportDate("31st December, 2025")).toBe("2025-12-31");
    expect(parseReportDate(new Date(Date.UTC(2025, 3, 3)))).toBe("2025-04-03");
  });

  it("refuses what it cannot be sure of", () => {
    for (const bad of ["03/04/2025", "13-13-2025", "2025-02-30", "-", 45000]) {
      expect(parseReportDate(bad)).toBeNull();
    }
    expect(parseReportDate("31st Decembre, 2025")).toBeNull();
  });
});

describe("Groww stocks", () => {
  it("normalises the lots and ties them to the summary", () => {
    const r = parseBrokerSheets(sheet(stocks()));
    expect(r.kind).toBe("growwStocks");
    expect([r.periodFrom, r.periodTo]).toEqual(["2025-04-01", "2026-03-31"]);
    expect(r.lots.map((l) => [l.section, l.assetClass])).toEqual([
      ["intraday", "equityShare"],
      ["shortTerm", "equityShare"],
      ["shortTerm", "fundUnit"],
      ["shortTerm", "unknown"],
    ]);
    expect(r.lots[1]).toMatchObject({
      id: "growwStocks:26",
      isin: "INE000B01018",
      buyDate: "2025-04-03",
      sellDate: "2025-05-04",
      buyValue: 500,
      sellValue: 700.25,
      expenses: null,
      reportedGain: 200.25,
    });
    expect(r.charges).toEqual({
      items: [
        { label: "STT", amount: 40.5 },
        { label: "Brokerage", amount: 59.5 },
      ],
      total: 100,
      stt: 40.5,
    });
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(r.warnings).toEqual([]);
    // The client code is a number too, but no summary figure.
    expect(JSON.stringify(r)).not.toContain("1234567890");
  });

  it("fails the check when the lots do not add up to the summary", () => {
    const r = parseBrokerSheets(sheet(stocks({ shortTerm: 200.35 })));
    const failed = r.checks.filter((c) => !c.ok);
    expect(failed).toEqual([
      {
        check: "Short Term P&L",
        reported: 200.35,
        computed: 200.25,
        ok: false,
      },
    ]);
    expect(r.warnings.join(" ")).toContain("check failed: Short Term P&L");
  });

  it("fails the check when a row's values contradict its own P&L", () => {
    const r = parseBrokerSheets(
      sheet(
        stocks({
          shortTerm: 205.25,
          extra: [
            row(
              "GAMMA",
              "INE000C01016",
              1,
              "03-04-2025",
              10,
              "04-04-2025",
              20,
              5,
            ),
          ],
        }),
      ),
    );
    expect(r.checks.filter((c) => !c.ok).map((c) => c.check)).toEqual([
      "rows where sale value less cost equals the printed gain",
    ]);
  });

  it("keeps a lot whose date it cannot read, and says so without the value", () => {
    const r = parseBrokerSheets(
      sheet(
        stocks({
          extra: [
            row("GAMMA", "INE000C01016", 1, "3 Apr 25", 10, "04-05-2025", 10),
          ],
        }),
      ),
    );
    expect(r.lots[4]?.buyDate).toBeNull();
    expect(r.warnings.join(" ")).toContain("growwStocks:29");
    expect(r.warnings.join(" ")).not.toContain("3 Apr 25");
  });

  it("warns on a row without figures instead of dropping it silently", () => {
    const r = parseBrokerSheets(
      sheet(stocks({ extra: [["GAMMA", "INE000C01016", "n/a", "x", null]] })),
    );
    expect(r.lots).toHaveLength(4);
    expect(r.warnings.join(" ")).toContain("row 29");
  });
});

const MF_HEAD = [
  "Scheme Name",
  "Scheme Code",
  "Category",
  "Folio Number",
  "Purchase Transaction Id",
  "Purchase Date",
  "Matched Quantity",
  "Purchase Price",
  "Redeem Transaction Id",
  "Redeem Date",
  "Grandfathered Nav",
  "Redeem Price",
  "Short Term-Capital Gain",
  "Long Term-Capital Gain",
];

function funds(longTotal = 25): Cell[][] {
  return [
    [null, null, "PAN", "AAAPZ1234C"],
    [null, null, "Summary"],
    [
      null,
      null,
      "Asset Class / Category",
      "Taxable Short Term",
      "Taxable Long Term",
    ],
    [null, null, "Equity", -10, longTotal],
    [null, null, "Debt (Specified - Other than Equity)", 0, 0],
    ["CAPITAL GAINS STATEMENT FOR FY 2025-26", null],
    ["Equity Category", null],
    MF_HEAD,
    // 10 units: 100 to 99 is -10; 5 units: 20 to 25 is 25
    [
      "Test Flexi Fund",
      "100001",
      "Equity",
      "1",
      "2",
      "2025-06-02",
      10,
      100,
      "3",
      "2025-11-26",
      0,
      99,
      -10,
      0,
    ],
    [
      "Test Flexi Fund",
      "100001",
      "Equity",
      "1",
      "2",
      "2024-10-03",
      5,
      20,
      "3",
      "2025-11-26",
      12.5,
      25,
      0,
      25,
    ],
    ["Debt (Specified - Other than Equity) Category", null],
    MF_HEAD,
    ["Note:", null],
  ];
}

describe("Groww mutual funds", () => {
  it("normalises the lots by category and ties them to the summary", () => {
    const r = parseBrokerSheets(sheet(funds(), "Capital gains"));
    expect(r.kind).toBe("growwMutualFunds");
    expect(r.periodTo).toBe("2026-03-31");
    expect(r.lots.map((l) => [l.section, l.buyValue, l.sellValue])).toEqual([
      ["shortTerm", 1000, 990],
      ["longTerm", 100, 125],
    ]);
    expect(r.lots.map((l) => l.fmv31Jan2018)).toEqual([null, 12.5]);
    expect(r.lots[0]).toMatchObject({
      isin: null,
      schemeCode: "100001",
      assetClass: "equityFund",
    });
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(JSON.stringify(r)).not.toContain("AAAPZ1234C");
  });

  it("fails the check when a category total differs", () => {
    const r = parseBrokerSheets(sheet(funds(26)));
    expect(r.checks.filter((c) => !c.ok).map((c) => c.check)).toEqual([
      "Equity: Long Term",
    ]);
  });
});

const US_HEAD = [
  "Name of Stock",
  "Sell date",
  "Purchase date",
  "Qty sold",
  "Per unit (in US$)",
  null,
  "Total (in US$)",
  null,
  "Expense (in US$)",
  null,
  "Exchange Rate",
  null,
  "Total (in INR)",
  null,
  "Expense (in INR)",
  null,
  "Taxable Gains/Losses",
  "Broker name",
];

function us(summaryShort = 1390): { sheet: string; data: Cell[][] }[] {
  const dashes = US_HEAD.map(() => "-");
  // sale 100 x 86 = 8,600; cost 84 x 85 = 7,140; expenses 40 + 30 = 70
  const sale: Cell[] = [
    "Example Inc.",
    "2025-05-06",
    "2025-04-08",
    1,
    100,
    84,
    100,
    84,
    0.5,
    0.4,
    86,
    85,
    8600,
    7140,
    40,
    30,
    1390,
    "Demo Broker",
  ];
  return [
    {
      sheet: "US Stocks",
      data: [
        ["Client PAN:", "AAAPZ1234C"],
        ["Financial Year:", "2025-26"],
        ["US Stocks Summary", null],
        ["Particulars", "Details", "Amount (INR)"],
        ["Capital Gain", null, summaryShort],
        ["- Short-term", summaryShort, null],
        ["- Long-term", 0, null],
        ["Quarterly Break - Up", null],
        ["- Short-term", 1, 2, 3, 4, 5],
        ["Short-term (Categorised as Income from Capital Gains)", null],
        US_HEAD,
        [null, null, null, null, "Sell Value", "Purchase Value"],
        ["Gains", null],
        sale,
        ["Losses", null],
        dashes,
        [
          "Total",
          null,
          null,
          null,
          null,
          null,
          100,
          84,
          0.5,
          0.4,
          null,
          null,
          8600,
          7140,
          40,
          30,
          1390,
          null,
        ],
        ["Long-term (Categorised as Income from Capital Gains)", null],
        US_HEAD,
        [null, null, null, null, "Sell Value", "Purchase Value"],
        ["Gains", null],
        dashes,
        ["Dividend (Categorised as Income from Other Sources)", null],
        ["Name of the company", "Date Received"],
        dashes,
      ],
    },
    {
      sheet: "Schedule FA",
      data: [
        ["Report as on Date:", "31st December, 2025"],
        ["Schedule FA (Foreign Assets)", null],
        [
          "Country Name",
          "Country Code",
          "Name of financial institution",
          "Address of financial institution",
          "ZIP Code",
          "Account Number",
          "Status",
          "Account Opening date",
          "Peak Balance During the Period",
          "Closing Balance",
          "Gross amount paid/credited to the account during the period",
          null,
        ],
        [null, null, null, null, null, null, null, null, null, null, "Nature"],
        [
          "United States of America",
          "002",
          "Demo Securities LLC",
          "1 Demo Street",
          "10001",
          "D-1",
          "Beneficial owner",
          "2025-02-10",
          9000,
          0,
          "-",
          "-",
        ],
        [
          "Country Name",
          "Country Code",
          "Name of the entity",
          "Address of the entity",
          "ZIP Code",
          "Nature of entity",
          "Date of acquiring interest",
          "Initial value of investment",
          "Peak value of investment",
          "Closing Balance",
          "Total gross amount paid/credited to the holding during the period",
          "Total gross proceeds from sale or redemption of investment during the period",
          "Broker Name",
        ],
        [
          "United States of America",
          "002",
          "Example Inc.",
          "2 Demo Street",
          "10002",
          "Company",
          "2025-04-08",
          7140,
          8900,
          0,
          0,
          8600,
          "Demo Broker",
        ],
        ["Disclaimer:-", null],
      ],
    },
  ];
}

describe("INDmoney US stocks", () => {
  it("reads the rupee columns, both expenses and the Schedule FA rows", () => {
    const r = parseBrokerSheets(us());
    expect(r.kind).toBe("indmoneyUsStocks");
    expect(r.lots).toHaveLength(1);
    expect(r.lots[0]).toMatchObject({
      buyDate: "2025-04-08",
      sellDate: "2025-05-06",
      buyValue: 7140,
      sellValue: 8600,
      expenses: 70,
      reportedGain: 1390,
      assetClass: "foreignShare",
      section: "shortTerm",
    });
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(r.scheduleFa?.asOn).toBe("2025-12-31");
    expect(r.scheduleFa?.custodialAccounts[0]).toMatchObject({
      countryCode: "002",
      natureOfAmount: null,
      grossAmount: null,
      peakBalance: 9000,
    });
    expect(r.scheduleFa?.equityInterests[0]).toMatchObject({
      acquiredOn: "2025-04-08",
      grossProceeds: 8600,
    });
    expect(r.warnings.join(" ")).toContain("not recomputed");
    expect(r.warnings.join(" ")).toContain("country and address");
    expect(JSON.stringify(r)).not.toContain("AAAPZ1234C");
  });

  it("fails the check when the summary differs from the rows", () => {
    const r = parseBrokerSheets(us(1400));
    expect(r.checks.filter((c) => !c.ok).map((c) => c.check)).toEqual([
      "Short-term summary",
    ]);
  });
});

describe("anything else", () => {
  it("is refused with the list of supported reports", () => {
    expect(() =>
      parseBrokerSheets(sheet([["Profit and Loss Statement", null]])),
    ).toThrow(/Supported: Groww .*INDmoney/);
  });

  it("a file that is no workbook is refused with the fix", async () => {
    await expect(parseBrokerReport(Buffer.from("%PDF-1.7"))).rejects.toThrow(
      /as Excel/,
    );
  });
});
