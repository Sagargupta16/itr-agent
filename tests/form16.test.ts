import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { Form16Error, parseForm16 } from "../src/parsers/form16.js";

/** Synthetic Form 16 PDFs drawn at the coordinates of the TRACES table: the row
 * marker and amounts sit on the row's centre, a wrapped label above and below. */

type Text = [x: number, y: number, str: string];

async function pdf(...pages: Text[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const texts of pages) {
    const page = doc.addPage([595.3, 841.9]);
    for (const [x, y, str] of texts) {
      page.drawText(str, { x, y, size: 8, font });
    }
  }
  return doc.save();
}

const money = (n: number) => n.toFixed(2);
const INNER = 424;
const OUTER = 530;

interface Period {
  from: string;
  to: string;
}
const YEAR: Period = { from: "01-Apr-2025", to: "31-Mar-2026" };

const header = (part: "A" | "B", period: Period = YEAR): Text[] => [
  [260, 757, "FORM NO. 16"],
  [277, 737, `PART ${part}`],
  [22, 695, "Certificate No."],
  [83, 695, "ZZTEST1"],
  [441, 695, "Last updated on"],
  [513, 695, "03-Jun-2026"],
  [73, 675, "Name and address of the Employer/Specified Bank"],
  [337, 675, "Name and address of the Employee/Specified senior citizen"],
  [39, 660, "EXAMPLE WIDGETS PRIVATE LIMITED"],
  [321, 645, "TEST PERSON"],
  [76, 585, "PAN of the Deductor"],
  [88, 565, "AAAFZ1234C"],
  [267, 565, "ABCD12345E"],
  [453, 565, "AAAPZ1234C"],
  [339, 545, "Assessment Year"],
  [354, 509, "2026-27"],
  [460, 545, "Period with the Employer"],
  [447, 505, period.from],
  [516, 505, period.to],
];

// 300000 + 3 x 400000 = 1500000 paid; 25000 + 3 x 29000 = 112000 tax.
const QUARTERS: [string, number, number][] = [
  ["Q1", 300000, 25000],
  ["Q2", 400000, 29000],
  ["Q3", 400000, 29000],
  ["Q4", 400000, 29000],
];

function partA(
  total: [number, number, number] = [1500000, 112000, 112000],
): Text[] {
  const row = (
    y: number,
    paid: number,
    deducted: number,
    deposited: number,
  ): Text[] => [
    [288, y, money(paid)],
    [408, y, money(deducted)],
    [538, y, money(deposited)],
  ];
  return [
    ...header("A"),
    ...QUARTERS.flatMap(([q, paid, tax], i): Text[] => [
      [55, 368 - 15 * i, q],
      [136, 368 - 15 * i, `QXTEST${q}`],
      ...row(368 - 15 * i, paid, tax, tax),
    ]),
    [42, 308, "Total (Rs.)"],
    ...row(308, ...total),
    // The book-adjustment and challan tables have totals of their own.
    [27, 204, "Total (Rs.)"],
    [27, 150, "Total (Rs.)"],
    [154, 150, money(112000)],
  ];
}

interface Spec {
  id: string;
  marker: string;
  label: string[];
  cells?: [x: number, value: number][];
}

const row = (
  id: string,
  marker: string,
  label: string | string[],
  ...cells: [number, number][]
): Spec => ({ id, marker, label: [label].flat(), cells });

/** Old-regime figures chosen so every column holds a different number:
 * gross 1500000 + 50000 + 0 = 1550000
 * salaries 1550000 - 120000 - 52500 + 100000 = 1477500
 * GTI 1477500 - 200000 + 10000 = 1287500
 * VI-A 150000 + 50000 + 70000 + 25000 + 5000 + 10000 = 310000
 * total income 977500; tax 108000 + cess 4320 = 112320
 * net 112320 - 2000 - 320 = 110000 */
