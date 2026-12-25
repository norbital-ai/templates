import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from '@effect/vitest';
import { strFromU8, unzipSync } from 'fflate';
import { cp8dLine, cp8dName } from '../../src/data/model/obligation/service/cp8d.ts';
import { pdf } from '../../src/data/model/obligation/service/annual_documents.ts';
import { eaAnswers } from '../../src/data/model/obligation/service/form_ea.ts';
import {
	fillIr8a,
	idTypeOf,
	ir8aRow,
	localAddress
} from '../../src/data/model/obligation/service/ir8a.ts';
import { personIn, type TaxPerson } from '../../src/data/model/obligation/service/tax_people.ts';
import {
	boxTotal,
	LEFT_OUT,
	yearReturn,
	type BoxItem,
	type FormRules,
	type PaidSlip
} from '../../src/data/model/obligation/service/tax_return.ts';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';

type Line = PayslipBreakdown['lines'][number];
const line = (code: string, amount: number, over: Partial<Line> = {}): Line => ({
	code,
	label: code,
	source: 'adhoc_catalog_entry',
	subtotal: 'EARNINGS',
	party: 'EMPLOYEE',
	direction: 'ADD',
	amount,
	...over
});
const basic = (amount: number, over: Partial<Line> = {}) =>
	line('BASIC', amount, { source: 'employment', ...over });
const slip = (period: string, pay_date: string, lines: readonly Line[]): PaidSlip => ({
	employee_id: 'one',
	period,
	pay_date,
	breakdown: { checkpoints: [], statutory: [], lines }
});
const rules: FormRules = {
	year_of: 'PERIOD',
	boxes: {
		pay: ['employment', 'allowance_catalog'],
		extra: ['ALPHA'],
		exempt: ['GIFT'],
		taken: ['FUND'],
		[LEFT_OUT]: ['claim_catalog_entry']
	}
};
const itemsOf = (of: FormRules, slips: readonly PaidSlip[], year = '2026') =>
	yearReturn(of, slips, year).people.get('one') ?? [];

describe('a yearly tax form', () => {
	it('places an item by its code, else by its kind, month by month', () => {
		const items = itemsOf(rules, [
			slip('2026-01', '2026-01-25', [basic(1000), line('FUND', 110, { direction: 'DEDUCT' })]),
			slip('2026-02', '2026-02-25', [
				basic(1000),
				line('SHIFT', 50, { source: 'allowance_catalog' }),
				line('ALPHA', 20, { source: 'allowance_catalog' })
			])
		]);
		assert.equal(boxTotal(items, 'pay'), 2050);
		assert.equal(boxTotal(items, 'extra'), 20);
		assert.equal(boxTotal(items, 'taken'), -110);
		assert.deepEqual(
			items.find((item) => item.code === 'BASIC')?.months.slice(0, 3),
			[1000, 1000, 0]
		);
	});

	it('names an item the law gives no box, and leaves the employer’s share and what is carried forward alone', () => {
		const read = yearReturn(
			rules,
			[
				slip('2026-01', '2026-01-25', [
					line('MYSTERY', 5),
					line('FUND', 130, { party: 'EMPLOYER' }),
					line('RECOVERY_CARRIED', 9, { source: 'pay_amendment' }),
					line('BILL', 40, { source: 'claim_catalog_entry' })
				])
			],
			'2026'
		);
		assert.deepEqual(read.unplaced, ['MYSTERY']);
		assert.deepEqual(
			read.people.get('one')?.map((item) => item.box),
			[LEFT_OUT]
		);
	});

	it('counts a payslip in the year it was earned or the year it was paid, as the law says', () => {
		const slips = [
			slip('2025-12', '2026-01-05', [basic(1)]),
			slip('2026-12', '2027-01-05', [basic(2)])
		];
		assert.equal(boxTotal(itemsOf(rules, slips), 'pay'), 2);
		assert.equal(boxTotal(itemsOf({ ...rules, year_of: 'PAY_DATE' }, slips), 'pay'), 1);
	});

	it('revises the original year once for a tagged correction but keeps new back pay in the signing year', () => {
		const slips = [
			slip('2026-12', '2026-12-28', [basic(1000)]),
			slip('2027-01', '2027-01-28', [
				basic(1000),
				basic(30, { period: '2026-12' }),
				basic(20, { back_pay_period: '2026-12' })
			])
		];
		assert.equal(boxTotal(itemsOf(rules, slips, '2026'), 'pay'), 1030);
		assert.equal(boxTotal(itemsOf(rules, slips, '2027'), 'pay'), 1020);
		assert.equal(boxTotal(itemsOf({ ...rules, year_of: 'PAY_DATE' }, slips, '2027'), 'pay'), 1050);
	});
	it('counts a correction on the pay date of the month it corrects, where the law goes by the day pay was due', () => {
		const paid_on = (period: string) =>
			({ '2026-11': '2026-12-05', '2026-12': '2027-01-05' })[period];
		const slips = [
			slip('2026-12', '2027-01-05', [basic(1000)]),
			{
				...slip('2027-01', '2027-02-05', [
					basic(1000),
					basic(30, { period: '2026-11' }),
					basic(20, { period: '2026-12' })
				]),
				paid_on
			}
		];
		const due: FormRules = { ...rules, year_of: 'DUE_DATE' };
		assert.equal(boxTotal(itemsOf(due, slips, '2026'), 'pay'), 30);
		assert.equal(boxTotal(itemsOf(due, slips, '2027'), 'pay'), 2020);
	});
	it('leaves out what goes on another form, month by month and correction by correction', () => {
		const leaves_out = (period: string) => period < '2026-03';
		const slips = [
			{ ...slip('2026-02', '2026-02-25', [basic(700)]), leaves_out },
			{
				...slip('2026-03', '2026-03-25', [basic(1000), basic(50, { period: '2026-02' })]),
				leaves_out
			}
		];
		assert.equal(boxTotal(itemsOf(rules, slips), 'pay'), 1000);
	});
	it('puts what is paid for an earlier year in its own box', () => {
		const of: FormRules = { ...rules, year_of: 'PAY_DATE', earlier_years: { pay: 'arrears' } };
		const items = itemsOf(of, [
			slip('2026-01', '2026-01-25', [basic(100), basic(30, { back_pay_period: '2025-11' })])
		]);
		assert.equal(boxTotal(items, 'pay'), 100);
		assert.equal(boxTotal(items, 'arrears'), 30);
	});

	it('moves what is above a yearly limit to another box', () => {
		const of: FormRules = { ...rules, limits: [{ items: ['GIFT'], up_to: 150, above: 'pay' }] };
		const items = itemsOf(of, [
			slip('2026-01', '2026-01-25', [line('GIFT', 100)]),
			slip('2026-02', '2026-02-25', [line('GIFT', 100)])
		]);
		assert.equal(boxTotal(items, 'exempt'), 150);
		assert.equal(boxTotal(items, 'pay'), 50);
	});
});

