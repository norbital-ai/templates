import { sync } from '@norbital-ai/fuselage';
import { lawCoded, refuseRepeats, sheetStints, stintOn } from '../../../../lib/workbook_rows.js';

/** What makes two loans one: the stint, the catalogue row, the principal and the repayment period. */
const keyOf = (row: {
	readonly employment_id: string;
	readonly catalog_code: string;
	readonly quantity: string;
	readonly repayment_period: { readonly from: string; readonly to: string | null };
}) =>
	JSON.stringify([
		row.employment_id,
		row.catalog_code,
		Number(row.quantity),
		row.repayment_period.from,
		row.repayment_period.to
	]);

/** The page's company's loans as a sheet, one row a loan: an import adds the rows, Export writes those held. */
export default sync('loan_catalog_entry', 'loans', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		catalog_code: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 12, min: 0 },
		repayment_from: { kind: 'date' },
		repayment_to: { kind: 'date' }
	},
	context: { entity_id: { kind: 'ref', to: 'entity' } },
	read: function* ({ records, context }, ctx) {
		const stints = yield* sheetStints(ctx, context.entity_id, records);
		const typed = [];
		for (const [index, record] of records.entries()) {
			if (Number(record.quantity) === 0)
				return yield* ctx.refuse('errors.import_amount_zero', {
					row: index,
					field: 'quantity',
					values: { row: record.$at }
				});
			typed.push({
				$at: record.$at,
				entity_id: context.entity_id,
				employment_id: yield* stintOn(ctx, stints, record, index, record.repayment_from),
				catalog_code: record.catalog_code,
				quantity: record.quantity,
				repayment_period: { from: record.repayment_from, to: record.repayment_to }
			});
		}
		const rows = yield* lawCoded(
			ctx,
			context.entity_id,
			'loan_catalog',
			typed,
			(row) => row.repayment_period.from
		);
		// every loan the sheet could repeat, or none: unlimited, a read past its bound fails
		const { loan_catalog_entry: held } = yield* ctx.query({
			loan_catalog_entry: {
				where: { employment_id: { in: rows.map((row) => row.employment_id) } },
				fields: ['employment_id', 'catalog_code', 'quantity', 'repayment_period']
			}
		});
		yield* refuseRepeats(ctx, rows, new Set(held.rows.map(keyOf)), keyOf);
		return { rows };
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				loan_catalog_entry: {
					where: { entity_id: { eq: context.entity_id } },
					fields: ['catalog_code', 'quantity', 'repayment_period'],
					employment_id: { fields: ['employee_number'] }
				}
			},
			function* (batch) {
				// a loan is read through its stint, and a sheet's loan has its last repayment day
				yield* emit(
					batch.flatMap(
						({ employment_id, catalog_code, quantity, repayment_period: { from, to } }) =>
							employment_id === null || to === null
								? []
								: [
										{
											employee_number: employment_id.employee_number,
											catalog_code,
											quantity,
											repayment_from: from,
											repayment_to: to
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