const ROWS: Spec[] = [
  row("17_1", "(a)", "Salary as per provisions contained in section 17(1)", [
    INNER,
    1500000,
  ]),
  row(
    "17_2",
    "(b)",
    [
      "Value of perquisites under section 17(2) (as per Form No. 12BA,",
      "wherever applicable)",
    ],
    [INNER, 50000],
  ),
  row(
    "17_3",
    "(c)",
    [
      "Profits in lieu of salary under section 17(3) (as per Form No.",
      "12BA, wherever applicable)",
    ],
    [INNER, 0],
  ),
  row("gross", "(d)", "Total", [OUTER, 1550000]),
  row(
    "otherEmployers",
    "(e)",
    "Reported total amount of salary received from other employer(s)",
    [OUTER, 100000],
  ),
  row("10_13A", "(e)", "House rent allowance under section 10(13A)", [
    INNER,
    120000,
  ]),
  row(
    "10_10AA",
    "(d)",
    ["Cash equivalent of leave salary encashment under section 10", "(10AA)"],
    [INNER, 0],
  ),
  row(
    "exempt",
    "(i)",
    [
      "Total amount of exemption claimed under section 10",
      "[2(a)+2(b)+2(c)+2(d)+2(e)+2(f)+2(h)]",
    ],
    [OUTER, 120000],
  ),
  row("16ia", "(a)", "Standard deduction under section 16(ia)", [INNER, 50000]),
  row("16ii", "(b)", "Entertainment allowance under section 16(ii)", [
    INNER,
    0,
  ]),
  row("16iii", "(c)", "Tax on employment under section 16(iii)", [INNER, 2500]),
  row(
    "16",
    "5.",
    "Total amount of deductions under section 16 [4(a)+4(b)+4(c)]",
    [OUTER, 52500],
  ),
  row("salaries", "6.", 'Income chargeable under the head "Salaries"', [
    OUTER,
    1477500,
  ]),
  row(
    "hp",
    "(a)",
    [
      "Income (or admissible loss) from house property reported by",
      "employee offered for TDS",
    ],
    [INNER, -200000],
  ),
  row("os", "(b)", "Income under the head Other Sources offered for TDS", [
    INNER,
    10000,
  ]),
  row("gti", "9.", "Gross total income (6+8)", [OUTER, 1287500]),
  row(
    "80C",
    "(a)",
    [
      "Deduction in respect of life insurance premia, contributions to",
      "provident fund etc. under section 80C",
    ],
    [INNER, 180000],
    [OUTER, 150000],
  ),
  row(
    "80CTotal",
    "(d)",
    "Total deduction under section 80C, 80CCC and 80CCD(1)",
    [INNER, 180000],
    [OUTER, 150000],
  ),
  row(
    "1B",
    "(e)",
    [
      "Deductions in respect of amount paid/deposited to notified",
      "pension scheme under section 80CCD (1B)",
    ],
    [INNER, 50000],
    [OUTER, 50000],
  ),
  row(
    "CCD2",
    "(f)",
    [
      "Deduction in respect of contribution by Employer to pension",
      "scheme under section 80CCD (2)",
    ],
    [INNER, 70000],
    [OUTER, 70000],
  ),
  row(
    "80D",
    "(g)",
    ["Deduction in respect of health insurance premia under section", "80D"],
    [INNER, 30000],
    [OUTER, 25000],
  ),
  row(
    "80G",
    "(k)",
    [
      "Total Deduction in respect of donations to certain funds,",
      "charitable institutions, etc. under section 80G",
    ],
    [390, 20000],
    [470, 10000],
    [OUTER, 5000],
  ),
  row(
    "80TTA",
    "(l)",
    [
      "Deduction in respect of interest on deposits in savings account",
      "under section 80TTA",
    ],
    [390, 12000],
    [470, 12000],
    [OUTER, 10000],
  ),
  row("via", "11.", "Aggregate of deductible amount under Chapter VI-A", [
    OUTER,
    310000,
  ]),
  row("totalIncome", "12.", "Total taxable income (9-11)", [OUTER, 977500]),
  row("tax", "13.", "Tax on total income", [OUTER, 108000]),
  row("rebate", "14.", "Rebate under section 87A, if applicable", [OUTER, 0]),
  row("surcharge", "15.", "Surcharge, wherever applicable", [OUTER, 0]),
  row("cess", "16.", "Health and education cess", [OUTER, 4320]),
  row("payable", "17.", "Tax payable (13+15+16-14)", [OUTER, 112320]),
  row("relief", "18.", "Less: Relief under section 89 (attach details)", [
    OUTER,
    2000,
  ]),
  row("tds12BAA", "19.", [
    "Less: Tax deducted at source as per Form No. 12BAA submitted",
    "under provisions of section 192(2B)",
  ]),
  row("tcs12BAA", "20.", [
    "Less: Tax collected at source as per Form No. 12BAA submitted",
    "under provisions of section 192(2B)",
  ]),
  row("net", "21.", "Net tax payable (17-18-19-20)", [OUTER, 110000]),
];

