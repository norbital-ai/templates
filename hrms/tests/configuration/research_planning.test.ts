// What research reports becomes dated patches of the law, deterministically: one patch per date, read against the law
// as it stands on that date, with what cannot be a patch skipped and what has no date left for a person.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import type { Change } from '../../src/lib/dated.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import {
	instrumentKey,
	officialSource,
	planChanges,
	referenceSources,
	sortFindings,
	WHOLE_ROW,
	type DatedPatch,
	type ReportedChange
} from '../../src/data/model/statutory_finding/service/research.ts';

const FAMILY = 'statutory_contribution_catalog';
const scheme = (lookup: JsonObject): JsonObject => ({ [FAMILY]: { EPF: { lookup } } });
/** A law of two schemes and a leave row, and one later change to the first scheme's table. */
const chain: readonly Change[] = [
	{
		id: 'base',
		effective_from: '2026-01-01',
		patch: {
			lookup: { ceiling: 100 },
			subtotal: { BASIC: {} },
			[FAMILY]: {
				EPF: { employee_amount: 1, lookup: { rate: 1, floor: 10 } },
				SOCSO: { employee_amount: 2 }
			},
			leave_catalog: { ANNUAL: { days: 12 } }
		}
	},
	{ id: 'later', effective_from: '2027-07-01', patch: scheme({ rate: 3, floor: 20 }) }
];
const plan = (
	reported: readonly ReportedChange[],
	held: { readonly drafted?: readonly DatedPatch[]; readonly known?: readonly DatedPatch[] } = {},
	family = FAMILY
) =>
	planChanges({
		family,
		chain,
		drafted: held.drafted ?? [],
		known: held.known ?? [],
		reported
	});
const step = (
	field: 'rate' | 'floor',
	new_value: number,
	effective_from: string | null
): ReportedChange => ({
	row_code: 'EPF',
	field_path: `lookup.${field}`,
	new_value,
	effective_from
});

