# CLAUDE.md

> Stacks on the workspace root `CLAUDE.md`, which loads by itself. Only what the code does not show.

Local-first MCP server for Indian income tax: a deterministic tax engine and document parsers as stdio tools. Public, on npm and the MCP registry as `itr-agent`, with a `.mcpb` Claude Desktop bundle on each GitHub release. FY 2025-26 (AY 2026-27) stays the default year until those returns are filed; `data/fy2026-27.json` covers tax year 2026-27 under the Income-tax Act 2025.

## Run and check

```sh
pnpm install
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm validate            # replays docs/validation.md against dist/, so build first
pnpm bundle              # build/itr-agent-<version>.mcpb
node scripts/demo.mjs    # the README demo session against dist/
pnpm site:build          # the website (site/) into dist-site/
pnpm official-docs       # every official document into official-docs/, with what changed since `checked`
pnpm official-docs:search 87A   # the page of a section, a rule or any words in them
```

CI runs lint, typecheck, test, build and validate on Linux and Windows, and checks the npm tarball and the bundle.

## Not visible in the code

- A release is a published GitHub release `vX.Y.Z`. `publish.yml` needs that version in `package.json`, in `server.json` twice (top level and `packages[0]`) and as a `CHANGELOG.md` heading, then publishes to npm by OIDC trusted publishing (no token), lists it on the MCP registry and attaches the bundle.
- The registry steps are `continue-on-error`, so a green run does not prove the listing: read the registry. `gh workflow run publish.yml` runs the checks without publishing; with `-f list_version=X.Y.Z` it lists a version that is already on npm.
- A bare E404 on npm's PUT means the trusted publisher link is missing, mismatched or allows only staged publishing. The workflow's own exchange step prints the reason.
- Generated, never hand-edited: `docs/validation.md` (from `scripts/validation-cases.json`, `pnpm validate --write`), `docs/diagrams/*.svg` (from the YAML specs beside them with orrery, see CONTRIBUTING.md), `docs/demo-*.svg` (from `scripts/demo.mjs --svg-data` with the svg-forge plugin) and `docs/readme/*.svg` (`python scripts/build_pictures.py`, which reads the rule pack, the source and two tests and stops when a figure it shows has changed).
- `docs/v0.2-spec.md` is a design spec with much still unbuilt, not a description of the product. Update its status table when an item lands.

## Gotchas

Engine:

