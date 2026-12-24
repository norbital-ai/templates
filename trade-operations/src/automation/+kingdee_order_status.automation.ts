import { automation, instance_id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { kingdeeWriteTarget } from '../integration/kingdee/configuration.js';
import {
	kingdeeStatusTransition,
	transitionKingdeeOrderStatus
} from '../integration/kingdee/submission.js';
import { byOf, note } from '../lib/order-notices.js';
import { orderAllows } from '../lib/order-state.js';

/**
 * Guarded Kingdee order status transitions (`approve`, `void`, `close`) invoked explicitly from the UI
 * by managers, finance, or administrators, immediately mirroring the updated Kingdee state onto `orders.kingdee`.
 */
export default automation({
	description: 'automations.kingdee_order_status.description',
	mode: 'call',
	input: {
		order: { kind: 'ref', to: 'orders' },
		action: { kind: 'enum', values: ['approve', 'void', 'close'] }
	},
	output: {
		kind: 'object',
		fields: {
			fid: { kind: 'text' },
			reference: { kind: 'text' },
			version: { kind: 'text' },
			status: { kind: 'enum', values: ['draft', 'issued', 'void'] },
			closed: { kind: 'bool' },
			exchange_rate: { kind: 'text' }
		}
	},
	policies: ['kingdee_sync'],
	run: function* (input, ctx) {
		const { orders } = yield* ctx.query({
			orders: {
				where: { id: { eq: input.order } },
				fields: [
					'revision',
					'direction',
					'linked',
					'archived',
					'ledger',
					'source_order_key',
					'write_target',
					'kingdee',
					'owner'
				],
				limit: 1
			}
		});
		const order = orders.rows[0];
		if (
			!order ||
			order.archived ||
			!order.linked ||
			!order.kingdee ||
			!order.write_target ||
			!order.source_order_key
		)
			return yield* ctx.refuse('errors.kingdee_status_order_unlinked');

		// Managers may only transition Kingdee status on their own sales orders (or POs); Finance/Admin remain unrestricted.
		if (
			order.direction === 'sales' &&
			ctx.trigger.kind === 'person' &&
			ctx.trigger.actor.kind === 'member' &&
			!ctx.trigger.actor.admin &&
			order.owner !== ctx.trigger.actor.id
		) {
			const teams = ctx.trigger.actor.teams;
			const { sys_team } = teams.length
				? yield* ctx.query({
						sys_team: {
							where: { id: { in: [...teams] } },
							fields: ['policies'],
							limit: teams.length
						}
					})
				: { sys_team: { rows: [] } };
			const isFinance = sys_team.rows.some((team) => team.policies.includes('finance'));
			if (!isFinance) return yield* ctx.refuse('errors.manager_own_so_only');
		}

		if (!orderAllows(order, input.action))
			return yield* ctx.refuse('errors.kingdee_status_action_invalid');
		// an order waiting for approval takes no write but its request's: Kingdee is not changed for a status that could
		// not be mirrored here
		if (order.$approval) return yield* ctx.refuse('errors.kingdee_status_pending_approval');

		const { sys_integration, user_profiles } = yield* ctx.query({
			sys_integration: {
				where: { id: { eq: order.ledger }, integration: { eq: 'kingdee' } },
				fields: ['integration', 'active', 'configuration'],
				limit: 1
			},
			user_profiles: {
				where: { user_id: { eq: order.owner } },
				fields: ['kingdee_biller_id'],
				limit: 1
			}
		});
		const ledger = sys_integration.rows[0];
		const target = ledger?.active ? kingdeeWriteTarget(ledger.configuration) : null;
		if (
			!ledger ||
			!target ||
			target.account !== order.write_target.account ||
			target.branch !== order.write_target.branch
		)
			return yield* ctx.refuse('errors.kingdee_write_disabled');

		const kingdeeInstance = instance_id('kingdee', ledger);
		// a problem found before the write leaves Kingdee untouched: refused with its reason
		const transition = yield* kingdeeStatusTransition(
			{
				order_id: order.id,
				key: order.source_order_key,
				direction: order.direction,
				fid: order.kingdee.fid,
				action: input.action,
				check_date: ctx.today,
				biller_override: user_profiles.rows[0]?.kingdee_biller_id ?? null,
				write_target: order.write_target
			},
			ledger.configuration
		).pipe(
			Effect.catchTag('SourceRowInvalid', (cause) =>
				ctx.refuse('errors.kingdee_status_configuration', { values: { reason: cause.reason } })
			)
		);
		// Kingdee's own refusal rolled its transaction back; past the write it may have applied it, so an unreadable
		// reply fails the run, never a refusal
		const nextKingdee = yield* transitionKingdeeOrderStatus(transition, {
			request: (op) => ctx.request(kingdeeInstance, op)
		}).pipe(
			Effect.catchIf(
				(cause) => cause._tag === 'FacilityFailure' && cause.kind === 'invalid',
				(cause) =>
					ctx.refuse('errors.kingdee_status_configuration', { values: { reason: cause.message } })
			)
		);

		yield* ctx.act({
			'orders.update': [
				{
					target: { id: order.id, revision: order.revision },
					set: { kingdee: { ...order.kingdee, ...nextKingdee } }
				}
			]
		});
		if (input.action !== 'approve')
			yield* note(ctx, ctx.trigger.kind === 'person' ? byOf(ctx.trigger.actor) : null, [
				{ action: 'ended', order: order.id }
			]);
		return nextKingdee;
	}
});
