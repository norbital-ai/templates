import { automation } from '@norbital-ai/fuselage';

/** Finance or Treasury cancels an earmark that will not be drawn: the room is free again. */
export default automation({
	mode: 'call',
	description: 'automations.drawdown_cancel.description',
	input: { earmark: { kind: 'rows', of: 'drawdown' } },
	policies: ['finance_system'],
	starters: ['treasury', 'finance'],
	run: function* ({ earmark }, ctx) {
		const row = earmark.findIndex((d) => d.status !== 'earmarked');
		if (row >= 0) return yield* ctx.refuse('errors.not_earmark', { row });
		yield* ctx.update.drawdown(
			earmark.map((target) => ({
				target,
				set: { status: 'cancelled' as const }
			}))
		);
	}
});
