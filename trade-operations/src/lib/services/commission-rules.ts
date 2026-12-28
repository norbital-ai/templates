import { Context, Effect, Layer } from 'effect';
import { PlainDate, type BodyError, type Row, type WriteCtx } from '@norbital-ai/fuselage';

export type DatedCommissionRule = Pick<
	Row<'commission_rules'>,
	'id' | 'currency' | 'effective_on' | 'effective_until' | 'active'
>;

export type OverlapFault =
	| { readonly kind: 'date_order'; readonly ruleId: string }
	| {
			readonly kind: 'overlap';
			readonly ruleId: string;
			readonly from: PlainDate;
			readonly to: string;
			readonly other: PlainDate;
	  };

/**
 * Pure kernel: verifies that no active commission rules of the same currency overlap chronologically.
 * - Each rule with `effective_until` must satisfy `effective_until >= effective_on`.
 * - Active rules of the same currency sorted by `effective_on` must satisfy
 *   `prev.effective_until !== null && prev.effective_until < curr.effective_on`.
 * - Gaps (`prev.effective_until + 1d < curr.effective_on`) are explicitly allowed.
 */
export function findCommissionRuleFault(
	rules: readonly DatedCommissionRule[]
): OverlapFault | null {
	for (const rule of rules) {
		if (rule.effective_until !== null && rule.effective_until < rule.effective_on) {
			return { kind: 'date_order', ruleId: rule.id };
		}
	}
	const byCurrency = Map.groupBy(
		rules.filter((r) => r.active),
		(r) => r.currency
	);
	for (const group of byCurrency.values()) {
		const sorted = group.toSorted(
			(a, b) => a.effective_on.localeCompare(b.effective_on) || a.id.localeCompare(b.id)
		);
		for (let i = 1; i < sorted.length; i++) {
			const prev = sorted[i - 1];
			const curr = sorted[i];
			if (!prev || !curr) continue;
			if (prev.effective_until === null || prev.effective_until >= curr.effective_on) {
				return {
					kind: 'overlap',
					ruleId: curr.id,
					from: prev.effective_on,
					to: prev.effective_until ?? '∞',
					other: curr.effective_on
				};
			}
		}
	}
	return null;
}

export type CommissionTimelineEntry<
	R extends Pick<DatedCommissionRule, 'id' | 'effective_on' | 'effective_until' | 'active'>
> =
	| {
			readonly kind: 'rule';
			readonly rule: R;
			readonly from: PlainDate;
			readonly until: PlainDate | null;
			readonly state: 'in_force' | 'upcoming' | 'ended' | 'off';
	  }
	| {
			readonly kind: 'gap';
			readonly key: string;
			readonly from: PlainDate;
			readonly until: PlainDate | null;
			readonly days: number | null;
			readonly current: boolean;
	  };

/**
 * Pure kernel: builds one currency's chronological timeline (newest first), showcasing every active rule's
 * explicit date span and inserting explicit `gap` entries whenever consecutive active rules leave uncovered
 * calendar days (or when the latest active rule ended before `today`).
 */
export function commissionTimeline<
	R extends Pick<DatedCommissionRule, 'id' | 'effective_on' | 'effective_until' | 'active'>
