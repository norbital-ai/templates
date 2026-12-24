import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { it } from '@effect/vitest';
import { strFromU8, unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, uuid } from '../kit.ts';
import { generate } from '../../src/data/model/obligation/service/tax_forms.ts';
import {
	combine,
	figuresOf,
	included,
	issues,
	laidOut,
	phFigures,
	supplemented,
	worked,
	type Extras,
	type Review,
	type Side
} from '../../src/data/model/obligation/service/annual.ts';
import {
	excelBytes,
	inputBook,
	importInputs
} from '../../src/data/model/obligation/service/annual_workbook.ts';
const source = async (name: string) => new Uint8Array(await readFile('assets/' + name));
const item = (box: string, n: number) => ({
	box,
	label: box,
	code: box,
	months: [n, ...Array.from({ length: 11 }, () => 0)]
});
const demo = (country: string): Review => ({
	country,
	lookup:
		country === 'PH'
			? {
					schedule: {
						annual_bonus_and_other_benefits: 90000,
						annual_tax: [
							{ up_to: 250000, rate: 0 },
							{ up_to: 400000, rate: 0.15 },
							{ up_to: null, rate: 0.2 }
						],
						nonresident_rate: 0.25
					}
				}
			: {},
	tax: {
		year: '2026',
		company: {
			name: 'Sample Industries',
			address: '1 Example Street',
			parameters: {
				tax_officer_name: 'A Sample',
				telephone: '12345678',
				tax_officer_designation: 'Head of HR'
			}
		},
		people: [
			{
				id: 'demo',
				origin: ENTITY,
				number: 'E001',
				name: 'Sample Employee',
				joined: '2026-01-01',
				left: null,
				profile: {
					identity_number:
						{ SG: 'S0000001A', PH: '123456789', ID: '1234567890123456', TH: '1234567890123' }[
							country
						] ?? '900102010001',
					address: '2 Example Road, Singapore 123456',
					date_of_birth: '1990-01-02',
					gender: 'FEMALE'
				},
				employment: {
					terms: { job_title: 'Analyst', residency_status: 'CITIZEN' },
					engagement: 'EMPLOYEE',
					payroll: { marital_status: 'SINGLE' },
					statutory_parameters: { statutory: { PCB: { registration_number: '1234567890' } } }
				},
				dependants: [],
				items:
					country === 'MY'
						? [item('B1a', 120000.25), item('D1', -9999.88), item('E1', -13200)]
						: [
								item('salary', 120000),
								item('allowances', 4567),
								item('bonus', 91000),
								...(country === 'SG'
									? [item('cpf', -21000)]
									: [
											item('withholding', country === 'PH' ? -11423.05 : -11223),
											item('social', -2880)
										])
							]
			}
		],
		closing: true,
		slips: 12
	}
});
const extras = (c: string): Extras => ({
	company: {
		...(c === 'PH' ? { zip: '1200', rdo: '001' } : {}),
		id:
			{ SG: '202600001A', PH: '123456789000', ID: '1234567890123456', TH: '1234567890123' }[c] ??
			'1234567890'
	},
	demo:
		{
			SG: {
				'Bonus date or Contractual': '2026-12-25',
				Insurance: '100',
				'Car benefit': '450',
				'Other benefit': '25',
				'Share plan': 'ESOP',
				'Issuer UEN': '202600001A',
				'Issuer name': 'Sample Industries',
				'Grant date': '2026-01-10',
				'Exercise date': '2026-11-12',
				'Exercise price': '10',
				'Market price': '15',
				Shares: '120'
			},
			MY: {
				'Tax borne': '150',
				ESOS: '250',
				Benefits: '500',
				'Benefit description': 'Car',
				Accommodation: '1000',
				Address: 'Example Road',
				'TP1 relief': '2200.50',
				'TP1 zakat': '1400.30',
				'Payroll medical insurance': '2210.90',
				'Approved donations': '30'
			},
			PH: {
				'Secondary employer Y/N': 'N',
				'Previous TIN': '123456789',
				'Previous employer': 'Earlier employer',
				'Previous address': '123 Main Road',
				'Previous ZIP': '1111',
				'Exempt benefits': '200',
				'Prior taxable': '205000',
				'Prior tax': '200',

				RDO: '001',
				ZIP: '1200',
				'Substituted filing Y/N': 'N'
			},
			ID: {
				'Resident or Foreign': 'Resident',
				TKU: '1234567890123456000000',
				PTKP: 'K/1',
				'Gross up Y/N': 'Y',
				'Second employer Y/N': 'N',
				'Withholding date': '2026-12-31'
			},
			JP: { 'Adjusted salary': '110000', 'Total deductions': '2880' },
			VN: { 'Authorised Y/N': 'Y' },
			TW: { 'Income code': '50' }
		}[c] ?? {}
});
/** One company's side of a year, on the details HR gave. */
const side = (r: Review, x: Extras, unplaced: readonly string[] = []): Side => ({
	company: ENTITY,
	review: supplemented(r, x),
	details: x,
	unplaced
});
/** A year as its task holds it: worked out, stored as JSON, and read back as the page reads it. */
const kept = (r: Review, x: Extras) => {
	const figures = figuresOf(JSON.parse(JSON.stringify(worked(side(r, x), null, true, []))));
	assert.ok(figures);
	return figures;
};
const lines = (r: Review, x: Extras, unplaced: readonly string[] = []) =>
	issues(supplemented(r, x), x, unplaced);
