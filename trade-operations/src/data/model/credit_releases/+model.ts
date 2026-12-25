import { Effect } from 'effect';
import { model, type EffectCtx, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import { creditNeeded, raiseAgreed, raiseToFit } from '../../../lib/credit-release.js';
import {
	logisticsCreditRelease,
	logisticsDocument,
	logisticsOrder
} from '../../../lib/logistics.js';
import { byOf, moved, note, orderTitle, type OrderAction } from '../../../lib/order-notices.js';

const APPROVAL_FIELDS = [
	'approval_status',
	'route',
	'raise_from',
	'raise_to',
	'reason',
	'ageing_note',
	'approved_content_hash'
] as const;

const SYNC_FIELDS = [
	'source',
	'source_status',
	'released_by',
	'released_at',
	'content_hash',
	'approved_content_hash',
	'bill_amount',
	'block_reasons',
	'delivery_fid',
	'bill_number',
	'bill_on',
	'party',
	'order',
	'delivery',
	'currency',
	'external_code',
	'observed_at'
] as const;

/** What is known of the customers a release is asked for: their other releases approved or asked for, and their credit. */
const customersOf = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'credit_releases'>, 'query'>,
	asked: readonly Pick<Row<'credit_releases'>, 'party'>[]
) {
	const parties = [...new Set(asked.map(({ party }) => party))];
	if (parties.length === 0) return { others: [], credits: [] };
	const { credit_releases, credit_snapshots } = yield* Effect.all(
		{
			credit_releases: ctx.query.credit_releases({
				name: 'row',
				where: {
					party: { in: parties },
					source_status: { eq: 'blocked' },
					approval_status: { eq: 'approved' }
				},
				limit: 5000
			}),
			credit_snapshots: ctx.query.credit_snapshots({
				name: 'row',
				where: { party: { in: parties } },
				limit: parties.length
			})
		},
		{ concurrency: 'unbounded' }
	);
	return { others: credit_releases.rows, credits: credit_snapshots.rows };
});

type Release = Row<'credit_releases'>;
type CreditNews = {
	readonly action: Extract<OrderAction, `credit_${string}`>;
	readonly release: Release;
	readonly facts: readonly string[];
};
/** Who released a delivery in Kingdee with no approval here, as far as Kingdee says. */
const releasedBy = ({ bill_number, released_by }: Release) => [
	released_by ? `${bill_number} · ${released_by}` : bill_number
];
/** Notes what became of deliveries Kingdee's credit control holds. */
const noteReleases = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'credit_releases'>, 'query' | 'schedule' | 'actor'>,
	news: readonly CreditNews[]
) {
	const parties = [
		...new Set(news.flatMap(({ release }) => (release.order ? [] : [release.party])))
	];
	const named = yield* ctx.query.parties({
		name: 'default',
		where: { id: { in: parties } },
		limit: Math.max(1, parties.length)
	});
	const names = new Map(named.rows.map(({ id, name }) => [id, name]));
	yield* note(
		ctx,
		byOf(ctx.actor),
		news.map(({ action, release, facts }) => ({
			action,
			order: release.order,
			release: release.id,
			facts,
			// a delivery made without an order here goes by its own number
			...(release.order
				? {}
				: {
						named: orderTitle(
							{
								direction: 'sales',
								number: release.bill_number,
								party_name: names.get(release.party) ?? null,
								owner_name: null
							},
							[]
						)
					})
		}))
	);
});