interface BOptions {
  /** New value for the last column of a row. */
  change?: Record<string, number>;
  /** Move a row's amounts off its centre by this many points. */
  shift?: Record<string, number>;
  period?: Period;
}

function partB(o: BOptions = {}): Text[][] {
  const pages: Text[][] = [
    [
      ...header("B", o.period),
      [53, 432, "Whether opting out of taxation u/s 115BAC(1A)?"],
      [27, 432, "A"],
      [455, 432, "Yes"],
    ],
  ];
  let y = 390;
  let page = pages[0] as Text[];
  for (const spec of ROWS) {
    if (y < 40) {
      page = [];
      pages.push(page);
      y = 780;
    }
    page.push([28, y, spec.marker]);
    const top = y + (spec.label.length - 1) * 6.3;
    for (const [i, line] of spec.label.entries()) {
      page.push([58, top - 12.6 * i, line]);
    }
    const cells = spec.cells ?? [];
    for (const [i, [x, value]] of cells.entries()) {
      const changed = i === cells.length - 1 ? o.change?.[spec.id] : undefined;
      page.push([x, y + (o.shift?.[spec.id] ?? 0), money(changed ?? value)]);
    }
    // One cell spans lines 19 and 20, between their centres.
    if (spec.id === "tds12BAA") page.push([OUTER, y - 14, money(320)]);
    y -= 28;
  }
  page.push([276, y, "Verification"], [27, y - 20, "1."]);
  return pages;
}

const full = (o: BOptions = {}) => pdf(partA(), ...partB(o));

