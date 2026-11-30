import { DateTime, Effect } from 'effect';
import { automation, type Cursor } from '@norbital-ai/fuselage';
import { settingsOf } from '../lib/dispatch.js';
import { epochMs } from '../lib/format.js';

/**
 * Arms each appointment's ETA lead check and refreshes it when its provider reports new GPS data.
 */
export default automation({
	description:
		'Checks live GPS ETA as appointments enter the configured lead window or provider locations change.',
	on: [
		{ model: 'appointments', verbs: ['create'] },
		{ model: 'providers', verbs: ['update'] }
	],
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		const now = epochMs(ctx.now);
		const settings = yield* settingsOf(ctx);
		const lead = settings.eta_check_lead_minutes * 60_000;
		const event =
			ctx.trigger.kind === 'system' && ctx.trigger.cause === 'event' ? ctx.trigger : null;
		const locationChange = event?.model === 'providers';
		let after: Cursor | undefined;
		do {
			const { appointments } = yield* ctx.query({
				appointments: {
					where: {
						status: { eq: 'scheduled' },
						provider: event?.model === 'providers' ? { in: event.records } : { is_null: false },
						...(event?.model === 'appointments' ? { id: { in: event.records } } : {}),
						slot: {
							starts_within: {
								start: ctx.now,
								end: locationChange ? DateTime.formatIso(DateTime.makeUnsafe(now + lead + 1)) : null
							}
						}
					},
					fields: ['slot', 'eta_minutes', 'eta_checked_at'],
					provider: { fields: ['last_location_at'] },
					limit: 500,
					...(after === undefined ? {} : { after })
				}
			});
			yield* Effect.forEach(
				appointments.rows.filter((a) => {
					if (!locationChange || a.eta_checked_at === null) return true;
					const fix = a.provider?.last_location_at ?? null;
					return fix === null ? a.eta_minutes !== null : epochMs(fix) > epochMs(a.eta_checked_at);
				}),
				(a) =>
					ctx.schedule(
						'eta_check',
						{ appointment: a.id },
						{
							at: DateTime.formatIso(
								DateTime.makeUnsafe(Math.max(now, epochMs(a.slot.start) - lead))
							),
							key: `eta-${a.id}`
						}
					),
				{ concurrency: 'unbounded', discard: true }
			);
			after = appointments.next ?? undefined;
		} while (after !== undefined);
	}
});
