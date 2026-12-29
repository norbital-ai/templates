# Jurisdiction seed specification

Reference: how a jurisdiction's law is authored in the public seed. [The model specification](0002-model-specification.md) defines the models and [the architecture](0001-hrms-calculation-architecture.md) the engine. What the seed holds today is in [statutory coverage](0009-statutory-coverage.md).

## 1. Sources and scope

The public seed is `seed/public/jurisdiction/<CODE>/`: the law of nine jurisdictions (CN, ID, JP, MY, PH, SG, TH, TW, VN), each as one `jurisdiction` row and its dated changes. `fuselage build` writes it as the release's `base` pack.

Public law belongs there. People, teams and entity rows are private data, loaded through `seed/+seeder.ts` and `fuselage seed`; they never enter a release. Personal records are never copied into the public seed.

## 2. Layout

```text
seed/public/jurisdiction/
  MY/
    jurisdiction.json          the `jurisdiction` row
    jurisdiction_change.json   its changes, oldest first
  SG/
    ...
```

One folder per jurisdiction, one JSON file per model: the file name is the model. Each file is a list of rows that carry their `id` and stored fields and load as stored.

## 3. Row shapes

### `jurisdiction.json`

One row: `id`, `code`, `name`, `currency`, `timezone`, `tax_year_start_month`, and `true_as_of` where it is not `2000-01-01`.

### `jurisdiction_change.json`

One row per change: `id`, `jurisdiction_code`, `effective_from` and `law`. A seeded change carries no `finding_id`.

`law` is keyed by family, then by row code, then by field:

```text
law
  conversions                 day, hour, proration, rounding, optional back_pay
  ledger                      ytd_scope
  deduction_cap               share, exempt_codes, optional raised and final_pay
  lookup                      <table or constants key> -> value
  work_regions                <region key> -> display name
  employee_statutory_parameters   the statutory data the law asks of a person
  entity_statutory_parameters     the statutory data the law asks of a company
  subtotal                    <code> -> row
  allowance_catalog           <code> -> row
  overtime_catalog            <code> -> row
  statutory_contribution_catalog
  leave_catalog
  claim_catalog
  adhoc_catalog
  loan_catalog
  work_event_catalog
  workplace_case_catalog
  registered_rule             <code> -> row
  registered_effect           <code> -> row
```

