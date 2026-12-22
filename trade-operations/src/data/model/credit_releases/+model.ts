import { Effect } from 'effect';
import {
	model,
	msg,
	type EffectCtx,
	type Id,
	type Row,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { raiseToFit } from '../../../lib/credit-release.js';
import {
	logisticsCreditRelease,
	logisticsDocument,
	logisticsOrder
} from '../../../lib/logistics.js';

type Recipient =
	| { readonly policy: 'manager' | 'finance' | 'crc' | 'logistics' }
	| { readonly user: Id<'sys_user'> };

const APPROVAL_FIELDS = [
	'approval_status',
	'route',
	'raise_from',
	'raise_to',
	'reason',
	'ageing_note',
	'approved_content_hash'
] as const;

const orderOwners = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'credit_releases'>, 'query'>,
	orderIds: readonly (Id<'orders'> | null)[]
) {
	const ids = [...new Set(orderIds.flatMap((id) => (id ? [id] : [])))];
	if (!ids.length) return new Map<Id<'orders'>, Id<'sys_user'>>();
	const { orders } = yield* ctx.query({
		orders: { where: { id: { in: ids } }, fields: ['owner'], limit: ids.length }
	});
	return new Map(orders.rows.map((row) => [row.id, row.owner]));
});

/** What is known of the customers a release is asked for: their other releases approved or asked for, and their credit. */
const customersOf = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'credit_releases'>, 'query'>,
	asked: readonly Pick<Row<'credit_releases'>, 'party'>[]
) {
	const parties = [...new Set(asked.map(({ party }) => party))];
	if (parties.length === 0) return { others: [], credits: [] };
	const { credit_releases, credit_snapshots } = yield* ctx.query({
		credit_releases: {
			where: {
				party: { in: parties },
				source_status: { eq: 'blocked' },
				approval_status: { eq: 'approved' }
			},
			fields: ['party', 'bill_amount'],
			limit: 5000
		},
		credit_snapshots: {
			where: { party: { in: parties } },
			fields: ['party', 'credit_limit', 'credit_used'],
			limit: parties.length
		}
	});
	return { others: credit_releases.rows, credits: credit_snapshots.rows };
});

