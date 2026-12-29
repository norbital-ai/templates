import { Effect } from 'effect';
import { model, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import {
	planCreditReleaseMemberUpdates,
	planCreditReleaseSyncUpdates,
	validateCreditReleaseApproving,
	type CreditReleaseRefusal
} from '../../../service/credit_release/+service.js';
import { logisticsCreditRelease } from '../../../service/order_review/+service.js';
import {
	CreditReleaseLinksService,
	withCreditReleaseLinks
} from '../../../service/credit_release/io.js';
import {
	OrderNoticeService,
	withOrderNotices,
	type CreditReleaseEvent
} from '../../../service/order_notices/io.js';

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

const refuseCreditRelease = (
	refusal: CreditReleaseRefusal,
	ctx: Pick<WriteCtx<'credit_releases'>, 'refuse'>
) =>
	ctx.refuse(refusal.key, {
		row: refusal.row,
		...(refusal.field === undefined ? {} : { field: refusal.field })
	});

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
				const check = validateCreditReleaseApproving(
					changes.map(({ before }) => before),
					credits
				);
				if (!check.ok) return yield* refuseCreditRelease(check, ctx);
				return changes.map(({ set }) => set);
			}

			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			if (isSync) {
				const planned = planCreditReleaseSyncUpdates(changes);
				if (!planned.ok) return yield* refuseCreditRelease(planned, ctx);
				return planned.sets;
			}

			const asked = changes.flatMap(({ before, after }) =>
				before.approval_status === 'none' && after.approval_status === 'approved' ? [after] : []
			);
			const credits = yield* creditsOf(ctx, asked);
			const planned = planCreditReleaseMemberUpdates(changes, credits);
			if (!planned.ok) return yield* refuseCreditRelease(planned, ctx);
			return planned.sets;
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
