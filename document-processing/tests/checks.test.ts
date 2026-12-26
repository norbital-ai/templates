import { describe, expect, it } from 'vitest';
import type { Json } from '@norbital-ai/fuselage';
import { calculated, codesOf, type Check } from '../src/lib/checks.js';
import { problemOf, withKeys, type DocumentType, type Lookup } from '../src/lib/document-type.js';
import { fileName, report } from '../src/lib/report.js';
import { parseCsvSheet } from '../src/lib/source-file.js';
import {
	corrected,
	dedupeCorrections,
	fits,
	invalidCorrection,
	valuesOf
} from '../src/lib/values.js';
import { attributesIn } from '../src/data/model/lookup_tables/lookup_entries/+entries.sync.js';

const type: DocumentType = {
	named_by: null,
	sections: [
		{
			key: 'head',
			title: 'Head',
			fields: [
				{ key: 'code', title: 'Code', type: 'text', required: true },
				{ key: 'total', title: 'Total', type: 'number' },
				{ key: 'limit', title: 'Limit', type: 'number' }
			]
		},
		{
			key: 'rows',
			title: 'Rows',
			repeats: true,
			fields: [
				{ key: 'code', title: 'Code', type: 'text', required: true },
				{ key: 'price', title: 'Price', type: 'number' }
			]
		}
	],
	rules: [{ name: 'Within', formula: 'head.total <= head.limit', severity: 'error' }],
	lookups: [],
	semantic_checks: []
};
const lookup = (more: Partial<Lookup> = {}): Lookup => ({
	name: 'Price',
	value: 'rows[].price',
	table: 'list',
	code: 'rows[].code',
	compare: 'at_most',
	attribute: 'most',
	severity: 'error',
	...more
});
const entry = (code: string, attributes: { [name: string]: Json }) => ({
	table: 'list',
	code,
	label: code,
	attributes
});
const values: Json = {
	head: { code: 'H', total: 5, limit: 10 },
	rows: [
		{ code: 'A', price: 9 },
		{ code: 'B', price: 12 },
		{ code: 'Z', price: 1 }
	]
};
const answers = (rule: Lookup, held: Json, entries: ReturnType<typeof entry>[]) =>
	calculated({ ...type, rules: [], lookups: [rule] }, held, entries).flatMap((check) =>
		check.kind === 'lookup' ? [[check.path, check.problem ?? check.status]] : []
	);

describe('rules', () => {
	const rule = (held: Json) => calculated(type, held, []).find((check) => check.kind === 'rule');
	it('hold, or do not, or cannot be worked out without leaking engine errors', () => {
		expect(rule(values)).toMatchObject({ status: 'pass' });
		expect(rule({ head: { total: 11, limit: 10 } })).toMatchObject({
			status: 'fail',
			problem: 'broken'
		});
		const missing = rule({ head: { total: 11 } });
		expect(missing).toEqual({ kind: 'rule', name: 'Within', status: 'fail', problem: 'no_value' });
	});
});