type Release = Pick<Row<'credit_releases'>, 'id' | 'bill_number' | 'released_by'>;
/** A release Kingdee says was bypassed: managers, the credit committee and finance hear of it. */
const bypassedNotice = (after: Release, once: string) => {
	const to: Recipient[] = [{ policy: 'manager' }, { policy: 'crc' }, { policy: 'finance' }];
	return {
		to,
		title: msg('notifications.credit_release.bypassed_title', { bill: after.bill_number }),
		description: after.released_by
			? msg('notifications.credit_release.bypassed_body', {
					bill: after.bill_number,
					user: after.released_by
				})
			: msg('notifications.credit_release.bypassed_body_unknown', { bill: after.bill_number }),
		link: { model: 'credit_releases' as const, id: after.id },
		once
	};
};
/** A delivery Kingdee blocked: the credit committee, managers, finance and the order's salesperson hear of it. */
const blockedNotice = (after: Release, owner: Id<'sys_user'> | undefined, once: string) => {
	const to: Recipient[] = [
		{ policy: 'crc' },
		{ policy: 'manager' },
		{ policy: 'finance' },
		...(owner ? [{ user: owner } as const] : [])
	];
	return {
		to,
		title: msg('notifications.credit_release.blocked_title', { bill: after.bill_number }),
		description: msg('notifications.credit_release.blocked_body', { bill: after.bill_number }),
		link: { model: 'credit_releases' as const, id: after.id },
		once
	};
};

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
		settlement_name: { kind: 'text', optional: true },
		currency: { kind: 'currency' },
		source_status: {
			kind: 'enum',
			values: ['blocked', 'released', 'cleared', 'withdrawn', 'bypassed'],
			default: 'blocked',
			// a DO un-audited or changed in Kingdee can be blocked again, whatever its release came to
			transitions: {
				blocked: ['released', 'cleared', 'withdrawn', 'bypassed'],
				released: ['blocked'],
				cleared: ['blocked'],
				withdrawn: ['blocked'],
				bypassed: ['blocked']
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
	outputs: {
		default: {
			fields: 'all',
			party: { fields: ['name', 'external_code'] },
			order: { fields: ['number', 'owner'] },
			delivery: { fields: ['reference', 'status'] },
			source: { fields: ['name'] }
		},
		logistics: {
			fields: logisticsCreditRelease,
			party: { fields: ['name'] },
			order: { fields: logisticsOrder },
			delivery: { fields: logisticsDocument }
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		search: { text: ['bill_number', 'delivery_fid', 'released_by'] }
	},
	create: {
		fields: { exclude: APPROVAL_FIELDS },
		effect: function* (changes, ctx) {
			if (ctx.event.kind !== 'write') return;
			const owners = yield* orderOwners(
				ctx,
				changes.map(({ after }) => after.order)
			);
			const notices = changes.flatMap(({ after }) =>
				after.source_status === 'bypassed'
					? [bypassedNotice(after, `cr:bypass:${after.id}`)]
					: after.source_status === 'blocked'
						? [
								blockedNotice(
									after,
									after.order ? owners.get(after.order) : undefined,
									`cr:blocked:${after.id}`
								)
							]
						: []
			);
			if (notices.length > 0) yield* ctx.notify(notices);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const asked = changes.flatMap(({ before, after }) =>
				before.approval_status === 'none' && after.approval_status === 'approved' ? [after] : []
			);
			const { others, credits } = yield* customersOf(ctx, asked);
			const sets = [];
			for (const [i, { before, set, after }] of changes.entries()) {
				// Only Kingdee sync may change source_status or reset a prior approval when a DO is edited/re-blocked.
				if (isSync && after.approval_status === 'none') {
					sets.push(set);
					continue;
				}
				if (!isSync && before.approval_status === 'approved' && after.approval_status === 'none')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (before.approval_status === 'none' && after.approval_status === 'approved') {
					if (before.source_status !== 'blocked')
						return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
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
				if (!isSync && set.ageing_note !== undefined && before.approval_status === 'approved')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (
					!isSync &&
					(set.route !== undefined || set.raise_from !== undefined || set.raise_to !== undefined)
				)
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (
					!isSync &&
					set.audit_asked_at !== undefined &&
					(before.approval_status !== 'approved' || before.source_status !== 'blocked')
				)
					return yield* ctx.refuse('errors.credit_release_not_approved', { row: i });
				sets.push(set);
			}
			return sets;
		},
		effect: function* (changes, ctx) {
			if (ctx.event.kind !== 'write') return;
			const owners = yield* orderOwners(
				ctx,
				changes.map(({ after }) => after.order)
			);
			const notices = changes.flatMap(({ before, after }) => {
				const owner = after.order ? owners.get(after.order) : undefined;
				if (before.approval_status === 'none' && after.approval_status === 'approved') {
					const to: Recipient[] = [
						{ policy: 'crc' },
						{ policy: 'finance' },
						{ policy: 'logistics' },
						...(owner ? [{ user: owner } as const] : [])
					];
					const description =
						after.raise_to !== null
							? msg('notifications.credit_release.approved_permanent_body', {
									limit: after.raise_to,
									currency: after.currency,
									bill: after.bill_number
								})
							: msg('notifications.credit_release.approved_one_time_body', {
									bill: after.bill_number
								});
					return [
						{
							to,
							title: msg('notifications.credit_release.approved_title', {
								bill: after.bill_number
							}),
							description,
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:approved:${after.id}:${after.revision}`
						}
					];
				}
				if (before.source_status !== 'bypassed' && after.source_status === 'bypassed')
					return [bypassedNotice(after, `cr:bypass:${after.id}:${after.revision}`)];
				if (
					before.approval_status === 'approved' &&
					before.source_status === 'blocked' &&
					after.source_status === 'blocked' &&
					after.approval_status === 'none'
				) {
					const to: Recipient[] = [
						{ policy: 'crc' },
						{ policy: 'finance' },
						{ policy: 'logistics' },
						...(owner ? [{ user: owner } as const] : [])
					];
					return [
						{
							to,
							title: msg('notifications.credit_release.superseded_title', {
								bill: after.bill_number
							}),
							description: msg('notifications.credit_release.superseded_body', {
								bill: after.bill_number
							}),
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:superseded:${after.id}:${after.revision}`
						}
					];
				}
				if (before.source_status !== 'blocked' && after.source_status === 'blocked')
					return [blockedNotice(after, owner, `cr:blocked:${after.id}:${after.revision}`)];
				return [];
			});
			if (notices.length > 0) yield* ctx.notify(notices);
		}
	}
});
