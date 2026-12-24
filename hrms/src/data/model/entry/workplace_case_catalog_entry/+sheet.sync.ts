import { sync } from '@norbital-ai/fuselage';
import { Option, Schema } from 'effect';
import { JsonObject } from '../../../../lib/contracts.js';
import { lawCoded, refuseRepeats, sheetStints, stintOn } from '../../../../lib/workbook_rows.js';

/** What makes two cases one: the stint, the case's kind and the day it opened. */
const keyOf = (row: {
	readonly employment_id: string;
	readonly kind: string;
	readonly opened_on: string;
}) => JSON.stringify([row.employment_id, row.kind, row.opened_on]);

const decodeInputs = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject));

/**
 * The page's company's workplace cases as a sheet, one row a case named by its catalogue row's code; `inputs` is a
 * JSON object, or plain words kept as its `details`. An import adds the rows, Export writes the cases held.
 */
export default sync('workplace_case_catalog_entry', 'sheet', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		kind: { kind: 'text' },
		severity: {
			kind: 'enum',
			values: [
				'DEATH',
				'PERMANENT_TOTAL_DISABILITY',
				'SERIOUS_INJURY',
				'MINOR_INJURY',
				'NEAR_MISS',
				'PROPERTY_DAMAGE',
				'N/A'
			],
			optional: true
		},
		opened_on: { kind: 'date' },
		scheduled_on: { kind: 'date', optional: true },
		closed_on: { kind: 'date', optional: true },
		inputs: { kind: 'text', optional: true }
	},
	context: { entity_id: { kind: 'ref', to: 'entity' } },
	read: function* ({ records, context }, ctx) {
		const stints = yield* sheetStints(ctx, context.entity_id, records);
		const typed = [];
		for (const [index, record] of records.entries()) {
			const { employee_number: _number, inputs: written, severity, kind, ...opened } = record;
			const inputs =
				written == null
					? Option.some({})
					: written.startsWith('{')
						? decodeInputs(written)
						: Option.some({ details: written });
			if (Option.isNone(inputs))
				return yield* ctx.refuse('errors.import_case_inputs', {
					row: index,
					field: 'inputs',
					values: { row: record.$at }
				});
			if (opened.closed_on != null && opened.closed_on < opened.opened_on)
				return yield* ctx.refuse('errors.import_case_closes_early', {
					row: index,
					field: 'closed_on',
					values: { row: record.$at }
				});
			typed.push({
				...opened,
				...(severity == null ? {} : { severity }),
				inputs: inputs.value,
				catalog_code: kind,
				entity_id: context.entity_id,
				employment_id: yield* stintOn(ctx, stints, record, index, opened.opened_on)
			});
		}
		// a case's kind is its catalogue row's code
		const rows = (yield* lawCoded(
			ctx,
			context.entity_id,
			'workplace_case_catalog',
			typed,
			(row) => row.opened_on
		)).map((row) => ({ ...row, kind: row.catalog_code }));
		// every case the sheet could repeat, or none: unlimited, a read past its bound fails
		const { workplace_case_catalog_entry: held } = yield* ctx.query({
			workplace_case_catalog_entry: {
				where: {
					employment_id: { in: rows.map((row) => row.employment_id) },
					opened_on: { in: rows.map((row) => row.opened_on) }
				},
				fields: ['employment_id', 'kind', 'opened_on']
			}
		});
		yield* refuseRepeats(ctx, rows, new Set(held.rows.map(keyOf)), keyOf);
		return { rows };
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				workplace_case_catalog_entry: {
					where: { entity_id: { eq: context.entity_id } },
					fields: ['kind', 'severity', 'opened_on', 'scheduled_on', 'closed_on', 'inputs'],
					employment_id: { fields: ['employee_number'] }
				}
			},
			function* (batch) {
				// a case is read through its stint: none without one
				yield* emit(
					batch.flatMap(({ employment_id, inputs, ...opened }) =>
						employment_id === null
							? []
							: [
									{
										...opened,
										employee_number: employment_id.employee_number,
										...(Object.keys(inputs).length === 0 ? {} : { inputs: JSON.stringify(inputs) })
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
