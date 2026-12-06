import { Effect } from 'effect';
import { automation, Instant } from '@norbital-ai/fuselage';
import { settingsOf } from '../lib/dispatch.js';
import { epochMs } from '../lib/format.js';

/**
 * Arms each appointment's ETA lead check and refreshes it when its provider reports new GPS data.
 */
export default automation({
	description:
		'Checks live GPS ETA as appointments enter the configured lead window or provider locations change.',
	on: [
		{
			model: 'scheduling_settings',
			verbs: ['create', 'update'],
			changed: ['eta_limit_minutes', 'eta_check_lead_minutes']
		},
		{
			model: 'appointments',
			verbs: ['create', 'update'],
			changed: ['provider', 'slot', 'status'],
			where: { status: { eq: 'scheduled' }, provider: { is_null: false } }
		},
		{
			model: 'providers',
			verbs: ['update'],
			changed: ['last_location', 'last_location_at']
		}
	],
	batch: '0s',
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		const now = epochMs(ctx.now);
		const settings = yield* settingsOf(ctx);
		const lead = settings.eta_check_lead_minutes * 60_000;
		const write =
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.overflow !== true
				? ctx.trigger
				: null;
		const locationChange = write?.model === 'providers';
		yield* ctx.query(
			{
				appointments: {
					where: {
						status: { eq: 'scheduled' },
						provider: write?.model === 'providers' ? { in: write.records } : { is_null: false },
						...(write?.model === 'appointments' ? { id: { in: write.records } } : {}),
						slot: {
							starts_within: {
								start: ctx.now,
								end: locationChange ? Instant.fromEpochMillis(now + lead + 1) : null
							}
						}
					},
					fields: ['slot', 'eta_minutes', 'eta_checked_at'],
					provider: { fields: ['last_location_at'] },
					limit: 500
				}
			},
			function* (rows) {
				yield* Effect.forEach(
					rows.filter((a) => {
						if (!locationChange || a.eta_checked_at === null) return true;
						const fix = a.provider?.last_location_at ?? null;
						return fix === null ? a.eta_minutes !== null : epochMs(fix) > epochMs(a.eta_checked_at);
					}),
					(a) =>
						ctx.schedule(
							'eta_check',
							{ appointment: a.id },
							{
								at: Instant.fromEpochMillis(Math.max(now, epochMs(a.slot.start) - lead)),
								key: `eta-${a.id}`
							}
						),
					{ concurrency: 'unbounded', discard: true }
				);
			}
		);
	}
});
