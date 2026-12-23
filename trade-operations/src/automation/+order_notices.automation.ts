import { automation } from '@norbital-ai/fuselage';

/** Takes what others did to orders off the list `order_changes`, which tells it. */
export default automation({
	description: 'automations.order_notices.description',
	on: [{ model: 'order_changes', verbs: ['create'] }],
	// one save, and one pass of Kingdee's reads, are told together
	batch: '30s',
	// a change noted while this runs refuses the write: it is read again
	retry: { attempts: 3 },
	policies: ['reports', 'order_notices'],
	run: function* (_input, ctx) {
		const { order_changes } = yield* ctx.query({
			order_changes: { fields: ['revision'], order_by: { created_at: 'asc' }, limit: 5000 }
		});
		if (order_changes.rows.length > 0)
			yield* ctx.act(
				{
					'order_changes.delete': order_changes.rows.map(({ id, revision }) => ({
						target: { id, revision }
					}))
				},
				{ key: `${ctx.trigger.id}:tell` }
			);
	}
});
