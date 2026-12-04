import type { WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	refusing,
	type amendmentsFor,
	type Touched
} from '../../payroll_run/service/amendments.js';
import {
	entriesUndone,
	entryPostings,
	entryRead
} from '../../employee_profile/employee_balance/service/service.js';
import { isJsonObject, jsonObject } from '../../../../lib/foundation.js';
import { idOf, idsOf } from '../../../../lib/reads.js';

/** The entries priced on their one day (`incurred_on`). */
type Dated = 'claim_catalog_entry' | 'adhoc_catalog_entry';
interface Entry {
	readonly id?: string;
	readonly employment_id: string;
	readonly incurred_on: string;
	readonly payroll_run_id?: string | null | undefined;
}
/** The model's own `amendmentsFor`: each amending model names what carries its amendment rows. */
type Amend = (touched: readonly Touched[]) => ReturnType<typeof amendmentsFor>;

/**
 * Only a `payroll_run.create` inverse link may stamp `payroll_run_id`: that run is not committed yet.
 * Direct calls trying to clear `payroll_run_id` to null, stamp an existing run, or mix `payroll_run_id`
 * with business edits are refused. Returns `true` when this write is a valid payroll-run seal.
 */
export const guardSeal = <M, S extends object>(
	ctx: WriteCtx<M>,
	changes: readonly { readonly set: S }[]
) =>
	Effect.gen(function* () {
		let touchesSeal = false;
		let allSealOnly = true;
		const uniqueRunIds = new Set<string>();
		let invalidSeal = false;
		for (const { set } of changes) {
			if (!Object.hasOwn(set, 'payroll_run_id')) {
				allSealOnly = false;
				continue;
			}
			touchesSeal = true;
			if (Object.keys(set).length !== 1) allSealOnly = false;
			const val = isJsonObject(set) ? set.payroll_run_id : undefined;
			if (typeof val !== 'string' || val === '') invalidSeal = true;
			else uniqueRunIds.add(val);
		}
		if (!touchesSeal) return false;
		if (!allSealOnly)
			return yield* ctx.refuse('errors.payroll_refused', {
				values: { message: 'Only a payroll run may set or release payroll_run_id.' }
			});
		if (ctx.approving) return true;
		if (invalidSeal || uniqueRunIds.size === 0)
			return yield* ctx.refuse('errors.payroll_refused', {
				values: { message: 'Only a payroll run may set or release payroll_run_id.' }
			});
		const { payroll_run: existing } = yield* ctx.query({
			payroll_run: {
				where: { id: { in: [...uniqueRunIds].map((id) => idOf('payroll_run', id)) } },
				fields: ['id'],
				limit: 1
			}
		});
		if (existing.rows.length > 0)
			return yield* ctx.refuse('errors.payroll_refused', {
				values: { message: 'Only a payroll run may set or release payroll_run_id.' }
			});
		return true;
	});

/** The days an entry prices: a paid period holding one is worked out again by the next run. */
const touched = (rows: readonly Entry[]): Touched[] =>
	rows.map((row) => ({
		employment: row.employment_id,
		from: row.incurred_on,
		run: row.payroll_run_id ?? null,
		attendance: true
	}));

/** A create's sets, with what the entries post and the amendment rows of the paid periods they touch. */
export const entryCreate = <M extends Dated, S>(
	ctx: WriteCtx<M>,
	model: M,
	changes: readonly { readonly set: S; readonly after: Entry }[],
	amend: Amend
) =>
	Effect.gen(function* () {
		const rows = changes.map((c) => c.after);
		const entries = rows.map((row) => jsonObject(row));
		// the approving decision asks again only for what the entry posts: what it checked stands. The amendment rows'
		// read crosses with it, and their refusal still comes after its own
		const [known, amended] = yield* Effect.all(
			[
				entryRead(ctx.query, model, entries, ctx.approving ? undefined : 'create').pipe(
					refusing(ctx)
				),
				Effect.exit(amend(touched(rows)).pipe(refusing(ctx)))
			],
			{ concurrency: 'unbounded' }
		);
		return {
			sets: changes.map((c) => c.set),
			on_approved: {
				...(yield* entryPostings(known, model, entries)),
				...(yield* amended)
			}
		};
	});