describe("parseForm16", () => {
  it("reads Part A and Part B and proves them with every check", async () => {
    const r = await parseForm16(await full());

    // Only the section 10 rows this synthetic form leaves out.
    expect(r.warnings).toEqual(
      ["10_5", "10_10", "10_10A", "10_14"]
        .map((s) => `section${s}`)
        .concat("other")
        .map((k) => `Part B: exemptAllowances.${k} not found`),
    );
    expect(r.checks).toHaveLength(12);
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(r.partA).toMatchObject({
      certificateNo: "ZZTEST1",
      lastUpdatedOn: "03-Jun-2026",
      employerName: "EXAMPLE WIDGETS PRIVATE LIMITED",
      deductorTan: "ABCD12345E",
      deductorPan: "AAAFZ1234C",
      employeePan: "AAAPZ1234C",
      assessmentYear: "2026-27",
      periodFrom: "01-Apr-2025",
      periodTo: "31-Mar-2026",
      totals: {
        amountPaidCredited: 1500000,
        taxDeducted: 112000,
        taxDeposited: 112000,
      },
    });
    expect(r.partA?.quarters[0]).toEqual({
      quarter: "Q1",
      receiptNo: "QXTESTQ1",
      amountPaidCredited: 300000,
      taxDeducted: 25000,
      taxDeposited: 25000,
    });
    expect(r.partB).toMatchObject({
      optingOutOf115BAC: true,
      grossSalary: {
        section17_1: 1500000,
        section17_2: 50000,
        section17_3: 0,
        total: 1550000,
      },
      salaryFromOtherEmployers: 100000,
      exemptAllowances: {
        section10_5: null,
        section10_13A: 120000,
        section10_10AA: 0,
        total: 120000,
      },
      standardDeduction16ia: 50000,
      entertainmentAllowance16ii: 0,
      professionalTax16iii: 2500,
      totalDeductions16: 52500,
      incomeUnderSalaries: 1477500,
      housePropertyReported: -200000,
      otherSourcesReported: 10000,
      grossTotalIncome: 1287500,
      chapterVIATotal: 310000,
      totalIncome: 977500,
      taxOnTotalIncome: 108000,
      rebate87A: 0,
      surcharge: 0,
      cess: 4320,
      taxPayable: 112320,
      relief89: 2000,
      netTaxPayable: 110000,
    });
    expect(r.partB?.chapterVIA).toEqual({
      "80C": { gross: 180000, deductible: 150000 },
      "80C+80CCC+80CCD(1)": { gross: 180000, deductible: 150000 },
      "80CCD(1B)": { gross: 50000, deductible: 50000 },
      "80CCD(2)": { gross: 70000, deductible: 70000 },
      "80D": { gross: 30000, deductible: 25000 },
      "80G": { gross: 20000, deductible: 5000 },
      "80TTA": { gross: 12000, deductible: 10000 },
    });
    expect(r.forReconcile).toEqual({
      tan: "ABCD12345E",
      grossSalary: 1550000,
      tdsDeposited: 112000,
    });
  });

  it("reads a Part A on its own", async () => {
    const r = await parseForm16(await pdf(partA()));

    expect(r.partB).toBeNull();
    expect(r.partA?.totals.taxDeposited).toBe(112000);
    expect(r.forReconcile).toEqual({
      tan: "ABCD12345E",
      tdsDeposited: 112000,
    });
    expect(r.warnings.join()).toMatch(/no Part B/);
  });

  it("reads a Part B on its own, with no TDS to reconcile", async () => {
    const r = await parseForm16(await pdf(...partB()));

    expect(r.partA).toBeNull();
    expect(r.forReconcile).toBeNull();
    expect(r.partB?.header.deductorTan).toBe("ABCD12345E");
    expect(r.partB?.grossSalary.total).toBe(1550000);
    expect(r.warnings.join()).toMatch(/no Part A/);
  });

  it("nulls a Part A column whose quarters do not add up", async () => {
    const r = await parseForm16(await pdf(partA([1500000, 112000, 113000])));

    expect(r.checks).toContainEqual({
      name: "quarters add up to the total tax deposited",
      ok: false,
    });
    expect(r.partA?.totals).toEqual({
      amountPaidCredited: 1500000,
      taxDeducted: 112000,
      taxDeposited: null,
    });
    expect(r.partA?.quarters.map((q) => q.taxDeposited)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(r.forReconcile).toBeNull();
  });

  it.each([
    ["17_1", "17(1) + 17(2) + 17(3)", "grossSalary.total"],
    ["10_13A", "section 10 lines", "exemptAllowances.total"],
    ["16iii", "16(ia) + 16(ii)", "totalDeductions16"],
    ["salaries", "gross salary - exemptions", "incomeUnderSalaries"],
    ["os", "income under salaries +", "grossTotalIncome"],
    ["80D", "Chapter VI-A rows", "chapterVIATotal"],
    ["totalIncome", "gross total income - Chapter VI-A", "totalIncome"],
    ["cess", "tax + surcharge + cess", "taxPayable"],
    ["net", "tax payable - relief 89", "netTaxPayable"],
  ])("fails the check and nulls the figures when %s is off", async (...c) => {
    const [id, name, path] = c;
    const r = await parseForm16(await full({ change: { [id]: 999 } }));

    expect(r.checks.find((x) => x.name.startsWith(name))?.ok).toBe(false);
    const value = path
      .split(".")
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], r.partB);
    expect(value).toBeNull();
    expect(r.warnings.join()).toContain("failed");
  });

  it("allows the s.288A rounding of total income, and no more", async () => {
    // 977500 computed; s.288A rounds to the nearest Rs 10, so within Rs 5.
    const near = await parseForm16(
      await full({ change: { totalIncome: 977505 } }),
    );
    const far = await parseForm16(
      await full({ change: { totalIncome: 977510 } }),
    );

    expect(near.partB?.totalIncome).toBe(977505);
    expect(far.partB?.totalIncome).toBeNull();
  });

  it("returns null, not a neighbour's figure, for an amount off its row", async () => {
    const r = await parseForm16(await full({ shift: { "17_3": 12 } }));

    expect(r.partB?.grossSalary).toEqual({
      section17_1: 1500000,
      section17_2: 50000,
      section17_3: null,
      total: 1550000,
    });
    expect(r.warnings).toContain("Part B: grossSalary.section17_3 not found");
  });

  it("leaves Part B salary out when its period differs from Part A", async () => {
    const r = await parseForm16(
      await full({ period: { from: "01-Apr-2025", to: "26-Jul-2025" } }),
    );

    expect(r.forReconcile).toEqual({
      tan: "ABCD12345E",
      tdsDeposited: 112000,
    });
    expect(r.warnings.join()).toMatch(/differ in: periodTo/);
  });

  it.each([
    ["FORM NO. 16A", /Form 16A/],
    ["FORM No.12BA", /Form 12BA/],
    ["FORM NO. 130", /Form No\. 130.*not supported/],
    ["Salary slip for April", /no FORM NO\. 16/],
  ])("rejects a PDF headed %s", async (title, message) => {
    const data = await pdf([[250, 757, title]]);
    await expect(parseForm16(data)).rejects.toThrow(message);
  });

  it("rejects a PDF with no text layer", async () => {
    await expect(parseForm16(await pdf([]))).rejects.toThrow(/no text layer/);
  });

  it("rejects a file that is not a PDF", async () => {
    const data = new TextEncoder().encode("not a pdf");
    await expect(parseForm16(data)).rejects.toThrow(Form16Error);
  });
});