describe('statutory research planning', () => {
	it('dates a patch on the law and names only the lookup key it changes', () => {
		assert.deepEqual(plan([step('rate', 2, '2026-12-01')]).planned, [
			{ effective_from: '2026-12-01', law: scheme({ rate: 2 }) }
		]);
		assert.deepEqual(plan([step('rate', 4, '2027-08-01')]).planned, [
			{ effective_from: '2027-08-01', law: scheme({ rate: 4 }) }
		]);
	});

	it('answers the same patches whatever order the changes arrive in', () => {
		const reported = [
			step('rate', 5, '2027-03-01'),
			step('rate', 2, '2026-12-01'),
			{
				row_code: 'SOCSO',
				field_path: 'employee_amount',
				new_value: 3,
				effective_from: '2026-12-01'
			}
		];
		assert.deepEqual(plan(reported).planned, plan(reported.toReversed()).planned);
	});

	it('makes one patch per effective date', () => {
		const { planned } = plan([
			step('rate', 2, '2027-01-01'),
			{
				row_code: 'EPF',
				field_path: 'employee_amount',
				new_value: 2,
				effective_from: '2027-01-01'
			},
			{
				row_code: 'SOCSO',
				field_path: 'employee_amount',
				new_value: 3,
				effective_from: '2027-06-01'
			}
		]);
		assert.deepEqual(planned, [
			{
				effective_from: '2027-01-01',
				law: { [FAMILY]: { EPF: { lookup: { rate: 2 }, employee_amount: 2 } } }
			},
			{ effective_from: '2027-06-01', law: { [FAMILY]: { SOCSO: { employee_amount: 3 } } } }
		]);
	});

	it('keeps undated law undated: no patch, and the change is named for a person to date', () => {
		for (const date of [null, 'next year']) {
			const { planned, undated } = plan([step('rate', 2, date)]);
			assert.deepEqual(planned, []);
			assert.equal(undated.length, 1);
		}
	});

	it('drops what the law already holds on the date, a later change included', () => {
		assert.equal(plan([step('rate', 1, '2026-12-01')]).planned.length, 0);
		assert.equal(plan([step('rate', 3, '2027-08-01')]).planned.length, 0);
		assert.equal(plan([step('rate', 3, null)]).planned.length, 0);
	});

	it('dedupes against what research already filed, by value and date', () => {
		const known = [{ effective_from: '2026-12-01', law: scheme({ rate: 2, floor: 10 }) }];
		assert.equal(plan([step('rate', 2, '2026-12-01')], { known }).planned.length, 0);
		assert.equal(plan([step('rate', 2, null)], { known }).planned.length, 0);
		assert.equal(plan([step('rate', 2, '2026-12-15')], { known }).planned.length, 1);
	});

	it('reports the same value twice for a date as one change', () => {
		const { planned, proposed, skipped } = plan([
			step('rate', 2, '2026-12-01'),
			step('rate', 2, '2026-12-01')
		]);
		assert.equal(planned.length, 1);
		assert.equal(proposed.length, 1);
		assert.equal(skipped.length, 1);
	});

	it('chains dated steps: a later step reads the finding’s earlier ones, until the law itself changes', () => {
		assert.deepEqual(
			plan([step('floor', 11, '2027-03-01'), step('rate', 2, '2026-12-01')]).planned,
			[
				{ effective_from: '2026-12-01', law: scheme({ rate: 2 }) },
				{ effective_from: '2027-03-01', law: scheme({ floor: 11 }) }
			]
		);
		const drafted = [{ effective_from: '2026-12-01', law: scheme({ rate: 2 }) }];
		assert.deepEqual(plan([step('floor', 11, '2027-03-01')], { drafted }).planned, [
			{ effective_from: '2027-03-01', law: scheme({ floor: 11 }) }
		]);
		assert.deepEqual(plan([step('floor', 21, '2027-08-01')], { drafted }).planned, [
			{ effective_from: '2027-08-01', law: scheme({ floor: 21 }) }
		]);
	});

	it('skips what cannot be a patch: an unknown row, a date not after the law’s first change, a row’s code or place in the chain, an unsafe path', () => {
		for (const change of [
			{ ...step('rate', 2, '2026-12-01'), row_code: 'NOPE' },
			step('rate', 2, '2025-01-01'),
			step('rate', 2, '2026-01-01'),
			{ ...step('rate', 2, '2026-12-01'), field_path: 'code', new_value: 'KWSP' },
			{ ...step('rate', 2, '2026-12-01'), field_path: 'previous', new_value: 'BASIC' },
			{ ...step('rate', 2, '2026-12-01'), field_path: '__proto__.x' }
		]) {
			const { planned, skipped } = plan([change]);
			assert.deepEqual(planned, [], change.field_path);
			assert.equal(skipped.length, 1, change.field_path);
		}
	});

	it('adds, removes and edits by exact declared paths', () => {
		const on = '2027-01-01';
		assert.deepEqual(
			plan([
				{ row_code: 'EPF', field_path: 'lookup.new_key', new_value: 5, effective_from: on },
				{ row_code: 'EPF', field_path: 'lookup.floor', new_value: null, effective_from: on },
				// a value of the law's own blocks names no row
				{ row_code: null, field_path: 'lookup.ceiling', new_value: 200, effective_from: on }
			]).planned,
			[
				{
					effective_from: on,
					law: { ...scheme({ new_key: 5, floor: null }), lookup: { ceiling: 200 } }
				}
			]
		);
		// a row is added without its code, naming its subtotal by code, and removed by null
		assert.deepEqual(
			plan(
				[
					{
						row_code: 'SICK',
						field_path: WHOLE_ROW,
						new_value: { code: 'SICK', days: 3, subtotal: 'BASIC' },
						effective_from: on
					},
					{ row_code: 'ANNUAL', field_path: WHOLE_ROW, new_value: null, effective_from: on }
				],
				{},
				'leave_catalog'
			).planned,
			[
				{
					effective_from: on,
					law: { leave_catalog: { SICK: { days: 3, subtotal: 'BASIC' }, ANNUAL: null } }
				}
			]
		);
	});

	it('recognises official hosts only over https', () => {
		for (const url of [
			'https://www.bpjs-kesehatan.go.id/a',
			'https://www.kwsp.gov.my/b',
			'https://www.cpf.gov.sg/c',
			'https://www.mhlw.go.jp/d',
			'https://www.irs.gov/e'
		])
			assert.equal(officialSource(url), true);
		for (const url of ['http://kwsp.gov.my/a', 'https://example.com', 'not a url'])
			assert.equal(officialSource(url), false);
	});

	it('checks the cited jurisdiction and scheme even when the host appears in the active register', () => {
		const hosts = new Set(['www.kwsp.gov.my', 'registered.example']);
		assert.equal(officialSource('https://www.kwsp.gov.my/rate', 'MY'), true);
		assert.equal(officialSource('https://www.kwsp.gov.my/rate', 'SG', hosts), false);
		assert.equal(officialSource('http://www.kwsp.gov.my/rate', 'MY', hosts), false);
		assert.equal(officialSource('https://user@www.kwsp.gov.my/rate', 'MY', hosts), false);
		assert.equal(officialSource('https://www.irs.gov/rate', 'ID'), false);
		assert.equal(officialSource('https://bola.gov.taipei/', 'TW'), true);
		assert.equal(officialSource('https://registered.example/rate', 'MY', hosts), true);
		assert.equal(officialSource('http://registered.example/rate', 'MY', hosts), false);
		assert.equal(officialSource('https://registered.example/rate', 'MY'), false);
	});

	it('keys an instrument however it is spelled, whichever section a run cites', () => {
		assert.equal(instrumentKey('Act No. 452/1991'), instrumentKey('act no 452 1991'));
		assert.equal(instrumentKey('労働基準法 第32条'), '労働基準法');
		assert.equal(instrumentKey('Act A1651, s. 60F'), instrumentKey('ACT A1651'));
		assert.equal(
			instrumentKey('Employment Act 1955 (Act 265), ss.24(4),(7),(8)'),
			'employment-act-1955-act-265'
		);
		assert.equal(instrumentKey('Labour Code, art. 98(2)'), instrumentKey('Labour Code'));
		// a year names the instrument, never a section of it
		assert.equal(
			instrumentKey('Employees Provident Fund Rules 1991'),
			'employees-provident-fund-rules-1991'
		);
	});

	it('merges repeats, keeps decisions and flags what no family holds', () => {
		const reported = {
			instrument: 'Act 1/2027',
			title: 'T',
			fit: 'VALUE' as const,
			families: ['leave_catalog'],
			source_urls: ['https://a.gov.my/1']
		};
		const fresh = sortFindings(
			[reported, { ...reported, instrument: 'act 1 2027', families: ['claim_catalog'] }],
			[]
		).fresh;
		assert.equal(fresh.length, 1);
		assert.deepEqual(fresh[0]?.families, ['leave_catalog', 'claim_catalog']);
		assert.equal(
			sortFindings([{ ...reported, families: ['visa'] }], []).fresh[0]?.fit,
			'STRUCTURAL'
		);
		const on_file = {
			id: 'f1',
			instrument_key: 'act-1-2027',
			status: 'PROPOSED' as const,
			missing: null,
			families: ['leave_catalog'],
			source_urls: ['https://b.gov.my/2']
		};
		assert.deepEqual(sortFindings([reported], [on_file]).merged, [
			['f1', ['https://b.gov.my/2', 'https://a.gov.my/1']]
		]);
		for (const status of ['REJECTED', 'CONFIRMED'] as const)
			assert.deepEqual(sortFindings([reported], [{ ...on_file, status }]), {
				fresh: [],
				completed: [],
				merged: [],
				decided: ['act-1-2027']
			});
	});

	it('completes a memo by its id or its instrument, and lets one instrument complete two', () => {
		const memo = (id: string, instrument_key: string) => ({
			id,
			instrument_key,
			status: 'PROPOSED' as const,
			missing: 'Its date.',
			families: ['claim_catalog'],
			source_urls: ['https://b.gov.my/2']
		});
		const found = {
			instrument: 'Act 1/2027',
			title: 'Raise',
			fit: 'VALUE' as const,
			families: ['leave_catalog'],
			source_urls: ['https://a.gov.my/1']
		};
		const whole = { ...found, families: ['leave_catalog', 'claim_catalog'] };
		const filed = (reported: readonly object[], known: readonly ReturnType<typeof memo>[]) =>
			sortFindings(
				reported.map((over) => ({ ...found, ...over })),
				known
			);
		for (const [over, known] of [
			[{ memo: 'm1' }, memo('m1', 'a-raise-is-announced')],
			[{}, memo('m1', 'act-1-2027')]
		] as const) {
			const { fresh, completed } = filed([over], [known]);
			assert.deepEqual(fresh, []);
			assert.equal(completed.length, 1);
			const [id, row] = completed[0] ?? [];
			assert.equal(id, 'm1');
			assert.equal(row?.instrument_key, 'act-1-2027');
			assert.deepEqual(row?.families, whole.families);
			assert.deepEqual(row?.source_urls, ['https://a.gov.my/1', 'https://b.gov.my/2']);
		}
		// the instrument that completed a memo is that memo from then on, named or not
		const again = filed([{ memo: 'm1' }, {}], [memo('m1', 'other')]);
		assert.deepEqual([again.fresh.length, again.completed.length], [0, 1]);
		// a memo no row on file is known by is a finding like any other
		assert.equal(filed([{ memo: 'gone' }], [memo('m1', 'other')]).fresh.length, 1);
		const both = filed([{ memo: 'm1' }, { memo: 'm2' }], [memo('m1', 'one'), memo('m2', 'two')]);
		assert.deepEqual(
			both.completed.map(([id, row]) => [id, row.instrument_key]),
			[
				['m1', 'act-1-2027'],
				['m2', 'two']
			]
		);
	});

	it('opens sources from citations: official hosts active, others for a person', () => {
		const rows = [
			{ references: [{ title: 'A', url: 'https://www.cpf.gov.sg/a' }, { title: 'B' }] },
			{ references: [{ title: 'C', url: 'https://www.cpf.gov.sg/c' }] },
			{ references: [{ title: 'D', url: 'https://vanban.chinhphu.vn/d' }] },
			{ references: [{ title: 'D2', url: 'https://example-blog.example/d2' }] },
			{ references: [{ title: 'E', url: 'https://web.archive.org/e' }] },
			{ references: [{ title: 'F', url: 'https://www.mom.gov.sg/f' }] },
			// an archived copy is cited where the host refuses a reader: the host is no source either
			{
				references: [
					{
						title: 'G',
						url: 'https://web.archive.org/web/2020id_/http://www.agency.gov.ph:80/g.pdf'
					}
				]
			}
		];
		assert.deepEqual(
			referenceSources(rows, ['https://www.mom.gov.sg'], 'SG').map((row) => [row.url, row.status]),
			[
				['https://www.cpf.gov.sg', 'ACTIVE'],
				['https://vanban.chinhphu.vn', 'PROPOSED'],
				['https://example-blog.example', 'PROPOSED']
			]
		);
	});
});
