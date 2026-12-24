// The public laws as they ship (`seed/public/jurisdiction/<CODE>/`), read as plain rows with no workspace. The seed
// loads them as stored, so no save ever checks them: this does. It proves each law is well formed on every day one of
// its changes begins and on the day before. It certifies no figure of any law.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from '@effect/vitest';
import { Schema } from 'effect';
import {
	rowsBy,
	standsOf
} from '../../src/data/model/employee_profile/employee_balance/service/entry_postings.ts';
import { entitlementPlans } from '../../src/data/model/employee_profile/employee_balance/service/posting_plans.ts';
import { evaluate } from '../../src/data/model/jurisdiction/service/expressions.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { LAW_ROWS, lawsOf, type Law } from '../../src/data/model/jurisdiction/service/law.ts';
import { JsonObject } from '../../src/lib/contracts.ts';
import { addDays, isJsonObject, stableJson, type Json } from '../../src/lib/foundation.ts';

const ROOT = join(process.cwd(), 'seed/public/jurisdiction');
const rowsOf = (path: string): readonly JsonObject[] =>
	Schema.decodeUnknownSync(Schema.Array(JsonObject))(JSON.parse(readFileSync(path, 'utf8')));

/** What a law says: its settings and rows, without the citations and wording any two dates may differ by anyway. */
const said = (law: Law): string =>
	stableJson({
		settings: law.settings,
		rows: LAW_ROWS.map((family) =>
			law.rows[family].map(({ references: _references, name: _name, ...row }) => row)
		)
	});

/** Every path of a host. */
const WHOLE = /^/;
/**
 * The hosts that refuse a plain reader, each with the paths of it that do: the table under "References" in
 * docs/0003-jurisdiction-seed-specification.md. A reference cites a copy that opens instead, or names its instrument
 * with no link.
 */
