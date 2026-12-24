// The sheets HR fills in, through their models' file syncs as a table's toolbar starts them: leave, claims, ad hoc
// entries, loans and their repayments, workplace cases and the companies' holidays. Each row is written by its model's
// own guarded create; a row that cannot be is refused with the file, naming the row in the catalogue's words.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { ENTITY, pack, storedQuery, uuid, withSister, workspace } from '../kit.ts';
import { exported, imported, type Sheet } from './sheets.ts';

const company = { entity_id: ENTITY };
const leave = (t: Kit, sheet: Sheet) =>
	imported(t, 'leave_catalog_entry.$import.sheet', sheet, undefined, (caller, file) =>
		caller.sync_control('leave_catalog_entry', 'sheet', { mode: 'import', file, context: company })
	);
const claims = (t: Kit, sheet: Sheet) =>
	imported(t, 'claim_catalog_entry.$import.sheet', sheet, undefined, (caller, file) =>
		caller.sync_control('claim_catalog_entry', 'sheet', { mode: 'import', file, context: company })
	);
const adhoc = (t: Kit, sheet: Sheet) =>
	imported(t, 'adhoc_catalog_entry.$import.sheet', sheet, undefined, (caller, file) =>
		caller.sync_control('adhoc_catalog_entry', 'sheet', { mode: 'import', file, context: company })
	);
const loans = (t: Kit, sheet: Sheet) =>
	imported(t, 'loan_catalog_entry.$import.loans', sheet, undefined, (caller, file) =>
		caller.sync_control('loan_catalog_entry', 'loans', { mode: 'import', file, context: company })
	);
const repayments = (t: Kit, sheet: Sheet) =>
	imported(t, 'loan_catalog_entry.$import.repayments', sheet, undefined, (caller, file) =>
		caller.sync_control('loan_catalog_entry', 'repayments', {
			mode: 'import',
			file,
			context: company
		})
	);
const cases = (t: Kit, sheet: Sheet) =>
	imported(t, 'workplace_case_catalog_entry.$import.sheet', sheet, undefined, (caller, file) =>
		caller.sync_control('workplace_case_catalog_entry', 'sheet', {
			mode: 'import',
			file,
			context: company
		})
	);
const holidays = (t: Kit, sheet: Sheet) =>
	imported(t, 'holiday.$import.sheet', sheet, undefined, (caller, file) =>
		caller.sync_control('holiday', 'sheet', { mode: 'import', file })
	);

const CLAIM = ['employee_number', 'catalog_code', 'incurred_on', 'quantity'];
const LOAN = ['employee_number', 'catalog_code', 'quantity', 'repayment_from', 'repayment_to'];
const REPAYMENT = ['employee_number', 'loan_code', 'amount', 'paid_on'];
const CASE = ['employee_number', 'kind', 'opened_on', 'severity', 'inputs'];
const HOLIDAY = ['company', 'date', 'name', 'kind', 'replaces'];

