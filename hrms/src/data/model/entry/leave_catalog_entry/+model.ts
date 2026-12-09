import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { guardSeal } from '../service/entries.js';
import { isJsonObject, jsonObject, type JsonObject } from '../../../../lib/foundation.js';
import { amendmentsFor, refusing, type Touched } from '../../payroll_run/service/amendments.js';
import { sharesPay } from '../../payroll_run/service/rates.js';
import {
	assertLeft,
	assertCashable,
	entriesUndone,
	entryPostings,
	entryRead,
	assertWorked,
	lawOf,
	syncLatePosted,
	type Known
} from '../../employee_profile/employee_balance/service/service.js';
import { tap } from '../../jurisdiction/service/registrations.js';

const unpaid = (known: Known, entry: JsonObject): boolean => {
	const catalog = lawOf(known, entry)?.rows.leave_catalog.find(
		(row) => String(row.code) === String(entry.catalog_code)
	);
	return catalog !== undefined && sharesPay(catalog);
};

/** The days a leave prices, and the run that priced each: a paid period holding one is worked out again. */
const touched = (
	employment: unknown,
	days: readonly unknown[],
	cashOut: unknown = false,
	paySharing = false
) =>
	days.flatMap((day) => {
		if (!isJsonObject(day)) return [];
		const date = day.date ?? day.incurred_on;
		return typeof date === 'string'
			? [
					cashOut === true
						? ({
								employment: String(employment),
								from: date,
								run: day.payroll_run_id ?? null,
								attendance: true,
								// a cash-out's days are placeholders: only the run that paid it is touched
								undated: true
							} satisfies Touched)
						: ({
								employment: String(employment),
								from: date,
								run: day.payroll_run_id ?? null,
								// unpaid/partial-pay leave inside a period's salary coverage can turn that period full-unpaid or back out
								...(paySharing ? {} : { attendance: true })
							} satisfies Touched)
				]
			: [];
	});
