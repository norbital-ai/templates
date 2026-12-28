import { BigDecimal, Effect } from 'effect';
import { model, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import {
	allocateDeliverySlots,
	amountByFid,
	approvedHashByFid,
	raiseToFit,
	type CreditReleaseDeliveryItem
} from '../../../lib/credit-release.js';
import { logisticsCreditRelease } from '../../../lib/logistics.js';
import {
	CreditReleaseLinksService,
	withCreditReleaseLinks
} from '../../../lib/services/credit-release-links.js';
import {
	OrderNoticeService,
	withOrderNotices,
	type CreditReleaseEvent
} from '../../../lib/services/order-notices.js';

export const creditReleaseDeliveriesShape = {
	kind: 'object',
	fields: {
		fid: { kind: 'text' },
		bill_number: { kind: 'text' },
		bill_on: { kind: 'text', optional: true },
		order: { kind: 'text', optional: true },
		order_number: { kind: 'text', optional: true },
		delivery: { kind: 'text', optional: true },
		block_reasons: { kind: 'enum', values: ['over_limit', 'overdue'], many: true },
		content_hash: { kind: 'text' },
		status: {
			kind: 'enum',
			values: ['blocked', 'released', 'cleared', 'withdrawn', 'bypassed']
		},
		released_by: { kind: 'text', optional: true },
		released_at: { kind: 'text', optional: true }
	},
	many: true
} as const;

export const creditReleaseApprovedHashesShape = {
	kind: 'object',
	fields: {
		fid: { kind: 'text' },
		hash: { kind: 'text' }
	},
	many: true
} as const;

export const creditReleaseDeliveryAmountsShape = {
	kind: 'object',
	fields: {
		fid: { kind: 'text' },
		amount: { kind: 'text' }
	},
	many: true
} as const;

const APPROVAL_FIELDS = [
	'approval_status',
	'route',
	'raise_from',
	'raise_to',
	'approved_fids',
	'approved_hashes',
	'reason'
] as const;

const SYNC_FIELDS = [
	'source',
	'source_status',
	'party',
	'currency',
	'deliveries',
	'delivery_amounts',
	'delivery_count',
	'bill_numbers',
	'total_amount',
	'block_reasons',
	'released_by',
	'released_at',
	'external_code',
	'observed_at'
] as const;

/** What is known of the customers a release is asked for: their live credit snapshots. */
const creditsOf = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'credit_releases'>, 'query'>,
	asked: readonly Pick<Row<'credit_releases'>, 'party'>[]
) {
	const parties = [...new Set(asked.map(({ party }) => party))];
	if (parties.length === 0) return [];
	const { rows } = yield* ctx.query.credit_snapshots({
		name: 'row',
		where: { party: { in: parties } },
		limit: parties.length
	});
	return rows;
});

/** Selected DOs of an approval request (explicit `approved_fids`, else all blocked DOs). */
const selectedDeliveriesOf = (
	deliveries: readonly CreditReleaseDeliveryItem[],
	approvedFids: readonly string[] | null | undefined
) => {
	const blocked = deliveries.filter((d) => d.status === 'blocked');
	if (!approvedFids || approvedFids.length === 0) return blocked;
	const chosen = new Set(approvedFids);
	return blocked.filter((d) => chosen.has(d.fid));
};