- Every tax constant lives in the rule pack. `validatePack()` refuses a pack that lacks a section the engine reads, so a new field is required, not optional with a fallback in code.
- The 87A threshold tests total income in both regimes (the statute's first proviso says so). The opposite reading is a real practitioner position, so keep it encodable (`thresholdBasis`).
- Under the new regime the 87A rebate never offsets 111A or 112A tax. A mutation test in `tests/engine.test.ts` pins the 111A half.
- The senior and super-senior exemption is a slab set (`slabsSenior`, `slabsSuperSenior`), never a deduction from income, which would under-tax by a slab and mis-state total income.
- Surcharge marginal relief compares tax plus surcharge at the band threshold with the actual figure; comparing surcharge alone leaves the full amount just past a band edge. The 25% and 37% bands exclude 111A, 112, 112A and dividend income.
- A house-property loss needs its type. Self-occupied: the loss is the s.24(b) interest, capped in the old regime, nil in the new, and the excess is never carried forward. Let-out: no cap, set off to the s.71(3A) limit, the rest carried forward.
- `houses` is worked out per regime and reaches `compute_tax` as `letOut`, because the s.24(b) caps are already applied and `selfOccupied` would cap it twice.
- Deadlines `itr3_4_nonAudit` 2026-08-31, `revised` 2027-03-31 (Finance Act 2026) and `audit` 2026-11-21 (CBDT Circular 7/2026) look wrong and are right. Keep `deadlineCitations` in step with `deadlines`.
- The Rs 50 lakh ITR-1/ITR-4 limit leaves the s.112A gain out (CBDT rules 117 and 267, and the schemas allow a total income of 51,25,000), although Rule 12(1) has no such exception. The gain comes off before the rounding, in `itr-form.ts` and `filing-pack.ts` alike.
- "Today" for filing dates is Asia/Kolkata (`indiaToday`), never the machine's zone.
- When date-based capital-gains rules land (23-Jul-2024, 1-Apr-2023, 1-Oct-2024), keep the boundaries in the rule pack.

Return check and imports:

- The portal's page code refuses automated browsers it has not authorized (`navigator.webdriver`), and a return can be uploaded only with a registered software id and digest. So the product checks the portal's own Download JSON and never drives the portal or writes an upload file.
- `check_return` keeps its three results apart and says how many rules it tested. A rule goes in only with its number from the CBDT document; text that reads two ways is accepted both ways or left out.
- `data/official-sources.json` names the official document behind each figure; find it with `pnpm official-docs:search` before changing one. www.incometaxindia.gov.in refuses scripts (403), so the Acts, the Rules and the salary circulars are saved from a browser, and `uv run scripts/shrink_official_docs.py` takes the Acts and the Rules from 473 MB to 23 MB.
- `data/schemas/` is vendored as published. The AIS CSV layout has no known sample, so it is not parsed.
- A fund ISIN (`INF...`) does not say whether the fund is equity-oriented, so `classify_capital_gains` asks. The rate dates in Schedule FA come from secondary sources, and the output says so.
- Bundling (`build-mcpb.mjs`) can break what the npm build does not: run the unpacked `.mcpb` on a PDF and an .xlsx after a dependency change.
- `site/` may import only engine modules that take types from `rulepack.ts`; `rulepack.ts` itself reads the disk.

Tax year 2026-27:

- Engine notes still cite 1961 Act numbers; the pack's `statute` block maps them and its `note` is added to every result.
- Facts for later work that the pack does not carry: AIS is Form No. 168 (Rule 245, s.510); buyback goes back to capital gains (Finance Act 2026); ITR-1 admits two house properties and s.198 gains up to Rs 1,25,000 (Rule 164); Rule 164(14) keeps FY 2025-26 and earlier returns on that year's forms. With several employers, each issues Form No. 130 Parts A and B and any one issues Part C (Rule 215(2)), due 15 June. The HRA salary definition in Rule 279(2)(b) is the old Fourth Schedule one, so `daRetirement` stays.

Server and parsers:

- stdout is the MCP channel: log with `console.error` only.
- Form 26AS amounts are the last three cells of a row, read by position. Filtering for numeric cells lets one blank cell shift amount paid, TDS deducted and TDS deposited. TCS rows carry TANs like deductors, so they are split off by section (206C*).
- `readDocument` allows only the expected extensions and refuses dotfiles, because a prompt-injected client controls `path`.
- The model does no glue arithmetic: tools read files themselves and return totals. Interest and dividend groups are named by the caller, never auto-summed, because a bank can report the same interest as a TDS row and an SFT row.
- MCP SDK v2 ships as `@modelcontextprotocol/server`, `/client` and `/core`. `@modelcontextprotocol/sdk` stays on 1.x, so checking it alone shows no 2.x. Each `registerTool` inputSchema is `z.object(shape)`, the larger multi-field shapes are module-level consts, and a prompt with no arguments omits `argsSchema`.

## Rules here

- No network transport and no telemetry: local-only is the product.
- A tax constant changes only in `data/*.json`, with a CHANGELOG entry citing the source (Finance Act, CBDT circular or an incometax.gov.in page).
- A new tool gets `annotations: READ_ONLY`, zod-described inputs, `structuredContent` output, and disclaimers when it computes tax.
- Parsers collect `warnings[]` instead of throwing on layout surprises, and errors name the fix.
- Text output masks PAN; `structuredContent` does not, since later tools need it. So "local-only" describes this server, not the whole stack: the connected client sees the parsed contents. Say that plainly in docs.
- Never commit anything in `fixtures/` but its README: real 26AS and AIS files land there during manual checks.