- A row's code is its key. A row holds no `id` and no `code` field.
- Rows name each other by code: a catalogue row its `subtotal`, a statutory row its `employer_cost_subtotal`, a subtotal its `previous`. The first subtotal has no `previous`.
- A row's fields are those [the model specification](0002-model-specification.md#4-catalogues) lists for its family.
- The shape is closed and written once, in `src/service/contracts/+service.ts` (and `src/service/contracts/io.ts`): `LawBlocks` names the blocks above and `LawRows` the fields of a row of each family, with the values of every closed set. A key neither names, a misspelt one included, is refused when the law is saved ([the architecture](0001-hrms-calculation-architecture.md#how-the-law-changes)), `bunx fuselage check` validates the shipped seed packs, and `src/service/contracts/+verify.tla.ts` formally verifies the law contract.
- A row's `lookup` is open but for the keys the code reads by name, which have a set shape: a leave row's `window` (`SERVICE_YEAR`, `LIFETIME`, `EVENT`; left out, the row counts by the year), `unit`, `proration`, `eligibility.gender`, `eligibility.engagement` and `accounts`; a claim row's `window`; an ad hoc row's `accounts`; a statutory row's `below_zero`.

## 4. Changes

How changes fold into the law on a day is in [the architecture](0001-hrms-calculation-architecture.md#3-the-law-by-date). In the seed:

- The first change is the whole law on 1 December 2025. Each later change has the same keys and holds only what changes.
- A patch states the whole new value of a field, never a part of it: an expression or a list of citations is replaced whole. A field or a row set to `null` is removed. The one exception is a row's `lookup`, patched key by key: a change names only the lookup keys it changes (each key's value whole) and sets a key to `null` to remove it.
- A change exists only because something changed that day.
- A change already enacted with a later date of effect is seeded in advance, as its own change from that date. Research shows each family the changes filed ahead of today, a catalogue's the shared `lookup` keys its rows read included, and reports none of them again.
- A change with a known future date is seeded as a dated change, enacted or announced; its text says when it still awaits its order. It has no effect before its date. What has no date or no figure is not seeded as a change: it is kept as an open point the research asks about again. A change research drafts is in force once a person confirms its `statutory_finding`. Research reports only drift: an official instrument that sets, changes or schedules a value the law holds. A figure the statute leaves to the employer, or wording that disagrees with its own value, is no finding.
- A value wrong since it was set is corrected on the change that set it, never copied into a later one.
- A reference's `effective_from` is the date its source took effect. A later change does not rewrite it.

## 5. Authoring rules

### Formulas

Formulas select an evidenced base and assess an amount. The ledger service owns balance admission and posting; the engine owns dependency order and rounding.

- A jurisdiction's global `lookup` holds only shared tables and shared constants, each with a declared shape. A value read by one row lives on that row's own `lookup`, which wins. Every `lookup` key is read by an expression or by code.
- Statutory bases come from completed subtotals and explicit catalog references. A tax formula reuses contribution results rather than reproducing their maths.
- Legal distinctions and dated exceptions are preserved. Splitting a formula across more fields does not count as simplification.
- Minification, opaque helpers and copied orchestration are rejected.
- A rule or effect validates nothing the model's own write boundary already checks (the agreed rate, normal time, category, work region and shift length). Seed JSON holds law, not guards.
- The statutory parameter declarations are authored in the seed, on each law's first change, in the part of JSON Schema that `Declared` (`src/service/contracts/io.ts`) names: no other keyword. A formula reads only a parameter its law declares, and a leave row's `eligibility.marital_status` is one of the values the `marital_status` parameter lists; the save refuses either otherwise. A value HR records is checked against the same declaration when it is written ([the model specification](0002-model-specification.md#6-employer-employee-and-calendar)).
- A row's `lookup` declares no shape: the save refuses a formula that reads a value neither the row nor the shared lookup holds, so read an optional one with `get(ctx.lookup, '<key>', <default>)`.
- A formula is a function body that returns its answer. One list, in `expressions.ts`, decides what it may hold, for the save and for the run alike, so a formula that saves is one a run can read:
  - statements `const`, `let`, `if`, `for`, `for…of`, `continue`, `return` and `throw`; arrow functions; `?:`, `&&`, `||`, `??`, `?.`; the operators `+ - * / %` and their assignments, and the comparisons;
  - of a list: `map`, `filter`, `flatMap`, `find`, `some`, `every`, `reduce` (with a first value), `includes`, `indexOf`, `join`, `slice`, `at`, `concat`, `toSorted`; of a text: `substring`, `slice`, `split`, `trim`, `toUpperCase`, `includes`, `startsWith`, `endsWith`, `padStart`; of a number: `toFixed`; and a function a record of the formula's own holds;
  - `Math.min`, `max`, `abs`, `floor`, `ceil`, `trunc` and `round`; `Object.entries`, `values`, `keys`, `fromEntries` and `hasOwn`; `Array.isArray`, `Number` and `String`;
  - `sum`, `sum_field`, `group_sum`, `group_by`, `first`, `get`, `clamp`, `round`, `divide_round`, `bracket`, `ladder`, `add_days`, `add_months`, `add_years`, `add_working_days`, `month_start`, `month_end`, `weekday`, `age_on`, `calendar_completed_months`, `calendar_distance_days`, `elapsed_minutes`, `interval_minutes`, `clock_window_minutes` and `occurrence_key`.
- The save refuses a formula that reads what its row is not given: a root of `ctx` its family lacks, a subtotal that does not stand before the row, a scheme missing from `depends_on`, or `ctx.reads.<model>` its `reads` do not declare. A `get` with a fallback does not excuse it: such a formula would never fire. `ctx`, `ctx.reads` and `ctx.subtotals` are read by name, never by a worked-out key.
- A declared read is refused at the save unless it names a model and a key of `rule_reads.ts`. Its `where` tests a field with `eq`, `in`, `is_null`, `like`, `gt`, `gte`, `lt` or `lte`, under `or` and `is`; the law's own families are found by `code` alone and a stint by its key alone. What it takes from the row is read of `ctx.entry` and `ctx.subject` only.
- An effect raises tasks: its `target_collection` is `obligation` and its `target_action` `create` or `update`.
- An effect on `payroll_run` raises one company `obligation` for its duty. It looks the task up by `occurrence_key` (`limit: 1`) and never loops per payslip.
- A read of other runs' payslips names closed runs only (`payroll_run_id: { is: { state: { eq: 'CLOSED' } } }`): a draft has paid nothing.
- An employer filing shared by several pay groups or several months has a single key for the employer and filing period. Its title identifies the work and period. The first run cannot know the final amount. Keep single-run amounts out of these titles and reconcile the closed runs before filing. Preserve existing tasks, titles and evidence on a retry.
- A closing run groups all its annual employer duties that set `lookup.form` into one task, keeping each deadline. For example, Malaysia groups EA and CP8D. One duty in each jurisdiction holds `year_of` (`PERIOD`: pay counts in the year it was earned for; `PAY_DATE`: in the year it was paid; `DUE_DATE`: a correction in the year the month it corrects was paid), `boxes` (each box's pay items, by code or, for the rest of a kind, by the payslip line's source; `left_out` for items the form leaves out), `earlier_years` (the box pay for an earlier year goes in instead) and `limits` (what some items may come to in a year, and the box for the rest). Use `review` for items requiring classification. Only explicitly mapped `employer_` boxes take employer contributions. The shape is `FormRules` in `src/data/model/obligation/service/tax_return.ts`.
- A seed edit or audit across the law packs is one agent per jurisdiction, each with the same brief.

### Structure

- `subtotal` and statutory rows carry `balance_window` (`MONTH` or `YEAR`). Do not seed output bindings, phases, channels, order fields or subtotal-held catalogue lists.
- Static catalogues hold confirmed definitions and leave `subtotal` out when they create no pay line. Non-static catalogues own their entries, which name their row by `catalog_code`.
- The law must hold on every change date, by the checks every write to a change runs. A patch that removes a row also changes or removes every row that names it.
- `conversions.back_pay` enables signing-month back pay for later-signed terms, line by line on each item's own catalogue: Malaysia and Philippines set `true` (each line stays at its own subtotal so overtime arrears stay outside EPF/HRDF while basic arrears enter them), and Singapore and Indonesia name `ADDITIONAL_WAGES` (all prior-period arrears enter at `ADDITIONAL_WAGES`). Every other law leaves it out, so a terms row there applies from its date.
- Seed no ad hoc back-pay, arrears, or manual no-pay-adjustment rows, no refund or adjustment row per scheme, and no effect for a contribution correction. A contribution or earning wrong in a closed month is corrected at its source and the next run carries the difference line by line. The generic `STATUTORY_REFUND` and `STATUTORY_ADJUSTMENT` rows hold a refund or charge decided outside the system. A row a statute's own procedure needs stays: Japan's `SOCIAL_INSURANCE_ADJUSTMENT` and `SOCIAL_INSURANCE_REFUND`.
- A tax row that counts what an ad hoc entry posts to a statutory account reads it as `ctx.posted.<SCHEME>.<employee|employer>` (Indonesia's `EMPLOYER_PAID_BENEFIT`, a benefit in kind).

### Data

- Seed balances as ledger movements, never as direct projection writes.
- Seed no payroll runs, payslips, YTD or per-run statutory results.
- Suspensions and work stoppages are work events.
- The public seed names no customer.
- Register work limits against roster creation and change; planned-work refusal is distinct from recording an actual violation.
- Amounts in expected results are independently calculated, never copied from the formulas.

### References

- A reference's URL opens for a plain reader (curl, `ctx.web.read`): audits read it again, and research checks its host. Research agents search (`web_search` answers titles, links and excerpts; an inference has no tool that opens a page); a finding's drafting run reads the official pages the finding cites with `ctx.web.read` and gives them to its agent. Fetch a URL before citing it, in a `url` field or inside a title or quote.
- Where the authority's page refuses a reader, cite a copy that opens, in this order: the authority's own API or file endpoint; another official host carrying the same text; a dated `web.archive.org` snapshot of the page (`/web/<timestamp>/<url>`, with `id_` or `if_` after the timestamp for a PDF).
- A source that does not open is not cited: the reference names its instrument with no link, or goes. Research takes no host as a place to read unless a reference cites it directly.
- A reference says what its source says. Where the seed's method goes beyond the source's words, the quote names the method and why.
- Pack maintenance reviews the shipped laws so no reference cites a host below, each cited copy opens for a plain reader, and each reference's wording says what its source says.

These hosts refuse a plain reader. The seed cites the copy on the right instead:

| Host                                                              | Law | How it refuses   | Cited instead                                                                                                    |
| ----------------------------------------------------------------- | --- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `www.kwsp.gov.my`                                                 | MY  | bot challenge    | archive                                                                                                          |
| `hrdcorp.gov.my`                                                  | MY  | bot challenge    | `supportcentre.hrdcorp.gov.my` for the levy guideline; the Minister's statement as reported for Circular 01/2026 |
| `www.perkeso.gov.my`, `perkeso.gov.my`                            | MY  | no connection    | archive; `lom.agc.gov.my` for Act A1788; `lawplayer.com` for Act 800                                             |
| `www.mohr.gov.my`, `jtksm.mohr.gov.my`, `gajiminimum.mohr.gov.my` | MY  | no connection    | archive                                                                                                          |
| `www.hasil.gov.my`                                                | MY  | block page       | archive                                                                                                          |
| `sso.agc.gov.sg`                                                  | SG  | script challenge | archive, the capture of the provision cited                                                                      |
| `peraturan.bpk.go.id` (`/Details/` pages)                         | ID  | bot challenge    | archive; its `/Download/` files open                                                                             |
| `jdih.kemenkeu.go.id`                                             | ID  | times out        | archive; `jdih.kemnaker.go.id`; `pajak.go.id`                                                                    |
| `www.peraturan.go.id`                                             | ID  | no connection    | `jdih.kemnaker.go.id`                                                                                            |
| `laws.e-gov.go.jp` (`/law/` pages)                                | JP  | script-only page | its API, `/api/2/law_data/<law id>`                                                                              |
| `www.mol.go.th`, `www.dsd.go.th`                                  | TH  | script challenge | archive; `infocenter.oic.go.th`; `sdfund.dsd.go.th`                                                              |
| `www.sec.or.th`                                                   | TH  | block page       | archive                                                                                                          |
| `laws.mol.gov.tw`                                                 | TW  | no connection    | `law.moj.gov.tw`; `www.mol.gov.tw`                                                                               |
| `www.nhi.gov.tw` (HTML pages)                                     | TW  | bot challenge    | `law.moj.gov.tw`; its PDF downloads open                                                                         |
| `baohiemxahoi.gov.vn`                                             | VN  | connection reset | the law's Gazette copy on `datafiles.chinhphu.vn`; a press relay                                                 |
| `natlex.ilo.org`                                                  | VN  | bot challenge    | archive                                                                                                          |
| `www.dole.gov.ph`, `car.`, `query.`                               | PH  | bot challenge    | `lawphil.net`; `www.digest.ph` for the advisories; `nwpc.dole.gov.ph` opens                                      |
| `elibrary.judiciary.gov.ph`                                       | PH  | 404 throughout   | `lawphil.net`                                                                                                    |
| `www.pagibigfund.gov.ph`                                          | PH  | bot challenge    | `naro.law.upd.edu.ph`, the register's copy of the circular                                                       |
| `privacy.gov.ph`                                                  | PH  | bot challenge    | archive                                                                                                          |

`web.archive.org` throttles bursts: one request every few seconds.

## 6. Acceptance

A jurisdiction is accepted when its boundary scenarios pass: overtime inclusion, allowances, balance limits, a correction of a closed month and its retry, a draft following its records, dependent contributions, exits and carry-forward, where applicable.

Tests prove those mechanisms with synthetic inputs; they do not certify a seeded legal value. How legal values are verified is in [statutory coverage](0009-statutory-coverage.md#how-it-is-verified).

Fixtures carry actual employment dates, zero payroll YTD, source-linked leave and claim movements, and independently reconciled balance controls.
