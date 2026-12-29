import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { jsonObject, objectsOf, type JsonObject } from '../../../../service/foundation/+service.js';
import { objectValue } from '../../../../service/foundation/+service.js';
import { refusing } from '../../payroll_run/service/refusals.js';
import {
	assertLeft,
	assertCashable,
	assertWorked
} from '../../employee_profile/employee_balance/service/guards.js';
import {
	entriesUndone,
	entryPostings,
	entryRead
} from '../../employee_profile/employee_balance/service/entry_postings.js';
import { syncLate } from '../../employee_profile/employee_balance/service/entitlement_sync.js';

/** An entry with its slots as `days`: how the checks and the postings read it. */
const withDays = (row: JsonObject, slots: readonly JsonObject[]) =>
	jsonObject({
		...row,
		days: slots.map((slot) => ({ date: slot.incurred_on, part: slot.part })),
		leave_catalog_entry_day: slots
	});

export default model('leave_catalog_entry', {
	description: 'models.leave_catalog_entry.description',
	record_label: "record.employment_id.employee_number + ' · ' + record.catalog_code",
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'leave_catalog_entry' },
		catalog_code: { kind: 'text' },
		// the closed run that settled its last day, for people to see: no calculation reads it
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'leave',
			optional: true,
			on_delete: 'set_null'
		},
		evidence_file: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		},
		// HR pays days out for someone still employed; an exit's own leave is settled by its last payslip, with no entry
		encashment: { kind: 'bool', default: false, hidden: true }
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	queries: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' },
			leave_catalog_entry_day: { fields: 'all' }
		},
		row: { fields: 'all' },
		kiosk: {
			fields: ['employment_id', 'encashment'],
			employment_id: { fields: ['entity_id'] },
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] }
		},
		// the month board as HR reads it: which leave it is too
		board: {
			fields: ['employment_id', 'encashment', 'catalog_code'],
			employment_id: { fields: ['entity_id'] },
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] }
		},
		payroll: {
			fields: ['catalog_code', 'encashment', 'payroll_run_id'],
			employment_id: { fields: ['employee_id'] },
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] }
		},
		// what a law's rules read, found by the stint's person or company
		facts: { fields: 'all', employment_id: { fields: ['employee_id', 'entity_id'] } },
		// which run it is shown on
		paid: { fields: ['payroll_run_id'], payroll_run_id: { fields: ['state'] } },
		// an entry with its half days, as a form or a check has it
		filed: { fields: 'all', leave_catalog_entry_day: { fields: ['incurred_on', 'part'] } },
		// the dates of an entry, as a list writes them
		dates: {
			fields: ['employment_id', 'encashment'],
			employment_id: { fields: ['entity_id'] },
			leave_catalog_entry_day: { fields: ['incurred_on'] }
		}
	},
	create: {
		fields: ['employment_id', 'catalog_code', 'evidence_file', 'encashment'],
		leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
		transform: function* (changes, ctx) {
			const entries = changes.map(({ after }) => {
				const row = jsonObject(after);
				return withDays(row, objectsOf(row.leave_catalog_entry_day));
			});
			// A leave entry is its slots: an entry with none has no day to draw or price.
			const empty = entries.findIndex((row) => objectsOf(row.days).length === 0);
			if (empty >= 0) return yield* ctx.refuse('errors.leave_entry_needs_day', { row: empty });
			const known = yield* entryRead(
				ctx.query,
				'leave_catalog_entry',
				entries,
				ctx.approving ? undefined : 'create'
			).pipe(refusing(ctx));
			if (!ctx.approving) {
				// the balance checks say why in their own words: the refusal carries that text
				yield* Effect.all([
					assertCashable(known, entries),
					assertWorked(known, entries),
					assertLeft(known, entries, ctx.today)
				]).pipe(refusing(ctx));
			}
			return {
				sets: changes.map((c) => c.set),
				on_approved: yield* entryPostings(known, 'leave_catalog_entry', entries).pipe(refusing(ctx))
			};
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLate(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.after.id}`)
			);
		}
	},
	update: {
		fields: ['catalog_code', 'evidence_file'],
		leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
		transform: function* (changes, ctx) {
			const held = yield* ctx.query.leave_catalog_entry_day({
				name: 'row',
				where: { leave_entry_id: { in: changes.map((change) => change.before.id) } },
				limit: 10000
			});
			const slotsByEntry = Map.groupBy(held.rows, (row) => row.leave_entry_id);
			// each entry's slots as the write leaves them, and those it adds or moves
			const slots = changes.map(({ before, set }) => {
				const actions = jsonObject(set.leave_catalog_entry_day ?? {});
				const created = objectsOf(actions.create);
				const patches = new Map(
					objectsOf(actions.update).map((row) => [
						String(objectValue(row.target).id),
						objectValue(row.set)
					])
				);
				const gone = new Set(objectsOf(actions.delete).map((target) => String(target.id)));
				const kept = (slotsByEntry.get(before.id) ?? [])
					.filter((row) => !gone.has(row.id))
					.map((row) => ({ row, now: jsonObject({ ...row, ...patches.get(row.id) }) }));
				return {
					all: [...kept.map(({ now }) => now), ...created],
					fresh: [
						...created,
						...kept.flatMap(({ row, now }) => (now.incurred_on === row.incurred_on ? [] : [now]))
					]
				};
			});
			const proposed = changes.map(({ after }, index) =>
				withDays(jsonObject(after), slots[index]?.all ?? [])
			);
			const empty = proposed.findIndex((row) => objectsOf(row.days).length === 0);
			if (empty >= 0) return yield* ctx.refuse('errors.leave_entry_needs_day', { row: empty });
			const known = yield* entryRead(
				ctx.query,
				'leave_catalog_entry',
				proposed,
				ctx.approving ? undefined : 'update'
			).pipe(refusing(ctx));
			if (!ctx.approving) {
				// a day added or moved is one the person works
				yield* assertWorked(
					known,
					changes.map(({ after }, index) => withDays(jsonObject(after), slots[index]?.fresh ?? []))
				).pipe(refusing(ctx));
				yield* assertLeft(
					known,
					proposed,
					ctx.today,
					changes.map((change) => jsonObject(change.before))
				).pipe(refusing(ctx));
			}
			return {
				sets: changes.map((c) => c.set),
				on_approved: yield* entryPostings(known, 'leave_catalog_entry', proposed).pipe(
					refusing(ctx)
				)
			};
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLate(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.after.id}`)
			);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const entries = changes.map((change) => jsonObject(change.before));
			const known = yield* entryRead(
				ctx.query,
				'leave_catalog_entry',
				entries,
				ctx.approving ? undefined : 'delete'
			).pipe(refusing(ctx));
			return { on_approved: entriesUndone(known, 'leave_catalog_entry', entries) };
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLate(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.before.id}`)
			);
		}
	}
});