const item = (box: string, amount: number): BoxItem => ({
	box,
	code: box,
	label: box,
	months: [amount, ...Array.from({ length: 11 }, () => 0)]
});
const stint = (from: string, to: string | null, number = 'E1') => ({
	stint: {
		id: `${from}`,
		employee_id: 'one',
		entity_id: '11111111-1111-4111-8111-000000000001',
		employee_number: number,
		effective_range: { from, to }
	},
	terms: [{ id: 't', effective_from: from, job_title: 'Clerk', engagement: 'EMPLOYEE' }],
	parameters: [],
	profile: {
		id: 'one',
		name: 'Example & Sample',
		identity_number: 'S0000001A',
		date_of_birth: '1990-03-05',
		gender: 'FEMALE'
	},
	dependants: []
});
const person = (items: readonly BoxItem[], over: Partial<TaxPerson> = {}): TaxPerson => {
	const found = personIn([stint('2020-01-01', null)], '2026', items);
	assert.ok(found);
	return { ...found, ...over };
};

describe('a person on a tax form', () => {
	it('has a first and last day only where the year holds them', () => {
		const days = (from: string, to: string | null) => {
			const found = personIn([stint(from, to)], '2026', []);
			return [found?.joined, found?.left];
		};
		assert.deepEqual(days('2020-01-01', null), [null, null]);
		assert.deepEqual(days('2026-02-03', '2026-09-30'), ['2026-02-03', '2026-09-30']);
		assert.deepEqual(days('2026-02-03', '2027-01-31'), ['2026-02-03', null]);
	});

	it('holds what the forms print of them, and nothing else of the person', () => {
		const one = stint('2020-01-01', null);
		const found = personIn(
			[
				{
					...one,
					terms: [{ id: 't', effective_from: '2020-01-01', job_title: 'Clerk', rate: 9000 }],
					profile: { ...one.profile, bank: { bank_account_number: '1' } },
					// the family as it stands when the year ends: one who left it before, or joins it after, is not on the form
					dependants: [
						{ from: '2020-01-01', to: '2024-06-30', has_income: true },
						{ from: '2025-02-01', to: null, has_income: false },
						{ from: '2027-01-01', to: null, has_income: true }
					].map(({ has_income, ...effective_range }) => ({
						id: `d-${effective_range.from}`,
						relation: 'SPOUSE',
						has_income,
						born_on: '1991-01-01',
						effective_range
					}))
				}
			],
			'2026',
			[]
		);
		assert.deepEqual(found?.profile, {
			identity_number: 'S0000001A',
			date_of_birth: '1990-03-05',
			gender: 'FEMALE'
		});
		assert.deepEqual(found?.employment, {
			statutory_parameters: {},
			signed_contract_period: {},
			effective_range: { from: '2020-01-01' },
			terms: { job_title: 'Clerk' },
			payroll: {}
		});
		assert.deepEqual(found?.dependants, [{ relation: 'SPOUSE', has_income: false }]);
	});

	it('who was rehired in the year has one first day and one last', () => {
		const found = personIn(
			[stint('2026-06-01', '2026-11-30'), stint('2026-01-05', '2026-03-31')],
			'2026',
			[]
		);
		assert.deepEqual([found?.joined, found?.left], ['2026-01-05', '2026-11-30']);
	});
});

