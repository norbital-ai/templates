import { sync } from '@norbital-ai/fuselage';
import { lawCoded, refuseRepeats, sheetStints, stintOn } from '../../../../lib/workbook_rows.js';

/** What makes two ad hoc entries one: the stint, the catalogue row, the day, the amount and what it is for. */
const keyOf = (row: {
	readonly employment_id: string;
	readonly catalog_code: string;
	readonly incurred_on: string;
	readonly quantity: string;
	readonly description: string;
}) =>
	JSON.stringify([
		row.employment_id,
		row.catalog_code,
		row.incurred_on,
		Number(row.quantity),
		row.description
	]);

/** The page's company's ad hoc entries as a sheet, one row an entry: an import adds the rows, Export writes those held. */
export default sync('adhoc_catalog_entry', 'sheet', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		catalog_code: { kind: 'text' },
		description: { kind: 'text' },
		incurred_on: { kind: 'date' },
		quantity: { kind: 'decimal', scale: 12, min: 0 }
	},
	context: { entity_id: { kind: 'ref', to: 'entity' } },
	read: function* ({ records, context }, ctx) {
		const stints = yield* sheetStints(ctx, context.entity_id, records);
		const typed = [];
		for (const [index, record] of records.entries()) {
			const { employee_number: _number, ...entry } = record;
			typed.push({
				...entry,
				entity_id: context.entity_id,
				employment_id: yield* stintOn(ctx, stints, record, index, entry.incurred_on)
			});
		}
		const rows = yield* lawCoded(
			ctx,
			context.entity_id,
			'adhoc_catalog',
			typed,
			(row) => row.incurred_on
		);
		// every entry the sheet could repeat, or none: unlimited, a read past its bound fails
		const { adhoc_catalog_entry: held } = yield* ctx.query({
			adhoc_catalog_entry: {
				where: {
					employment_id: { in: rows.map((row) => row.employment_id) },
					incurred_on: { in: rows.map((row) => row.incurred_on) }
				},
				fields: ['employment_id', 'catalog_code', 'incurred_on', 'quantity', 'description']
			}
		});
		yield* refuseRepeats(ctx, rows, new Set(held.rows.map(keyOf)), keyOf);
		return { rows };
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				adhoc_catalog_entry: {
					where: { entity_id: { eq: context.entity_id } },
					fields: ['catalog_code', 'description', 'incurred_on', 'quantity'],
					employment_id: { fields: ['employee_number'] }
				}
			},
			function* (batch) {
				// an entry is read through its stint: none without one
				yield* emit(
					batch.flatMap(({ employment_id, ...entry }) =>
						employment_id === null
							? []
							: [{ ...entry, employee_number: employment_id.employee_number }]
					)
				);
			}
		);
		// every row went out as it was read
		return [];
	}
});