describe('lookups', () => {
	it('compare each line with its own entry', () => {
		expect(answers(lookup(), values, [entry('A', { most: 10 }), entry('B', { most: 10 })])).toEqual(
			[
				['rows[0].price', 'pass'],
				['rows[1].price', 'too_high'],
				['rows[2].price', 'not_listed']
			]
		);
	});
	it('compare a line with the entry the whole document names', () => {
		expect(
			answers(lookup({ code: 'head.code', compare: 'at_least' }), values, [entry('H', { most: 9 })])
		).toEqual([
			['rows[0].price', 'pass'],
			['rows[1].price', 'pass'],
			['rows[2].price', 'too_low']
		]);
	});
	it.each([
		['equal_to', 9, 'pass'],
		['equal_to', '9', 'pass'],
		['equal_to', 8, 'different'],
		['at_most', 'nine', 'not_a_number'],
		['at_most', null, 'no_reference']
	] as const)('%s %s is %s', (compare, most, answer) => {
		const held = { rows: [{ code: 'A', price: 9 }] };
		expect(answers(lookup({ compare }), held, [entry('A', { most })])).toEqual([
			['rows[0].price', answer]
		]);
	});
	it('allow a percentage either side including IEEE-754 exact boundaries', () => {
		const within = (ref: number, pct: number, price: number) =>
			answers(
				lookup({ compare: 'within_percent', percent: pct }),
				{ rows: [{ code: 'A', price }] },
				[entry('A', { most: ref })]
			);
		expect(within(100, 5, 105)).toEqual([['rows[0].price', 'pass']]);
		expect(within(100, 5, 94.9)).toEqual([['rows[0].price', 'too_far']]);
		expect(within(1.0, 10, 1.1)).toEqual([['rows[0].price', 'pass']]);
		expect(within(10, 3, 10.3)).toEqual([['rows[0].price', 'pass']]);
		expect(within(10, 3, 9.7)).toEqual([['rows[0].price', 'pass']]);
		expect(within(0, 5, 0)).toEqual([['rows[0].price', 'pass']]);
		expect(within(0, 5, 0.001)).toEqual([['rows[0].price', 'too_far']]);
	});
	it('say when there is nothing to look up, rather than pass', () => {
		expect(answers(lookup(), { rows: [] }, [])).toEqual([[undefined, 'no_value']]);
		expect(answers(lookup(), { rows: [{ price: 3 }] }, [])).toEqual([['rows[0].price', 'no_code']]);
	});
	it('only warn when the check says so', () => {
		const checks = calculated(
			{ ...type, rules: [], lookups: [lookup({ severity: 'warning' })] },
			{ head: { code: 'H' }, rows: [{ code: 'Z', price: 1 }] },
			[]
		);
		expect(checks).toEqual([
			expect.objectContaining({
				kind: 'lookup',
				name: 'Price',
				status: 'warn',
				problem: 'not_listed',
				path: 'rows[0].price',
				code: 'Z'
			})
		]);
	});
	it('need only the entries their codes name', () => {
		expect(codesOf({ ...type, lookups: [lookup()] }, values)).toEqual([
			{ table: 'list', code: 'A' },
			{ table: 'list', code: 'B' },
			{ table: 'list', code: 'Z' }
		]);
	});
});

describe('required values', () => {
	it('fail when they were not read, on every line', () => {
		expect(
			calculated({ ...type, rules: [] }, { head: {}, rows: [{ code: 'A' }, { price: 1 }] }, []).map(
				(check) => [check.name, check.path]
			)
		).toEqual([
			['Head · Code', 'head.code'],
			['Rows · Code', 'rows[1].code']
		]);
	});
	it('fail for a list with no lines', () => {
		expect(
			calculated({ ...type, rules: [] }, { head: { code: 'H' } }, []).map((check) => check.name)
		).toEqual(['Rows']);
	});
});

