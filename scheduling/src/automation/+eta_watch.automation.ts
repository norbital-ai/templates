import { Effect } from 'effect';
import { automation, Instant } from '@norbital-ai/fuselage';
import { settingsOf } from '../lib/dispatch.js';
import { epochMs } from '../lib/format.js';

/**
 * Arms each appointment's ETA lead check and refreshes it when its provider reports new GPS data.
 */
export default automation({
	description: 'automations.eta_watch.description',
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
		const changes =
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.overflow !== true
				? ctx.trigger.changes
				: [];
		// a window of one model narrows the pass to its records; any other start arms every appointment
		const providers = changes.flatMap((change) =>
			change.model === 'providers' ? [change.id] : []
		);
		const appointments = changes.flatMap((change) =>
			change.model === 'appointments' ? [change.id] : []
		);
		const locationChange = changes.length > 0 && providers.length === changes.length;
		yield* ctx.query(
			{
				appointments: {
					where: {
						status: { eq: 'scheduled' },
						provider: locationChange ? { in: providers } : { is_null: false },
						...(changes.length > 0 && appointments.length === changes.length
							? { id: { in: appointments } }
							: {}),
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
