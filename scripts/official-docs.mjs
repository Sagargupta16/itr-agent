// Fetches every official document the rule packs rest on into official-docs/
// (gitignored), each with its text beside it to search, and says what the
// department has changed or published since the list was last checked.
// Usage: pnpm official-docs
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractText, getDocumentProxy } from "unpdf";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "official-docs");
const PORTAL = "https://www.incometax.gov.in";
const RETURNS = `${PORTAL}/iec/foportal/downloads/income-tax-returns`;
const NEWS = `${PORTAL}/iec/foportal/latest-news`;
const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";

const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const list = readJson("data/official-sources.json");
const schemas = readJson("data/schemas/ay2026-27/sources.json");
const wanted = [
  ...list.documents.map((d) => ({ ...d, file: `${d.id}.pdf` })),
  ...Object.entries(schemas.forms).map(([form, s]) => ({
    title: `${form} return schema ${s.version}`,
    url: s.url,
    sha256: s.sha256,
    file: `${form.toLowerCase()}-schema.json`,
  })),
];

async function get(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function writeText(pdf, path) {
  const proxy = await getDocumentProxy(new Uint8Array(pdf), { verbosity: 0 });
  const { text } = await extractText(proxy);
  const pages = text.map((page, i) => `--- page ${i + 1} ---\n${page}`);
  writeFileSync(path.replace(/\.pdf$/, ".txt"), pages.join("\n"));
}

/** One line for the report, or an error line that fails the run. */
async function fetchOne(doc) {
  const path = join(OUT, doc.file);
  if (doc.byHand) {
    if (!existsSync(path))
      return `by hand  ${doc.title}\n         open ${doc.url}\n         and save it as official-docs/${doc.file}`;
    await writeText(readFileSync(path), path);
    return `on disk  ${doc.title}\n         not compared; for a newer copy open ${doc.page ?? doc.url}`;
  }
  const bytes = await get(doc.url);
  // A site can answer with an error page and status 200: keep the saved copy.
  if (path.endsWith(".json")) JSON.parse(bytes.toString("utf8"));
  else if (!bytes.subarray(0, 1024).includes("%PDF"))
    throw new Error("the answer is not a PDF");
  writeFileSync(path, bytes);
  if (path.endsWith(".pdf")) await writeText(bytes, path);
  const same = createHash("sha256").update(bytes).digest("hex") === doc.sha256;
  return `${same ? "same    " : "CHANGED "} ${doc.title}`;
}

const plain = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** ITR-1 to ITR-4 schemas and validation rules on the downloads page that the
 * lists do not name. */
async function newFiles() {
  const html = (await get(RETURNS)).toString("utf8");
  const known = new Set(wanted.map((d) => d.url));
  const urls = [...new Set(html.match(/\/iec\/foportal\/sites[^"]+/g) ?? [])]
    .map((path) => PORTAL + path)
    .filter((url) =>
      /ITR[-_ ]?[1-4][-_ ](20\d\d_Main|Validation)/i.test(
        decodeURIComponent(url),
      ),
    );
  if (urls.length === 0) throw new Error("no return files found on the page");
  return urls.filter((url) => !known.has(url));
}

/** Portal notices dated after the last check, newest first. */
async function newNotices() {
  const html = (await get(NEWS)).toString("utf8");
  const rows = html.split('class="up-date">').slice(1);
  const dated = rows.filter((row) => /\d{2}-\w{3}-\d{4}/.test(row));
  if (dated.length === 0) throw new Error("no dated notices on the page");
  return dated.flatMap((row) => {
    const [, day, month, year] = /(\d{2})-(\w{3})-(\d{4})/.exec(row);
    const number = String(MONTHS.indexOf(month) / 3 + 1).padStart(2, "0");
    const date = `${year}-${number}-${day}`;
    const text = plain(row.slice(row.indexOf("</div>"))).slice(0, 220);
    return date > list.checked ? [`${date}  ${text}`] : [];
  });
}

mkdirSync(OUT, { recursive: true });
let failed = false;
const attempt = (label, work) =>
  work.catch((error) => {
    failed = true;
    return `FAILED   ${label}: ${error.message}`;
  });

const lines = await Promise.all(
  wanted.map((doc) => attempt(doc.title, fetchOne(doc))),
);
console.log(lines.join("\n"));

const reports = [
  ["New ITR-1 to ITR-4 files on the portal", newFiles],
  [`Portal notices after ${list.checked}`, newNotices],
].map(([label, find]) =>
  attempt(
    label,
    find().then((found) =>
      [`${label}: ${found.length || "none"}`, ...found].join("\n  "),
    ),
  ),
);
for (const report of await Promise.all(reports)) console.log(`\n${report}`);
if (failed) process.exitCode = 1;