describe('corrections', () => {
	it('stand over what was read, support repeating row add/remove, and deduplicate by path', () => {
		const held = corrected(values, [
			{ path: 'head.total', value: 7 },
			{ path: 'head.total', value: 8 },
			{ path: 'rows[1].price', value: 8 },
			{ path: 'rows[9].price', value: 1 }
		]);
		expect(
			Object.fromEntries(valuesOf(type.sections, held).map((one) => [one.path, one.value]))
		).toMatchObject({ 'head.total': 8, 'rows[0].price': 9, 'rows[1].price': 8 });
		expect(corrected(null, [{ path: 'head.code', value: 'H' }])).toEqual({ head: { code: 'H' } });
		expect(
			dedupeCorrections([
				{ path: 'head.total', value: 1 },
				{ path: 'head.total', value: 2 }
			])
		).toEqual([{ path: 'head.total', value: 2 }]);

		const withAddedRow = corrected(values, [
			{
				path: 'rows',
				value: [
					{ code: 'A', price: 9 },
					{ code: 'N', price: 4 }
				]
			},
			{ path: 'rows[1].price', value: 5 }
		]);
		expect(
			valuesOf(type.sections, withAddedRow).filter((v) => v.sectionKey === 'rows')
		).toHaveLength(4);
		expect(
			valuesOf(type.sections, withAddedRow).find((v) => v.path === 'rows[1].price')?.value
		).toBe(5);
	});

	it('rejects unknown paths, out-of-bounds indices, and invalid types', () => {
		expect(invalidCorrection(type.sections, values, [{ path: 'foo.bar', value: 1 }])).toBe(
			'foo.bar'
		);
		expect(invalidCorrection(type.sections, values, [{ path: 'rows[99].price', value: 1 }])).toBe(
			'Price'
		);
		expect(invalidCorrection(type.sections, values, [{ path: 'head[0].code', value: 'x' }])).toBe(
			'Code'
		);
		expect(invalidCorrection(type.sections, values, [{ path: 'rows.price', value: 1 }])).toBe(
			'Price'
		);
		expect(invalidCorrection(type.sections, values, [{ path: 'head', value: [] }])).toBe('Head');
		expect(
			invalidCorrection(type.sections, values, [
				{ path: 'rows', value: [{ code: 'N', price: 'bad' }] }
			])
		).toBe('Price');
		expect(
			invalidCorrection(type.sections, values, [
				{ path: 'rows', value: [{ code: 'N', price: 10 }] },
				{ path: 'rows[0].price', value: 12 }
			])
		).toBeNull();
	});

	it('enforces finite numbers and real calendar dates', () => {
		const field = { title: 'One', key: 'one' };
		expect(fits({ ...field, type: 'number' }, 'nine')).toBe(false);
		expect(fits({ ...field, type: 'number' }, Number.NaN)).toBe(false);
		expect(fits({ ...field, type: 'number' }, Number.POSITIVE_INFINITY)).toBe(false);
		expect(fits({ ...field, type: 'date' }, '2026-01-31')).toBe(true);
		expect(fits({ ...field, type: 'date' }, '2024-02-29')).toBe(true);
		expect(fits({ ...field, type: 'date' }, '2026-02-29')).toBe(false);
		expect(fits({ ...field, type: 'date' }, '2026-02-31')).toBe(false);
		expect(fits({ ...field, type: 'date' }, '1900-02-29')).toBe(false);
		expect(fits({ ...field, type: 'date' }, '2000-02-29')).toBe(true);
		expect(fits({ ...field, type: 'date' }, '31 Jan')).toBe(false);
		expect(fits({ ...field, type: 'choice', choices: ['a'] }, 'b')).toBe(false);
		expect(fits({ ...field, type: 'text' }, null)).toBe(true);
	});
});

describe('a document type', () => {
	const tables = new Set(['list']);
	it('names its values after their titles', () => {
		const [section] = withKeys([
			{
				title: 'Invoice lines',
				fields: [
					{ title: 'Unit price', type: 'number' },
					{ title: 'Unit price', type: 'number' },
					{ title: '单价', type: 'number' }
				]
			}
		]);
		expect(section?.key).toBe('invoice_lines');
		expect(section?.fields.map(({ key }) => key)).toEqual([
			'unit_price',
			'unit_price_2',
			'value_3'
		]);
	});
	it.each([
		['nothing to read', { sections: [] }, 'errors.type_empty'],
		[
			'blank group title',
			{ sections: [{ key: 'a', title: '  ', fields: [{ key: 'x', title: 'X', type: 'text' }] }] },
			'errors.type_title'
		],
		[
			'two values by one key',
			{
				sections: [
					{
						...type.sections?.[0],
						title: 'H',
						key: 'a',
						fields: [
							{ key: 'x', title: 'X', type: 'text' },
							{ key: 'x', title: 'Y', type: 'text' }
						]
					}
				]
			},
			'errors.type_key'
		],
		[
			'a choice of nothing',
			{ sections: [{ key: 'a', title: 'A', fields: [{ key: 'x', title: 'X', type: 'choice' }] }] },
			'errors.type_choices'
		],
		['a name from no value', { named_by: ['head.nothing'] }, 'errors.type_path'],
		[
			'blank rule name',
			{ rules: [{ name: ' ', formula: 'head.total <= head.limit', severity: 'error' }] },
			'errors.type_check_name'
		],
		[
			'duplicate rule names',
			{
				rules: [
					{ name: 'R', formula: 'head.total <= head.limit', severity: 'error' },
					{ name: 'R', formula: 'head.total >= 0.0', severity: 'warning' }
				]
			},
			'errors.type_duplicate_name'
		],
		[
			'a formula over no value',
			{ rules: [{ name: 'R', formula: 'nowhere.x == 1', severity: 'error' }] },
			'errors.type_rule'
		],
		[
			'duplicate lookup names',
			{ lookups: [lookup({ name: 'Dup' }), lookup({ name: 'Dup' })] },
			'errors.type_duplicate_name'
		],
		[
			'a lookup of no value',
			{ lookups: [lookup({ value: 'rows[].nothing' })] },
			'errors.type_path'
		],
		[
			'a code from another list',
			{ lookups: [lookup({ value: 'head.total' })] },
			'errors.type_path'
		],
		['a lookup in no table', { lookups: [lookup({ table: 'gone' })] }, 'errors.type_table'],
		['a lookup of no figure', { lookups: [lookup({ attribute: null })] }, 'errors.type_attribute'],
		[
			'a range of no width',
			{ lookups: [lookup({ compare: 'within_percent' })] },
			'errors.type_percent'
		],
		[
			'duplicate semantic check names',
			{
				semantic_checks: [
					{ name: 'Signed', question: 'Q1?', severity: 'error' },
					{ name: 'Signed', question: 'Q2?', severity: 'warning' }
				]
			},
			'errors.type_duplicate_name'
		],
		[
			'blank semantic question',
			{ semantic_checks: [{ name: 'Signed', question: '  ', severity: 'error' }] },
			'errors.type_question'
		]
	] as const)('is not published with %s', (_, wrong, key) => {
		expect(problemOf({ ...type, ...wrong }, tables)?.key).toBe(key);
	});
	it('is published when all of it can work', () => {
		expect(problemOf({ ...type, lookups: [lookup()] }, tables)).toBeNull();
	});
});