export default model('leave_catalog_entry', {
	description: 'One leave request: dated half-day slots for an employment.',
	record_label: "record.employment_id.employee_number + ' · ' + record.catalog_code",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'leave_catalog_entry' },
		catalog_code: { kind: 'text' },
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
	outputs: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' },
			leave_catalog_entry_day: { fields: 'all' }
		},
		kiosk: {
			fields: ['entity_id', 'employment_id', 'catalog_code', 'encashment'],
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] }
		}
	},
	create: {
		fields: ['entity_id', 'employment_id', 'catalog_code', 'evidence_file', 'encashment'],
		leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
		transform: function* (changes, ctx) {
			const slotsOf = (row: JsonObject) =>
				(Array.isArray(row.leave_catalog_entry_day) ? row.leave_catalog_entry_day : []).flatMap(
					(child) =>
						isJsonObject(child) && typeof child.incurred_on === 'string'
							? [
									{
										date: child.incurred_on,
										part: child.part,
										payroll_run_id: child.payroll_run_id ?? null
									}
								]
							: []
				);
			const entries = changes.map((c) => {
				const row = jsonObject(c.after);
				return jsonObject({ ...row, days: slotsOf(row) });
			});
			// A leave entry is its slots: an entry with none has no day to draw or price.
			const empty = entries.findIndex((row) => !Array.isArray(row.days) || row.days.length === 0);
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
			const amended = yield* amendmentsFor(
				ctx.query,
				entries.flatMap((entry) =>
					touched(
						entry.employment_id,
						Array.isArray(entry.days) ? entry.days : [],
						entry.encashment,
						unpaid(known, entry)
					)
				)
			).pipe(refusing(ctx));
			return {
				sets: changes.map((c) => c.set),
				on_approved: {
					...(yield* entryPostings(known, 'leave_catalog_entry', entries)),
					...amended
				}
			};
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLatePosted(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.after.id}`)
			);
		}
	},
	update: {
		fields: ['catalog_code', 'evidence_file', 'payroll_run_id'],
		leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
		transform: function* (changes, ctx) {
			if (yield* guardSeal(ctx, changes)) return changes.map((change) => change.set);
			const held = yield* ctx.query({
				leave_catalog_entry_day: {
					where: { leave_entry_id: { in: changes.map((change) => change.before.id) } },
					fields: ['id', 'leave_entry_id', 'incurred_on', 'part', 'payroll_run_id'],
					limit: 10000
				}
			});
			const slotsByEntry = Map.groupBy(
				held.leave_catalog_entry_day.rows,
				(row) => row.leave_entry_id
			);
			const actionsOf = (change: { readonly set: Record<string, unknown> }) =>
				jsonObject(change.set.leave_catalog_entry_day ?? {});
			const updatesOf = (actions: JsonObject) => {
				const raw = Array.isArray(actions.update) ? actions.update.filter(isJsonObject) : [];
				const map = new Map<
					string,
					{ readonly item: JsonObject; readonly incurred_on?: string; readonly part?: string }
				>();
				for (const item of raw) {
					const target = isJsonObject(item.target) ? item.target : null;
					const set = isJsonObject(item.set) ? item.set : null;
					const id = target !== null ? String(target.id ?? '') : '';
					if (id === '' || set === null) continue;
					map.set(id, {
						item,
						...(typeof set.incurred_on === 'string' ? { incurred_on: set.incurred_on } : {}),
						...(typeof set.part === 'string' ? { part: set.part } : {})
					});
				}
				return map;
			};
			const proposed = changes.map((change) => {
				const actions = actionsOf(change);
				const created = Array.isArray(actions.create) ? actions.create.filter(isJsonObject) : [];
				const updated = updatesOf(actions);
				// a child delete names its day at a revision ({ id, revision }), or by id alone
				const deleted = new Set(
					Array.isArray(actions.delete)
						? actions.delete.map((target) =>
								isJsonObject(target) ? String(target.id) : String(target)
							)
						: []
				);
				const existing = slotsByEntry.get(change.before.id) ?? [];
				const kept = existing
					.filter((row) => !deleted.has(row.id))
					.map((row) => {
						const patch = updated.get(row.id);
						const nextDate = patch?.incurred_on ?? row.incurred_on;
						const nextPart = patch?.part ?? row.part;
						const movedDate = nextDate !== row.incurred_on;
						return {
							...row,
							incurred_on: nextDate,
							part: nextPart,
							// a sealed slot moved to a new date leaves the run that priced it
							payroll_run_id: movedDate ? null : row.payroll_run_id
						};
					});
				const days = [
					...kept.map((row) => ({
						date: row.incurred_on,
						part: row.part,
						payroll_run_id: row.payroll_run_id
					})),
					...created.map((row) => ({ date: row.incurred_on, part: row.part }))
				];
				return jsonObject({
					...change.after,
					days,
					// rules read the resulting slots, not the change's child actions
					leave_catalog_entry_day: [...kept, ...created]
				});
			});
			const empty = proposed.findIndex((row) => !Array.isArray(row.days) || row.days.length === 0);
			if (empty >= 0) return yield* ctx.refuse('errors.leave_entry_needs_day', { row: empty });
			const known = yield* entryRead(
				ctx.query,
				'leave_catalog_entry',
				proposed,
				ctx.approving ? undefined : 'update'
			).pipe(refusing(ctx));
			if (!ctx.approving) {
				// validate every newly added or date-moved slot against the employee's working calendar
				yield* assertWorked(
					known,
					changes.map((change) => {
						const actions = actionsOf(change);
						const updated = updatesOf(actions);
						const existing = slotsByEntry.get(change.before.id) ?? [];
						const moved = existing.flatMap((row) => {
							const patch = updated.get(row.id);
							if (patch?.incurred_on === undefined || patch.incurred_on === row.incurred_on)
								return [];
							return [{ date: patch.incurred_on, part: patch.part ?? row.part }];
						});
						return jsonObject({
							...change.after,
							days: [
								...(Array.isArray(actions.create) ? actions.create : [])
									.filter(isJsonObject)
									.map((row) => ({ date: row.incurred_on, part: row.part })),
								...moved
							]
						});
					})
				).pipe(refusing(ctx));
				yield* assertLeft(
					known,
					proposed,
					ctx.today,
					changes.map((change) => jsonObject(change.before))
				).pipe(refusing(ctx));
			}
			// On approval (`ctx.approving`), `leave_catalog_entry_day` already holds the provisional slots while removed or
			// moved slots from before the request are gone: recover every previously-priced period from the parent seal,
			// prior ledger postings, and paid payslip lines so approval always amends the period the leave left.
			const approvalPriorTouches: Touched[] = [];
			if (ctx.approving) {
				const leaveIds = new Set(changes.map((c) => String(c.before.id)));
				const empByLeave = new Map(
					changes.map((c) => [String(c.before.id), String(c.before.employment_id)])
				);
				const anchorByLeave = new Map(
					changes.map((c, index) => {
						const rowDays = proposed[index]?.days;
						const firstDay = Array.isArray(rowDays) ? rowDays.find(isJsonObject)?.date : undefined;
						return [String(c.before.id), typeof firstDay === 'string' ? firstDay : ctx.today];
					})
				);
				for (const c of changes) {
					if (c.before.payroll_run_id != null) {
						approvalPriorTouches.push({
							employment: String(c.before.employment_id),
							from: anchorByLeave.get(String(c.before.id)) ?? ctx.today,
							undated: true,
							run: c.before.payroll_run_id
						});
					}
				}
				const sources = changes.map((c) => `leave_catalog_entry:${String(c.before.id)}`);
				const employmentIds = [...new Set(changes.map((c) => c.before.employment_id))];
				const history = yield* ctx.query({
					ledger_entry: {
						where: { source: { in: sources } },
						fields: ['source', 'effective_on'],
						limit: 10000
					},
					// only the paid payslips with a line these leaves priced
					payslip: {
						where: {
							employment_id: { in: employmentIds },
							payroll_run_id: { is: { state: { eq: 'PAID' } } },
							or: [...leaveIds].map((id) => ({
								breakdown: {
									contains: { lines: [{ source_id: { model: 'leave_catalog_entry', id } }] }
								}
							}))
						},
						fields: ['employment_id', 'payroll_run_id', 'breakdown'],
						limit: 10000
					}
				});
				for (const row of history.ledger_entry.rows) {
					const leaveId = String(row.source).slice('leave_catalog_entry:'.length);
					const employment = empByLeave.get(leaveId);
					if (employment !== undefined && typeof row.effective_on === 'string') {
						approvalPriorTouches.push({
							employment,
							from: row.effective_on,
							attendance: true
						});
					}
				}
				for (const slip of history.payslip.rows) {
					const breakdown = isJsonObject(slip.breakdown) ? slip.breakdown : null;
					const lines = breakdown !== null && Array.isArray(breakdown.lines) ? breakdown.lines : [];
					for (const line of lines) {
						if (!isJsonObject(line) || !isJsonObject(line.source_id)) continue;
						if (line.source_id.model !== 'leave_catalog_entry') continue;
						const leaveId = String(line.source_id.id);
						if (!leaveIds.has(leaveId)) continue;
						approvalPriorTouches.push({
							employment: String(slip.employment_id),
							from: anchorByLeave.get(leaveId) ?? ctx.today,
							undated: true,
							run: slip.payroll_run_id
						});
					}
				}
			}
			// the days it held and the days it holds now: a day removed, moved, or added touches its period
			const amended = yield* amendmentsFor(ctx.query, [
				...approvalPriorTouches,
				...changes.flatMap((change, index) => {
					const beforeRow = jsonObject({
						...change.before,
						days: slotsByEntry.get(change.before.id) ?? []
					});
					const afterRow = proposed[index];
					const paySharing =
						unpaid(known, beforeRow) || (afterRow !== undefined && unpaid(known, afterRow));
					return touched(
						change.before.employment_id,
						slotsByEntry.get(change.before.id) ?? [],
						change.before.encashment,
						paySharing
					);
				}),
				...proposed.flatMap((entry) =>
					touched(
						entry.employment_id,
						Array.isArray(entry.days) ? entry.days : [],
						entry.encashment,
						unpaid(known, entry)
					)
				)
			]).pipe(refusing(ctx));
			// rewrite any nested child update that moves a sealed slot's date into delete + create so the moved
			// slot lands unsealed (`payroll_run_id: null`) for its new period to price and seal
			const rewrittenSets = changes.map((c) => {
				const actions = actionsOf(c);
				const updated = updatesOf(actions);
				if (updated.size === 0) return c.set;
				const existingById = new Map(
					(slotsByEntry.get(c.before.id) ?? []).map((row) => [String(row.id), row])
				);
				const keepUpdates: JsonObject[] = [];
				const extraDeletes: unknown[] = [];
				const extraCreates: { incurred_on: string; part: 'AM' | 'PM' }[] = [];
				for (const [id, patch] of updated) {
					const cur = existingById.get(id);
					if (
						cur !== undefined &&
						cur.payroll_run_id != null &&
						patch.incurred_on !== undefined &&
						patch.incurred_on !== cur.incurred_on
					) {
						extraDeletes.push(patch.item.target);
						extraCreates.push({
							incurred_on: patch.incurred_on,
							part: (patch.part ?? cur.part) === 'PM' ? 'PM' : 'AM'
						});
					} else {
						keepUpdates.push(patch.item);
					}
				}
				if (extraDeletes.length === 0) return c.set;
				const nextChild: Record<string, unknown> = { ...actions };
				if (keepUpdates.length > 0) nextChild.update = keepUpdates;
				else delete nextChild.update;
				nextChild.delete = [
					...(Array.isArray(actions.delete) ? actions.delete : []),
					...extraDeletes
				];
				nextChild.create = [
					...(Array.isArray(actions.create) ? actions.create : []),
					...extraCreates
				];
				return { ...c.set, leave_catalog_entry_day: nextChild };
			});
			return {
				sets: rewrittenSets,
				on_approved: {
					...(yield* entryPostings(known, 'leave_catalog_entry', proposed)),
					...amended
				}
			};
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLatePosted(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.after.id}`)
			);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const entries = changes.map((change) => jsonObject(change.before));
			const employmentOf = new Map(changes.map(({ before }) => [before.id, before.employment_id]));
			const cashOut = new Set(
				changes.filter(({ before }) => before.encashment).map(({ before }) => before.id)
			);
			const entryById = new Map(entries.map((entry) => [String(entry.id), entry]));
			// the slots and check reads cross together; amendment rows follow once the law for each entry is known
			const [known, held] = yield* Effect.all(
				[
					entryRead(
						ctx.query,
						'leave_catalog_entry',
						entries,
						ctx.approving ? undefined : 'delete'
					).pipe(refusing(ctx)),
					ctx.query({
						leave_catalog_entry_day: {
							where: { leave_entry_id: { in: changes.map((change) => change.before.id) } },
							fields: ['leave_entry_id', 'incurred_on', 'payroll_run_id'],
							limit: 10000
						}
					})
				],
				{ concurrency: 'unbounded' }
			);
			const amended = yield* amendmentsFor(
				ctx.query,
				held.leave_catalog_entry_day.rows.flatMap((day) => {
					const entry = entryById.get(day.leave_entry_id);
					return touched(
						employmentOf.get(day.leave_entry_id),
						[day],
						cashOut.has(day.leave_entry_id),
						entry !== undefined && unpaid(known, entry)
					);
				})
			).pipe(refusing(ctx));
			return {
				on_approved: {
					...entriesUndone(known, 'leave_catalog_entry', entries),
					...amended
				}
			};
		},
		// a day before this year can change what carried since
		effect: function* (changes, ctx) {
			yield* syncLatePosted(
				ctx,
				changes.map((change) => `leave_catalog_entry:${change.before.id}`)
			);
		}
	}
});
