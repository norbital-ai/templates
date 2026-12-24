/**
 * What the sheets' file syncs share: the stint an employee number names on a day, the code a cell names however it is
 * typed, and the rows a sheet may not state twice. A row that fails refuses the file in the catalogue's words, naming
 * the row.
 */
import type { Id, SyncCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { lawOn, type LawFamily } from '../data/model/jurisdiction/service/law.js';

/** A sheet row naming a person: `$at` is its row in the file. */
type Named = { readonly $at: number; readonly employee_number: string };

/** The company's stints of the employee numbers a sheet names, by number; `schedule` reads them as a team leader may. */
export const sheetStints = Effect.fnUntraced(function* (
	ctx: SyncCtx,
	entity_id: Id<'entity'>,
	records: readonly Named[],
	schedule = false
) {
	const { employment } = yield* ctx.query({
		employment: {
			...(schedule ? { output: 'schedule' as const } : {}),
			where: {
				entity_id: { eq: entity_id },
				employee_number: { in: [...new Set(records.map((record) => record.employee_number))] }
			},
			fields: ['employee_number', 'effective_range']
		}
	});
	return Map.groupBy(employment.rows, (row) => row.employee_number);
});

/** The one stint row `index` names on `day`. */
export const stintOn = Effect.fnUntraced(function* (
	ctx: SyncCtx,
	stints: Effect.Success<ReturnType<typeof sheetStints>>,
	record: Named,
	index: number,
	day: string
) {
	const held = stints.get(record.employee_number) ?? [];
	const on = held.filter(
		({ effective_range: { from, to } }) => from <= day && !(to != null && day > to)
	);
	const [stint] = on;
	if (stint !== undefined && on.length === 1) return stint.id;
	return yield* ctx.refuse(
		held.length === 0
			? 'errors.import_employee_unknown'
			: on.length === 0
				? 'errors.import_employee_not_employed'
				: 'errors.import_employee_ambiguous',
		{
			row: index,
			field: 'employee_number',
			values: { row: record.$at, number: record.employee_number, day }
		}
	);
});

/** A code less what never decides a match: case, spaces and punctuation. */
const token = (code: string) =>
	code
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');

/** The one of `codes` a cell names, however it is typed; the cell's own text where none does, for its reader to refuse. */
export const codeNamed = (codes: readonly string[], typed: string): string =>
	codes.find((code) => token(code) === token(typed)) ?? typed;

/** The rows, each catalogue code as the company's law in force on the row's day (`dayOf`) writes it. */
export const lawCoded = Effect.fnUntraced(function* <R extends { readonly catalog_code: string }>(
	ctx: SyncCtx,
	entity_id: Id<'entity'>,
	family: LawFamily,
	rows: readonly R[],
	dayOf: (row: R) => string
) {
	const laws = yield* lawOn(
		ctx.query,
		rows.map((row) => ({ entity: entity_id, on: dayOf(row) }))
	).pipe(
		Effect.catchTag('Refusal', (error) =>
			ctx.refuse('errors.payroll_refused', { values: { message: error.message } })
		)
	);
	return rows.map((row, index) => ({
		...row,
		catalog_code: codeNamed(
			(laws[index]?.rows[family] ?? []).map((held) => String(held.code)),
			row.catalog_code
		)
	}));
});

/** Refuses a row an earlier row of the file states, or one already recorded: `keyOf` says what makes two rows one. */
export const refuseRepeats = Effect.fnUntraced(function* <R extends { readonly $at: number }>(
	ctx: SyncCtx,
	rows: readonly R[],
	recorded: ReadonlySet<string>,
	keyOf: (row: R) => string
) {
	const seen = new Map<string, number>();
	for (const [index, row] of rows.entries()) {
		const key = keyOf(row);
		const earlier = seen.get(key);
		if (earlier !== undefined)
			return yield* ctx.refuse('errors.import_row_repeats', {
				row: index,
				values: { row: row.$at, earlier }
			});
		if (recorded.has(key))
			return yield* ctx.refuse('errors.import_row_recorded', {
				row: index,
				values: { row: row.$at }
			});
		seen.set(key, row.$at);
	}
});
