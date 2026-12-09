import { automation, Instant, type Id } from '@norbital-ai/fuselage';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import {
	appointmentsToMove,
	dayOf,
	recommend,
	settingsOf,
	targetOf,
	whatsapp,
	whatsappAccount
} from '../lib/dispatch.js';
import { epochMs, formatInstant, toInstant, toPlainDate } from '../lib/format.js';
import type { Slot } from '../lib/matching.js';

/**
 * Pre-shift check monitor: prompts each provider ahead of their first appointment of the day, and
 * logs time off plus prepares replacement recommendations when they decline or fail to respond in time.
 */
export default automation({
	description:
		'Prompts providers to confirm their day ahead of their first appointment and prepares replacement recommendations if they decline or do not respond.',
	on: [
		{
			model: 'scheduling_settings',
			verbs: ['create', 'update'],
			changed: ['shift_check_lead_minutes', 'shift_reply_minutes']
		},
		{
			model: 'appointments',
			verbs: ['create', 'update'],
			changed: ['provider', 'slot', 'status'],
			where: { status: { eq: 'scheduled' }, provider: { is_null: false } }
		},
		{
			model: 'appointments',
			verbs: ['update'],
			where: { shift_check: { eq: 'declined' } },
			enters: true
		}
	],
	batch: '0s',
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		const now = DateTime.makeUnsafe(ctx.now);
		const settings = yield* settingsOf(ctx);
		const nowMs = epochMs(ctx.now);
		const lead = settings.shift_check_lead_minutes * 60_000;
		const reply = settings.shift_reply_minutes * 60_000;
		const { rows: soon } = (yield* ctx.query({
			appointments: {
				where: {
					status: { eq: 'scheduled' },
					provider: { is_null: false },
					shift_check: { eq: 'not_due' },
					slot: {
						starts_within: {
							start: ctx.now,
							end: Instant.fromEpochMillis(nowMs + lead + 1)
						}
					}
				},
				fields: ['revision', 'number', 'slot', 'provider'],
				order_by: { number: 'asc' },
				limit: 500,
				provider: { fields: ['user', 'name', 'phone'] }
			}
		})).appointments;
		const first = new Map<
			string,
			{
				appointment: (typeof soon)[number];
				provider: NonNullable<(typeof soon)[number]['provider']>;
			}
		>();
		for (const a of [...soon].sort((x, y) => epochMs(x.slot.start) - epochMs(y.slot.start))) {
			if (a.provider === null) continue;
			const key = `${a.provider.id} ${dayOf(a.slot.start, ctx.tz).start}`;
			if (!first.has(key)) first.set(key, { appointment: a, provider: a.provider });
		}
		const ask = [...first.values()];
		if (ask.length > 0) {
			yield* ctx.act(
				{
					'appointments.update': ask.map(({ appointment: a }) => ({
						target: targetOf(a),
						set: { shift_check: 'asked' as const, shift_asked_at: ctx.now }
					}))
				},
				{
					key: `shift-ask:${ask
						.map(({ appointment: a }) => `${a.id}:${a.revision}`)
						.sort()
						.join(',')}`
				}
			);
			yield* ctx.notify(
				ask.flatMap(({ appointment: a, provider }) =>
					provider.user === null
						? []
						: [
								{
									title: 'Confirm your shift',
									to: [{ user: provider.user }],
									description: `Your first appointment today, ${a.number}, starts soon. Open My Day to confirm or report unavailability.`,
									link: { model: 'appointments', id: a.id },
									once: `ask-${a.id}`
								}
							]
				)
			);
			const account = yield* whatsappAccount(ctx);
			if (account !== null)
				for (const { appointment: a, provider } of ask)
					yield* ctx.send(account, {
						to: whatsapp(provider.phone),
						text: `Your first appointment today, ${a.number}, starts at ${formatInstant(a.slot.start, ctx.tz)}. Open My Day to confirm your shift or report unavailability.`
					});
		}
		const { rows: silent } = (yield* ctx.query({
			appointments: {
				where: {
					status: { eq: 'scheduled' },
					provider: { is_null: false },
					shift_check: { eq: 'asked' },
					shift_asked_at: {
						lte: toInstant(DateTime.subtract(now, { minutes: settings.shift_reply_minutes }))
					}
				},
				fields: ['provider', 'slot'],
				limit: 500
			}
		})).appointments;
		const { rows: declined } = (yield* ctx.query({
			appointments: {
				where: {
					status: { eq: 'scheduled' },
					provider: { is_null: false },
					shift_check: { eq: 'declined' }
				},
				fields: ['provider', 'slot'],
				limit: 500
			}
		})).appointments;
		const days = new Map<string, { provider: Id<'providers'>; day: Slot; lapsed: boolean }>();
		for (const [rows, lapsed] of [
			[silent, true],
			[declined, false]
		] as const)
			for (const a of rows) {
				if (a.provider === null) continue;
				const day = dayOf(a.slot.start, ctx.tz);
				const key = `${a.provider} ${day.start}`;
				if (!days.has(key)) days.set(key, { provider: a.provider, day, lapsed });
			}
		const dayEntries = [...days.values()].map((d) => ({
			...d,
			date: toPlainDate(DateTime.makeZonedUnsafe(d.day.start, { timeZone: ctx.tz }))
		}));
		const [firstDay] = dayEntries;
		if (firstDay !== undefined) {
			const dayProviders = [...new Set(dayEntries.map((d) => d.provider))];
			const minStart = dayEntries.reduce(
				(acc, d) => (epochMs(d.day.start) < epochMs(acc) ? d.day.start : acc),
				firstDay.day.start
			);
			const maxEnd = dayEntries.reduce(
				(acc, d) => (epochMs(d.day.end) > epochMs(acc) ? d.day.end : acc),
				firstDay.day.end
			);
			const minDate = dayEntries.reduce((acc, d) => (d.date < acc ? d.date : acc), firstDay.date);
			const maxDate = dayEntries.reduce((acc, d) => (d.date > acc ? d.date : acc), firstDay.date);
			const [{ appointments: allMove }, { provider_time_off: allOff }] = yield* Effect.all([
				ctx.query(
					appointmentsToMove({
						provider: { in: dayProviders },
						status: { eq: 'scheduled' },
						slot: { overlaps: { start: minStart, end: maxEnd } }
					})
				),
				ctx.query({
					provider_time_off: {
						where: {
							provider: { in: dayProviders },
							period: { overlaps: { from: minDate, to: maxDate } }
						},
						fields: ['provider', 'period'],
						limit: 1000
					}
				})
			]);
			const timeOffCreates = dayEntries
				.filter(
					(d) =>
						!allOff.rows.some(
							(off) =>
								off.provider === d.provider &&
								off.period.from <= d.date &&
								(off.period.to === null || off.period.to >= d.date)
						)
				)
				.map((d) => ({
					provider: d.provider,
					period: { from: d.date, to: d.date },
					reason: 'unavailable' as const
				}));
			if (timeOffCreates.length > 0) {
				yield* ctx
					.act(
						{ 'provider_time_off.create': timeOffCreates },
						{
							key: `time-off:${timeOffCreates
								.map((t) => `${t.provider}:${t.period.from}`)
								.sort()
								.join(',')}`
						}
					)
					.pipe(
						// Optimistic concurrency: another write may have recorded time off concurrently; log and continue to recovery.
						Effect.catchTag('ActConflict', (error) => Effect.logWarning(error))
					);
			}
			const moves = allMove.rows.flatMap((a) => {
				const entry = dayEntries.find(
					(d) =>
						a.provider === d.provider &&
						epochMs(a.slot.start) < epochMs(d.day.end) &&
						(a.slot.end === null || epochMs(a.slot.end) > epochMs(d.day.start))
				);
				return entry === undefined ? [] : [{ ...a, lapsed: entry.lapsed }];
			});
			yield* recommend(ctx, moves).pipe(
				// Optimistic concurrency: a concurrent edit updated one of these appointments; log and let the next watch pass re-evaluate.
				Effect.catchTag('ActConflict', (error) => Effect.logWarning(error))
			);
		}
		let next = Infinity;
		// A period neither sorts nor aggregates, so unasked appointments are scanned one week ahead of their
		// lead; anything later wakes the run when that week has passed.
		const edge = Instant.fromEpochMillis(nowMs + lead + 7 * 86_400_000);
		yield* ctx.query(
			{
				appointments: {
					where: {
						status: { eq: 'scheduled' },
						provider: { is_null: false },
						or: [
							{ shift_check: { in: ['asked', 'declined'] } },
							{
								shift_check: { eq: 'not_due' },
								slot: { starts_within: { start: ctx.now, end: edge } }
							}
						]
					},
					fields: ['slot', 'shift_check', 'shift_asked_at'],
					limit: 500
				}
			},
			function* (rows) {
				for (const a of rows) {
					if (a.shift_check === 'asked' && a.shift_asked_at !== null)
						next = Math.min(next, epochMs(a.shift_asked_at) + reply);
					else if (a.shift_check === 'declined') next = Math.min(next, nowMs);
					else if (a.shift_check === 'not_due') next = Math.min(next, epochMs(a.slot.start) - lead);
				}
			}
		);
		const { rows: beyond } = (yield* ctx.query({
			appointments: {
				where: {
					status: { eq: 'scheduled' },
					provider: { is_null: false },
					shift_check: { eq: 'not_due' },
					slot: { starts_within: { start: edge, end: null } }
				},
				fields: ['id'],
				limit: 1
			}
		})).appointments;
		if (beyond.length > 0) next = Math.min(next, epochMs(edge) - lead);
		if (Number.isFinite(next))
			yield* ctx.schedule(
				'shift_watch',
				{},
				{
					// Coalesce distant wakes into five-minute buckets.
					at: Instant.fromEpochMillis(Math.max(next, nowMs + 5 * 60_000)),
					key: 'shift-watch-deadline',
					grain: '5min'
				}
			);
	}
});