>(rules: readonly R[], today: PlainDate): readonly CommissionTimelineEntry<R>[] {
	const activeAsc = rules
		.filter((r) => r.active)
		.toSorted((a, b) => a.effective_on.localeCompare(b.effective_on) || a.id.localeCompare(b.id));
	const inactive = rules
		.filter((r) => !r.active)
		.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on) || a.id.localeCompare(b.id));

	const chrono: CommissionTimelineEntry<R>[] = [];
	for (let i = 0; i < activeAsc.length; i++) {
		const rule = activeAsc[i];
		if (!rule) continue;
		const until = rule.effective_until;
		const state =
			rule.effective_on > today
				? ('upcoming' as const)
				: until !== null && until < today
					? ('ended' as const)
					: ('in_force' as const);
		chrono.push({ kind: 'rule', rule, from: rule.effective_on, until, state });

		const next = activeAsc[i + 1];
		if (next && until !== null) {
			const gapFrom = PlainDate.addDays(until, 1);
			if (gapFrom < next.effective_on) {
				const gapUntil = PlainDate.addDays(next.effective_on, -1);
				chrono.push({
					kind: 'gap',
					key: `gap:${gapFrom}:${gapUntil}`,
					from: gapFrom,
					until: gapUntil,
					days: PlainDate.diffDays(gapUntil, gapFrom) + 1,
					current: gapFrom <= today && today <= gapUntil
				});
			}
		}
	}

	// Trailing gap: the latest active rule has already ended before today, leaving an ongoing uncovered gap.
	const latest = activeAsc.at(-1);
	if (latest && latest.effective_until !== null && latest.effective_until < today) {
		const gapFrom = PlainDate.addDays(latest.effective_until, 1);
		chrono.push({
			kind: 'gap',
			key: `gap:${gapFrom}:open`,
			from: gapFrom,
			until: null,
			days: PlainDate.diffDays(today, gapFrom) + 1,
			current: true
		});
	}

	// Newest first for timeline display, with inactive rules placed alongside by effective_on.
	const newestFirst = chrono.toReversed();
	return [
		...newestFirst,
		...inactive.map((rule): CommissionTimelineEntry<R> => ({
			kind: 'rule',
			rule,
			from: rule.effective_on,
			until: rule.effective_until,
			state: 'off'
		}))
	];
}

export type CommissionRuleWriteCtx = Pick<WriteCtx<'commission_rules'>, 'query' | 'refuse'>;

export interface CommissionRuleServiceShape {
	/** Validates date ordering and non-overlap for every currency touched by a create/update batch. */
	readonly assertNonOverlapping: (
		batch: readonly { readonly row: number; readonly rule: DatedCommissionRule }[]
	) => Effect.Effect<void, BodyError>;
}

export class CommissionRuleService extends Context.Service<
	CommissionRuleService,
	CommissionRuleServiceShape
>()('trade/CommissionRuleService') {}

export const CommissionRuleServiceLive = (ctx: CommissionRuleWriteCtx) =>
	Layer.succeed(CommissionRuleService, {
		assertNonOverlapping: Effect.fnUntraced(function* (
			batch: readonly { readonly row: number; readonly rule: DatedCommissionRule }[]
		) {
			for (const { row, rule } of batch) {
				if (rule.effective_until !== null && rule.effective_until < rule.effective_on) {
					return yield* ctx.refuse('errors.commission_date_order', {
						row,
						field: 'effective_until'
					});
				}
			}
			const currencies = [...new Set(batch.map(({ rule }) => rule.currency))];
			if (currencies.length === 0) return;
			const existing = yield* ctx.query.commission_rules({
				name: 'default',
				where: { currency: { in: currencies } },
				as_of: 'write',
				limit: 2000
			});
			// Overlay this batch onto the query snapshot so create/update changes validate atomically together.
			const byId = new Map<string, DatedCommissionRule>(
				existing.rows.map((r) => [
					r.id,
					{
						id: r.id,
						currency: r.currency,
						effective_on: r.effective_on,
						effective_until: r.effective_until,
						active: r.active
					}
				])
			);
			const rowOfId = new Map<string, number>();
			for (const { row, rule } of batch) {
				byId.set(rule.id, rule);
				rowOfId.set(rule.id, row);
			}
			const fault = findCommissionRuleFault([...byId.values()]);
			if (fault === null) return;
			const row = rowOfId.get(fault.ruleId) ?? batch[0]?.row ?? 0;
			if (fault.kind === 'date_order') {
				return yield* ctx.refuse('errors.commission_date_order', {
					row,
					field: 'effective_until'
				});
			}
			return yield* ctx.refuse('errors.commission_overlap', {
				row,
				field: 'effective_on',
				values: { from: fault.from, to: fault.to, other: fault.other }
			});
		})
	});

/** Runs a `CommissionRuleService` program against a `commission_rules` write context. */
export const withCommissionRules = <A, E>(
	ctx: CommissionRuleWriteCtx,
	program: Effect.Effect<A, E, CommissionRuleService>
) => Effect.provide(program, CommissionRuleServiceLive(ctx));
