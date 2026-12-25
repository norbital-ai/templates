import { automation, id_of } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { note } from '../lib/order-notices.js';

const isMember = Schema.is(id_of('sys_user'));
const isLine = Schema.is(id_of('order_lines'));
const isBatch = Schema.is(id_of('order_groups'));
const done = { create: 'created', update: 'edited', delete: 'deleted' } as const;

/**
 * An approval that lets a change stand has two people behind it: whoever asked and whoever decided. The save itself is
 * noted in the name of one of them only (the asker's for a new order or an edit, the decider's for a delete), so both
 * are noted here as having taken part in the orders it was of, and neither hears of it.
 */
export default automation({
	description: 'automations.order_approved.description',
	on: [
		{
			model: 'approval_request',
			verbs: ['update'],
			changed: ['status'],
			// a batch's save notes nothing but a new date
			where: {
				status: { eq: 'Approved' },
				or: [
					{ model: { in: ['orders', 'order_lines'] } },
					{ model: { eq: 'order_groups' }, action: { eq: 'update' } }
				]
			}
		}
	],
	// who is not noted hears of what they asked for or approved: a failed read is tried again
	retry: { attempts: 3 },
	policies: ['reports', 'order_notices'],
	run: function* (_input, ctx) {
		if (ctx.trigger.kind !== 'system' || ctx.trigger.cause !== 'write') return;
		// a decision closes one request
		const approval_request = yield* ctx.query.approval_request({
			name: 'default',
			where: { id: { in: ctx.trigger.changes.map(({ id }) => id) } },
			limit: 1
		});
		const [request] = approval_request.rows;
		if (!request) return;
		const { model, action, requester, closed_by, created_at, $records } = request;
		const { order_lines, order_groups } = yield* Effect.all(
			{
				order_lines: ctx.query.order_lines({
					name: 'row',
					where: { id: { in: model === 'order_lines' ? $records.filter(isLine) : [] } },
					// deleted lines are gone: their orders are read as the lines stood when their delete was asked for
					...(action === 'delete' ? { as_of: created_at } : {})
				}),
				order_groups: ctx.query.order_groups({
					name: 'row',
					where: { id: { in: model === 'order_groups' ? $records.filter(isBatch) : [] } }
				})
			},
			{ concurrency: 'unbounded' }
		);
		const subjects =
			model === 'orders'
				? $records
				: [...new Set([...order_lines.rows, ...order_groups.rows].map(({ order }) => order))];
		const people = new Set(
			[closed_by?.replace('member:', ''), requester].flatMap((person) =>
				person !== undefined && isMember(person) ? [person] : []
			)
		);
		for (const by of people)
			yield* note(
				ctx,
				by,
				subjects.map((subject) => ({
					action: model === 'orders' ? done[action] : 'edited',
					order: null,
					subject,
					silent: true
				}))
			);
	}
});