/** Synthetic one-page PDFs headed "FORM NO. 16A" under the standard security
 * handler (40-bit RC4, revision 2), by the password that opens each: the /O and
 * /U entries and the encrypted page content. Stored, because pdf-lib cannot
 * write an encrypted PDF. */
const ENCRYPTED = {
  AAAPZ01021990: {
    owner: "4184b4d4f22a13573333b913541707b022107e64595ca897517133ed109a4997",
    user: "bda4b293a624832e7fb65c2ec88b0f7ff54c18ea1f072bcba885f6fe46609ff0",
    content:
      "269249a77d1ab681e66c39e9a59ac9b23f5091e366d2e6329f4bea1217c009a23573cad4619373824973d254",
  },
  aaapz01021990: {
    owner: "8695e4d98e34babbec4a2596aadcbdbffb3c3ca2f2fc661eeaba2082b82134b3",
    user: "ba0f68420d2ae4705f9e021278bc505281a2b50ba818471530f73a5407385931",
    content:
      "819818a4dd03105cea01ee8d4b96399c27bbbef532211579e725783fe5d2cb9dbb5409eb88d749b85c5d5612",
  },
  AAAPZ1234C01021990: {
    owner: "74fe5fbec4c9922c56e39e50daac74cc96166bf8dc3d04ca722702266ab04782",
    user: "f212d5ea8ef665635f68c1bf677294cded943ef4cc83decc5b93ccae0c95454f",
    content:
      "ea540efdf388c92f7dcaa1b4e6f0b23fa98a0e849464e682620859d50a865d314d45192b9a8ab1c5febade1b",
  },
  aaapz1234c01021990: {
    owner: "9ee72069a7ea1b2f3ae69e51d9e9c0b9b23d591b18379c9db9396da95f6e7ab9",
    user: "3e675e44900e76e8f606f5009d4bc72cf4dbad89718c424722675a7ca6450ece",
    content:
      "00cdc49aef1c59e83f24cbe06f0af7e16fd884d2781aa8699ec482828f55f85b928ffe69fbc405eee86d7abb",
  },
  "234C01021990": {
    owner: "a541180589df9f0b887bb91958f7bf197600246d4c23d7038070d6024b7d6b32",
    user: "4122cb692289e3ba7c918de8cbb0617364a2e308a43ffc8e2ac7205f940be30f",
    content:
      "01122361e6f27d94f5a123624f32299aa723da094f91ff3b8b7955f49a6c40e828708f40d5b5030438ded393",
  },
  AAAPZ1234C: {
    owner: "afe223f2eae06eb00dc8cd49344dcf0a3571108eab707ece60d1cdf28c81ff03",
    user: "39c314649b75bed3e67b056148cf97efb020be1f9b4059e09c530cdca77e417a",
    content:
      "7abcb0812ff4efa30798372bddf28aa00ae123fb8adde7f58db7f03077e8eb9b025197667bd03e19d5eaed3a",
  },
  aaapz1234c: {
    owner: "10664e5c62cd1a02a64cd0d4b536478d7981bd8451b47ec0efe0a44312862e8e",
    user: "2e58b19763f1082e94a90c32fb0476f582fd8e5c720e413b819f2ec2805d4341",
    content:
      "eeca1fde76c50e19cd90f4d6449302ac64f5ec2ee375b377304a0756d56e184355b2be94e069f114f0bd84ec",
  },
  "employer-choice": {
    owner: "f117a849c6ee3cb3444d7104483c26047b77c018c72aad97a3961e969eaa52df",
    user: "804aafc7ab959ac3a8d69057f187c5a928de891ec15d5518ce46ca483f64e65c",
    content:
      "6c0ff7dc0adb7170bafdf7a02eede7766bf2d9a95564c001dfdc7ec743e74d3bb28ec9c2a65612ecd8dff71f",
  },
};