export default model('credit_releases', {
	description: 'models.credit_releases.description',
	record_label:
		"record.party.name + (record.bill_numbers != '' ? ' · ' + record.bill_numbers : '')",
	fields: {
		external_code: { kind: 'text', hidden: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		party: { kind: 'ref', to: 'parties' },
		currency: { kind: 'currency' },
		source_status: {
			kind: 'enum',
			values: ['blocked', 'released', 'cleared', 'withdrawn', 'bypassed'],
			default: 'blocked',
			// applied releases stay locked; later blocks open a fresh cycle row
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
		/** Every affected DO filed into this customer credit release cycle (price-free so Logistics may read it). */
		deliveries: { kind: 'json', shape: creditReleaseDeliveriesShape, default: [] },
		/** Commercial amounts per DO fid (excluded from Logistics queries). */
		delivery_amounts: { kind: 'json', shape: creditReleaseDeliveryAmountsShape, default: [] },
		delivery_count: { kind: 'int', default: 0 },
		bill_numbers: { kind: 'text', default: '' },
		total_amount: { kind: 'money', currency: 'currency', optional: true },
		block_reasons: { kind: 'enum', values: ['over_limit', 'overdue'], many: true, optional: true },
		route: { kind: 'enum', values: ['one_time', 'permanent'], optional: true },
		/** The customer's limit when a raise was asked for, or the highest seen since: one below it was lowered on purpose. */
		raise_from: { kind: 'money', currency: 'currency', optional: true },
		/** The most the limit may become: defaults to fitting all selected DOs, or a requester-chosen ceiling. */
		raise_to: { kind: 'money', currency: 'currency', optional: true },
		/** The DO fids in this release included in the approval request. */
		approved_fids: { kind: 'text', many: true, optional: true },
		/** Content hashes snapshotted per approved DO fid at request time (kept separate from sync-owned `deliveries`). */
		approved_hashes: {
			kind: 'json',
			shape: creditReleaseApprovedHashesShape,
			optional: true,
			hidden: true
		},
		/** When someone last asked for the audit again: each asking sends remaining approved DOs to Kingdee once more. */
		audit_asked_at: { kind: 'instant', optional: true },
		reason: { kind: 'text', optional: true },
		released_by: { kind: 'text', optional: true },
		released_at: { kind: 'instant', optional: true },
		observed_at: { kind: 'instant' }
	},
	queries: {
		default: {
			fields: 'all',
			party: { fields: ['name', 'external_code'] },
			source: { fields: ['name'] },
			order_links: { fields: ['order'] }
		},
		row: { fields: 'all' },
		// price-free view for orders and dashboard
		released: {
			fields: logisticsCreditRelease,
			party: { fields: ['name'] },
			order_links: { fields: ['order'] }
		},
		logistics: {
			fields: logisticsCreditRelease,
			party: { fields: ['name'] },
			order_links: { fields: ['order'] }
		}
	},
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true },
		one_open_per_party: {
			unique: ['source', 'party'],
			where: { source_status: { eq: 'blocked' } }
		},
		applied_release: {
			locked: { source_status: { in: ['released', 'bypassed'] } },
			message: 'errors.credit_release_locked'
		}
	},
	indexes: {
		search: { text: ['bill_numbers', 'released_by', 'party'] }
	},
	create: {
		fields: { exclude: APPROVAL_FIELDS },
		effect: function* (changes, ctx) {
			const created = changes.map(({ after }) => after);
			yield* withCreditReleaseLinks(
				ctx,
				Effect.gen(function* () {
					const links = yield* CreditReleaseLinksService;
					yield* links.syncLinks(created);
				})
			);
			const events: CreditReleaseEvent[] = [];
			for (const release of created) {
				const bypassed = release.deliveries.filter((d) => d.status === 'bypassed');
				const blocked = release.deliveries.filter((d) => d.status === 'blocked');
				if (bypassed.length > 0)
					events.push({ action: 'credit_bypassed', release, deliveries: bypassed });
				if (blocked.length > 0)
					events.push({ action: 'credit_blocked', release, deliveries: blocked });
			}
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyCreditReleases(events);
				})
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
				const credits = yield* creditsOf(ctx, permanent);
				for (const [i, { before }] of changes.entries()) {
					if (before.source_status !== 'blocked')
						return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
					if (before.approval_status !== 'approved') continue;
					const selected = selectedDeliveriesOf(before.deliveries, before.approved_fids);
					const approvedHashes = approvedHashByFid(before.approved_hashes);
					if (
						selected.length === 0 ||
						selected.some((d) => approvedHashes.get(d.fid) !== d.content_hash)
					)
						return yield* ctx.refuse('errors.credit_release_changed', { row: i });
					if (before.route !== 'permanent') continue;
					if (before.raise_from === null || before.raise_to === null)
						return yield* ctx.refuse('errors.credit_release_outgrown', { row: i, field: 'route' });
					const credit = credits.find(({ party }) => party === before.party);
					if (!credit || credit.credit_limit === null || credit.credit_used === null)
						return yield* ctx.refuse('errors.credit_limit_unknown', { row: i, field: 'route' });
					if (
						BigDecimal.isLessThan(
							BigDecimal.fromStringUnsafe(credit.credit_limit),
							BigDecimal.fromStringUnsafe(before.raise_from)
						)
					)
						return yield* ctx.refuse('errors.credit_release_outgrown', { row: i, field: 'route' });
					const amounts = amountByFid(before.delivery_amounts);
					const slots = allocateDeliverySlots(
						credit.credit_limit,
						before.raise_to,
						credit.credit_used,
						selected.map((d) => ({ fid: d.fid, amount: amounts.get(d.fid) ?? null }))
					);
					if (slots.fitting.length === 0)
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

			if (isSync) {
				const sets: (typeof changes)[number]['set'][] = [];
				for (const [i, { before, set, after }] of changes.entries()) {
					if (before.approval_status === 'none' && after.approval_status === 'approved')
						return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
					// If an approval committed during a poll, preserve its approved hashes when unchanged or supersede if edited.
					if (
						before.approval_status === 'approved' &&
						after.approval_status === 'approved' &&
						after.source_status === 'blocked' &&
						set.deliveries !== undefined
					) {
						const chosen = new Set(before.approved_fids ?? []);
						const approvedHashes = approvedHashByFid(before.approved_hashes);
						const changedApproved = set.deliveries.some((d) => {
							if (d.status !== 'blocked') return false;
							if (chosen.size > 0 && !chosen.has(d.fid)) return false;
							const expected = approvedHashes.get(d.fid);
							return expected !== undefined && d.content_hash !== expected;
						});
						if (changedApproved) {
							sets.push({
								...set,
								approval_status: 'none' as const,
								route: null,
								raise_from: null,
								raise_to: null,
								approved_fids: null,
								approved_hashes: null
							});
							continue;
						}
					}
					sets.push(set);
				}
				return sets;
			}

			const asked = changes.flatMap(({ before, after }) =>
				before.approval_status === 'none' && after.approval_status === 'approved' ? [after] : []
			);
			const credits = yield* creditsOf(ctx, asked);
			const sets: (typeof changes)[number]['set'][] = [];
			for (const [i, { before, set, after }] of changes.entries()) {
				if (before.approval_status === 'approved' && after.approval_status === 'none')
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (before.approval_status === 'none' && after.approval_status === 'approved') {
					if (set.raise_from !== undefined || set.approved_hashes !== undefined)
						return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
					if (after.route !== 'one_time' && after.route !== 'permanent')
						return yield* ctx.refuse('errors.credit_route_required', { row: i, field: 'route' });
					const blocked = before.deliveries.filter((d) => d.status === 'blocked');
					const blockedFids = new Set(blocked.map((d) => d.fid));
					let selectedFids: readonly string[];
					if (set.approved_fids !== undefined && set.approved_fids !== null) {
						const unique = [...new Set(set.approved_fids)];
						if (unique.length === 0 || unique.some((fid) => !blockedFids.has(fid)))
							return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
						selectedFids = blocked.filter((d) => unique.includes(d.fid)).map((d) => d.fid);
					} else {
						selectedFids = blocked.map((d) => d.fid);
					}
					if (selectedFids.length === 0)
						return yield* ctx.refuse('errors.credit_release_not_blocked', { row: i });
					const chosen = new Set(selectedFids);
					const selected = blocked.filter((d) => chosen.has(d.fid));
					const approved_hashes = selected.map((d) => ({ fid: d.fid, hash: d.content_hash }));
					if (after.route === 'one_time') {
						if (set.raise_to !== undefined && set.raise_to !== null)
							return yield* ctx.refuse('errors.credit_release_approval_only', {
								row: i,
								field: 'raise_to'
							});
						sets.push({
							...set,
							approved_fids: [...selectedFids],
							approved_hashes,
							raise_from: null,
							raise_to: null
						});
						continue;
					}
					if (!selected.some((d) => d.block_reasons.includes('over_limit')))
						return yield* ctx.refuse('errors.credit_raise_overdue_only', {
							row: i,
							field: 'route'
						});
					const credit = credits.find(({ party }) => party === after.party);
					if (!credit || credit.credit_limit === null || credit.credit_used === null)
						return yield* ctx.refuse('errors.credit_limit_unknown', { row: i, field: 'route' });
					const amounts = amountByFid(before.delivery_amounts);
					const selectedWithAmounts = selected.map((d) => ({
						fid: d.fid,
						amount: amounts.get(d.fid) ?? null
					}));
					const defaultRaise = raiseToFit(
						{ credit_limit: credit.credit_limit, credit_used: credit.credit_used },
						selectedWithAmounts.flatMap(({ amount }) => (amount === null ? [] : [amount]))
					);
					let targetRaiseTo = defaultRaise.raise_to;
					if (set.raise_to !== undefined && set.raise_to !== null) {
						const requested = BigDecimal.fromStringUnsafe(set.raise_to);
						const currentLimit = BigDecimal.fromStringUnsafe(credit.credit_limit);
						if (BigDecimal.isLessThan(requested, currentLimit))
							return yield* ctx.refuse('errors.credit_release_outgrown', {
								row: i,
								field: 'raise_to'
							});
						const slots = allocateDeliverySlots(
							credit.credit_limit,
							set.raise_to,
							credit.credit_used,
							selectedWithAmounts
						);
						if (slots.fitting.length === 0)
							return yield* ctx.refuse('errors.credit_release_outgrown', {
								row: i,
								field: 'raise_to'
							});
						targetRaiseTo = set.raise_to;
					}
					sets.push({
						...set,
						approved_fids: [...selectedFids],
						approved_hashes,
						raise_from: defaultRaise.raise_from,
						raise_to: targetRaiseTo
					});
					continue;
				}
				if (
					set.route !== undefined ||
					set.raise_from !== undefined ||
					set.raise_to !== undefined ||
					set.approved_fids !== undefined ||
					set.approved_hashes !== undefined
				)
					return yield* ctx.refuse('errors.credit_release_approval_only', { row: i });
				if (set.audit_asked_at !== undefined && before.approval_status !== 'approved')
					return yield* ctx.refuse('errors.credit_release_not_approved', { row: i });
				sets.push(set);
			}
			return sets;
		},
		effect: function* (changes, ctx) {
			const deliveriesMoved = changes
				.filter((change) => change.changed('deliveries'))
				.map(({ after }) => after);
			if (deliveriesMoved.length > 0) {
				yield* withCreditReleaseLinks(
					ctx,
					Effect.gen(function* () {
						const links = yield* CreditReleaseLinksService;
						yield* links.syncLinks(deliveriesMoved);
					})
				);
			}
			const events: CreditReleaseEvent[] = [];
			for (const { before, after } of changes) {
				const prevStatus = new Map(before.deliveries.map((d) => [d.fid, d.status]));
				if (before.approval_status === 'none' && after.approval_status === 'approved') {
					const chosen = new Set(after.approved_fids ?? []);
					const approvedDeliveries = after.deliveries.filter(
						(d) => chosen.size === 0 || chosen.has(d.fid)
					);
					if (approvedDeliveries.length > 0)
						events.push({
							action: 'credit_approved',
							release: after,
							deliveries: approvedDeliveries,
							at: after.updated_at
						});
				}
				if (
					before.approval_status === 'approved' &&
					before.source_status === 'blocked' &&
					after.source_status === 'blocked' &&
					after.approval_status === 'none'
				) {
					const stillBlocked = after.deliveries.filter((d) => d.status === 'blocked');
					if (stillBlocked.length > 0)
						events.push({
							action: 'credit_superseded',
							release: after,
							deliveries: stillBlocked
						});
				}
				const newlyBypassed = after.deliveries.filter(
					(d) => prevStatus.get(d.fid) !== 'bypassed' && d.status === 'bypassed'
				);
				if (newlyBypassed.length > 0)
					events.push({ action: 'credit_bypassed', release: after, deliveries: newlyBypassed });
				const newlyBlocked = after.deliveries.filter(
					(d) => prevStatus.get(d.fid) !== 'blocked' && d.status === 'blocked'
				);
				if (newlyBlocked.length > 0)
					events.push({ action: 'credit_blocked', release: after, deliveries: newlyBlocked });
			}
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyCreditReleases(events);
				})
			);
		}
	}
});