export default model('credit_releases', {
	description: 'models.credit_releases.description',
	record_label: 'record.bill_number',
	fields: {
		external_code: { kind: 'text', hidden: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		delivery_fid: { kind: 'text' },
		bill_number: { kind: 'text' },
		bill_on: { kind: 'date', optional: true },
		party: { kind: 'ref', to: 'parties' },
		order: { kind: 'ref', to: 'orders', optional: true },
		delivery: { kind: 'ref', to: 'transactions', optional: true },
		currency: { kind: 'currency' },
		source_status: {
			kind: 'enum',
			values: ['blocked', 'released', 'cleared', 'withdrawn', 'bypassed'],
			default: 'blocked',
			// applied releases stay locked; a DO un-audited later opens a new cycle row
			transitions: {
				blocked: ['released', 'cleared', 'withdrawn', 'bypassed'],
				cleared: ['blocked'],
				withdrawn: ['blocked']
			}
		},
		approval_status: {
			kind: 'enum',
			values: ['none', 'approved'],
			default: 'none',
			transitions: {
				none: ['approved'],
				approved: ['none']
			}
		},
		status: {
			kind: 'text',
			computed:
				"source_status == 'blocked' && approval_status == 'approved' ? 'approved' : source_status"
		},
		bill_amount: { kind: 'money', currency: 'currency', optional: true },
		block_reasons: { kind: 'enum', values: ['over_limit', 'overdue'], many: true, optional: true },
		route: { kind: 'enum', values: ['one_time', 'permanent'], optional: true },
		/** The customer's limit when a raise was asked for, or the highest seen since: one below it was lowered on purpose. */
		raise_from: { kind: 'money', currency: 'currency', optional: true },
		/** The most the limit may become: what lets the DOs asked for through. Kingdee's write works out how much it takes. */
		raise_to: { kind: 'money', currency: 'currency', optional: true },
		/** When someone last asked for the audit again: each asking sends the release to Kingdee once more. */
		audit_asked_at: { kind: 'instant', optional: true },
		reason: { kind: 'text', optional: true },
		ageing_note: { kind: 'text', optional: true },
		/** What is on the DO, as one hash: as Kingdee holds it, and as it was approved. */
		content_hash: { kind: 'text', hidden: true, optional: true },
		approved_content_hash: { kind: 'text', hidden: true, optional: true },
		released_by: { kind: 'text', optional: true },
		released_at: { kind: 'instant', optional: true },
		observed_at: { kind: 'instant' }
	},
	queries: {
		default: {
			fields: 'all',
			party: { fields: ['name', 'external_code'] },
			order: { fields: ['number', 'owner'] },
			delivery: { fields: ['reference', 'status'] },
			source: { fields: ['name'] }
		},
		row: { fields: 'all' },
		// a customer's held deliveries, as one of them is decided beside the rest
		blocked: {
			fields: [
				'party',
				'source_status',
				'bill_number',
				'bill_amount',
				'block_reasons',
				'approval_status',
				'raise_from',
				'raise_to'
			]
		},
		// a release alone, without its amounts
		released: { fields: logisticsCreditRelease },
		logistics: {
			fields: logisticsCreditRelease,
			party: { fields: ['name'] },
			order: { fields: logisticsOrder },
			delivery: { fields: logisticsDocument }
		}
	},
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true },
		one_open_per_delivery: {
			unique: ['source', 'delivery_fid'],
			where: { source_status: { eq: 'blocked' } }
		},
		applied_release: {
			locked: { source_status: { in: ['released', 'bypassed'] } },
			message: 'errors.credit_release_locked'
		}
	},
	indexes: {
		search: { text: ['bill_number', 'delivery_fid', 'released_by'] }
	},
	create: {
		fields: { exclude: APPROVAL_FIELDS },
		effect: function* (changes, ctx) {
			yield* noteReleases(
				ctx,
				changes.flatMap(({ after }): readonly CreditNews[] =>
					after.source_status === 'bypassed'
						? [{ action: 'credit_bypassed', release: after, facts: releasedBy(after) }]
						: after.source_status === 'blocked'
							? [{ action: 'credit_blocked', release: after, facts: [after.bill_number] }]
							: []
				)
			);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				const permanent = changes.flatMap(({ before }) =>
					before.approval_status === 'approved' && before.route === 'permanent' ? [before] : []
				);
				const { others, credits } = yield* customersOf(ctx, permanent);
				const approvingIds = new Set(changes.map(({ before }) => before.id));
				for (const [i, { before }] of changes.entries()) {
					if (before.source_status !== 'blocked')
						return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
					if (before.approval_status !== 'approved') continue;
					if (before.content_hash !== before.approved_content_hash)
						return yield* ctx.refuse('errors.credit_release_changed', { row: i });
					if (before.route !== 'permanent') continue;
					if (before.raise_from === null || before.raise_to === null)
						return yield* ctx.refuse('errors.credit_release_outgrown', { row: i, field: 'route' });
					const credit = credits.find(({ party }) => party === before.party);
					if (!credit || credit.credit_limit === null || credit.credit_used === null)
						return yield* ctx.refuse('errors.credit_limit_unknown', { row: i, field: 'route' });
					const partyApproved = others.filter(
						(row) => row.party === before.party && (!row.$approval || approvingIds.has(row.id))
					);
					const needed = creditNeeded(
						credit.credit_used,
						partyApproved.flatMap(({ bill_amount }) => bill_amount ?? [])
					);
					const agreed = partyApproved.flatMap(({ raise_from, raise_to }) =>
						raise_from !== null && raise_to !== null ? [{ raise_from, raise_to }] : []
					);
					if (!raiseAgreed(credit.credit_limit, needed, agreed))
						return yield* ctx.refuse('errors.credit_release_outgrown', { row: i, field: 'route' });
				}
				return changes.map(({ set }) => set);
			}
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			if (!isSync) {
				for (const [i, { before, set }] of changes.entries()) {
					if (before.source_status === 'released' || before.source_status === 'bypassed')
						return yield* ctx.refuse('errors.credit_release_locked', { row: i });
					if (before.source_status !== 'blocked')
						return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
					const forbidden = SYNC_FIELDS.find((field) => set[field] !== undefined);
					if (forbidden !== undefined)
						return yield* ctx.refuse('errors.credit_release_sync_field', {
							row: i,
							field: forbidden
						});
				}
			}
			const asked = changes.flatMap(({ before, after }) =>
				before.approval_status === 'none' && after.approval_status === 'approved' ? [after] : []
			);
			const { others, credits } = yield* customersOf(ctx, asked);
			const sets = [];
			for (const [i, { before, set, after }] of changes.entries()) {
				// Only Kingdee sync may change source_status or reset a prior approval when a DO is edited/re-blocked.
				if (isSync) {
					if (before.approval_status === 'none' && after.approval_status === 'approved')
						return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
					// If an approval committed during a poll whose DO had already changed in Kingdee, supersede it.
					if (
						before.approval_status === 'approved' &&
						after.approval_status === 'approved' &&
						after.source_status === 'blocked' &&
						set.content_hash !== undefined &&
						set.content_hash !== before.approved_content_hash
					) {
						sets.push({
							...set,
							approval_status: 'none' as const,
							route: null,
							raise_from: null,
							raise_to: null,
							approved_content_hash: null
						});
						continue;
					}
					sets.push(set);
					continue;
				}
				if (before.approval_status === 'approved' && after.approval_status === 'none')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (before.approval_status === 'none' && after.approval_status === 'approved') {
					if (set.raise_from !== undefined || set.raise_to !== undefined)
						return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
					if (after.route !== 'one_time' && after.route !== 'permanent')
						return yield* ctx.refuse('errors.credit_route_required', { row: i, field: 'route' });
					const approved = others.filter(({ party }) => party === after.party);
					if (approved.some(({ $approval }) => $approval))
						return yield* ctx.refuse('errors.credit_release_open_request', { row: i });
					const approval = { ...set, approved_content_hash: before.content_hash };
					if (after.route === 'one_time') {
						sets.push({ ...approval, raise_from: null, raise_to: null });
						continue;
					}
					const together = asked.filter(({ party }) => party === after.party);
					if (!together.some(({ block_reasons }) => block_reasons?.includes('over_limit')))
						return yield* ctx.refuse('errors.credit_raise_overdue_only', {
							row: i,
							field: 'route'
						});
					const credit = credits.find(({ party }) => party === after.party);
					if (!credit || credit.credit_limit === null || credit.credit_used === null)
						return yield* ctx.refuse('errors.credit_limit_unknown', { row: i, field: 'route' });
					sets.push({
						...approval,
						...raiseToFit(
							{ credit_limit: credit.credit_limit, credit_used: credit.credit_used },
							[...together, ...approved].flatMap(({ bill_amount }) => bill_amount ?? [])
						)
					});
					continue;
				}
				if (set.ageing_note !== undefined && before.approval_status === 'approved')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (set.route !== undefined || set.raise_from !== undefined || set.raise_to !== undefined)
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (set.audit_asked_at !== undefined && before.approval_status !== 'approved')
					return yield* ctx.refuse('errors.credit_release_not_approved', { row: i });
				sets.push(set);
			}
			return sets;
		},
		effect: function* (changes, ctx) {
			yield* noteReleases(
				ctx,
				changes.flatMap(({ before, after }): readonly CreditNews[] => {
					if (before.approval_status === 'none' && after.approval_status === 'approved')
						return [
							{
								action: 'credit_approved',
								release: after,
								facts: [
									after.raise_to === null
										? after.bill_number
										: `${after.bill_number} · ${moved(after.raise_from, after.raise_to)} ${after.currency}`
								]
							}
						];
					if (before.source_status !== 'bypassed' && after.source_status === 'bypassed')
						return [{ action: 'credit_bypassed', release: after, facts: releasedBy(after) }];
					if (
						before.approval_status === 'approved' &&
						before.source_status === 'blocked' &&
						after.source_status === 'blocked' &&
						after.approval_status === 'none'
					)
						return [{ action: 'credit_superseded', release: after, facts: [after.bill_number] }];
					if (before.source_status !== 'blocked' && after.source_status === 'blocked')
						return [{ action: 'credit_blocked', release: after, facts: [after.bill_number] }];
					return [];
				})
			);
		}
	}
});
