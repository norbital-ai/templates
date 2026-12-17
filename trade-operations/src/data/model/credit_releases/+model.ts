import { BigDecimal, Effect } from 'effect';
import { model, msg, type EffectCtx, type Id } from '@norbital-ai/fuselage';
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
	'proposed_limit',
	'temp_bump_amount',
	'temp_bump_days',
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
			values: ['blocked', 'released', 'cleared', 'superseded', 'withdrawn', 'bypassed'],
			default: 'blocked',
			transitions: {
				blocked: ['released', 'cleared', 'superseded', 'withdrawn', 'bypassed'],
				released: ['blocked', 'bypassed'],
				cleared: ['blocked', 'bypassed'],
				superseded: ['blocked', 'bypassed'],
				withdrawn: ['blocked', 'bypassed'],
				bypassed: ['blocked', 'cleared', 'withdrawn']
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
		credit_limit: { kind: 'money', currency: 'currency', optional: true },
		credit_days: { kind: 'int', optional: true },
		credit_used: { kind: 'money', currency: 'currency', optional: true },
		over_limit: { kind: 'money', currency: 'currency', optional: true },
		overdue_days: { kind: 'int', optional: true },
		oldest_overdue_bill: { kind: 'text', optional: true },
		block_reasons: { kind: 'enum', values: ['over_limit', 'overdue'], many: true, optional: true },
		route: { kind: 'enum', values: ['one_time', 'permanent'], optional: true },
		proposed_limit: { kind: 'money', currency: 'currency', optional: true },
		temp_bump_amount: { kind: 'money', currency: 'currency', optional: true },
		temp_bump_days: { kind: 'int', optional: true },
		temp_bump_status: {
			kind: 'enum',
			values: ['none', 'active', 'restored'],
			default: 'none'
		},
		// the Kingdee restore a closing one-time bump asks for; `+kingdee_restore.sync.ts` writes it through the outbox
		temp_bump_restore: {
			kind: 'json',
			optional: true,
			hidden: true,
			shape: {
				kind: 'object',
				fields: {
					party: { kind: 'text' },
					floor_amount: { kind: 'text' },
					bump_amount: { kind: 'text' },
					floor_days: { kind: 'text' },
					bump_days: { kind: 'text' }
				}
			}
		},
		reason: { kind: 'text', optional: true },
		ageing_note: { kind: 'text', optional: true },
		source_oper_date: { kind: 'text', hidden: true, optional: true },
		content_hash: { kind: 'text', hidden: true, optional: true },
		approved_content_hash: { kind: 'text', hidden: true, optional: true },
		audit_seen_at: { kind: 'instant', hidden: true, optional: true },
		released_by: { kind: 'text', optional: true },
		released_at: { kind: 'instant', optional: true },
		release_log_key: { kind: 'text', hidden: true, optional: true },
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
		search: { text: ['bill_number', 'delivery_fid', 'oldest_overdue_bill', 'released_by'] }
	},
	create: {
		fields: { exclude: APPROVAL_FIELDS },
		effect: function* (changes, ctx) {
			if (ctx.event.kind !== 'write') return;
			const owners = yield* orderOwners(
				ctx,
				changes.map(({ after }) => after.order)
			);
			const notices = changes.flatMap(({ after }) => {
				if (after.source_status === 'bypassed') {
					const to: Recipient[] = [{ policy: 'manager' }, { policy: 'crc' }, { policy: 'finance' }];
					return [
						{
							to,
							title: msg('notifications.credit_release.bypassed_title', {
								bill: after.bill_number
							}),
							description: after.released_by
								? msg('notifications.credit_release.bypassed_body', {
										bill: after.bill_number,
										user: after.released_by
									})
								: msg('notifications.credit_release.bypassed_body_unknown', {
										bill: after.bill_number
									}),
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:bypass:${after.id}`
						}
					];
				}
				if (after.source_status === 'blocked') {
					const owner = after.order ? owners.get(after.order) : undefined;
					const to: Recipient[] = [
						{ policy: 'crc' },
						{ policy: 'manager' },
						{ policy: 'finance' },
						...(owner ? [{ user: owner } as const] : [])
					];
					return [
						{
							to,
							title: msg('notifications.credit_release.blocked_title', { bill: after.bill_number }),
							description: msg('notifications.credit_release.blocked_body', {
								bill: after.bill_number
							}),
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:blocked:${after.id}`
						}
					];
				}
				return [];
			});
			if (notices.length > 0) yield* ctx.notify(notices);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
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
					if (after.route === 'permanent') {
						if (after.proposed_limit == null)
							return yield* ctx.refuse('errors.credit_proposed_limit', {
								row: i,
								field: 'proposed_limit'
							});
						const proposed = BigDecimal.fromStringUnsafe(after.proposed_limit);
						const current =
							before.credit_limit == null ? null : BigDecimal.fromStringUnsafe(before.credit_limit);
						if (
							BigDecimal.isNegative(proposed) ||
							(current !== null && !BigDecimal.isGreaterThan(proposed, current))
						)
							return yield* ctx.refuse('errors.credit_proposed_limit', {
								row: i,
								field: 'proposed_limit'
							});
					}
					const tempBumpAmount =
						after.route === 'one_time' &&
						before.over_limit != null &&
						BigDecimal.isGreaterThan(
							BigDecimal.fromStringUnsafe(before.over_limit),
							BigDecimal.fromBigInt(0n)
						)
							? before.over_limit
							: null;
					const tempBumpDays =
						after.route === 'one_time' && before.overdue_days != null && before.overdue_days > 0
							? before.overdue_days
							: null;
					sets.push({
						...set,
						...(after.route === 'one_time' ? { proposed_limit: null } : {}),
						temp_bump_amount: tempBumpAmount,
						temp_bump_days: tempBumpDays,
						temp_bump_status: 'none' as const,
						temp_bump_restore: null,
						approved_content_hash: before.content_hash
					});
					continue;
				}
				if (!isSync && set.ageing_note !== undefined && before.approval_status === 'approved')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				const decisionChanged =
					set.route !== undefined ||
					set.proposed_limit !== undefined ||
					set.temp_bump_amount !== undefined ||
					set.temp_bump_days !== undefined;
				if (decisionChanged) {
					if (before.approval_status === 'approved')
						return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
					if (after.route === null) {
						if (
							after.proposed_limit != null ||
							after.temp_bump_amount != null ||
							after.temp_bump_days != null
						)
							return yield* ctx.refuse('errors.credit_route_required', { row: i, field: 'route' });
					} else if (after.route === 'one_time') {
						if (after.proposed_limit != null)
							return yield* ctx.refuse('errors.credit_proposed_limit', {
								row: i,
								field: 'proposed_limit'
							});
					} else if (after.route === 'permanent') {
						if (after.temp_bump_amount != null || after.temp_bump_days != null)
							return yield* ctx.refuse('errors.credit_route_required', { row: i, field: 'route' });
						if (after.proposed_limit != null) {
							const proposed = BigDecimal.fromStringUnsafe(after.proposed_limit);
							const current =
								before.credit_limit == null
									? null
									: BigDecimal.fromStringUnsafe(before.credit_limit);
							if (
								BigDecimal.isNegative(proposed) ||
								(current !== null && !BigDecimal.isGreaterThan(proposed, current))
							)
								return yield* ctx.refuse('errors.credit_proposed_limit', {
									row: i,
									field: 'proposed_limit'
								});
						}
					}
				}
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
						after.route === 'permanent' && after.proposed_limit != null
							? msg('notifications.credit_release.approved_permanent_body', {
									limit: after.proposed_limit,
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
				if (before.source_status !== 'bypassed' && after.source_status === 'bypassed') {
					const to: Recipient[] = [{ policy: 'manager' }, { policy: 'crc' }, { policy: 'finance' }];
					return [
						{
							to,
							title: msg('notifications.credit_release.bypassed_title', {
								bill: after.bill_number
							}),
							description: after.released_by
								? msg('notifications.credit_release.bypassed_body', {
										bill: after.bill_number,
										user: after.released_by
									})
								: msg('notifications.credit_release.bypassed_body_unknown', {
										bill: after.bill_number
									}),
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:bypass:${after.id}:${after.revision}`
						}
					];
				}
				if (
					before.approval_status === 'approved' &&
					before.source_status === 'blocked' &&
					(after.source_status === 'superseded' ||
						(after.source_status === 'blocked' && after.approval_status === 'none'))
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
				if (before.source_status !== 'blocked' && after.source_status === 'blocked') {
					const to: Recipient[] = [
						{ policy: 'crc' },
						{ policy: 'manager' },
						{ policy: 'finance' },
						...(owner ? [{ user: owner } as const] : [])
					];
					return [
						{
							to,
							title: msg('notifications.credit_release.blocked_title', {
								bill: after.bill_number
							}),
							description: msg('notifications.credit_release.blocked_body', {
								bill: after.bill_number
							}),
							link: { model: 'credit_releases' as const, id: after.id },
							once: `cr:blocked:${after.id}:${after.revision}`
						}
					];
				}
				return [];
			});
			if (notices.length > 0) yield* ctx.notify(notices);
		}
	}
});