const REFUSES = new Map([
	['www.kwsp.gov.my', WHOLE],
	['hrdcorp.gov.my', WHOLE],
	['www.perkeso.gov.my', WHOLE],
	['perkeso.gov.my', WHOLE],
	['www.mohr.gov.my', WHOLE],
	['jtksm.mohr.gov.my', WHOLE],
	['gajiminimum.mohr.gov.my', WHOLE],
	['www.hasil.gov.my', WHOLE],
	['sso.agc.gov.sg', WHOLE],
	['peraturan.bpk.go.id', /^\/Details\//],
	['jdih.kemenkeu.go.id', WHOLE],
	['www.peraturan.go.id', WHOLE],
	['laws.e-gov.go.jp', /^\/law\//],
	['www.mol.go.th', WHOLE],
	['www.dsd.go.th', WHOLE],
	['www.sec.or.th', WHOLE],
	['laws.mol.gov.tw', WHOLE],
	// its PDF downloads open
	['www.nhi.gov.tw', /(?<!\.pdf)$/],
	['baohiemxahoi.gov.vn', WHOLE],
	['natlex.ilo.org', WHOLE],
	['www.dole.gov.ph', WHOLE],
	['car.dole.gov.ph', WHOLE],
	['query.dole.gov.ph', WHOLE],
	['elibrary.judiciary.gov.ph', WHOLE],
	['www.pagibigfund.gov.ph', WHOLE],
	['privacy.gov.ph', WHOLE]
]);
/** Every URL a value cites, in a `url` field or inside its wording. */
const cited = (value: unknown): readonly string[] =>
	typeof value === 'string'
		? (value.match(/https?:\/\/[^\s"<>，。；：）（、」』】]+/g) ?? [])
		: Array.isArray(value)
			? value.flatMap(cited)
			: isJsonObject(value)
				? Object.values(value).flatMap(cited)
				: [];

/** The limits a law puts on what a payslip takes from the pay, each with an item it counts. */
const LIMITS = {
	ID: [['registered_rule', 'DEDUCTION_CEILING', 'ANY']],
	JP: [['registered_effect', 'DISCIPLINARY_DEDUCTION_LIMIT', 'DISCIPLINARY_DEDUCTION']],
	MY: [
		['registered_rule', 'DEDUCTION_CEILING', 'ANY'],
		['registered_effect', 'DEDUCTION_CEILING', 'ANY']
	],
	SG: [
		['registered_rule', 'DEDUCTION_LIMIT', 'CPF'],
		['registered_effect', 'DEDUCTION_LIMIT', 'CPF'],
		['registered_effect', 'DAMAGE_DEDUCTION_LIMIT', 'DAMAGE_RECOVERY'],
		['registered_effect', 'ACCOMMODATION_DEDUCTION_LIMIT', 'ACCOMMODATION_RECOVERY'],
		['registered_effect', 'INSTALMENT_LIMIT', 'SALARY_ADVANCE']
	],
	TH: [['registered_rule', 'DEDUCTION_CEILING', 'UNION_DUES']],
	VN: [['registered_rule', 'DAMAGE_DEDUCTION_CEILING', 'PROPERTY_DAMAGE_COMPENSATION']]
} as const;

describe('a limit on what a month takes from the pay', () => {
	for (const [code, limits] of Object.entries(LIMITS))
		for (const [family, name, item] of limits)
			it(`${code} ${family} ${name}: a second run of the month is judged as one run is, and a refund for an earlier month hides nothing`, () => {
				const law = lawsOf({
					jurisdiction: rowsOf(join(ROOT, code, 'jurisdiction.json')),
					jurisdiction_change: rowsOf(join(ROOT, code, 'jurisdiction_change.json'))
				})(code, '2026-08-31');
				const row = law?.rows[family].find((each) => each.code === name);
				const source = family === 'registered_rule' ? row?.validate : row?.condition;
				assert.ok(law !== undefined && typeof source === 'string', name);
				const stint = {
					id: 'stint',
					employee_number: 'E1',
					engagement: 'EMPLOYEE',
					effective_range: { from: '2020-01-01', to: null }
				};
				/** Whether the limit stops a payslip of 1,000 that takes these amounts of the item and gives back those. */
				const over = (taken: number, back = 0, month: string | null = null) => {
					const line = { code: item, party: 'EMPLOYEE', subtotal: 'NET' };
					const slip = {
						id: 'slip',
						employment_id: stint.id,
						period: '2026-08',
						gross_earnings: 1000,
						breakdown: {
							lines: [
								{ ...line, period: null, direction: 'DEDUCT', amount: taken },
								{ ...line, period: month, direction: 'ADD', amount: back }
							],
							statutory: []
						}
					};
					const answer = evaluate(
						source,
						{
							lookup: {
								...(isJsonObject(law.settings.lookup) ? law.settings.lookup : {}),
								...(isJsonObject(row?.lookup) ? row.lookup : {}),
								deduction_cap: law.settings.deduction_cap ?? null
							},
							entry:
								family === 'registered_rule'
									? {
											state: 'CLOSED',
											pay_date: '2026-08-31',
											salary_coverage: { to: '2026-08-31' }
										}
									: slip,
							subject: { employment: stint },
							reads: { payslip: [slip], employment: [stint], obligation: [] }
						},
						name
					);
					return family === 'registered_rule' ? answer !== true : answer === true;
				};
				assert.deepEqual([over(10), over(900)], [false, true]);
				// the first run took 890 of the month's 900, or 900 of its 1,800
				assert.deepEqual([over(900, 890, '2026-08'), over(1800, 900, '2026-08')], [false, true]);
				assert.equal(over(900, 890, '2026-07'), true);
			});
});

describe('the public laws', () => {
	for (const folder of readdirSync(ROOT, { withFileTypes: true })) {
		if (!folder.isDirectory()) continue;
		const code = folder.name;
		const changes = rowsOf(join(ROOT, code, 'jurisdiction_change.json'));
		const dates = changes.map((row) => String(row.effective_from));
		const laws = lawsOf({
			jurisdiction: rowsOf(join(ROOT, code, 'jurisdiction.json')),
			jurisdiction_change: changes
		});

		it(`${code}: the changes begin on 2025-12-01, each dated a later day than the one before`, () => {
			assert.equal(dates[0], '2025-12-01');
			assert.deepEqual(dates, [...new Set(dates)].toSorted());
			for (const row of changes) {
				assert.equal(row.jurisdiction_code, code);
				assert.equal(row.finding_id ?? null, null, `${code} ${String(row.effective_from)}`);
			}
		});

		it(`${code}: no reference cites a host that refuses a plain reader`, () => {
			const refused = changes.flatMap((row) =>
				cited(row.law).flatMap((url) => {
					const { hostname, pathname } = new URL(url);
					return REFUSES.get(hostname)?.test(pathname) === true
						? [`${String(row.effective_from)} ${url}`]
						: [];
				})
			);
			assert.deepEqual([...new Set(refused)], []);
		});

		it(`${code}: on each change's date and the day before it the law passes the write checks, and each change changes something`, () => {
			const seen = new Set<string>();
			let earlier = '';
			for (const date of dates) {
				// the day before the first change answers to that change
				const before = laws(code, addDays(date, -1));
				const law = laws(code, date);
				assert.ok(before !== undefined && law !== undefined, `${code} ${date}`);
				assert.doesNotThrow(() => checkLaw(before, seen), `${code} ${before.on}`);
				assert.doesNotThrow(() => checkLaw(law, seen), `${code} ${date}`);
				const now = said(law);
				assert.notEqual(now, earlier, `${code} ${date} repeats the change before it`);
				earlier = now;
			}
		});

		it(`${code}: a birth opens one leave: for twins, for one the stint records too, and once the child's row has ended`, () => {
			const BORN = '2026-03-20';
			const ENDED = '2026-05-31';
			const opened = (gender: string, children: readonly JsonObject[], events: Json = null) => {
				const day = '2026-06-30';
				const parts = {
					stint: {
						id: 'stint',
						entity_id: 'company',
						effective_range: { from: '2022-01-01', to: null },
						events
					},
					terms: [
						{
							id: 'terms',
							effective_from: '2022-01-01',
							engagement: 'EMPLOYEE',
							normal_hours_per_day: 8,
							normal_hours_per_week: 40,
							normal_days_per_week: 5
						}
					],
					parameters: [
						{
							id: 'told',
							effective_from: '2022-01-01',
							parameters: { marital_status: 'MARRIED' }
						}
					],
					profile: { id: 'person', gender },
					dependants: children.map((row) => ({ relation: 'CHILD', born_on: BORN, ...row }))
				};
				const standOn = standsOf([parts], new Map([['company', code]]), laws, {
					entity: [{ id: 'company' }]
				}).get('stint');
				assert.ok(standOn !== undefined);
				const kept = { from: day, on: rowsBy(standOn), moved: [] };
				return (laws(code, day)?.rows.leave_catalog ?? [])
					.flatMap((row) => entitlementPlans('leave', String(row.code), kept, [day], 'balance', {}))
					.flatMap(({ wanted }) => wanted)
					.filter(({ period }) => period.includes('.E.'))
					.map((row) => `${row.code} ${row.period} ${row.measure} ${row.amount}`);
			};
			// born later than expected, or before: a law may read both days
			for (const expected_on of ['2026-03-10', '2026-04-05'])
				for (const gender of ['FEMALE', 'MALE']) {
					const child = { expected_on, effective_range: { from: BORN, to: null } };
					const ended = { expected_on, effective_range: { from: BORN, to: ENDED } };
					const on = { expected_on, effective_range: { from: addDays(ENDED, 1), to: null } };
					const stands = opened(gender, [child]);
					assert.deepEqual(opened(gender, [ended]), stands, `${gender}: ended`);
					assert.deepEqual(opened(gender, [ended, on]), stands, `${gender}: went on`);
					assert.deepEqual(opened(gender, [child, child]), stands, `${gender}: twins`);
					const told = [{ kind: 'CHILD_BIRTH', on: BORN }];
					assert.deepEqual(opened(gender, [child], told), stands, `${gender}: recorded`);
				}
		});
	}
});
