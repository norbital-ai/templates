import { PlainDate, sync, type SyncCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { addDays, isIsoDate } from '../../../../lib/foundation.js';
import { lawCoded, sheetStints, stintOn } from '../../../../lib/workbook_rows.js';

const PARTS = ['AM', 'PM'] as const;
type Slot = { readonly incurred_on: PlainDate; readonly part: (typeof PARTS)[number] };
/** One entry of a `days` list: a date, alone for the whole day or with its half. */
const LISTED = /^(\d{4}-\d{2}-\d{2})(?:[\s/]+(AM|PM))?$/i;

/**
 * A row's half-days: its `days` list, else every day from `from` to `to`, the first from `from_part` on and the last
 * up to `to_part`.
 */
const slotsOf = Effect.fnUntraced(function* (
	ctx: SyncCtx,
	record: {
		readonly $at: number;
		readonly days?: string | null;
		readonly from?: PlainDate | null;
		readonly to?: PlainDate | null;
		readonly from_part?: Slot['part'] | null;
		readonly to_part?: Slot['part'] | null;
	},
	index: number
) {
	const slots = new Map<string, Slot>();
	const take = (day: string, parts: readonly Slot['part'][]) => {
		for (const part of parts)
			slots.set(`${day} ${part}`, { incurred_on: PlainDate.unsafe(day), part });
	};
	const from = record.from ?? null;
	const to = record.to ?? from;
	if (record.days != null)
		for (const listed of record.days.split(/[;,\n]+/).map((entry) => entry.trim())) {
			if (listed === '') continue;
			const [, day, part] = LISTED.exec(listed) ?? [];
			if (day === undefined || !isIsoDate(day))
				return yield* ctx.refuse('errors.import_leave_day', {
					row: index,
					field: 'days',
					values: { row: record.$at, day: listed }
				});
			take(day, part === undefined ? PARTS : [part.toUpperCase() === 'PM' ? 'PM' : 'AM']);
		}
	else if (from !== null && to !== null) {
		if (to > addDays(from, 366))
			return yield* ctx.refuse('errors.import_leave_long', {
				row: index,
				field: 'to',
				values: { row: record.$at, from, to }
			});
		for (let day = from; day <= to; day = addDays(day, 1))
			take(
				day,
				PARTS.filter(
					(part) =>
						!(day === from && record.from_part === 'PM' && part === 'AM') &&
						!(day === to && record.to_part === 'AM' && part === 'PM')
				)
			);
	}
	const [first, ...rest] = slots.values();
	if (first === undefined)
		return yield* ctx.refuse('errors.import_leave_no_day', {
			row: index,
			values: { row: record.$at }
		});
	return [first, ...rest] as const;
});

/** A leave entry's half-days as a `days` list reads them back: a whole day by its date, a half with its part. */
const listed = (slots: readonly Slot[]) =>
	[...Map.groupBy(slots, (slot) => slot.incurred_on)]
		.toSorted(([left], [right]) => left.localeCompare(right))
		.map(([day, parts]) => (parts.length === 1 ? `${day} ${parts[0]?.part}` : day))
		.join('; ');

/**
 * The page's company's leave as a sheet, one row an entry, its days a `from`–`to` range or a `days` list: an import adds
 * the rows, Export writes the leave held.
 */
export default sync('leave_catalog_entry', 'sheet', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		catalog_code: { kind: 'text' },
		from: { kind: 'date', optional: true },
		from_part: { kind: 'enum', values: PARTS, optional: true },
		to: { kind: 'date', optional: true },
		to_part: { kind: 'enum', values: PARTS, optional: true },
		days: { kind: 'text', optional: true }
	},
	context: { entity_id: { kind: 'ref', to: 'entity' } },
	read: function* ({ records, context }, ctx) {
		const stints = yield* sheetStints(ctx, context.entity_id, records);
		const typed = [];
		for (const [index, record] of records.entries()) {
			const slots = yield* slotsOf(ctx, record, index);
			typed.push({
				$at: record.$at,
				entity_id: context.entity_id,
				employment_id: yield* stintOn(ctx, stints, record, index, slots[0].incurred_on),
				catalog_code: record.catalog_code,
				leave_catalog_entry_day: slots
			});
		}
		return {
			rows: yield* lawCoded(
				ctx,
				context.entity_id,
				'leave_catalog',
				typed,
				(row) => row.leave_catalog_entry_day[0].incurred_on
			)
		};
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				leave_catalog_entry: {
					// a cash-out's days are placeholders: it is keyed by hand
					where: { entity_id: { eq: context.entity_id }, encashment: { eq: false } },
					fields: ['catalog_code'],
					employment_id: { fields: ['employee_number'] },
					leave_catalog_entry_day: { fields: ['incurred_on', 'part'] }
				}
			},
			function* (batch) {
				// leave is read through its stint: none without one
				yield* emit(
					batch.flatMap(({ employment_id, catalog_code, leave_catalog_entry_day: slots }) =>
						employment_id === null
							? []
							: [
									{
										employee_number: employment_id.employee_number,
										catalog_code,
										days: listed(slots)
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