describe('the IR8A import file', () => {
	it('cuts income to the dollar and rounds a deduction up to it', () => {
		const row = ir8aRow(person([item('salary', 1000.99), item('cpf', -200.01)]), 1);
		assert.equal(row.O, 1000);
		assert.equal(row.AO, 201);
		assert.equal(row.P, undefined);
	});

	it('tells an NRIC from a FIN, and reads a postal code out of an address', () => {
		assert.equal(idTypeOf('S0000001A'), 'NRIC');
		assert.equal(idTypeOf('G0000001A'), 'FIN');
		assert.equal(idTypeOf('E1234567'), null);
		assert.deepEqual(localAddress('1 Example Road, #02-03, Singapore 123456'), {
			details: '1 Example Road, #02-03',
			postal: '123456'
		});
		assert.equal(localAddress('1 Example Road'), null);
	});

	it('writes each person on their own row of the official file, and changes nothing else in it', async () => {
		const blank = new Uint8Array(await readFile('assets/tax-forms/ir8a-import-template.xlsx'));
		const before = unzipSync(blank);
		const after = unzipSync(
			fillIr8a(blank, [person([item('salary', 10)]), person([item('salary', 20)])])
		);
		const changed = Object.keys(before).filter(
			(name) =>
				strFromU8(before[name] ?? new Uint8Array()) !== strFromU8(after[name] ?? new Uint8Array())
		);
		assert.deepEqual(changed.toSorted(), ['xl/sharedStrings.xml', 'xl/worksheets/sheet2.xml']);
		const sheet = strFromU8(after['xl/worksheets/sheet2.xml'] ?? new Uint8Array());
		assert.match(sheet, /<c r="O6" s="\d+"><v>10<\/v><\/c>/);
		assert.match(sheet, /<c r="O7" s="\d+"><v>20<\/v><\/c>/);
		assert.match(
			strFromU8(after['xl/sharedStrings.xml'] ?? new Uint8Array()),
			/Example &amp; Sample/
		);
	});
});

describe('the Malaysian forms', () => {
	it('a CP8D line has 22 fields, whole ringgit cut and tax to the sen', () => {
		const fields = cp8dLine(
			person([item('B1a', 1000.99), item('E1', -110.5), item('D1', -20.35)]),
			{ retirement_age: 60, child_reliefs: {} }
		).split('|');
		assert.equal(fields.length, 22);
		assert.equal(fields[5], '05-03-2050');
		assert.equal(fields[9], '1000');
		assert.equal(fields[16], '110');
		assert.equal(fields[18], '20.35');
		assert.equal(cp8dName('E 1234567890', '2026'), 'P1234567890_2026.txt');
	});

	it('Form EA fills the official page', async () => {
		const answers = eaAnswers(person([item('B1a', 1234.5)]), {
			serial: 1,
			year: '2026',
			company: { name: 'Example', address: 'Example', parameters: {} },
			child_reliefs: {},
			issued: '2027-02-01'
		});
		const said = answers.map(([, , , value]) => String(value));
		assert.equal(said.filter((value) => value === '1,234.50').length, 2);
		assert.ok(!said.some((value) => value.startsWith('-')));
		const blank = async (file: string) => new Uint8Array(await readFile('assets/' + file));
		assert.equal((await pdf(blank, 'form-ea', answers, true)).getPageCount(), 1);
	});
});
