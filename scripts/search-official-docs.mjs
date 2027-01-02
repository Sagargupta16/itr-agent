// Finds words, a section or a rule in the texts that pnpm official-docs saves.
// Usage: pnpm official-docs:search 87A
//        pnpm official-docs:search house rent allowance
//        pnpm official-docs:search 279 --in rules-2026 --all
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOWN = 4; // places per document without --all
const AROUND = 120; // characters shown on each side of a hit

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { in: { type: "string" }, all: { type: "boolean" } },
});
const query = positionals.join(" ").trim();
if (!query) {
  console.error(
    "usage: pnpm official-docs:search <words, section or rule> [--in <part of a file name>] [--all]",
  );
  process.exit(2);
}

const { documents } = JSON.parse(
  readFileSync(join(ROOT, "data/official-sources.json"), "utf8"),
);
const texts = documents
  .map((d) => ({ ...d, path: join(ROOT, "official-docs", `${d.id}.txt`) }))
  .filter((d) => d.id.includes(values.in ?? "") && existsSync(d.path))
  .map(({ id, title, path }) => ({
    id,
    title,
    pages: readFileSync(path, "utf8")
      .split(/^--- page \d+ ---$/m)
      .slice(1)
      .map((page) => page.trim()),
  }));
if (texts.length === 0) {
  console.error("no such text in official-docs/; run pnpm official-docs first");
  process.exit(2);
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const around = (page, at, length = 0) =>
  oneLine(page.slice(Math.max(0, at - AROUND), at + length + AROUND));
/** A word as printed: it may break after a hyphen, and it may go on. */
const printed = (word) =>
  `(?<!\\w)${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "-\\s*")}`;

/** A section or rule: where it starts, with its title, then where it is named.
 * 87A is not 187A or 87AB, and not a footnote ("87. Sub. for"). */
function bySection(number) {
  const whole = `${printed(number.toUpperCase())}(?!\\w)`;
  const start = new RegExp(
    `^(?:.*\\n)?\\[*${whole}\\.(?: |(?=[A-Z][a-z]))(?!(?:Subs?|Substituted|Ins|Inserted|Omitted)\\b)`,
    "m",
  );
  return (page) => {
    const at = start.exec(page);
    const named = [...page.matchAll(new RegExp(whole, "g"))].map((m) =>
      around(page, m.index, m[0].length),
    );
    return at
      ? [
          `STARTS HERE: ${oneLine(page.slice(at.index, at.index + 300))}`,
          ...named,
        ]
      : named;
  };
}
const asWritten = (words) => {
  const phrase = new RegExp(words.map(printed).join("\\s+"), "gi");
  return (page) =>
    [...page.matchAll(phrase)].map((m) => around(page, m.index, m[0].length));
};
/** Passages that hold all the words in any order, one per page. */
const together = (words) => {
  const each = words.map((word) => new RegExp(printed(word), "i"));
  return (page) =>
    [...page.matchAll(new RegExp(printed(words[0]), "gi"))]
      .map((m) => around(page, m.index))
      .filter((passage) => each.every((word) => word.test(passage)))
      .slice(0, 1);
};

const search = (find) =>
  texts
    .map(({ id, title, pages }) => ({
      id,
      title,
      hits: pages.flatMap((page, i) =>
        find(page).map((text) => `page ${i + 1}: ${text}`),
      ),
    }))
    .filter((d) => d.hits.length > 0);

const words = query.split(/\s+/);
let found = search(
  /^\d+[A-Z]*(-[A-Z]+)?$/i.test(query) ? bySection(query) : asWritten(words),
);
if (found.length === 0 && words.length > 1) {
  found = search(together(words));
  if (found.length > 0)
    console.log(`"${query}" is nowhere as written; its words together:\n`);
}
if (found.length === 0) {
  console.log(`"${query}" is not in the ${texts.length} documents searched`);
  process.exit(1);
}
for (const { id, title, hits } of found) {
  const starts = (hit) => / STARTS HERE: /.test(hit);
  const sorted = [...hits.filter(starts), ...hits.filter((h) => !starts(h))];
  const shown = values.all ? sorted : sorted.slice(0, SHOWN);
  console.log(`${title}\n  official-docs/${id}.pdf, ${hits.length} found`);
  for (const hit of shown) console.log(`  ${hit}`);
  if (hits.length > shown.length)
    console.log(`  ${hits.length - shown.length} more: --in ${id} --all`);
  console.log();
}
