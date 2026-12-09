import { describe, expect, it } from 'vitest';
import type { Json } from '@norbital-ai/fuselage';
import { calculated, codesOf } from '../src/lib/checks.js';
import { problemOf, withKeys, type DocumentType, type Lookup } from '../src/lib/document-type.js';
import { corrected, fits, valuesOf } from '../src/lib/values.js';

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
/** Each lookup's answer: where, pass or the problem. */
const answers = (rule: Lookup, held: Json, entries: ReturnType<typeof entry>[]) =>
	calculated({ ...type, rules: [], lookups: [rule] }, held, entries).flatMap((check) =>
		check.kind === 'lookup' ? [[check.path, check.problem ?? check.status]] : []
	);

describe('rules', () => {
	const rule = (held: Json) => calculated(type, held, []).find((check) => check.kind === 'rule');
	it('hold, or do not, or cannot be worked out', () => {
		expect(rule(values)).toMatchObject({ status: 'pass' });
		expect(rule({ head: { total: 11, limit: 10 } })).toMatchObject({
			status: 'fail',
			problem: 'broken'
		});
		expect(rule({ head: { total: 11 } })).toMatchObject({ status: 'fail', problem: 'no_value' });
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
	it('allow a percentage either side', () => {
		const within = (price: number) =>
			answers(lookup({ compare: 'within_percent', percent: 5 }), { rows: [{ code: 'A', price }] }, [
				entry('A', { most: 100 })
			]);
		expect(within(105)).toEqual([['rows[0].price', 'pass']]);
		expect(within(94.9)).toEqual([['rows[0].price', 'too_far']]);
	});
	it('say when there is nothing to look up, rather than pass', () => {
		expect(answers(lookup(), { rows: [] }, [])).toEqual([[undefined, 'no_value']]);
		expect(answers(lookup(), { rows: [{ price: 3 }] }, [])).toEqual([['rows[0].price', 'no_code']]);
	});
	it('only warn when the check says so', () => {
		const [, check] = calculated(
			{ ...type, rules: [], lookups: [lookup({ severity: 'warning' })] },
			{ head: { code: 'H' }, rows: [{ code: 'Z', price: 1 }] },
			[]
		).toReversed();
		expect(check ?? null).toBeNull();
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
	it('stand over what was read, and fill in what was not', () => {
		const held = corrected(values, [
			{ path: 'head.total', value: 7 },
			{ path: 'rows[1].price', value: 8 },
			{ path: 'rows[9].price', value: 1 }
		]);
		expect(
			Object.fromEntries(valuesOf(type.sections, held).map((one) => [one.path, one.value]))
		).toMatchObject({ 'head.total': 7, 'rows[0].price': 9, 'rows[1].price': 8 });
		expect(corrected(null, [{ path: 'head.code', value: 'H' }])).toEqual({ head: { code: 'H' } });
	});
	it('must be the kind of value the field holds', () => {
		const field = { title: 'One', key: 'one' };
		expect(fits({ ...field, type: 'number' }, 'nine')).toBe(false);
		expect(fits({ ...field, type: 'date' }, '2026-01-31')).toBe(true);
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
			'a formula over no value',
			{ rules: [{ name: 'R', formula: 'nowhere.x == 1', severity: 'error' }] },
			'errors.type_rule'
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
		]
	] as const)('is not published with %s', (_, wrong, key) => {
		expect(problemOf({ ...type, ...wrong }, tables)?.key).toBe(key);
	});
	it('is published when all of it can work', () => {
		expect(problemOf({ ...type, lookups: [lookup()] }, tables)).toBeNull();
	});
});
