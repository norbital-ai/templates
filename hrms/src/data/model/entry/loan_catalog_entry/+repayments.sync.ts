import { sync } from '@norbital-ai/fuselage';
import { codeNamed, refuseRepeats, sheetStints, stintOn } from '../../../../lib/workbook_rows.js';

/** What makes two repayments one: the stint, the loan, the amount and the day. */
const keyOf = (row: {
	readonly employment_id: string;
	readonly loan_id: string;
	readonly amount: string;
	readonly paid_on?: string | null | undefined;
}) => JSON.stringify([row.employment_id, row.loan_id, Number(row.amount), row.paid_on]);

/**
 * The repayments of the page's company's loans as a sheet, one row a repayment naming its loan by the loan's code, or
 * by its id where the person has two of one code: an import adds the rows, Export writes the dated ones held.
 */
export default sync('loan_catalog_entry', 'repayments', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		loan_code: { kind: 'text', optional: true },
		loan_id: { kind: 'text', optional: true },
		amount: { kind: 'decimal', scale: 12, min: 0 },
		paid_on: { kind: 'date' }
	},
	context: { entity_id: { kind: 'ref', to: 'entity' } },
	read: function* ({ records, context }, ctx) {
		const stints = yield* sheetStints(ctx, context.entity_id, records);
		const named = [];
		for (const [index, record] of records.entries()) {
			if (Number(record.amount) === 0)
				return yield* ctx.refuse('errors.import_amount_zero', {
					row: index,
					field: 'amount',
					values: { row: record.$at }
				});
			named.push({
				record,
				index,
				employment_id: yield* stintOn(ctx, stints, record, index, record.paid_on)
			});
		}
		const theirs = { employment_id: { in: named.map((row) => row.employment_id) } };
		// every loan a row could name and every repayment it could repeat, or none: unlimited, a read past its bound fails
		const { loan_catalog_entry: loans, loan_catalog_entry_repayment: held } = yield* ctx.query({
			loan_catalog_entry: { where: theirs, fields: ['employment_id', 'catalog_code'] },
			loan_catalog_entry_repayment: {
				where: { ...theirs, paid_on: { in: records.map((record) => record.paid_on) } },
				fields: ['employment_id', 'loan_id', 'amount', 'paid_on']
			}
		});
		const rows = [];
		for (const { record, index, employment_id } of named) {
			const own = loans.rows.filter((loan) => loan.employment_id === employment_id);
			const code =
				record.loan_code == null
					? undefined
					: codeNamed(
							own.map((loan) => loan.catalog_code),
							record.loan_code
						);
			const matches = own.filter((loan) =>
				record.loan_id == null ? loan.catalog_code === code : loan.id === record.loan_id
			);
			const [loan] = matches;
			if (loan === undefined || matches.length > 1)
				return yield* ctx.refuse(
					loan === undefined ? 'errors.import_loan_unknown' : 'errors.import_loan_ambiguous',
					{
						row: index,
						field: record.loan_id == null ? 'loan_code' : 'loan_id',
						values: { row: record.$at, number: record.employee_number }
					}
				);
			rows.push({
				$at: record.$at,
				entity_id: context.entity_id,
				employment_id,
				loan_id: loan.id,
				amount: record.amount,
				paid_on: record.paid_on
			});
		}
		yield* refuseRepeats(ctx, rows, new Set(held.rows.map(keyOf)), keyOf);
		return {
			rows: [],
			related: { loan_catalog_entry_repayment: rows.map(({ $at: _at, ...row }) => row) }
		};
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				loan_catalog_entry_repayment: {
					where: { entity_id: { eq: context.entity_id }, paid_on: { is_null: false } },
					fields: ['amount', 'paid_on'],
					employment_id: { fields: ['employee_number'] },
					loan_id: { fields: ['catalog_code'] }
				}
			},
			function* (batch) {
				// a repayment is read through its stint and its loan: none without them
				yield* emit(
					batch.flatMap(({ employment_id, loan_id, amount, paid_on }) =>
						employment_id === null || loan_id === null || paid_on == null
							? []
							: [
									{
										employee_number: employment_id.employee_number,
										loan_code: loan_id.catalog_code,
										loan_id: loan_id.id,
										amount,
										paid_on
									}
								]
					)
				);
			}
		);
		// every row went out as it was read
		return [];
	}
});
