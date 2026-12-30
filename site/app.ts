import pack2025 from "../data/fy2025-26.json";
import cases from "../scripts/validation-cases.json";
import { regimeBreakeven } from "../src/engine/breakeven.js";
import {
  type AgeBand,
  computeTax,
  type Regime,
  slabsFor,
} from "../src/engine/compute.js";
import type { RulePack } from "../src/engine/rulepack.js";

declare const __VERSION__: string;

const pack = pack2025 as unknown as RulePack;
const inr = (n: number) => `\u20B9${Math.round(n).toLocaleString("en-IN")}`;
const lakh = (n: number) => `${n / 100000}L`;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

/* ------------------------------------------------------------ calculator -- */

const fields = {
  salary: el<HTMLInputElement>("salary"),
  other: el<HTMLInputElement>("other"),
  deductions: el<HTMLInputElement>("deductions"),
};
const AGE_BANDS: Record<AgeBand, true> = {
  below60: true,
  senior: true,
  superSenior: true,
};
const age = el<HTMLSelectElement>("age");
for (const option of age.options) {
  if (!(option.value in AGE_BANDS)) throw new Error(`age: ${option.value}`);
}
const regimeButtons = [
  ...document.querySelectorAll<HTMLButtonElement>("[data-regime]"),
];
/** The regime whose working is shown; null follows the cheaper one. */
let picked: Regime | null = null;

const amount = (input: HTMLInputElement) =>
  Math.min(1e10, Number(input.value.replace(/\D/g, "")) || 0);

/** Regroup the digits (18,00,000) and keep the caret after the same digit. */
function format(input: HTMLInputElement): void {
  const caret = input.selectionStart ?? input.value.length;
  const digits = input.value.slice(0, caret).replace(/\D/g, "").length;
  input.value = input.value.replace(/\D/g, "")
    ? amount(input).toLocaleString("en-IN")
    : "";
  let at = 0;
  for (let seen = 0; at < input.value.length && seen < digits; at++) {
    if (/\d/.test(input.value[at] ?? "")) seen++;
  }
  input.setSelectionRange(at, at);
}

function render(): void {
  const input = {
    salaryIncome: amount(fields.salary),
    otherIncome: amount(fields.other),
    deductions: amount(fields.deductions),
    stcg111A: 0,
    ltcg112A: 0,
    ageBand: age.value as AgeBand,
  };
  const results = {
    new: computeTax({ ...input, regime: "new" }, pack),
    old: computeTax({ ...input, regime: "old" }, pack),
  };
  const { recommendedAtGiven, savings, additionalDeductionsNeeded } =
    regimeBreakeven(input, pack);
  const shown = picked ?? recommendedAtGiven;

  for (const button of regimeButtons) {
    const regime = button.dataset.regime as Regime;
    button.setAttribute("aria-pressed", String(regime === shown));
    button.classList.toggle(
      "best",
      savings > 0 && regime === recommendedAtGiven,
    );
    el(`tax-${regime}`).textContent = inr(results[regime].totalTax);
  }

  let verdict = "Both regimes cost the same.";
  if (savings > 0) {
    verdict = `The ${recommendedAtGiven} regime saves ${inr(savings)}.`;
    if (recommendedAtGiven === "new") {
      verdict +=
        additionalDeductionsNeeded === null
          ? " No amount of deductions changes that."
          : ` The old one catches up with ${inr(additionalDeductionsNeeded)} more in deductions.`;
    }
  }
  el("verdict").textContent = verdict;

  const r = results[shown];
  const slabs = slabsFor(shown, input.ageBand, pack);
  let from = 0;
  const rows = slabs.map((slab) => {
    const top = slab.upTo ?? Number.POSITIVE_INFINITY;
    const inside = Math.max(0, Math.min(r.taxableNormalIncome, top) - from);
    // The open-ended band has no width of its own: it fills once entered.
    const fill = Number.isFinite(top) ? inside / (top - from) : inside > 0;
    const label = Number.isFinite(top)
      ? `${lakh(from)} to ${lakh(top)}`
      : `Above ${lakh(from)}`;
    from = top;
    return {
      label,
      rate: slab.rate,
      fill: Number(fill),
      tax: inside * slab.rate,
    };
  });
  const ladder = el("ladder");
  while (ladder.children.length > rows.length) ladder.lastChild?.remove();
  rows.forEach((row, i) => {
    let li = ladder.children[i] as HTMLElement | undefined;
    if (!li) {
      li = document.createElement("li");
      li.innerHTML =
        '<span class="band"></span><span class="rate"></span><span class="bar"><i></i></span><span class="tax"></span>';
      ladder.append(li);
    }
    const [band, rate, , tax] = li.children;
    if (band) band.textContent = row.label;
    if (rate) rate.textContent = `${Math.round(row.rate * 100)}%`;
    if (tax) tax.textContent = inr(row.tax);
    li.style.setProperty("--fill", String(row.fill));
    li.classList.toggle("empty", row.fill === 0);
  });

  const lines: [string, number][] = [
    ["Taxable income", r.taxableNormalIncome],
    ["Tax by slab", r.slabTax],
    ["Rebate u/s 87A", -r.rebate87A],
    ["Surcharge", r.surcharge],
    ["Cess", r.cess],
    ["Total, rounded to ten", r.totalTax],
  ];
  el("receipt").replaceChildren(
    ...lines
      .filter(([label, v]) => v !== 0 || label.startsWith("T"))
      .map(([label, v]) => {
        const div = document.createElement("div");
        const dt = document.createElement("dt");
        const dd = document.createElement("dd");
        dt.textContent = label;
        dd.textContent = v < 0 ? `- ${inr(-v)}` : inr(v);
        div.append(dt, dd);
        return div;
      }),
  );
}