for (const c of ['SG', 'MY', 'PH', 'ID', 'JP', 'TH', 'VN', 'TW', 'CN'])
	it('makes the ' + c + ' package from the stored figures alone', async () => {
		const r = demo(c),
			v = extras(c);
		const x = await importInputs(r, new Uint8Array(await excelBytes(inputBook(r, v))).buffer);
		assert.deepEqual(x, v);
		const a = kept(r, x);
		assert.deepEqual(a.problems, []);
		assert.match(a.fingerprint, /^[a-f0-9]{64}$/);
		const files = unzipSync(await generate(a, x, a.fingerprint, '2027-01-15', 1, source));
		assert.ok(files['Review/Breakdown.xlsx']);
		assert.ok(files['Review/Additional details.xlsx']);
		assert.ok(strFromU8(files['Read first.txt'] ?? new Uint8Array()).endsWith(a.fingerprint));
		if (c === 'SG') assert.ok(files['Employer/IR8A 2026 batch 1.xlsx']);
		if (c === 'MY') {
			const cp = files['Employer/P1234567890_2026.txt'];
			assert.ok(cp);
			const fields = strFromU8(cp).split('|');
			assert.deepEqual(fields.slice(14, 16), ['2200', '1400.30']);
			assert.equal(fields[20], '2210');
			assert.deepEqual(strFromU8(cp).split('|').slice(9, 13), ['120150', '500', '1000', '250']);
		}
		if (c === 'PH') {
			const ph = files['Employer/1604-C for review.pdf'];
			assert.ok(ph);
			const p = a.tax.people[0];
			assert.ok(p);
			const z = phFigures(a, p, x.demo ?? {});
			assert.equal(z.due, 11623.05);
			assert.equal(z.difference, 0);
			assert.equal(phFigures(a, p, { 'Prior taxable': '277313' }).due, 22500);
			assert.equal(phFigures(a, p, { 'Prior taxable': '277413' }).due, 22520);
			assert.equal(z.free, 93080);
			assert.equal(z.taxable, 122487);
			assert.equal(z.taxable + z.free, z.gross);
		}
		if (c === 'ID') {
			const xml = files['Employer/BPA1.xml'];
			assert.ok(xml);
			assert.match(strFromU8(xml), /<TantiemBonusThr>91000<\/TantiemBonusThr>/);
		}
		if (['CN', 'VN', 'TW', 'ID'].includes(c)) {
			const summary = files['Review/Income summaries/E001.pdf'];
			assert.ok(summary);
			assert.equal((await PDFDocument.load(summary)).getPageCount(), 1);
			assert.equal(files['Employee copies/E001.pdf'], undefined);
		} else {
			const bytes = files['Employee copies/E001.pdf'];
			assert.ok(bytes);
			assert.equal((await PDFDocument.load(bytes)).getPageCount(), c === 'SG' ? 3 : 1);
		}
	});
