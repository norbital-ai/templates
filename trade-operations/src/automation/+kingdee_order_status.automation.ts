import { automation, instance_id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { kingdeeWriteTarget } from '../integration/kingdee/configuration.js';
import { transitionKingdeeOrderStatus } from '../integration/kingdee/submission.js';

/**
 * Guarded Kingdee order status transitions (`approve`, `void`, `close`) invoked explicitly from the UI
 * by managers, finance, or administrators, immediately mirroring the updated Kingdee state onto `orders.kingdee`.
 */
export default automation({
	description: 'Approves, voids, or closes a linked Kingdee order and mirrors its updated status.',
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
					'status',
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
			order.status !== 'confirmed' ||
			!order.kingdee ||
			!order.write_target ||
			!order.source_order_key
		)
			return yield* ctx.refuse('errors.kingdee_status_order_unlinked');

		const validTransition =
			input.action === 'approve' || input.action === 'void'
				? order.kingdee.status === 'draft' && !order.kingdee.closed
				: order.kingdee.status === 'issued' && !order.kingdee.closed;
		if (!validTransition) return yield* ctx.refuse('errors.kingdee_status_action_invalid');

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
		const nextKingdee = yield* transitionKingdeeOrderStatus(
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
			{
				configuration: ledger.configuration,
				request: (op) => ctx.request(kingdeeInstance, op)
			}
		).pipe(
			Effect.catchTag('SourceRowInvalid', () => ctx.refuse('errors.kingdee_status_action_invalid'))
		);

		yield* ctx.act({
			'orders.update': [
				{
					target: { id: order.id, revision: order.revision },
					set: { kingdee: nextKingdee }
				}
			]
		});
		return nextKingdee;
	}
});