for (const input of Object.values(fields)) {
  format(input);
  input.addEventListener("input", () => {
    format(input);
    render();
  });
}
age.addEventListener("change", render);
for (const button of regimeButtons) {
  button.addEventListener("click", () => {
    picked = button.dataset.regime as Regime;
    render();
  });
}
render();

/* ----------------------------------------------------- published figures -- */

el("published").replaceChildren(
  ...cases.cases
    .filter((c) => c.source === "budget-speech")
    .map((c) => {
      const income = (c.args as { otherIncome: number }).otherIncome;
      const published = (c.expect as { taxBeforeSurcharge: number })
        .taxBeforeSurcharge;
      const computed = computeTax(
        {
          regime: "new",
          salaryIncome: 0,
          otherIncome: income,
          stcg111A: 0,
          ltcg112A: 0,
          deductions: 0,
          ageBand: "below60",
        },
        pack,
      ).taxBeforeSurcharge;
      const tr = document.createElement("tr");
      for (const cell of [inr(income), inr(published), inr(computed)]) {
        const td = document.createElement("td");
        td.textContent = cell;
        tr.append(td);
      }
      tr.classList.toggle("differs", published !== computed);
      return tr;
    }),
);

/* --------------------------------------------------------------- install -- */

const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
function select(tab: HTMLButtonElement): void {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    el(t.getAttribute("aria-controls") ?? "").hidden = !on;
  }
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => select(tab));
  tab.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const next = step && tabs[(i + step + tabs.length) % tabs.length];
    if (!next) return;
    select(next);
    next.focus();
  });
});

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-copy]",
)) {
  button.addEventListener("click", async () => {
    const text = el(button.dataset.copy ?? "").textContent?.trim() ?? "";
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Press Ctrl+C";
      getSelection()?.selectAllChildren(el(button.dataset.copy ?? ""));
    }
    setTimeout(() => {
      button.textContent = "Copy";
    }, 1600);
  });
}

el("version").textContent = `v${__VERSION__}`;

/* ---------------------------------------------------------------- reveal -- */

const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add("in");
      seen.unobserve(e.target);
    }
  },
  { rootMargin: "0px 0px -10% 0px" },
);
document.documentElement.classList.add("js");
for (const node of document.querySelectorAll("[data-reveal]")) {
  seen.observe(node);
}
for (const list of document.querySelectorAll(
  ".papers, .limits ul, #published",
)) {
  [...list.children].forEach((row, i) => {
    (row as HTMLElement).style.setProperty("--i", String(i));
  });
}