function encryptedPdf(password: keyof typeof ENCRYPTED): Uint8Array {
  const { owner, user, content: encrypted } = ENCRYPTED[password];
  const content = Buffer.from(encrypted, "hex");
  const id = "5f06b85e1619b2b8b56f7b758a0a310a";

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  const length = () => chunks.reduce((n, c) => n + c.length, 0);
  const object = (...body: (string | Buffer)[]) => {
    offsets.push(length());
    chunks.push(
      Buffer.from(`${offsets.length} 0 obj\n`),
      ...body.map((b) => Buffer.from(b)),
      Buffer.from("\nendobj\n"),
    );
  };
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
  );
  object(`<< /Length ${content.length} >>\nstream\n`, content, "\nendstream");
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  object(`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${owner}> /U <${user}> >>`);
  const xref = length();
  const entries = offsets
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join("");
  chunks.push(
    Buffer.from(
      `xref\n0 7\n0000000000 65535 f \n${entries}trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(chunks);
}

describe("parseForm16 on an encrypted PDF", () => {
  // The title proves the page was decrypted: it is read and named as a 16A.
  const opened = /Form 16A/;
  const pan = "AAAPZ1234C";
  const dob = "01-02-1990";

  it.each([
    "AAAPZ01021990",
    "aaapz01021990",
    "AAAPZ1234C01021990",
    "aaapz1234c01021990",
    "234C01021990",
    "AAAPZ1234C",
    "aaapz1234c",
  ] as const)("opens it from PAN and date of birth: %s", async (password) => {
    const data = encryptedPdf(password);
    await expect(parseForm16(data, { pan, dob })).rejects.toThrow(opened);
  });

  it("uses an explicit password over PAN and date of birth", async () => {
    const data = encryptedPdf("employer-choice");
    await expect(
      parseForm16(data, { password: "employer-choice", pan, dob }),
    ).rejects.toThrow(opened);
    await expect(
      parseForm16(data, { password: "wrong", pan, dob }),
    ).rejects.toThrow(/the password did not open/);
  });

  it("says who sets the password when nothing opens it", async () => {
    const data = encryptedPdf("employer-choice");
    await expect(parseForm16(data)).rejects.toThrow(/employer sets it/);
    const error = await parseForm16(data, { pan, dob }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/employer sets the password/);
    expect((error as Error).message).not.toContain(pan);
  });
});