it('stores the boxes HR’s details fill, and names the year and the details by one fingerprint', () => {
	const r = demo('SG'),
		x = extras('SG');
	const figures = kept(r, x);
	// what HR gave of benefits and shares is in the boxes the server stored
	assert.deepEqual(
		figures.tax.people[0]?.items.flatMap((item) =>
			item.code.startsWith('ANNUAL_') ? [item.box] : []
		),
		['benefits', 'benefits', 'benefits', 'shares']
	);
	assert.equal(kept(r, x).fingerprint, figures.fingerprint);
	const other = { ...x, demo: { ...x.demo, Insurance: '101' } };
	assert.notEqual(kept(r, other).fingerprint, figures.fingerprint);
});
it('says what keeps a partial, unmapped or invalid return from being made', async () => {
	const r = demo('SG'),
		x = extras('SG');
	for (const tax of [
		{ ...r.tax, closing: false },
		{ ...r.tax, people: [...r.tax.people, ...r.tax.people] }
	])
		assert.ok(lines({ ...r, tax }, x).length);
	// a line of the employer names no company; a person's names theirs
	assert.deepEqual(
		lines(r, x, ['unknown']).map((problem) => problem.origin),
		[null]
	);
	assert.deepEqual(
		lines(r, { company: x.company ?? {} }).map((problem) => problem.origin),
		[ENTITY]
	);
	assert.ok(lines({ ...demo('PH'), lookup: {} }, extras('PH')).length);
	await assert.rejects(() => importInputs(demo('MY'), new ArrayBuffer(0)));
	assert.ok(
		lines(demo('ID'), { ...extras('ID'), demo: { ...extras('ID').demo, 'Tax allowance': '1' } })
			.length
	);
});
it('leaves whoever is paid a fee off the form of the year’s wages', () => {
	const on = (country: string, engagement: string) => {
		const [person] = demo(country).tax.people;
		assert.ok(person);
		return included(country, { ...person, employment: { ...person.employment, engagement } });
	};
	const engaged = ['EMPLOYEE', 'INTERN', 'CONSULTANT', 'PAYEE'];
	assert.deepEqual(
		['MY', 'SG', 'ID'].map((country) => engaged.filter((one) => on(country, one))),
		[['EMPLOYEE', 'INTERN'], ['EMPLOYEE', 'INTERN', 'PAYEE'], ['EMPLOYEE']]
	);
});
it('two companies that file as one are judged as one, each told of its own people', () => {
	const r = demo('SG'),
		x = extras('SG');
	const [person] = r.tax.people;
	assert.ok(person);
	const sister = idOf('entity', uuid(900));
	const theirs: Side = {
		...side(
			{
				...r,
				tax: { ...r.tax, people: [{ ...person, id: 'other', number: 'E002', origin: sister }] }
			},
			{}
		),
		company: sister
	};
	const main = worked(side(r, x), theirs, true, []);
	const second = worked(theirs, side(r, x), false, []);
	assert.deepEqual(
		[main.filing, main.tax.people.length, main.problems],
		[{ kind: 'main', partner: sister }, 1, []]
	);
	// the sister's person gave no details: only the sister is told, and the main company's fingerprint names her year
	assert.deepEqual([second.filing, second.problems.length], [{ kind: 'secondary' }, 1]);
	assert.match(second.problems[0] ?? '', /^E002/);
	assert.notEqual(main.fingerprint, worked(side(r, x), null, true, []).fingerprint);
	// who may read both tasks is shown both years side by side; who may not, the main company's own, and no package
	const both = laidOut(main, x, { tax_figures: second, tax_inputs: {} });
	assert.deepEqual(
		[both.by, both.review.tax.people.map(({ number }) => number), both.problems],
		['here', ['E001', 'E002'], second.problems]
	);
	assert.equal(laidOut(main, x, null).by, 'unread');
	assert.equal(laidOut(second, {}, null).by, 'partner');
	// someone both paid is one person; two stints of theirs that overlap stop both returns
	const year = (over: Partial<typeof person>) => ({ ...r.tax, people: [{ ...person, ...over }] });
	assert.deepEqual(
		combine(
			year({ joined: '2026-01-01', left: '2026-06-30' }),
			year({ joined: '2026-07-01', left: null })
		)?.people.map((one) => [one.joined, one.left, one.items.length]),
		[['2026-01-01', null, person.items.length * 2]]
	);
	assert.equal(combine(year({ left: '2026-08-31' }), year({ joined: '2026-07-01' })), null);
});
