# Contributing

Thanks for considering a contribution. Tax software has a higher correctness bar than most OSS -- please read this before opening a PR.

## Setup

```bash
git clone https://github.com/Sagargupta16/itr-agent
cd itr-agent
pnpm install
pnpm test
```

## Ground rules

- **Tax constants live in `data/*.json` only, never in code.** Changing a constant requires a CHANGELOG entry citing the source (Finance Act section, CBDT circular, or incometax.gov.in page).
- **Every calculator change ships with a golden test** -- a worked example from a published source with the exact expected rupee amount, cited in a comment.
- **A rule that holds for any income goes in `tests/properties/`** -- tax never falls as income rises, the parts add up to the total, every rupee of a loss is accounted for. [fast-check](https://fast-check.dev) looks for made-up amounts that break it and prints the smallest one. These rules sit beside the golden tests and do not replace them: only a published figure shows that a rate or limit in the rule pack is right.
- **`pnpm validate` stays green.** It replays [`docs/validation.md`](docs/validation.md) against the built server. A new published case goes in `scripts/validation-cases.json` with its source, then `pnpm validate --write` regenerates the doc; never edit the doc by hand.
- **The LLM never does arithmetic.** Tools return numbers computed by pure functions over the rule pack.
- **stdout is the MCP channel.** All logging goes to stderr. One stray `console.log` breaks the protocol.
- **Local-only is the product.** PRs adding network transports, telemetry, or cloud calls will be declined.
- **Parsers are tolerant**: collect `warnings[]`, never throw on layout surprises; error messages must name the fix.
- Never commit real tax documents, PANs, or personal data. Anything checked in must be synthetic; `fixtures/` is gitignored precisely because it is the scratch directory where a real 26AS or AIS export lands while you check a parser locally.
- Conventional commits; `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm validate` must all pass (CI runs each of them on every push).

## Adding a fiscal year

New FY = new `data/fyYYYY-YY.json` pack + `availableYears()` update + golden tests for the changed rules. Engine code changes should be rare -- if a rule change needs code, consider whether the rule pack schema should grow instead.

`data/fy2026-27.json` is the model for a year under a different Act: its `statute` block (`act`, `sectionMap`, `note`, `forms`) tells `list_tax_years` and the result disclaimers which section numbers the notes cite. `validatePack()` refuses a pack that lacks the pack 1.6.0 keys (`houseProperty`, `lossCarryForward`, `fee234I`, `statute` and the 44AE fields) or the 1.7.0 keys `oldRegime.professionalTaxMax` and `capitalGains.securities` (the second is null for a year whose rules are not researched yet), so copy the newest pack and change figures, citing each one in `sources`.

## Checking the official documents again

`data/official-sources.json` lists every official document the packs rest on. To see whether the law or the forms moved since its `checked` date, run `pnpm official-docs`: it prints `CHANGED` for a document that is no longer the file the list was made from, then the new return files and notices on the portal. The Acts, the Rules and the circulars on salaries sit on a site that refuses scripts: open each link it prints, look at the date in the file name, and save a newer file from the browser. Then `uv run scripts/shrink_official_docs.py` takes the repeated pictures and fonts out of the large ones. `pnpm official-docs:search <words, section or rule>` finds the page to read. Read what is new, correct `data/*.json` with a CHANGELOG entry, and add the document to the list (title, year, date, link, what it settles, sha256 of the file as published, before shrinking). Move `checked` only after that reading. Do it before each filing season and after each Finance Act.

## Return schemas

`data/schemas/ay2026-27/` holds the department's ITR-1 to ITR-4 JSON schemas as published (whitespace removed), with their addresses and versions in `sources.json`. Replace them whole when the department publishes a new version; never edit them.

## Website

`site/` is the page at [sagargupta.online/itr-agent](https://sagargupta.online/itr-agent/). It imports the engine from `src/`, so it shows what the server computes. `pnpm site:build` writes it to `dist-site/`, and `pages.yml` deploys it from `main`.

## Diagrams

The README's architecture and filing-flow diagrams are rendered from the YAML specs in `docs/diagrams/` with [orrery](https://github.com/Sagargupta16/orrery). Edit the spec, not the SVG, then re-render both themes and commit the SVGs with it:

```bash
orrery render docs/diagrams/architecture.yaml -o docs/diagrams/architecture -f svg --theme both
```

`orrery review docs/diagrams/architecture.yaml --width 880` scores the result at README width; keep it passing.

## Reporting parse failures

For AIS/26AS/Form 16 parse issues: describe the document's structure (labels, section names) WITHOUT sharing the document itself. Never attach real tax documents to issues.
