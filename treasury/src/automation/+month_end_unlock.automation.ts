import { automation } from '@norbital-ai/fuselage';

/** Unlocks a month: its report follows live data again until it is locked again. */
export default automation({
	mode: 'call',
	description: 'automations.month_end_unlock.description',
	input: { report: { kind: 'rows', of: 'month_end' } },
	policies: ['month_end_closing'],
	starters: ['treasury'],
	run: function* ({ report }, ctx) {
		if (report.some((r) => r.source !== 'portal'))
			return yield* ctx.refuse('errors.month_imported');
		yield* ctx.update.month_end(report.map((target) => ({ target, set: { is_locked: false } })));
	}
});