it.layer(
	workspace({
		// W1 of Entity since 2025, under the fixture's law, and a sister company
		seed: withSister(pack('ZZ', 'Asia/Kuala_Lumpur', {}, {}, [], [])),
		now: '2026-03-20T02:00:00.000Z'
	}),
	{ excludeTestServices: true }
)('the sheets of entries and holidays', (it) => {
	it.effect('claims are added by caption or field name, and never twice', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const good = ['W1', 'MEDICAL_CLAIM', '2026-03-02', 80];
			// the columns by their captions, as the template writes them
			const first = yield* claims(t, [
				['Employee number', 'Claim type', 'Incurred on', 'Amount claimed'],
				good
			]);
			assert.equal(first.applied, true);
			const { claim_catalog_entry: stored } = yield* storedQuery(t, {
				claim_catalog_entry: { limit: 10 }
			});
			assert.deepEqual(
				stored.rows.map((row) => [row.entity_id, row.catalog_code, row.incurred_on, row.quantity]),
				[[ENTITY, 'MEDICAL_CLAIM', '2026-03-02', '80']]
			);
			// what is already recorded is not planned twice, nor what the file states twice
			assert.equal((yield* claims(t, [CLAIM, good])).refused, 'Row 2 is already recorded.');
			const later = ['W1', 'MEDICAL_CLAIM', '2026-03-03', 80];
			assert.equal((yield* claims(t, [CLAIM, later, later])).refused, 'Row 3 repeats row 2.');
			assert.equal(
				(yield* claims(t, [CLAIM, later, ['W1', 'MEDICAL_CLAIM', '2026-03-04', 0]])).refused,
				'Row 3: enter an amount above zero.'
			);
			assert.equal(
				(yield* claims(t, [CLAIM, ['W9', 'MEDICAL_CLAIM', '2026-03-03', 80]])).refused,
				'Row 2: no employee of this company has the number W9.'
			);
			// the model's own write refuses a code its law does not hold, and the host a cell of the wrong kind
			assert.deepEqual((yield* claims(t, [CLAIM, ['W1', 'DENTAL', '2026-03-03', 80]])).findings, [
				'0: DENTAL is not a row of the law this company follows (ZZ).'
			]);
			assert.deepEqual(
				(yield* claims(t, [CLAIM, ['W1', 'MEDICAL_CLAIM', '3 March', 'eighty']])).findings,
				['2 Incurred on: expected a date (YYYY-MM-DD)', '2 Amount claimed: expected a decimal']
			);
			// one bad row refuses the file: nothing of it was written, and a sheet of no rows writes nothing
			assert.equal((yield* claims(t, [CLAIM])).applied, true);
			assert.equal(
				(yield* storedQuery(t, { claim_catalog_entry: { limit: 10 } })).claim_catalog_entry.rows
					.length,
				1
			);
			// Export writes the company's claims as the sheet reads them back
			assert.equal(
				yield* exported(t, (caller) =>
					caller.sync_control('claim_catalog_entry', 'sheet', {
						mode: 'export',
						to: 'csv',
						context: company
					})
				),
				'Employee number,Claim type,Incurred on,Amount claimed\nW1,MEDICAL_CLAIM,2026-03-02,80'
			);
		})
	);

	it.effect('ad hoc entries carry what they are for', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const header = ['employee_number', 'catalog_code', 'description', 'incurred_on', 'quantity'];
			yield* adhoc(t, [header, ['W1', 'BONUS', 'March', '2026-03-02', 75]]);
			// the same amount for something else is another entry
			yield* adhoc(t, [header, ['W1', 'BONUS', 'Referral', '2026-03-02', 75]]);
			const { adhoc_catalog_entry: stored } = yield* storedQuery(t, {
				adhoc_catalog_entry: { limit: 10 }
			});
			assert.deepEqual(stored.rows.map((row) => [row.description, row.quantity, row.unit]).sort(), [
				['March', '75', 'MONEY'],
				['Referral', '75', 'MONEY']
			]);
			assert.equal(
				(yield* adhoc(t, [header, ['W1', 'BONUS', 'March', '2026-03-02', 75]])).refused,
				'Row 2 is already recorded.'
			);
			assert.deepEqual(
				(yield* adhoc(t, [header, ['W1', 'BONUS', null, '2026-03-05', 75]])).findings,
				['2 Description: is required']
			);
		})
	);

	it.effect('leave is a range or a list of days, read into half-day slots', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const slots = storedQuery(t, {
				leave_catalog_entry: {
					limit: 10,
					leave_catalog_entry_day: { fields: ['incurred_on', 'part'], limit: 100 }
				}
			}).pipe(
				Effect.map(({ leave_catalog_entry }) =>
					leave_catalog_entry.rows
						.map((row) =>
							row.leave_catalog_entry_day.map((slot) => `${slot.incurred_on} ${slot.part}`).sort()
						)
						.sort()
				)
			);
			const RANGE = ['employee_number', 'catalog_code', 'from', 'from_part', 'to', 'to_part'];
			// from the afternoon of the 9th to the morning of the 11th
			yield* leave(t, [RANGE, ['W1', 'NPL', '2026-03-09', 'PM', '2026-03-11', 'AM']]);
			const ranged = ['2026-03-09 PM', '2026-03-10 AM', '2026-03-10 PM', '2026-03-11 AM'];
			assert.deepEqual(yield* slots, [ranged]);
			const LIST = ['employee_number', 'catalog_code', 'days'];
			yield* leave(t, [LIST, ['W1', 'NPL', '2026-03-12; 2026-03-13 AM']]);
			assert.deepEqual(yield* slots, [ranged, ['2026-03-12 AM', '2026-03-12 PM', '2026-03-13 AM']]);
			// Export lists an entry's days as the `days` column reads them back
			assert.match(
				yield* exported(t, (caller) =>
					caller.sync_control('leave_catalog_entry', 'sheet', {
						mode: 'export',
						to: 'csv',
						context: company
					})
				),
				/^Employee number,Leave type,From,From part,To,To part,Days\n[^]*W1,NPL,,,,,2026-03-12; 2026-03-13 AM/
			);
			// a half-day other leave covers is the model's own to refuse
			assert.deepEqual((yield* leave(t, [LIST, ['W1', 'NPL', '2026-03-13 AM']])).findings, [
				'0: Leave already covers 2026-03-13.'
			]);
			assert.equal(
				(yield* leave(t, [LIST, ['W1', 'NPL', '2026-03-16; 17 March']])).refused,
				'Row 2: "17 March" is not a date, alone or followed by AM or PM.'
			);
			assert.equal(
				(yield* leave(t, [RANGE, ['W1', 'NPL', '2026-03-16', 'PM', '2026-03-16', 'AM']])).refused,
				'Row 2 names no day of leave: enter a from date, or a days list such as 2026-03-05 AM; 2026-03-06.'
			);
			assert.equal(
				(yield* leave(t, [RANGE, ['W1', 'NPL', '2026-03-16', null, '2027-03-18', null]])).refused,
				'Row 2: 2026-03-16 to 2027-03-18 is longer than a year.'
			);
		})
	);

	it.effect('a loan, then its repayments, which find the loan by its code', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const loan = ['W1', 'LOAN_RECOVERY_FESTIVE_ADVANCE', 1200, '2026-03-01', '2026-08-31'];
			yield* loans(t, [LOAN, loan]);
			const { loan_catalog_entry: held } = yield* storedQuery(t, {
				loan_catalog_entry: { limit: 10 }
			});
			assert.deepEqual(
				held.rows.map((row) => [row.quantity, row.repayment_period]),
				[['1200', { from: '2026-03-01', to: '2026-08-31' }]]
			);
			assert.equal((yield* loans(t, [LOAN, loan])).refused, 'Row 2 is already recorded.');
			// however the loan's code is typed
			const paid = ['W1', 'loan recovery festive advance', 200, '2026-03-25'];
			yield* repayments(t, [REPAYMENT, paid]);
			const { loan_catalog_entry_repayment: instalments } = yield* storedQuery(t, {
				loan_catalog_entry_repayment: { limit: 10 }
			});
			assert.deepEqual(
				instalments.rows.map((row) => [row.loan_id, row.entity_id, row.amount, row.paid_on]),
				[[held.rows[0]?.id, ENTITY, '200', '2026-03-25']]
			);
			assert.equal((yield* repayments(t, [REPAYMENT, paid])).refused, 'Row 2 is already recorded.');
			assert.equal(
				(yield* repayments(t, [REPAYMENT, ['W1', 'STAFF_LOAN', 200, '2026-04-25']])).refused,
				'Row 2: the loan code or id names none of W1’s loans.'
			);
			// a second loan of the code: only its id tells them apart
			yield* loans(t, [
				LOAN,
				['W1', 'LOAN_RECOVERY_FESTIVE_ADVANCE', 300, '2026-04-01', '2026-06-30']
			]);
			assert.equal(
				(yield* repayments(t, [
					REPAYMENT,
					['W1', 'LOAN_RECOVERY_FESTIVE_ADVANCE', 100, '2026-04-25']
				])).refused,
				'Row 2: W1 has more than one loan of this code; enter its loan id.'
			);
			const byId = yield* repayments(t, [
				['employee_number', 'loan_id', 'amount', 'paid_on'],
				['W1', held.rows[0]?.id ?? '', 100, '2026-04-25']
			]);
			assert.equal(byId.applied, true);
			// a period that ends before it starts is the model's own to refuse
			assert.match(
				(yield* loans(t, [
					LOAN,
					['W1', 'LOAN_RECOVERY_FESTIVE_ADVANCE', 50, '2026-03-01', '2026-02-01']
				])).findings[0] ?? '',
				/^2 repayment_period: .*'from' is after 'to'/
			);
		})
	);

	it.effect('a workplace case carries its inputs, and the model says which are missing', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const accident = [
				'W1',
				'WORKPLACE_ACCIDENT',
				'2026-03-03',
				'MINOR_INJURY',
				'{"accident_type":"INDUSTRIAL"}'
			];
			yield* cases(t, [CASE, accident]);
			const { workplace_case_catalog_entry: stored } = yield* storedQuery(t, {
				workplace_case_catalog_entry: { limit: 10 }
			});
			assert.deepEqual(
				stored.rows.map((row) => [row.catalog_code, row.kind, row.severity, row.inputs]),
				[
					[
						'WORKPLACE_ACCIDENT',
						'WORKPLACE_ACCIDENT',
						'MINOR_INJURY',
						{ accident_type: 'INDUSTRIAL' }
					]
				]
			);
			assert.equal((yield* cases(t, [CASE, accident])).refused, 'Row 2 is already recorded.');
			// plain words are kept as `details`; the catalogue row's required input is the model's to ask, at its column
			assert.deepEqual(
				(yield* cases(t, [CASE, ['W1', 'WORKPLACE_ACCIDENT', '2026-03-04', null, 'slipped']]))
					.findings,
				['2 Inputs: This case needs accident_type.']
			);
			assert.equal(
				(yield* cases(t, [CASE, ['W1', 'WORKPLACE_ACCIDENT', '2026-03-04', null, '{"a":']]))
					.refused,
				'Row 2: write the inputs as a JSON object, or as plain words.'
			);
			assert.equal(
				(yield* cases(t, [
					[...CASE, 'closed_on'],
					['W1', 'WORKPLACE_ACCIDENT', '2026-03-04', null, null, '2026-03-01']
				])).refused,
				'Row 2: the case closes before it opens.'
			);
		})
	);

	it.effect('holidays name their company, and a day it already holds is left out', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const added = yield* holidays(t, [
				HOLIDAY,
				['entity', '2026-05-01', 'Labour Day', 'PUBLIC_HOLIDAY', null],
				['Sister', '2026-05-01', 'Labour Day', 'PUBLIC_HOLIDAY', null]
			]);
			assert.equal(added.applied, true);
			// the day held and the day the file repeats are skipped; the rest arrive unpublished
			yield* holidays(t, [
				HOLIDAY,
				['Entity', '2026-05-01', 'Labour Day', 'PUBLIC_HOLIDAY', null],
				['Entity', '2026-05-04', 'In lieu', 'SUBSTITUTE', '2026-05-02'],
				['Entity', '2026-05-04', 'In lieu again', 'SUBSTITUTE', '2026-05-02']
			]);
			const { holiday } = yield* storedQuery(t, { holiday: { limit: 10 } });
			assert.deepEqual(
				holiday.rows
					.map((row) => [row.date, row.entity_id, row.name, row.replaces, row.published_at])
					.sort(),
				[
					['2026-05-01', ENTITY, 'Labour Day', null, null],
					['2026-05-01', uuid(900), 'Labour Day', null, null],
					['2026-05-04', ENTITY, 'In lieu', '2026-05-02', null]
				]
			);
			assert.equal(
				(yield* holidays(t, [HOLIDAY, ['Other Co', '2026-05-05', 'Day', 'PUBLIC_HOLIDAY', null]]))
					.refused,
				'Row 2: no company is named Other Co.'
			);
			const unknown = yield* holidays(t, [
				HOLIDAY,
				['Entity', '1 May', 'Labour Day', 'BANK_HOLIDAY', null]
			]);
			assert.equal(unknown.findings.length, 2);
			assert.match(unknown.findings.join('\n'), /^2 Date: expected a date[^]*\n2 Kind: /);
			assert.match(
				yield* exported(t, (caller) =>
					caller.sync_control('holiday', 'sheet', { mode: 'export', to: 'csv' })
				),
				/^Company,Date,Name,Kind,Replaces\n[^]*Entity,2026-05-04,In lieu,SUBSTITUTE,2026-05-02/
			);
		})
	);

	it.effect('a code typed loosely still finds its catalogue row', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the model's write refuses a code its law does not hold: each of these reached it as the law writes it
			const applied = [
				yield* claims(t, [CLAIM, ['W1', 'medical claim', '2026-03-17', 10]]),
				yield* adhoc(t, [
					['employee_number', 'catalog_code', 'description', 'incurred_on', 'quantity'],
					['W1', 'bonus', 'Spot', '2026-03-17', 5]
				]),
				yield* leave(t, [
					['employee_number', 'catalog_code', 'days'],
					['W1', 'npl', '2026-03-18']
				]),
				yield* loans(t, [
					LOAN,
					['W1', 'Loan recovery (festive advance)', 60, '2026-05-01', '2026-05-31']
				]),
				yield* cases(t, [
					CASE,
					['W1', 'workplace accident', '2026-03-17', null, '{"accident_type":"COMMUTING"}']
				])
			];
			assert.deepEqual(
				applied.map((end) => [end.applied, end.refused, end.findings]),
				applied.map(() => [true, null, []])
			);
			const { claim_catalog_entry, workplace_case_catalog_entry } = yield* storedQuery(t, {
				claim_catalog_entry: { limit: 10 },
				workplace_case_catalog_entry: { limit: 10 }
			});
			assert.equal(
				claim_catalog_entry.rows.find((row) => row.incurred_on === '2026-03-17')?.catalog_code,
				'MEDICAL_CLAIM'
			);
			assert.deepEqual(
				workplace_case_catalog_entry.rows
					.filter((row) => row.opened_on === '2026-03-17')
					.map((row) => [row.catalog_code, row.kind]),
				[['WORKPLACE_ACCIDENT', 'WORKPLACE_ACCIDENT']]
			);
		})
	);
});
