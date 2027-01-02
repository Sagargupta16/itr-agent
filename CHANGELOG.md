# Changelog

All notable changes to this project will be documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [SemVer](https://semver.org/).

## [0.8.4] - 2027-01-02

No computed tax changes.

### Fixed

- `compute_hra` no longer says that rent receipts are needed only above Rs 3,000 a month of HRA. That waiver was last in CBDT Circular 29/2017 (FY 2017-18, para 5.3.9), for the employer's TDS only; the circulars on salaries since then, 1/2019 to 3/2025, leave it out. Every result now notes to keep receipts whatever the amount, and that an employer must ask for evidence once rent passes Rs 1,00,000 a year (Circular 24/2022, para 4.7.4). **Rule pack 1.7.2** drops `hra.warnings.receiptWaiverHraPerMonth` from both years

### Added

- `pnpm official-docs:search`: finds a section, a rule or words in the saved official documents, with the document and the page
- `scripts/shrink_official_docs.py`: takes the saved Acts and Rules from 473 MB to 23 MB. Each page carried its own copy of the watermark, the logo and the fonts; they are stored once, and a file is replaced only when all its pages have the same text and look the same
- `data/official-sources.json`: CBDT Circulars 29/2017, 24/2022 and 3/2025 on tax deduction from salaries, and the fingerprints of the Acts and the Rules as published

### Changed

- `pnpm official-docs` leaves the page headers and footers out of the texts, and no longer saves a second copy of the return schemas that `data/schemas/` holds

## [0.8.3] - 2027-01-02

The figures, dates, form names and section numbers in the rule packs were read again on 2 January 2027 against the official documents, now listed in `data/official-sources.json`. No rate, slab or limit was wrong; one due date had been extended and some citations were out of date. One figure was not found in an official document: the Rs 3,000 a month of HRA up to which no rent receipt is asked. No computed tax changes, and all 66 validation figures still match.

### Fixed

- `recommend_itr_form` tests the Rs 50,00,000 limit of ITR-1 and ITR-4 on the rounded total income without the s.112A gain, as the filing pack does. Before, a total income of Rs 50,50,000 with Rs 1,00,000 of it u/s 112A was sent to ITR-2; it is ITR-1. Source: CBDT validation rules for AY 2026-27, ITR-1 rule 117 and ITR-4 rule 267. Rule 12(1) of the Income-tax Rules, 1962 states the limit without that exception, so the result says so when the gain takes total income above Rs 50,00,000
- `recommend_itr_form` and `filing_pack` take the gain off before the s.288A rounding. Since 0.8.2 the filing pack did it after, so an income of exactly Rs 50,00,000 with a gain of Rs 1,00,005 was refused
- **Rule pack 1.7.1** `deadlines.audit` for FY 2025-26 is 2026-11-21, was 2026-10-31. Source: CBDT Circular 7/2026, which also moved the audit report to 21 October 2026
- **Rule pack 1.7.1** citations, no figure changed. The due dates cite the Table that the Finance Act, 2026 put into s.139(1) Explanation 2 (Sl. No. 3 and 4). The Rs 75,000 standard deduction cites the Finance (No. 2) Act, 2024, the slabs and surcharge the First Schedule of the Finance Act, 2026 (Part I-A, Paragraphs A and F). Loss under the head capital gains brought forward cites s.74(2), the goods-carriage amounts s.44AE(2)(i) and (ii), the turnover ceiling s.44AD Explanation (b)(ii). s.44ADA covers an individual or a firm, not an HUF. For tax year 2026-27 the wording of ss.22(2)(b), 58(11)(e), 134 and 408 follows the Act
- `filing_pack` gives ITR-3 deductions u/s 80TTA, 80TTB, 80U and 80CCH their item numbers on the notified form: 3(i), 3(ii), 3(iii) and 3(iv). Source: Notification 47/2026 and ITR-3 validation rule 679
- After 31 December 2026 `file_my_itr` and `tax_summary` say what is left: an updated return u/s 139(8A), which cannot claim or raise a refund and carries additional tax u/s 140B that no tool here works out. A return already filed can still be revised until 31 March 2027
- `check_return` holds two rules to the CBDT text. In ITR-4 both columns of 80DD and 80U must agree with their schedule (rules 248 and 249; one was enough before). In ITR-2 the deduction in Part B-TI is the lower of the Schedule VI-A total and the income left for it (rule 509; either passed before)
- `check_return` says under `notCompared` that Part A 139(8A), Part B-ATI and the additional tax u/s 140B of an updated return are not checked

### Added

- `data/official-sources.json`: the 21 official documents behind the rule packs and the return check, each with its date, link, fingerprint and what it settles. `list_tax_years` returns them with `documents: true`
- `pnpm official-docs`: saves those documents and the return schemas in `official-docs/` (not committed) with their text beside them, and reports any that changed, new ITR-1 to ITR-4 files on the portal and portal notices since the last check

### Changed

- `data/schemas/ay2026-27/`: the department's schemas of 1 January 2027 (ITR-1 1.2, ITR-2 1.3, ITR-3 1.2, ITR-4 1.2)

## [0.8.2] - 2027-01-02

Computed tax changes only for a return with capital gains and next to no other income, and only downwards. The rule pack is unchanged, and all 66 validation figures still match.

### Fixed

- `compute_tax`, and every tool that uses it, tests the s.87A rebate limit and the surcharge limits on total income after s.288A rounding. Before, when there was no normal income to absorb the rounding, they were tested on the unrounded amount. In the old regime, s.111A gains of Rs 5,00,001 to Rs 5,00,004 as the only income are a total income of Rs 5,00,000, so the Rs 12,500 rebate now applies and the tax is Rs 39,000, was Rs 52,000. Gains up to Rs 4 past a surcharge limit no longer show a surcharge, and the surcharge just past one is up to Rs 4 lower. Source: s.288A of the Income-tax Act, 1961 and s.516 of the Income-tax Act, 2025, under which the rounded amount "shall be deemed to be the total income". The CBDT validation rules for ITR-2 (AY 2026-27, V1.0) do the same: rule 506 rounds the total-income line, and rule 535 tests the Rs 5,00,000 limit on it
- The filing pack tests the Rs 50,00,000 limit of ITR-1 and ITR-4 on the same rounded figure, without the s.112A gain. Before, a total income of Rs 50,00,001 to 50,00,004 was refused and sent to another form. Source: CBDT validation rules for AY 2026-27, ITR-1 rule 117 and ITR-4 rule 267

### Added

- Property tests (`tests/properties/`) with fast-check: rules that hold for any income, which found the fault above

## [0.8.1] - 2027-01-01

Fixes only. No tool, input, output field or computed figure changes.

### Fixed

- `check_return` answers at once on a return with an overlong bank account number, loan account number or e-mail address, and lists the field as longer than allowed. Before, such a value could keep the server busy without end, because four patterns in the department's schemas backtrack. The check now uses short patterns that accept exactly the same values; the vendored schemas are unchanged
- `parse_form26as` no longer stalls on a very long blank line in the text export

### Security

- `parse_form26as` masks every PAN in its text output, also one inside a deductor's name. Before, only the taxpayer's PAN from the header was masked there
- The text output of every document tool also masks a PAN that follows a line break, a page break or an underscore. `structuredContent` still carries the full document, as documented

### Changed

- The workflows pin `pnpm/action-setup` to a commit

## [0.8.0] - 2026-12-30

Six new tools that read the papers a taxpayer has and check the return before it is submitted, a second prompt, and a website. Nothing signs in to the portal, types into it or submits. Computed tax for every earlier input is unchanged: all 66 validation figures still match.

Rule pack 1.7.0 requires a key that earlier packs lack, so a pre-1.7.0 pack no longer loads.

### Added

- **`check_return`**: checks an ITR-1 to ITR-4 JSON for AY 2026-27 downloaded from the portal. Three separate results: the department's JSON schema, the CBDT validation rules that can be tested from the return alone (141 of 349 for ITR-1, 268 of 790 for ITR-2, 328 of 1,086 for ITR-3, 143 of 424 for ITR-4), and the tax recomputed by this engine from the return's own income figures. Sources: the department's schemas, listed with their addresses in `data/schemas/ay2026-27/sources.json`, and its AY 2026-27 validation-rule documents, named in every result, both from the income tax returns downloads page on incometax.gov.in
- **`parse_prefill`**: reads the portal's pre-filled data JSON and lists where its sources disagree on salary, interest or dividend
- **`filing_pack`**: the figures in the order of the AY 2026-27 form, with schedule and item number
- **`parse_form16`**: Form 16 PDF, Part A and Part B, each figure checked against the form's own totals
- **`classify_capital_gains`**: Groww (stocks, mutual funds) and INDmoney (US stocks) workbooks sorted into the capital-gains heads, with quarterly totals and Schedule 112A rows. Funds the report does not describe and buyback lots are held back, not guessed
- **`build_schedule_fa`**: Schedule FA tables A2 and A3 from an INDmoney report or from given holdings and exchange rates
- **`portal_guide`** prompt: for a client that has its own browser tool. It compares the page the user has open with the filing pack; the user does everything on the portal
- **Website** (`site/`, GitHub Pages): an old-versus-new comparison that runs this engine in the visitor's browser
- **Rule pack 1.7.0** `capitalGains.securities` for FY 2025-26: long term after 12 months for listed securities and 24 months for other assets (s.2(42A)), 12.5% without indexation (s.112), both as amended by the Finance (No. 2) Act 2024; specified mutual funds acquired on or after 1 April 2023, and market-linked debentures, always short term (s.50AA); cost substituted by the 31 January 2018 value for shares held by that date (s.55(2)(ac)). Null for tax year 2026-27, whose return forms are not notified, so the capital-gains tool refuses that year
- **Rule pack 1.7.0** `oldRegime.professionalTaxMax`, Rs 5,000: the most the return accepts u/s 16(iii) (CBDT ITR-2 validation rule 37 for AY 2026-27), carried to tax year 2026-27 until its forms are notified

### Changed

- `file_my_itr` and `filing_checklist` use the new tools and end with a check of the portal's draft
- Runtime dependencies: `unpdf`, `read-excel-file` and `@cfworker/json-schema` are new
- The `.mcpb` build gives the bundle a `require`, which the .xlsx reader's CommonJS dependencies need

### Security

- The file-reading tools refuse network paths (`\\host\share`). On Windows, opening one connects to that host, which broke the promise that the server makes no network connection

### Not in this release

- The AIS CSV export: no sample of its layout was available
- F&O, commodity and other brokers' reports

## [0.7.0] - 2026-11-14

The six enhancements from the 2026-11-13 plan: four new tools (house property, presumptive income, loss set-off, a one-call "what do I owe"), a filing-status read from today's date, a tax year 2026-27 rule pack, and the move to the 2.x MCP SDK. Computed tax for every input that was valid before is unchanged: all 58 earlier validation figures still match, and `pnpm validate` now checks 24 cases and 66 figures. One reported figure changes: `compute_tax`'s house-property carry-forward when the loss is larger than the income it can be set off against (see Fixed).

Minor, not patch: four tools and a second rule pack are new, `compute_tax`, `compare_regimes` and `tax_summary` take new inputs and return new fields, `list_tax_years` returns `status` and `statutes`, the SDK package changed, and rule pack 1.6.0 requires keys that earlier packs lack (a pre-1.6.0 pack no longer loads).

### Added

- **`compute_house_property`**: income from house property per house from rent, municipal tax and home-loan interest. Annual value, the 30% standard deduction (s.24(a)), interest with the Rs 2 lakh self-occupied cap shared across self-occupied houses (Rs 30,000 for an older loan; nil under the new regime), pre-construction interest in five instalments, and houses past the two-house self-occupied limit treated as let out. Source: s.23(2), s.24(a), s.24(b) and its second proviso
- **`compute_presumptive_income`**: deemed profit under s.44AD (8%, 6% of digital receipts, up to Rs 2 crore, or Rs 3 crore where cash receipts are at most 5%), s.44ADA (50%, up to Rs 50 lakh, or Rs 75 lakh at the 5% cash limit) and s.44AE (Rs 1,000 per ton per month for a heavy goods vehicle, Rs 7,500 per month for any other, up to 10 vehicles). Reports eligibility, the working, and the income to report (the higher of deemed and declared). Source: s.44AD(1), s.44ADA(1), s.44AE(2) and its Explanation
- **`compute_loss_setoff`** ([#4](https://github.com/Sagargupta16/itr-agent/issues/4)): current-year and brought-forward losses applied in statutory order (s.70 within a head, s.71 across heads with the Rs 2 lakh house-property cap and no business loss against salary, then s.71B, s.72, s.73 and s.74 oldest first), each step with its section; income by head after set-off; what is carried forward and the last year it can be used (8 years for house property, business and capital losses, 4 for speculation); what expired; what s.80 forfeits on a late return; and Schedule CYLA, BFLA and CFL rows. `forComputeTax` goes into `compute_tax` or `tax_summary` field for field
- **`tax_summary`**: what is payable or refundable in one call. Tax from `compute_tax`, less TDS and TCS read from the Form 26AS file itself (creditable rows only), advance tax and self-assessment tax by date, s.234A, s.234B and s.234C interest with every month count taken from the dates, the s.234F fee when filed after the due date, and a net rounded under s.288B. It refuses a 26AS for a different assessment year than the `fy` asked for. A resident senior with no business or professional income is charged no s.234B or s.234C (s.207(2): no advance tax liability); for a senior without `presumptiveBusiness` the tool asks `businessIncome` rather than guess. The net rounds the magnitude, so a refund of 15 is 20 like a payable. This also closes the date-driven payment arrays that `docs/v0.2-spec.md` listed as not shipped
- `compute_tax`, `compare_regimes` and `tax_summary` take `houses` and `presumptiveBusiness` and fold the house-property head and the presumptive income into each regime in code.
- `compare_regimes` returns `breakeven`: the smallest old-regime deductions at which the old regime costs no more than the new one, and how many more than the ones passed (null when no amount gets there)
- `list_tax_years` takes an optional `asOf` and returns `status`, worked out from today's date in India: the phase for each ITR form group (on time, belated with the s.234F fee, or updated return only), days left, the belated window, the revised window with the s.234-I fee, and the next advance tax instalment of the current financial year. It also returns `statutes`: each year's Act, and for tax year 2026-27 the map from the 1961 section numbers the notes cite to the Income-tax Act 2025
- **Tax year 2026-27 rule pack** (`data/fy2026-27.json`, pack 1.6.0), under the Income-tax Act 2025 as amended by the Finance Act 2026 and the Income-tax Rules 2026. Figures are unchanged from FY 2025-26 except: eight HRA metros under Rule 279(1)(c) Table (Mumbai, Kolkata, Delhi, Chennai, Hyderabad, Pune, Ahmedabad, Bengaluru at 50%, any other place 40%), due dates in 2027 (31 July, 31 August for non-audit business, 31 October for audit, belated 2027-12-31, revised 2028-03-31), and the new form names (Form No. 130, Form No. 124, Form No. 31). Results for this year carry a disclaimer that the notes cite 1961 Act section numbers, with the map in `list_tax_years`. The default year stays 2025-26. Items carried over from 2025-26 until the tax year 2026-27 return forms are notified are listed in the pack's last `sources` entry: the ITR-1/ITR-4 income cap, the Schedule AL threshold, the agricultural income cap, the Rs 3,000 HRA rent-receipt waiver, the reconcile tolerances, and the 26AS section map (no 26AS successor layout was found). Source: the pack's `sources` list, which cites Income-tax Act 2025 ss.19, 21, 22, 58, 121, 123, 124, 126, 134, 153, 156, 196 to 198, 202, 263 and 428, the Finance Act 2026, and Income-tax Rules 2026 Rules 65, 205, 215, 269 and 279
- Rule pack 1.6.0 keys: `houseProperty`, `lossCarryForward`, the 44AE rates, `cashShareLimit` and `heavyVehicleAboveGrossWeightTons` under `itrEligibility.presumptive`, `lateFee234F.incomeThreshold`, `fee234I` and `statute`. Source for each is in the pack's `sources`: s.23(2), s.24(a), s.24(b), s.44AE(2), ss.70 to 74 and s.80, s.234F, and s.234-I as inserted by Finance Act 2026 s.16 with effect from 1 March 2026 (revised return beyond nine months: Rs 1,000 where total income does not exceed Rs 5 lakh, Rs 5,000 otherwise)
- Tests: 280 (was 173), including golden cases for each new tool and the tax year 2026-27 pack

### Changed

- **MCP SDK 2.x.** `@modelcontextprotocol/sdk` 1.32 is replaced by `@modelcontextprotocol/server` 2.4.0 (`pnpm list --prod` shows 5 packages: the server, its core package and zod), with `@modelcontextprotocol/client` 2.4.0 as a dev dependency for the tests and scripts. Tool `inputSchema` values are `z.object()`. `pnpm audit` is clean
- `file_my_itr` reads `list_tax_years` `status` first, asks per house for `houses`, passes `presumptiveBusiness`, runs `compute_loss_setoff` for step 5, quotes `breakeven` in step 7 and ends the money steps with `tax_summary`
- The s.234-I fee tiers are now in the pack (`fee234I`) and returned with `status`; before this the README said no primary source had been found
- `docs/v0.2-spec.md` status markers brought up to date: M2 and the 234A date input are marked shipped, HRA takes a city, and the date-driven payment arrays are marked shipped through `tax_summary`

### Fixed

- `compute_tax` set a house-property loss off up to the Rs 2 lakh cap whether or not there was that much income to absorb it, so a let-out loss of 3,30,000 with no other income reported 2,00,000 set off and only 1,30,000 carried forward. The set-off is now limited to the normal income there is (salary after the standard deduction plus other income) and the rest is carried forward under s.71B: 3,30,000 in that case. Tax was already right (income floors at nil); only the carry-forward figure changes. When gains could absorb the rest, the result points to `compute_loss_setoff`

### Removed

- The five runtime pnpm overrides (`hono`, `@hono/node-server`, `fast-uri`, `ip-address`, `qs`): those packages left the dependency tree with the old SDK
- The `createRequire` banner in the `.mcpb` build: it is no longer needed with the 2.x server
- Support for rule packs before 1.6.0: `validatePack()` rejects them, naming the missing keys

## [0.6.1] - 2026-11-13

Release workflow only. The npm package's code and rule pack are the same as 0.6.0; this version reaches npm with the next release.

v0.6.0 was the first version published from `publish.yml` (`+ itr-agent@0.6.0` with a SLSA provenance attestation, 2026-11-13), and the first on npm since 0.3.0. The run still went red: the provenance check asked for `itr-agent@0.6.0` before the registry's version endpoint had it and gave up after five tries in 75 seconds (E404 "No match found for version 0.6.0"; the attestation was there minutes later). That failure skipped the MCP registry steps, and re-running the job would only have failed `npm publish` on the existing version.

### Fixed

- The provenance check waits up to five minutes (20 tries, 15 seconds apart)
- The npm publish step skips a version that is already on npm, so a re-run of a release goes on to the checks and the MCP registry listing
- The MCP registry steps run whenever the npm publish step succeeded, instead of only when every step before them did

### Added

- `workflow_dispatch` input `list_version`: lists an already-published npm version on the MCP registry without cutting a release (the version must be on npm, and must look like 0.6.0). Used to list 0.6.0

### Changed

- README Install no longer says npm serves 0.3.0; CLAUDE.md records the first publish and the recovery path

## [0.6.0] - 2026-11-13

The fixes from a whole-repo audit on 2026-11-13. The main theme: the model no longer does glue arithmetic between tools. Computed tax for every input that was valid before is unchanged (the 58 validation figures still match); what changes is the house-property carry-forward, two inputs that are now required in a case that was wrong without them, and new optional inputs and outputs.

Minor, not patch: `compute_tax` and `compare_regimes` refuse a house-property loss without `housePropertyType`, `compute_interest_234` needs a 234B period one way or another, `compute_hra` periods need a city or `isMetro`, and rule pack 1.5.0 drops keys (a pre-1.5.0 pack no longer loads).

### Fixed

- **Self-occupied home-loan interest was reported as a loss carried forward.** Under the new regime, interest on a self-occupied house is not deductible at all (s.115BAC(2)(i); the incometax.gov.in new-vs-old regime FAQ: "Interest on borrowed capital for Self-occupied property is not allowed as a deduction"), yet 3 lakh of it came back as 3 lakh carried forward. Under the old regime, s.24(b) caps it at Rs 2 lakh, yet 3 lakh came back as 2 lakh set off plus 1 lakh carried forward. The new `housePropertyType` (`selfOccupied` or `letOut`) decides; the part above the cap is reported as `housePropertyLossDisallowed` with a note citing the section, and is never carried forward. The tax figure itself did not change in either case. The tools require the type whenever a loss is passed, because each default is wrong for one kind of filer; the engine defaults to `letOut`, the old behaviour, for direct callers. Source: s.24(b) second proviso, s.115BAC(2)(i), incometax.gov.in FAQ
- **reconcile_documents ran its notice checks on totals the model added up.** The AIS interest, dividend and salary figures had to be summed by the model from `parse_ais` rows, and the 26AS rows copied back into the arguments (about 11k tokens for 300 rows). `reconcile_documents` now takes `form26asPath` and `aisFile` and reads the files itself; `parse_ais` returns `totals` summed in code: every section/element/code group, and salary per employer TAN from section 192 TDS rows (not 192A, and not the Annexure-II salary that repeats it). Interest and dividend groups are named by the caller (`interestGroups`, `dividendGroups`), because a bank can report the same interest as a TDS row and again as an SFT row
- **234A and 234B month counts were worked out by the model.** `compute_interest_234` takes `filingDate` with `form` (or `dueDate`), `paidOrAssessedDate`, and a `date` on each self-assessment payment, and counts the months in code under Rule 119A(b), reading the pack's `partMonthIsFullMonth` and the `s234A`/`s234B` `fromDate` keys for the first time. The counts used are returned in `monthsUsed`. Month counts are still accepted, and passing both a count and the date for the same section is an error
- **HRA metro status was decided from a description written for one year.** `compute_hra` periods take `city`, matched against the fy's `hra.metroCities` (older names such as Bombay, Madras and Bangalore are understood), with the result in `notes`. FY 2025-26 still lists four metros, so Bengaluru and Pune are non-metro; a FY 2026-27 pack with eight will change the answer with no code edit. `isMetro` remains as the fallback
- **FY figures were hardcoded in tool descriptions and messages.** Caps, rates, ceilings and the metro list in the tool descriptions, the `file_my_itr` prompt, the `list_deductions` notes, the form picker's reasons, the reconcile remedies and the 234C safe-harbour text are now read from the rule pack. Found by sweeping every number in tool-facing text
- `pnpm audit` reported 9 advisories (8 moderate, 1 low) on hono, @hono/node-server and qs, which the 0.5.6 entry below had called clean. Overrides raised: hono `>=4.13.16` (resolves 4.13.18), new `@hono/node-server: '>=2.1.6 <3'` (2.1.8), qs `>=6.16.1` (6.17.1); `@modelcontextprotocol/sdk` 1.32.1 to 1.32.2. The stdio server imports none of the three; they back the SDK's HTTP transports. `pnpm audit` is clean
- A leftover Claude Code session worktree under `.claude/worktrees/` made local `pnpm lint` fail ("nested root configuration") and `pnpm test` run a stale copy of every test (302 instead of 151). Vitest now collects only `tests/**/*.test.ts` and biome force-ignores `**/.claude`. CI was never affected
- `publish.yml` no longer restores the pnpm cache in its release jobs: npm's trusted-publishing guide says never to cache in release builds, and a cache another workflow wrote should not feed what ships
- The CI and release checks handed the server's whole reply to `node -e` as one command-line argument. The longer tool descriptions took the `tools/list` reply from 25,014 to 30,014 bytes, and with its quotes escaped that passed the 32,767-character Windows limit: every windows-latest leg failed with "Argument list too long" (exit 126), reproduced locally in Git Bash. All five such steps now pipe the reply on stdin
- The `publish.yml` trusted-publisher check from 0.5.4 accepted only HTTP 200, but npm answers a successful OIDC exchange with 201 Created. Once the trusted publisher was configured on 2026-11-13, the check got `exchange HTTP 201` with a token and still failed the job, so the first release would have stopped before `npm publish`. Any 2xx carrying a token now passes; a 404 or a 2xx without a token still fails

### Added

- `recommend_itr_form`: `vehicles44AE`, checked against the pack's 44AE limit of 10 goods carriages (s.44AE, already in the pack and unread until now); an unknown count is named in `notes`
- `compute_tax`: `housePropertyLossDisallowed` and `notes`
- 22 tests (173 total): the four house-property cases with their statute, Rule 119A month counting including the part-month flag and impossible dates, the 44AE limit, the house-property type requirement through both tools, interest from dates and from a self-assessment payment date, HRA by city with an alias and a non-metro, `parse_ais` totals, reconcile from both files, and an unknown AIS group key. The self-occupied tests were mutation-checked: switching the branch off fails both

### Changed

- Rule pack 1.5.0. Removed, because nothing read them: `employerNps80CCD2.aggregateEmployerContributionCap` in both regimes (the s.17(2)(vii) Rs 7.5 lakh perquisite cap needs PF and superannuation inputs this engine does not take), `capitalGains.grandfatheringDate` / `rateChangeBoundary` / `debtSlabAcquisitionBoundary` (transaction-date rules are not split yet; they return with that feature), `advanceTax.interest234B_ratePerMonth` / `interest234C_ratePerMonth` (duplicates of `interest.ratePerMonth`), `tdsCorrectionWindow.yearsFrom2026` (the description carries it), and `oldRegime.hraMetros` (a second copy of `hra.metroCities`; `list_deductions` reads the one list). Added: `itrEligibility.presumptive.deemedProfit44AD` (8%), `deemedProfit44ADDigital` (6%) and `deemedProfit44ADA` (50%), source s.44AD(1) and s.44ADA(1); `deductionCaps.80D_preventiveCheckup` (Rs 5,000), source s.80D. `validatePack()` rejects a pack without the 1.5.0 keys
- `computeHra` reads `hra.regimes` instead of testing for the new regime in code
- The text copy of every tool result is compact JSON. The MCP spec asks for a text copy beside `structuredContent`; the indentation made it about a third larger (a 300-row AIS: 85,572 characters pretty, 57,353 compact)
- `file_my_itr` asks whether the house is self-occupied or let out, sends the files to `reconcile_documents`, and passes dates to the interest tool
- README: the Install note quotes the trusted-publisher check's own answer and points at the latest release's `.mcpb`; the roadmap marks this release v0.6 and moves the loss set-off engine, Form 16 PDF and broker parsers to v0.7

## [0.5.7] - 2026-11-02

Registry name only. No computed figure, tool input or tool output changes.

### Fixed

- The MCP Registry name is now `io.github.Sagargupta16/itr-agent` in `package.json` (`mcpName`) and `server.json`. The registry grants a GitHub Actions login `io.github.<repository owner>/*` with the owner exactly as GitHub spells it, and compares names case-sensitively, so the lowercase `io.github.sagargupta16/itr-agent` would have been refused at the registry step even once npm accepted the publish. orrery and bedrock-multi-model-mcp are listed under the same casing.

## [0.5.6] - 2026-10-24

Dependency security fixes. No computed figure, tool input or tool output changes; the 151-test suite and the 58 validation figures pass unchanged.

### Security

- Clears all 11 open Dependabot alerts (2 high, 6 moderate, 3 low); `pnpm audit` is clean again. Lockfile only for the runtime three, which the existing ranges and overrides already allowed:
  - fast-uri 3.1.8 -> 3.1.9 (via the MCP SDK > ajv): GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h and GHSA-333x-w4r6-6crp. ajv is the one of the three the server loads: `server/mcp.js` and `server/stdio.js` reach only ajv, ajv-formats, zod and zod-to-json-schema
  - body-parser 2.3.0 -> 2.4.0 (via the MCP SDK > express): GHSA-27r3-jxmh-p828 (high, DoS via trailing bytes after a compressed body). Pulls content-type 2.1.0
  - ip-address 10.7.3 -> 10.7.4 (via the MCP SDK > express-rate-limit): GHSA-rxp7-6hxx-x8q5
  - express and express-rate-limit back the SDK's HTTP transport, which this stdio-only server never imports, so body-parser and ip-address were installed but not reachable
- vite 8.1.3 -> 8.3.5 (dev-only, via Vitest): GHSA-587h-7wmj-h5pm (high), GHSA-r825-w8mm-5pxw, GHSA-698v-4r3x-3vcv, GHSA-rq7h-c2jc-7f22 and GHSA-9jrq-w75r-8gcw. Vitest takes vite as an auto-installed peer, which `pnpm update` leaves alone, so `pnpm-workspace.yaml` gains an eighth override, `vite: '>=8.1.6 <9'`, capped inside Vitest's declared `^8`. rolldown 1.2.15 and lightningcss 1.33.0 move with it

## [0.5.5] - 2026-10-24

Diagrams only. No computed figure, tool input or tool output changes.

### Changed

- `docs/diagrams/`: both figures re-rendered with orrery 0.12.0, which draws icon tiles at 64px instead of 48px. With the bigger tiles the old architecture layout grew to 1111 x 2131px with incometax.gov.in alone in the bottom corner, so `architecture.yaml` now sets `layout.spacing: compact`, puts the MCP client beside you (`align: you`) and the portal above your machine (`rank: first`): 947 x 1759px, the "you press submit" arrow is one short dashed hop, and it scores 96.2 at `orrery review --width 880` with node labels at 12px. No node or edge changed. `filing-flow.yaml` is re-rendered as it was: 1012 x 1212px, 97.1

## [0.5.4] - 2026-10-20

Release-path diagnostics. No computed figure, tool input or tool output changes; the 151-test suite and the 58 validation figures pass unchanged.

The v0.5.3 release (2026-10-20) attached the `.mcpb` bundle, so the one-click Claude Desktop install exists from that release on, but `npm publish` was refused with the same E404 as v0.5.1, after the trusted publisher had been configured on npmjs.com, and a rerun of the job failed identically. npm's CLI performs the OIDC token exchange itself and, when the registry refuses, logs the reason only at verbose level before falling back to the bare 404 (`lib/utils/oidc.js` in npm/cli). npm's docs name a second way to reach that 404 with a configured publisher: allowed actions limited to `npm stage publish`.

### Added

- `publish.yml` step "Check the npmjs.com trusted publisher link", before `npm publish`: fetches the GitHub id-token with the `npm:registry.npmjs.org` audience, prints the claims npm matches (repository, workflow_ref, environment, ref, event), calls `POST /-/npm/v1/oidc/token/exchange/package/itr-agent` and prints the HTTP status and body with any token redacted. A refusal now fails the job with the registry's own message. The workflow also accepts `workflow_dispatch`, which runs every check including this one and publishes nothing: the version-tag check, `npm publish`, the provenance check, the registry listing and the bundle job are gated on the release event

### Changed

- README Install: the v0.5.3 release carries the `.mcpb`, so the one-click install is the way to get 0.5.x while npm is still 0.3.0
- CLAUDE.md gotcha on the E404 names all three causes npm folds into it and points at the diagnostic step

## [0.5.3] - 2026-10-20

Docs and diagrams. No computed figure, tool input or tool output changes; the 151-test suite and the 58 validation figures pass unchanged.

Like 0.5.1 and 0.5.2, this version is cut before any publish has reached npm: there is no v0.5.2 release (so no `.mcpb` on any release yet), npm `latest` is 0.3.0 (checked 2026-10-20), and registry.modelcontextprotocol.io has no `io.github.sagargupta16/itr-agent` entry. The repo holds no npm token, so the only route is the npmjs.com trusted-publisher link for `publish.yml`; once it exists, the v0.5.3 release ships everything since 0.3.0.

### Added

- `docs/diagrams/`: two [orrery](https://github.com/Sagargupta16/orrery) specs with their light and dark SVG renders. `architecture.yaml` draws the one-process layout (you, the MCP client, the stdio transport, the tool surface, `src/engine`, `src/parsers`, the rule pack, your exports on disk, and the portal outside the tool). `filing-flow.yaml` draws `file_my_itr` as eight numbered steps from your first answer to the submit button. Both pass `orrery review --width 880`, the width GitHub gives a README, with node labels at 10px or more; the first left-to-right drafts measured 2444px and 3468px wide (labels at 4.7px and 3.3px) and were redrawn top-down. The SVGs animate: packets travel the edges and the numbered steps play in order
- README embeds both (`<picture>` with a dark-scheme source): the architecture one replaces the mermaid sketch, the filing-flow one sits under the nine-step list in The agent. CONTRIBUTING and CLAUDE.md say to edit the YAML and re-render both themes, never the SVG

### Changed

- README Install opens with what `npx -y itr-agent` installs today: while the npm badge reads 0.3.0 it is the July 2026 engine without the 0.4.0 and 0.5.0 fixes, and no release carries the `.mcpb` yet. The one-click section and the roadmap say "from v0.5.3" instead of "from v0.5.2", and the v0.4 roadmap line no longer counts the OIDC publish as done
- CLAUDE.md's FY 2026-27 note carries the Income-tax Rules 2026 [G.S.R. 198(E), 20-3-2026] rule numbers, read from the official PDF on incometaxindia.gov.in: Rule 279(1)(c) for the eight HRA metros at 50%, Rule 215 for Form No. 130 (Form 16), Rule 205 for Form No. 124 (Form 12BB), Rule 65 for Form No. 31 (Form 10BA, s.134), Rule 245 for Form No. 168 (AIS), Rule 269 as the verbatim successor of Rule 119A, Rule 164 for the ITR-1 conditions, and Rule 164(14) as the savings clause that keeps FY 2025-26 returns on this year's forms. The Rules carry no slab, rebate, surcharge or cess figure, and no 26AS successor rule was found in them. README's Year-parameterized bullet cites Rules 215, 279 and 164(14) the same way
- CONTRIBUTING lists `pnpm validate` beside the other three gates and no longer writes them as one `&&` chain (PowerShell 5.1 has no `&&`), and gains a Diagrams section
- `docs/v0.2-spec.md` status line dated 2026-10-20; nothing in its table moved

## [0.5.2] - 2026-10-18

A release-path fix plus three additions that let someone check the engine without reading it. No computed figure, tool input or tool output changes; the 151-test suite passes unchanged.

The v0.5.1 release run on 2026-10-18 did not reach npm. `npm publish` signed the provenance statement and then got E404 on the PUT to registry.npmjs.org, which is how npm reports a missing publish permission, so the trusted-publisher link on npmjs.com (or a token) still has to be set up and `latest` is still 0.3.0. The MCP registry steps never ran because they come after the publish. The same run printed a second problem, fixed here.

### Fixed

- `bin` in package.json is `dist/index.js`, without the leading `./`. npm 11 rewrites the manifest at publish time, and the v0.5.1 run printed `"bin[itr-agent]" script name dist/index.js was invalid and removed` for the old value; the `bin` entry is what `npx itr-agent` runs. `npm publish --dry-run` printed the same warning locally with the old value and prints nothing with the new one. CI's package job now fails on any "auto-corrected" line from a publish dry run, because the tarball install test cannot see this: the packed package.json keeps its own copy of the entry

### Added

- **Validation table**: [`docs/validation.md`](docs/validation.md), generated by `pnpm validate --write` from `scripts/validation-cases.json`. 20 cases and 58 figures, each run through the built server over stdio and compared with its source. Nine cases are the Budget Speech 2025-26 table (Annexure to Part-B, printed page 47) at 8, 9, 10, 11, 12, 16, 20, 24 and 50 lakh: slab tax, rebate and tax after rebate. Eleven are worked by hand from the statute with the arithmetic shown: 87A marginal relief at 12.10 lakh and just past its crossover, 12.75 lakh of salary, LTCG that costs the rebate and the rebate never offsetting 112A tax, the old regime below 60, senior and at 5 lakh, and the 10% surcharge at 60 lakh and its marginal relief at 51 lakh. All 58 match. CI runs `pnpm validate` on every matrix leg and fails on a mismatch or a stale table. The e-Filing portal's own calculator answered an automated browser with "Permission Denied!!", so no row compares against it
- **`.mcpb` Claude Desktop bundle**: `pnpm bundle` builds `build/itr-agent-<version>.mcpb` with every dependency inlined into one server file (no npm install step), a manifest generated from package.json plus the server's own `tools/list` and `prompts/list` (12 tools, the `file_my_itr` prompt), validated with `@anthropic-ai/mcpb` 2.1.2. The script stages the bundle outside the repo and computes 1,09,200 from it before packing; packed size 263.8 kB. A new CI job unpacks it into the runner's temp dir and repeats that check, and a new `bundle` job in `publish.yml` attaches the `.mcpb` and its `.sha256` to each GitHub release. The mcpb CLI runs through a pinned `pnpm dlx` instead of a devDependency: adding it pulled 429 lockfile lines and three `pnpm audit` findings (two high) through its interactive `init` prompts, which this repo never uses. `pnpm dlx` still downloads that same tree at build time, unpinned below the top-level version and outside `pnpm audit`, so the release `bundle` job checks out with `persist-credentials: false` and its write token never sits in `.git/config` while that code runs
- **README demo**: `docs/demo-dark.svg` / `docs/demo-light.svg`, a terminal animation of five tool calls (form pick, regime comparison, the 87A edge with and without LTCG, an advance-tax plan). `scripts/demo.mjs` makes the calls against the built server and writes the animation's input, so every figure in it is one that run printed

## [0.5.1] - 2026-10-18

A dependency and hygiene release. No computed figure, tool input or tool output changes; the 151-test suite passes unchanged.

Note for whoever cuts the release: npm's `latest` for `itr-agent` is still 0.3.0 (checked 2026-10-18), because neither 0.4.0 nor 0.5.0 was ever tagged as a GitHub release, and `publish.yml` only fires on `release: published`. So `npx -y itr-agent` still serves the pre-0.4.0 engine (including the s.87A over-rebate that 0.5.0 fixed), and the server is still absent from registry.modelcontextprotocol.io. Publishing the `v0.5.1` release ships everything since 0.3.0 and runs the registry step.

### Security

- `@modelcontextprotocol/sdk` 1.30.0 -> 1.32.1, clearing GHSA-6qxp-vccf-f47h (high; affects `>=1.12.0 <1.31.0`): the SDK's OAuth client could send credentials to an authorization server chosen by the MCP server. itr-agent runs only the stdio server side and never the OAuth client, so it was not reachable here, but `pnpm audit` flagged it and it is a runtime dependency. `pnpm audit` is clean again
- CI workflow sets `permissions: contents: read` at the top level. Neither job writes to the repo, and CodeQL's `actions/missing-workflow-permissions` (code scanning alerts #1 and #2) flagged both jobs for inheriting the default token scope

### Changed

- Dependencies to their latest stable releases: zod 4.6.7, Biome 2.5.15 (schema URL in `biome.json` follows), @types/node 26.6.5, and two majors, tsup 9.0.0 and Vitest 5.0.5. Lint, both typecheck configs, the full test suite and the build pass on all of them, and the stdio smoke test still returns 1,09,200 for 15 lakh of other income
- The `esbuild >=0.28.1` override is gone: it existed because tsup 8 pinned `^0.27.0`, below the GHSA-g7r4-m6w7-qqqr fix, and tsup 9 declares `^0.28.2` itself. The other seven security overrides stay
- `minimumReleaseAgeExclude` refreshed to the newly resolved versions (now including `tsup@9.0.0`; Vitest 5 resolves only `@vitest/mocker` and `@vitest/spy` as separate packages)
- README: an Architecture section with a mermaid diagram of the three layers (stdio transport, MCP tool surface, pure engine + parsers over the rule pack) and a table of the design decisions behind them; the from-source install is one command per line so it also runs in Windows PowerShell 5.1, which has no `&&`
- CLAUDE.md: the "SDK v2 has NOT shipped" note was wrong. v2 shipped on 2026-07-27 as split packages (`@modelcontextprotocol/server` is at 2.3.1); `@modelcontextprotocol/sdk` stays on the 1.x line, which is why its `latest` never showed a 2.x

## [0.5.0] - 2026-09-10

A correctness release driven by a line-by-line review of every source file and a fact-check of every statutory constant against primary sources (Finance Acts 2025 and 2026, CBDT Notification 45/2026, the incometaxindia.gov.in section texts, the notified AY 2026-27 forms). The fact-check overturned two of the review's own findings: the pack's 31 August due date for non-audit ITR-3/ITR-4 and its 31 March revised-return date are both correct under Finance Act 2026, so they stay and now carry citations. It also confirmed three defects the review had only suspected.

Minor, not patch: computed output changes for anyone with 111A/112A gains under the new regime (the s.87A threshold), `parse_form26as` output gains fields and stops summing TCS into TDS, and every tool grows optional inputs.

### Fixed

- **s.87A (new regime) tests TOTAL income, not slab-rate income.** The first proviso to s.87A says "where the total income does not exceed twelve lakh rupees" in clause (a) and measures the clause (b) marginal relief from total income too; the second proviso (Finance Act 2025) caps the rebate at tax computed at s.115BAC(1A) rates. Pack 1.3.0 tested normal income only, so a filer with 12 lakh of salary and any equity gains was rebated Rs 60,000 the statute does not give them. The published FY 2025-26 worked example (net salary 12,00,000 + LTCG 1,25,000 = total 13,25,000, rebate nil, tax 62,400) now pins the engine. The cap on the rebate (never against 111A/112A tax) is unchanged and still mutation-tested. `compute_tax` adds a disclaimer naming the reading whenever gains are present under the new regime; a pack may still encode the contrary reading via `thresholdBasis: "normalIncome"`, and a test proves that path works. Source: incometaxindia.gov.in s.87A text; Finance Act 2025 s.20
- **ITR-1/ITR-4 admit TWO house properties for AY 2026-27.** The notified ITR-1 (CBDT Notification 45/2026, 30 March 2026) reads "two house properties"; the engine ruled out anyone with more than one. The limit is now `itrEligibility.maxHouseProperties` in the pack
- **`parse_form26as` summed TCS into TDS.** The part-header reset did not help: TCS collectors carry TANs exactly as deductors do, so a Part VI (TCS) block re-established a "deductor" and its 206C* rows landed in `tdsEntries` and `totalTdsDeposited`. TCS is a separate credit in Schedule TCS. Rows whose section begins 206C now go to `tcsEntries` with their own `totalTcsDeposited`, and `reconcile_documents` ignores any 206C* row a caller passes in the TDS list. The file's part map was also wrong (Part II is Form 15G/15H TDS, not TCS; SFT and challan data moved to AIS years ago) and is rewritten
- **`parse_form26as` ignored the booking status.** Rows marked U (unmatched), P (provisional) or O (overbooked) were summed as creditable. CPC credits only status F. Every row now carries `status`, the parser reports `creditableTdsDeposited` (F rows only) beside the raw total and warns when non-F rows exist, and `reconcile_documents` gained check M2 (the spec's long-listed "U/O booking status" check) plus an H1 that measures the claim against the creditable total
- **Reconcile H1 raised a HIGH over-claim finding for 40 paise.** 26AS carries paise and the return schedule takes whole rupees, so 15,001 claimed against 15,000.60 deposited was reported as an excess claim. H1 now honours the same Rs 10 pass tier as every other check
- **TDS correction-window remedy text was stale.** "6 years" was the Finance (No.2) Act 2024 rule; s.397(3)(f) of the Income-tax Act 2025 cuts it to 2 years from 1 April 2026. The text now comes from `tdsCorrectionWindow` in the pack
- Schedule AL in `filing_checklist` said "income > Rs 50L"; the threshold has been Rs 1 crore since the AY 2025-26 forms. Now `itrEligibility.scheduleALIncomeThreshold`
- The lottery/gaming disqualifier read "outside ITR-1" even when pushed as an ITR-4 rule
- The 234B note claimed the principal was "reduced by N self-assessment payment(s)" even when every payment fell after the interest window and changed nothing
- Reconcile M3 hardcoded `medium` while every sibling check derived severity from the tolerance tier
- `McpServer` advertised version 0.3.0 while the package was 0.4.0. The version is now read from package.json
- The 26AS text mirror masked PAN as `ABCXXXXXF` (9 characters) while the AIS mirror produced `ABCXXXXXXF` (10). One `maskPan` now serves both
- s.288A rounding was applied to the normal head only; the statute rounds total income. The total (all heads) is now rounded and the odd rupees absorbed by the normal head, so reported gains stay at the broker's figure
- `NUMERIC_RE` accepted unbalanced accounting parentheses (`(1,000.00` and `-(100)`); `PART_HEADER_RE` matched a deductor named "PART B TRADERS" mid-row and reset the context. Both tightened, both tested
- `package.json` `main` pointed at the stdio bootstrap, so `import "itr-agent"` started a server. Removed; this is a bin-only package
- `schedule_advance_tax.paidSoFar`, every `reconcile_documents` figure and `recommend_itr_form.houseProperties` lacked the rupee ceiling (or, for house count, had a ceiling of 1e12). All bounded

### Added

- `compute_tax` / `compare_regimes`: `employerNps80CCD2` (+ `governmentEmployer`). s.80CCD(2) is the one Chapter VI-A deduction s.115BAC(2) keeps, so it reduces income in BOTH regimes, capped at 14% of salary under the new regime and 10% private / 14% government under the old. README's own example prompt ("18L CTC with 50K NPS through my employer") could not previously be modelled and skewed `compare_regimes` toward the old regime. Source: s.80CCD(2) as amended by Finance (No.2) Act 2024
- `compute_tax` / `compare_regimes`: `housePropertyLoss`. Old regime: set off against other heads up to Rs 2 lakh (s.71(3A)), the excess reported as carried forward (s.71B). New regime: no inter-head set-off at all (s.115BAC(2)(ii)(b)), the whole loss reported as carried forward. Output gains `housePropertyLossSetOff`, `housePropertyLossCarriedForward`, `employerNps80CCD2Allowed` and `totalIncome`
- `recommend_itr_form`: `presumptiveScheme`, `presumptiveTurnover`, `cashReceiptsWithin5Pct`, `hasNonPresumptiveBusiness`, `tds194N`. The 44AD (Rs 2 crore / 3 crore) and 44ADA (Rs 50 lakh / 75 lakh) ceilings are enforced when the turnover is supplied and named as unchecked when it is not; presumptive plus non-presumptive business forces ITR-3; s.194N TDS bars ITR-1 (but not ITR-4). Output gains `dueDateCitation` and `revisedDeadline`
- `filing_checklist` and `recommend_itr_form` return the statutory basis for every deadline (`deadlineCitations` in the pack) and note the Finance Act 2026 s.139(5) window: revised returns to 31 March 2027, with the new s.234I fee for revisions after 31 December 2026. `list_tax_years` returns `deadlineCitations` too
- `compute_hra`: `periods` is optional when `eightyGG` is supplied, so an 80GG-only caller no longer invents a dummy HRA period. Calling with neither is a named error
- `compute_interest_234`: `taxOutstandingFor234A` (the misspelt `taxOutstandingForms234A` is still accepted, marked deprecated)
- `parse_form26as` / `parse_ais` refuse dotfiles and any extension outside `.txt` (26AS) or `.json`/`.txt` (AIS). `path` was an arbitrary-file-read for a prompt-injected client; SECURITY.md lists it as in scope
- Rule pack 1.4.0: `newRegime.employerNps80CCD2`, `oldRegime.employerNps80CCD2`, `deadlineCitations`, `deadlines.revisedWithoutFee234I`, `itrEligibility.{maxHouseProperties, scheduleALIncomeThreshold, presumptive}`, `tdsCorrectionWindow`; `newRegime.rebate87A.thresholdBasis` flipped to `totalIncome`. `validatePack()` rejects a pre-1.4.0 pack
- 30 new tests (151 total): the s.87A total-income cases on both sides of the threshold plus the contrary-pack path, s.288A on total income, 80CCD(2) caps in both regimes, house-property loss in both regimes, two/three house properties, s.194N, 44AD and 44ADA ceilings with and without the digital-receipts uplift, the missing-turnover note, mixed presumptive business, deadline citations, Schedule AL, TCS separation, booking status, the PART-in-a-name case, balanced/unbalanced parentheses, H1 paise, H1-vs-creditable + M2, TCS rows ignored by reconcile, the 234B note, the server version, the extension allow-list, 80GG-only HRA, the 234A alias, and the README NPS example through `compare_regimes`

### Changed

- README: the "Filing after the due date" section no longer hedges on the 31 August and 31 March dates. Both are Finance Act 2026 (s.139(1) for non-audit assessees with business/professional income; substituted s.139(5) to the end of the AY, subject to s.234I). CBDT granted no AY 2026-27 extension. The 26AS text export is described as DOB-protected rather than password-free; the Form 130 / 8-metro attribution reads Income-tax Act 2025 and Income-tax Rules 2026 rather than Budget 2026 (only the buyback reversion is Finance Act 2026)
- Roadmap: this release is v0.5; the loss set-off engine, Form 16 PDF and broker parsers move to v0.6, Schedule FA and the rest to v0.7
- `vitest.config.ts` raises the per-test timeout from 5s to 30s. GitHub's Windows runners stall for seconds at a time and the default failed three trivial synchronous tests on one matrix cell (windows-latest, Node 24) while the other seven cells passed. The one timing-sensitive test asserts its own elapsed time inline, so it is unaffected

### Verified, unchanged

Every other constant in the pack was checked against a primary source and stands: both regimes' slabs and standard deductions, 111A 20% / 112A 12.5% above 1.25 lakh, the basic-exemption set-off under both regimes, all four surcharge bands with the 25% new-regime cap, the 15% gains cap and the enhanced-band exclusion, 4% cess, s.288A/288B/Rule 119A rounding, the s.208 threshold and 15/45/75/100 installments, 234A/B/C rates and the 12%/36% safe harbours, s.234F 5,000/1,000, s.80 forfeiture with s.71B survival, every Chapter VI-A cap in `list_deductions`, the four Rule 2A metros for FY 2025-26, the Rule 26C 1 lakh PAN threshold, the 80GG limbs, the AIS decryption scheme (unchanged through April 2026 per every public implementation), the no-public-filing-API claim, and the 1961 Act as the governing statute for AY 2026-27

## [0.4.0] - 2026-09-06

0.3.1 through 0.3.4 were committed but never tagged, released, or published: npm stopped at 0.3.0, and `publish.yml` fires on `release: published`, so it never ran. Their entries are folded in here rather than left standing as versions nobody can install. Everything below therefore reaches users for the first time in 0.4.0.

Minor, not patch: `compute80GG` takes an options object instead of positional numbers (breaking for direct importers of the engine), and computed output changes for senior/super-senior returns and for surcharge marginal relief past a band edge.

### Fixed

- **Senior / super-senior basic exemption is a slab set, not an income deduction.** The old regime previously subtracted Rs 3,00,000 (senior) or Rs 5,00,000 (super senior) from taxable income before applying the below-60 slabs, which under-taxed every senior return by a whole slab and mis-stated total income on the face of the computation. The engine now selects `oldRegime.slabsSenior` / `slabsSuperSenior` from the rule pack, so income is reported unchanged and only the nil band widens. Source: Finance Act 2025 First Schedule Part I Paragraph A sub-paragraphs (ii) and (iii)
- **Surcharge marginal relief now compares tax AND surcharge at the threshold.** Relief was computed against surcharge alone, leaving the full amount standing just past a band edge. The engine now recomputes tax plus surcharge on a notional income rolled back to the threshold and caps the surcharge so the combined figure never exceeds that plus the income above the threshold. Source: proviso to First Schedule Part I Paragraph A
- **Unexhausted basic exemption is set off against listed-equity gains.** Where normal income falls short of the basic exemption, the shortfall now reduces 111A STCG first and then post-threshold 112A LTCG (the higher-taxed head first, which the statute permits the assessee to choose). Source: proviso to s.111A(1) and proviso to s.112A(2)
- **25% and 37% surcharge bands ignore 111A/112/112A/dividend income.** A taxpayer past Rs 2 crore purely on capital gains now correctly stays in the 15% band via the residual clause instead of being pushed to 25%/37%. Source: Finance Act 2025 First Schedule Part I Paragraph A
- **s.288A/288B rounding applied.** Total income is rounded to the nearest multiple of ten before the slabs are applied, and the tax payable is rounded to the nearest ten. Source: Income-tax Act s.288A and s.288B
- Section 234C was silently omitted from `compute_interest_234` whenever its own inputs were absent; each section is now computed only when its inputs exist and anything skipped is reported in a `skipped[]` array with a reason
- Form 26AS amount extraction read the last three NUMERIC cells, so a blank cell shifted the window and silently mis-assigned amount paid / TDS deducted / TDS deposited. Amounts are now read positionally from the cells following the section code, correction rows are flagged (`isCorrection`), part headers reset the current deductor, and unparsed rows are surfaced in `unparsedRows`
- `compute_hra` ignored the `months` field on each period, so a part-year tenancy was treated as a full year. Periods that do not total 12 months now raise a warning, and 80GG applies its Rs 5,000 **per month** limb rather than a flat annual Rs 60,000
- 80GG was offered under the new regime and alongside HRA, both of which s.80GG bars, and a rent below 10% of adjusted total income returned a bare zero with nothing saying why. It now reports an `eligible: false` flag with an explanatory warning in each of those cases. (The deduction itself was never negative: the rent-excess limb was already clamped at zero, and the tool boundary rejects a negative adjusted total income)
- Reconcile summed rupee floats, so long TDS lists drifted by paise; totals now sum integer paise. A TAN present in Form 16 but entirely absent from 26AS is now a HIGH finding instead of being skipped
- Interest under s.234B now honours the s.234B(2) payment ladder: each self-assessment payment under s.140A reduces the principal from its own month, reported as per-segment output
- Rule-pack loading rejects any FY not in the available-years allow-list, so a caller-supplied year cannot be used to probe the filesystem
- AIS decryption failures now distinguish a rotated export format from a wrong password, and name the fix in each case. AES-CBC accepts a wrong key whenever the trailing bytes happen to form valid PKCS#7 padding (~1 in 256 per candidate), so a one-character DOB typo used to surface as "the export format has changed -- file an issue". Only a payload that actually starts like JSON now counts as evidence of a format change
- Every rupee input is capped at Rs 1 lakh crore. A caller-supplied `1e308` previously passed validation, overflowed the income sum to `Infinity`, and `JSON.stringify` serialized that as `null` -- so the tool reported success with every tax figure null
- Document paths are stat-checked before reading: a directory and an oversized file each get their own message instead of the generic "could not read file", and a multi-gigabyte file no longer surfaces as a bare V8 "Invalid string length"
- The `parse_ais` PAN mask is case-insensitive. The parser preserves whatever case the source file carries, so a lowercase PAN in a remark or deductor name passed through the text mirror unmasked
- Two quadratic paths that a mis-scaled tool call could reach: the AIS column reader iterated the label list per row (a crafted 3.5 MB file blocked the single-threaded stdio server for ~97s; now ~10ms), and reconcile check M1 re-filtered the whole 26AS list per Form 16 entry (now indexed by TAN once). `reconcile_documents` also bounds its arrays at 2,000 TDS rows and 50 Form 16s
- AIS decrypt could still misreport a wrong password as "the export format has changed": the format-change classifier only sniffed the first character of the decrypted payload, and a wrong AES-CBC key that survives the PKCS#7 padding check produces garbage whose first byte is `{` or `[` some of the time, which is enough to flake the DOB regression sweep. Claiming a format change now also requires the entire payload to decode as valid UTF-8 (`node:buffer` `isUtf8`), which uniform random bytes essentially never satisfy; a genuinely rotated but textual export still classifies as a format change, and the success path is untouched
- Reconcile check M1 compared Form 16 TDS against 26AS exactly while H4, H5 and M3 all honoured the rule pack's Rs 10 pass tolerance. That tolerance exists because 26AS carries paise, so a Rs 3 difference on the same TAN surfaced as a finding the report's own disclaimer calls statutory rounding slack. M1 now gates on the same tier; the "TAN absent from 26AS entirely" branch above it stays an unconditional HIGH
- `parse_ais` rejects an ISO date of birth at the tool boundary. The password is derived from the DOB digits with separators stripped, so `1990-01-15` derived `19900115` instead of `15011990`, all four candidates failed, and the final error told the user the password scheme had rotated -- a format slip reported as a scheme rotation, on the one decrypt path README already flags as unproven against a live export
- `recommend_itr_form` reports that loss carry-forward is date-sensitive (s.80) whenever a business, speculative or capital loss flag is set. Its ITR-3 reason ("only ITR-3's Schedule CFL keeps the carry-forward alive") read as unconditional, while `filing_checklist` separately noted that belated returns lose most carry-forwards: the two tools contradicted each other for the same filer. The note keeps the brought-forward set-off and the s.71B house-property carry-forward, and says the current year's other losses are forfeited. It does NOT fire for a house-property-only loss (s.71B carries that forward from a belated return too) and does not restate a calendar date, because `recommendItrForm` takes no audit/44AB input and its `dueDate` is always the pack's non-audit value
- The `file_my_itr` interview asks about timing first. It went straight from losses to form to regime, and only reached `compute_interest_234` "if advance tax applies" -- so a filer past the s.139(1) date was never told they were filing belated under s.139(4), owed the s.234F fee, and were accruing s.234A interest. Step 1 now establishes the date against the rule pack's `deadlines` and quotes the fee from the tool output rather than from the model

### Added

- Section 234A (interest for late filing) via `compute_interest_234`, from the rule pack's `interest.s234A` config
- Reconcile checks M4 (declared salary below the summed Form 16 gross salary, s.143(1)(a)(vi)) and M5 (26AS rows with TDS deposited but no amount paid, s.139(9) defect)
- `tsconfig.test.json` plus a two-config `pnpm typecheck`: the test suite was previously excluded from typechecking, so a stale call signature only surfaced at runtime
- Engine tests pinning surcharge bands, marginal relief on both sides of a band edge, the enhanced-band exclusion, the 15% gains cap, the 25% new-regime cap, all three old-regime age bands, and s.288A/288B rounding. Added a mutation test that fails if `allowAgainst111A` is ever flipped on for the new regime, so the "87A never offsets 111A/112A under the new regime" claim is enforced rather than merely documented
- `.gitattributes` normalizing every text file to LF. With `core.autocrlf=true` a clean clone checked out CRLF and `pnpm lint` failed on unmodified files
- CI now runs a matrix (Ubuntu + Windows, Node 22 + 24 + 26), asserts real computed tax figures over stdio instead of grepping the tool list, asserts that nothing but JSON-RPC reaches stdout, and validates the npm tarball by installing it and running it as a user would
- `publish.yml` verifies the release candidate tarball, publishes with `--provenance`, and fails if the registry does not report attestations afterwards. v0.3.0 was hand-published and carries none
- `fixtures/` is gitignored with a README explaining why: it is where real Form 26AS and AIS documents land during local parser checks, and those carry PAN, salary and TDS data
- Server tests now call all twelve tools through an in-memory MCP client, including the PAN contract on both parsers (masked in the text mirror, real in `structuredContent`), the rupee ceiling, the directory/oversize read branches, and the AIS decrypt round trip
- `src/**/*.js` and `src/**/*.d.ts` are gitignored: `tsc -p tsconfig.test.json` widens `rootDir` to the repo root and emits next to the sources, after which `pnpm lint` fails on 22 generated files
- Tests for s.234A (both published goldens, the nil-when-on-time and nil-when-nothing-outstanding branches, and the Rule 119A(c) principal floor) and for the s.234B(2) payment ladder (segment split, per-segment flooring, unordered payments)
- `server.json`, the official MCP registry manifest (schema `2025-12-11`), plus a registry-publish step in `publish.yml`. `package.json` has carried `mcpName` since the rename -- a field that exists only for the registry's npm-ownership check -- while the server itself was not listed: a live query of registry.modelcontextprotocol.io returned zero results for both `itr-agent` and `sagargupta`. The `mcp-publisher` download is pinned to a version, not `releases/latest`, and its tarball is checked against the release's `registry_<version>_checksums.txt` before unpacking. Both registry steps are `continue-on-error` because they run after the irreversible `npm publish`: a preview-registry rejection must not mark a correctly published release red
- Tests for the M1 tolerance on both sides of the Rs 10 tier, the ISO-DOB rejection, and the s.80 note: one case per forfeitable loss type, the house-property-only case that must NOT raise it, the no-loss case, and an assertion that the note quotes no calendar date

### Changed

- Rule pack 1.2.0: `oldRegime.slabsSenior` / `slabsSuperSenior`, `capitalGains.basicExemptionSetOff`, `surcharge.enhancedBandsExcludeSpecialRateIncome` + `enhancedBandRateFloor`, `itrEligibility` caps (previously hardcoded in `itr-form.ts`), `interest.s234A`, `deduction80GG.capPerMonth`, and explicit `thresholdBasis` / `allowAgainst111A` / `allowAgainst112A` on both regimes' `rebate87A`
- `compute80GG` takes an options object and a regime argument instead of positional numbers (breaking for direct importers; the MCP tool surface is unchanged)
- `TaxBreakdown` gained `basicExemptionSetOff` and `surchargeRatePct`
- `reconcile_documents` reports `tdsByHead`, grouping 26AS TDS by the income head each section implies. The rule pack's `tdsSectionToHead` map had shipped in v0.2 with nothing reading it; sections outside the map surface as `unmapped` rather than being dropped
- Rule-pack config sections (`interest`, `hra`, `deduction80GG`, `reconcile`, `tdsSectionToHead`) are now required rather than optional, and `validatePack()` names the missing section at load time. The optional typing had forced `?? <literal>` fallbacks at every read site, which meant a pack missing a rate silently computed with a hardcoded one
- `docs/v0.2-spec.md` marked up with per-section implementation status. It was written before v0.2 was coded and read as shipped behaviour, while Form 16 PDF parsing, the CSV fallback, the SFT code lookup, four reconcile checks and the whitelist engine were never built
- `recommend_itr_form`'s `totalIncome` now means total income AFTER Chapter VI-A deductions, reversing the previous "gross total income before Chapter VI-A" wording. The Rs 50 lakh ITR-1/ITR-4 ceiling tests total income, so the old description told callers to supply the one figure that would wrongly rule out ITR-1 for anyone whose gross crossed 50L but whose total did not
- `recommend_itr_form` treats `presumptive` as a business side even when `hasBusinessIncome` is false. 44AD/44ADA receipts ARE business income, and without this a presumptive-only filer skipped the business-form branch entirely
- README documents the open AIS ship gate: the reverse-engineered password scheme has never been verified against a live portal export
- `biome.json` migrated to the 2.5.x schema (`biome migrate`); dependencies moved to their latest stable releases (MCP SDK 1.30.0, TypeScript 7.0.2, Biome 2.5.6, Vitest 4.1.10, @types/node 26.1.2) and CI to `pnpm/action-setup@v6` + `actions/setup-node@v7`
- `pnpm-workspace.yaml` pins `postcss >=8.5.18` and `esbuild >=0.28.1` via overrides. Both are dev-only (neither ships in the package `files`), but the transitive resolutions carried GHSA-r28c-9q8g-f849 and GHSA-g7r4-m6w7-qqqr; `pnpm audit` is now clean
- Test suite grown to 109 tests
- Renovate now extends the shared Sagargupta16 preset: one grouped dependency PR in the first week of each month; security fixes bypass the schedule.
- Rule pack 1.3.0: `oldRegime.seniorExemption`, `oldRegime.superSeniorExemption` and `interest.seniorNoPgbpExempt` removed from the pack and from the `RulePack` interface. Nothing in `src/` read any of them, and the first two encoded exactly the "subtract the higher exemption from income" semantics this release reverts, so a new FY pack was obliged to copy the old bug forward. The senior slab sets already carry that information. No computed figure changes
- `pickSurchargeBand` and `surchargeOn` no longer read as though dividend income were excluded from the enhanced surcharge bands and capped at 15%. The statute does both; this engine has no dividend input, so dividend arrives as `otherIncome` and is surcharged as normal income. The comments say so, and README's limitations list carries the bullet
- Dependencies moved to their latest stable minors/patches: Biome 2.5.12, @types/node 26.4.1, zod 4.5.4, Vitest 4.1.11. Vitest 5.0.0 is available and left for its own PR. `minimumReleaseAgeExclude` is refreshed to the newly resolved versions (and now covers zod and the `vitest` / `@vitest/*` set) instead of being dropped: an entry only matches the exact version it names, so a stale list and no list block a fresh install identically. The block carries a comment saying to refresh it on every bump
- README links CONTRIBUTING.md, SECURITY.md and CHANGELOG.md, references `docs/v0.2-spec.md` from the limitations section, and documents filing after the due date (s.139(4), s.234F, s.234A, the s.80 carry-forward loss)
- Test suite grown to 121 tests

### Security

- `pnpm-workspace.yaml` pins `qs >=6.16.0` (resolves 6.16.0), a runtime transitive of the MCP SDK via express and body-parser, past GHSA-4mjr-xmp4-gh2g (Denial of Service via attacker-controlled isBuffer) and GHSA-x5fp-wj9c-mxmx (array-limit bypass via bracket-key comma parsing), both medium. `pnpm audit` stays clean
- `pnpm-workspace.yaml` pins three runtime transitives of the MCP SDK past their Dependabot alerts: `hono >=4.12.34` (resolves 4.13.5; GHSA-f23p-vx2j-j53r, GHSA-54fx-42gc-7vw4, GHSA-8j4g-w8fx-2239, GHSA-79qm-7rj5-m7r9), `fast-uri >=3.1.5 <4` (resolves 3.1.6, capped inside ajv's declared ^3 range; GHSA-7p8r-x3mc-p8w7, high), and `ip-address >=10.3.1` (resolves 10.7.0; GHSA-mwp4-54f8-5fhr high, GHSA-4xrf-jv44-h6hh, GHSA-22jq-vg5j-6vgg)
- `nanoid >=3.3.18 <4` pinned alongside them (dev-only, via postcss; GHSA-2v37-7h3g-55p8, high) -- capped below 4 because nanoid 4+ is ESM-only and postcss requires it as CJS. `pnpm audit` is clean again

## [0.3.0] - 2026-07-21

### Changed

- **Renamed `itr-mcp` -> `itr-agent`** (npm package, bin, GitHub repo, MCP server name). The `itr-mcp` npm package is deprecated and frozen at 0.2.0; update MCP configs to `npx -y itr-agent`. GitHub redirects the old repo URL.
- Positioning: filing agent, not just calculator -- the new prompt + tools guide a filer end to end, while the final submit stays with the taxpayer (no public filing API exists; only authorized ERIs may file on someone's behalf).

### Added

- `recommend_itr_form` ([#3](https://github.com/Sagargupta16/itr-agent/issues/3)): ITR-1/2/3/4 selection for individuals with rule-by-rule reasoning, ruled-out trail, deadlines and 234F late fees from the rule pack. Loss-continuity aware: brought-forward business/speculative losses force ITR-3 even with zero current-year business income (Schedule CFL), including the nil-business ITR-3 mechanics guidance (No Account Case zeros, nil Trading & P&L). Encodes the AY 2025-26 carve-in of 112A LTCG up to Rs 1.25L into ITR-1/ITR-4. Eligibility rules per incometax.gov.in "Which ITR is applicable" (AY 2026-27)
- `filing_checklist`: ordered, form-specific walkthrough (gather -> reconcile -> compute -> portal -> e-verify) with schedule-level portal steps per form and the explicit taxpayer-presses-submit boundary
- `file_my_itr` MCP prompt: the guided interview -- one question at a time, income heads, disqualifier sweep, losses, then form -> regime -> reconciliation -> checklist, all numbers from tools

### Fixed

- Stale test title ("lists all six tools") corrected to the actual twelve-tool surface

## [0.2.0] - 2026-07-07

### Added

- `parse_ais`: on-device decryption (AES-256-CBC, PBKDF2-HMAC-SHA256 x1000, password derived from PAN + DOB with the reverse-engineered pepper + un-peppered fallbacks + explicit override) and normalization of the AIS JSON export -- taxpayer info + flat information rows with label-matched amounts/dates/codes, PAN masked in text output
- `reconcile_documents`: Form 16 vs AIS vs 26AS mismatch report (H1 TDS over-claim vs 26AS, H3 missing-employer TAN, H4/H5 undeclared AIS interest/dividend, M1 Form 16-vs-26AS per TAN, M3 gross-salary-vs-AIS) with tiered tolerances (Rs 10 statutory slack), skipped-check reporting, and notice-section mapping (143(1)(a), 139(9))
- `compute_interest_234`: sections 234B/234C with Rule 119A rounding (interest principal floored to Rs 100, part month = full month), statutory 12%/36% safe harbors measured back from 15%/45% when breached, presumptive single-installment mode -- pinned to 5 published golden cases (Suraj 920, Khushal 93, company 605, ClearTax 2,600, boundary 12%/11.99%)
- `compute_hra`: Rule 2A least-of-three, period-wise, salary = basic + retirement-forming DA + fixed-% turnover commission (Gestetner); FY 2025-26 metro list correctly 4 cities (the 8-city expansion is FY 2026-27); landlord-PAN warning above 1L rent; 80GG companion with its three limbs
- Rule pack 1.1.0: rounding hierarchy (288A/288B/119A), interest config with per-installment safe harbors, HRA + 80GG config, reconcile tolerances, TDS-section-to-income-head map

### Fixed

- Old-regime 87A semantics: the 5L threshold now tests TOTAL income including capital gains (was normal income only), and the rebate can offset 111A STCG tax under the old regime (s.112A(6) continues to bar 112A in both regimes) -- driven by rule-pack flags

### Changed

- Test suite grown to 47 tests including AIS encrypt/decrypt round-trips and all published interest/HRA golden cases

## [0.1.0] - 2026-07-06

### Added

- MCP server (stdio, SDK 1.29) with six read-only tools: `compute_tax`, `compare_regimes`, `schedule_advance_tax`, `list_deductions`, `parse_form26as`, `list_tax_years`
- Deterministic FY 2025-26 (AY 2026-27) tax engine: new/old regime slabs, standard deduction, 87A rebate with marginal relief (new regime), 111A 20% / 112A 12.5% capital gains with the 1.25L exemption, surcharge with 15% gains cap and 25% new-regime cap, 4% cess
- Versioned rule pack (`data/fy2025-26.json`) as the single source of every constant
- Form 26AS caret-delimited text parser with PII masking in text output
- Advance tax installment planner (15/45/75/100% cumulative) with shortfall tracking
- Test suite: 21 tests including golden cases (12L zero tax, 12,10,000 marginal relief, 12,70,588 exhaustion) and in-memory MCP client round trips
