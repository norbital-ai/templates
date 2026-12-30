import { automation, Instant, msg, type Id, type WriteInput } from '@norbital-ai/fuselage';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import {
	planShiftWatch,
	type ShiftWatchAppointment
} from '../service/appointment_state/+service.ts';
import { appointmentsToMove, targetOf, whatsapp } from '../service/dispatch/+service.ts';
import {
	alertProviders,
	dayOf,
	recommend,
	settingsOf,
	whatsappAccount
} from '../service/dispatch/io.ts';
import { epochMs } from '../service/pool/+service.ts';
import {
	formatUnlinkedProviderMessage,
	toInstant,
	toPlainDate,
	zoneClock
} from '../service/pool/io.ts';
import type { Slot } from '../service/matching/+service.ts';

export default automation({
	description: 'automations.shift_watch.description',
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
		if (
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.overflow !== true
		) {
			const assignedIds = ctx.trigger.changes.flatMap((c) =>
				c.model === 'appointments' ? [c.id] : []
			);
			if (assignedIds.length > 0) yield* alertProviders(assignedIds, ctx);
		}
		const now = DateTime.makeUnsafe(ctx.now);
		const settings = yield* settingsOf(ctx);
		const nowMs = epochMs(ctx.now);
		const lead = settings.shift_check_lead_minutes * 60_000;
		const reply = settings.shift_reply_minutes * 60_000;
		const { rows: soon } = yield* ctx.query.appointments({
			name: 'shift',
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
			order_by: { number: 'asc' },
			limit: 500
		});

		const candidateDays = new Map<
			string,
			{ readonly provider: Id<'providers'>; readonly day: Slot }
		>();
		for (const a of soon) {
			if (a.provider === null) continue;
			const day = dayOf(a.slot.start, ctx.tz);
			const key = `${a.provider.id}|${day.start}`;
			if (!candidateDays.has(key)) candidateDays.set(key, { provider: a.provider.id, day });
		}

		if (candidateDays.size > 0) {
			const { rows: dayRows } = yield* ctx.query.appointments({
				name: 'shift',
				where: {
					status: { ne: 'cancelled' },
					or: [...candidateDays.values()].map(({ provider, day }) => ({
						provider: { eq: provider },
						slot: { overlaps: day }
					}))
				},
				limit: 1000
			});
			const planned = planShiftWatch(
				dayRows.flatMap((row) =>
					row.provider === null ? [] : [{ ...row, person: row.provider, provider: row.provider.id }]
				),
				nowMs,
				lead,
				reply,
				zoneClock(ctx.tz)
			);
			const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [
				...planned.syncConfirmed.map((a) => ({
					target: targetOf(a),
					set: { shift_check: 'confirmed' as const }
				})),
				...planned.toAsk.map((a) => ({
					target: targetOf(a),
					set: { shift_check: 'asked' as const, shift_asked_at: ctx.now }
				}))
			];
			if (updates.length > 0)
				yield* ctx.update.appointments(updates, {
					key: `shift-ask:${updates
						.map((u) =>
							typeof u.target === 'string' ? u.target : `${u.target.id}:${u.target.revision}`
						)
						.sort()
						.join(',')}`
				});
			if (planned.toAsk.length > 0) {
				const account = yield* whatsappAccount(ctx);
				const via = account === null ? undefined : ([account] as const);
				yield* ctx.notify(
					planned.toAsk.flatMap((a) =>
						a.person.user === null
							? []
							: [
									{
										title: 'notifications.shift_watch.title' as const,
										to: [{ user: a.person.user }],
										...(via === undefined ? {} : { via }),
										description: msg('notifications.shift_watch.description', { number: a.number }),
										link: { model: 'appointments', id: a.id },
										once: `ask-${a.id}`
									}
								]
					)
				);
				if (account !== null)
					for (const a of planned.toAsk)
						if (a.person.user === null)
							yield* ctx.send(account, {
								to: whatsapp(a.person.phone),
								text: formatUnlinkedProviderMessage(
									{ kind: 'shift_prompt', number: a.number, start: a.slot.start },
									ctx.tz
								)
							});
			}
		}

		const { rows: silent } = yield* ctx.query.appointments({
			name: 'shift',
			where: {
				status: { eq: 'scheduled' },
				provider: { is_null: false },
				shift_check: { eq: 'asked' },
				shift_asked_at: {
					lte: toInstant(DateTime.subtract(now, { minutes: settings.shift_reply_minutes }))
				}
			},
			limit: 500
		});
		const { rows: declined } = yield* ctx.query.appointments({
			name: 'shift',
			where: {
				status: { eq: 'scheduled' },
				provider: { is_null: false },
				shift_check: { eq: 'declined' }
			},
			limit: 500
		});
		const days = new Map<string, { provider: Id<'providers'>; day: Slot; lapsed: boolean }>();
		for (const [rows, lapsed] of [
			[silent, true],
			[declined, false]
		] as const)
			for (const a of rows) {
				if (a.provider === null) continue;
				const day = dayOf(a.slot.start, ctx.tz);
				const key = `${a.provider.id} ${day.start}`;
				if (!days.has(key)) days.set(key, { provider: a.provider.id, day, lapsed });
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
			const [allMove, allOff] = yield* Effect.all([
				ctx.query.appointments(
					appointmentsToMove({
						provider: { in: dayProviders },
						status: { eq: 'scheduled' },
						slot: { overlaps: { start: minStart, end: maxEnd } }
					})
				),
				ctx.query.provider_time_off({
					name: 'row',
					where: {
						provider: { in: dayProviders },
						period: { overlaps: { from: minDate, to: maxDate } }
					},
					limit: 1000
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
				yield* ctx.create
					.provider_time_off(timeOffCreates, {
						key: `time-off:${timeOffCreates
							.map((t) => `${t.provider}:${t.period.from}`)
							.sort()
							.join(',')}`
					})
					.pipe(Effect.catchTag('ActConflict', (error) => Effect.logWarning(error)));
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
				Effect.catchTag('ActConflict', (error) => Effect.logWarning(error))
			);
		}

		const todayStart = dayOf(ctx.now, ctx.tz).start;
		const edge = Instant.fromEpochMillis(nowMs + lead + 7 * 86_400_000);
		const scanned: ShiftWatchAppointment[] = [];
		yield* ctx.query.appointments(
			{
				name: 'shift',
				where: {
					status: { ne: 'cancelled' },
					provider: { is_null: false },
					or: [
						{ shift_check: { in: ['asked', 'declined'] } },
						{ slot: { starts_within: { start: todayStart, end: edge } } }
					]
				},
				limit: 500
			},
			function* (rows) {
				for (const a of rows) {
					if (a.provider !== null) scanned.push({ ...a, provider: a.provider.id });
				}
			}
		);
		let next = planShiftWatch(scanned, nowMs, lead, reply, zoneClock(ctx.tz)).nextWakeMs;
		const { rows: beyond } = yield* ctx.query.appointments({
			name: 'shift',
			where: {
				status: { eq: 'scheduled' },
				provider: { is_null: false },
				shift_check: { eq: 'not_due' },
				slot: { starts_within: { start: edge, end: null } }
			},
			limit: 1
		});
		if (beyond.length > 0) next = Math.min(next, epochMs(edge) - lead);
		if (Number.isFinite(next))
			yield* ctx.schedule(
				'shift_watch',
				{},
				{
					at: Instant.fromEpochMillis(Math.max(next, nowMs + 5 * 60_000)),
					key: 'shift-watch-deadline',
					grain: '5min'
				}
			);
	}
});
