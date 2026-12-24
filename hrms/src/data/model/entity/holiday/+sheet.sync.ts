import { sync } from '@norbital-ai/fuselage';
import { HOLIDAY_KINDS } from '../service/holiday_kind.js';

/**
 * Every company's holidays as one sheet, one row a company's day, the company by its name. An import adds the days,
 * unpublished, and leaves out a day its company already holds or an earlier row states; Export writes the days held.
 */
export default sync('holiday', 'sheet', {
	with: 'file',
	schema: {
		company: { kind: 'text' },
		date: { kind: 'date' },
		name: { kind: 'text' },
		kind: { kind: 'enum', values: HOLIDAY_KINDS },
		replaces: { kind: 'date', optional: true }
	},
	read: function* ({ records }, ctx) {
		const { entity } = yield* ctx.query({ entity: { fields: ['name'], limit: 10000 } });
		const named = new Map(entity.rows.map((row) => [row.name.trim().toLowerCase(), row.id]));
		const days = [];
		for (const [index, { company, ...day }] of records.entries()) {
			const entity_id = named.get(company.trim().toLowerCase());
			if (entity_id === undefined)
				return yield* ctx.refuse('errors.import_company_unknown', {
					row: index,
					field: 'company',
					values: { row: day.$at, company }
				});
			days.push({ ...day, entity_id });
		}
		// every day the sheet could repeat, or none: unlimited, a read past its bound fails
		const { holiday } = yield* ctx.query({
			holiday: {
				where: {
					entity_id: { in: days.map((day) => day.entity_id) },
					date: { in: days.map((day) => day.date) }
				},
				fields: ['entity_id', 'date']
			}
		});
		const held = new Set(holiday.rows.map((row) => `${row.entity_id} ${row.date}`));
		const rows = [];
		for (const day of days) {
			const key = `${day.entity_id} ${day.date}`;
			if (held.has(key)) continue;
			held.add(key);
			rows.push(day);
		}
		return { rows };
	},
	write: function* ({ emit }, ctx) {
		const { entity } = yield* ctx.query({ entity: { fields: ['name'], limit: 10000 } });
		const names = new Map(entity.rows.map((row) => [row.id, row.name]));
		yield* ctx.query(
			{
				// a person's own day is keyed on that person: the sheet holds the companies' days
				holiday: {
					where: { employee_id: { is_null: true } },
					fields: ['entity_id', 'date', 'name', 'kind', 'replaces']
				}
			},
			function* (batch) {
				yield* emit(
					batch.flatMap(({ entity_id, ...day }) => {
						const company = names.get(entity_id);
						return company === undefined ? [] : [{ ...day, company }];
					})
				);
			}
		);
		// every row went out as it was read
		return [];
	}
});