describe('report and file helpers', () => {
	it('explains every check problem cleanly and guards empty title and checks', () => {
		const problems: readonly Check[] = [
			{ kind: 'required', name: 'Req', status: 'fail', problem: 'no_value' },
			{ kind: 'rule', name: 'RuleBroken', status: 'fail', problem: 'broken' },
			{ kind: 'lookup', name: 'NoCode', status: 'fail', problem: 'no_code' },
			{ kind: 'lookup', name: 'NotListed', status: 'fail', problem: 'not_listed', code: 'X' },
			{ kind: 'lookup', name: 'NoRef', status: 'fail', problem: 'no_reference', code: 'X' },
			{
				kind: 'lookup',
				name: 'NotNum',
				status: 'fail',
				problem: 'not_a_number',
				read: 'abc',
				reference: '10'
			},
			{ kind: 'semantic', name: 'NoEv', status: 'warn', problem: 'no_evidence' },
			{ kind: 'semantic', name: 'NoAns', status: 'warn', problem: 'not_answered' },
			{ kind: 'page', name: 'p1', status: 'warn', problem: 'unreadable' }
		];
		for (const lang of ['en', 'zh'] as const) {
			const html = report(
				{
					doc_no: 'DOC-2026-0001',
					title: '',
					status: 'needs_review',
					extracted: { head: { code: 'H' } },
					corrections: [{ path: 'orphan.field', value: 1 }],
					checks: problems,
					review_note: null,
					type: { title: 'Claim v1', sections: type.sections },
					reviewer: null
				},
				lang
			);
			expect(html).toContain('<title>DOC-2026-0001</title>');
			expect(html).not.toContain('<td></td>');
			expect(html).not.toContain('marked *');
			expect(html).not.toContain('标 *');
		}
		const emptyChecks = report(
			{
				doc_no: 'DOC-2026-0002',
				title: 'A & <B>',
				status: 'needs_review',
				extracted: null,
				corrections: null,
				checks: [],
				review_note: null,
				type: { title: 'Claim v1', sections: type.sections },
				reviewer: null
			},
			'en'
		);
		expect(emptyChecks).toContain('A &amp; &lt;B&gt;');
		expect(emptyChecks).toContain('Nothing to check.');
		expect(fileName({ doc_no: 'DOC-2026-0002', title: '' })).toBe('DOC-2026-0002');
	});

	it('parses lookup attributes and CSV sheets strictly', () => {
		expect(attributesIn('=120')).toBeNull();
		expect(attributesIn('max=Infinity')).toEqual({ max: 'Infinity' });
		expect(attributesIn('max_price=120; currency=SGD')).toEqual({
			max_price: 120,
			currency: 'SGD'
		});
		expect(parseCsvSheet('\uFEFF"Item,Name",Price\r\n"Bolt ""M12""",12\r\n', 'items.csv')).toEqual({
			sheets: [{ name: 'items.csv', columns: ['Item,Name', 'Price'], rows: [['Bolt "M12"', '12']] }]
		});
	});
});
