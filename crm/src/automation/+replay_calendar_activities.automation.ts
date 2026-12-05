import { automation } from '@norbital-ai/fuselage';

/** Queue small projections when a client is added after the calendar was imported (queued by the contacts effect). */
export default automation({
	description: 'Matches already imported calendar appointments after client contacts change.',
	policies: ['calendar_activities'],
	concurrency: { max: 1 },
	run: function* (_input, ctx) {
		yield* ctx.query(
			{
				calendar_entries: {
					where: { created_at: { lte: ctx.now } },
					fields: ['id'],
					limit: 50
				}
			},
			function* (rows) {
				if (rows.length > 0)
					yield* ctx.schedule(
						'sync_calendar_activities',
						{ ids: rows.map((entry) => entry.id) },
						{ at: ctx.now }
					);
			}
		);
	}
});