/** Pre-request stored rows for an approval-routed update: `change.before` holds the provisional image on approval. */
const priorBeforeApproval = <M extends Dated>(ctx: WriteCtx<M>, model: M, ids: readonly string[]) =>
	Effect.gen(function* () {
		const out: Entry[] = [];
		if (!ctx.approving || ids.length === 0) return out;
		const collectionName: string = model;
		const { approval_request: reqs } = yield* ctx.query({
			approval_request: {
				where: {
					collection_name: { eq: collectionName },
					record_id: { in: [...ids] },
					status: { eq: 'ONGOING' }
				},
				fields: ['record_id', 'created_at'],
				limit: 10000
			}
		});
		const byInstant = Map.groupBy(reqs.rows, (row) => String(row.created_at));
		for (const [createdAt, group] of byInstant) {
			const ms = Date.parse(createdAt);
			if (!Number.isFinite(ms)) continue;
			const beforeAt = new Date(ms - 1).toISOString();
			const groupIds = group.map((row) => String(row.record_id));
			if (model === 'claim_catalog_entry') {
				const { claim_catalog_entry: found } = yield* ctx.query({
					claim_catalog_entry: {
						where: { id: { in: idsOf('claim_catalog_entry', groupIds) } },
						as_of: beforeAt,
						fields: ['employment_id', 'incurred_on', 'payroll_run_id'],
						limit: 10000
					}
				});
				out.push(...found.rows);
			} else {
				const { adhoc_catalog_entry: found } = yield* ctx.query({
					adhoc_catalog_entry: {
						where: { id: { in: idsOf('adhoc_catalog_entry', groupIds) } },
						as_of: beforeAt,
						fields: ['employment_id', 'incurred_on', 'payroll_run_id'],
						limit: 10000
					}
				});
				out.push(...found.rows);
			}
		}
		return out;
	});

/** An update's sets, with the difference the entries post and the amendment rows of the paid periods they touch. */
export const entryUpdate = <M extends Dated, S extends object>(
	ctx: WriteCtx<M>,
	model: M,
	changes: readonly {
		readonly before: Entry;
		readonly set: S;
		readonly after: Entry;
		changed(field: 'incurred_on'): boolean;
	}[],
	amend: Amend
) =>
	Effect.gen(function* () {
		if (yield* guardSeal(ctx, changes)) return changes.map((change) => change.set);
		const proposed = changes.map((change) => jsonObject(change.after));
		const priorRows = yield* priorBeforeApproval(
			ctx,
			model,
			changes.flatMap((c) => (typeof c.before.id === 'string' ? [c.before.id] : []))
		);
		const [known, amended] = yield* Effect.all(
			[
				entryRead(ctx.query, model, proposed, ctx.approving ? undefined : 'update').pipe(
					refusing(ctx)
				),
				// a date that moves touches the period it left and the period it joined
				Effect.exit(
					amend([
						...touched(priorRows),
						...touched(changes.map((c) => c.before)),
						...touched(changes.map((c) => c.after))
					]).pipe(refusing(ctx))
				)
			],
			{ concurrency: 'unbounded' }
		);
		return {
			// a date that moves leaves the run that priced it: the period it joins prices it, and seals it
			sets: changes.map((c) =>
				c.before.payroll_run_id != null && c.changed('incurred_on')
					? { ...c.set, payroll_run_id: null }
					: c.set
			),
			on_approved: {
				...(yield* entryPostings(known, model, proposed)),
				...(yield* amended)
			}
		};
	});

/** What a delete carries: the inverse of what the entries posted, and the amendment rows of the paid periods they touched. */
export const entryDelete = <M extends Dated>(
	ctx: WriteCtx<M>,
	model: M,
	changes: readonly { readonly before: Entry }[],
	amend: Amend
) =>
	Effect.gen(function* () {
		const rows = changes.map((change) => change.before);
		const entries = rows.map((row) => jsonObject(row));
		const [known, amended] = yield* Effect.all(
			[
				entryRead(ctx.query, model, entries, ctx.approving ? undefined : 'delete').pipe(
					refusing(ctx)
				),
				Effect.exit(amend(touched(rows)).pipe(refusing(ctx)))
			],
			{ concurrency: 'unbounded' }
		);
		return {
			on_approved: {
				...entriesUndone(known, model, entries),
				...(yield* amended)
			}
		};
	});
