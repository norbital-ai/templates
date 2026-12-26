import { describe, expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { DateTime, Schema } from 'effect';
import { createHash } from 'node:crypto';
import {
	deriveAppointmentCreate,
	deriveAppointmentTransition,
	planShiftWatch,
	type AppointmentPatch,
	type AppointmentSnapshot,
	type ShiftWatchAppointment
} from '../src/lib/appointment-state.js';
import { epochMs, toInstant } from '../src/lib/format.js';
import { REPEATS } from '../src/lib/matching.js';
import { formatCustomerNotice, formatUnlinkedProviderMessage } from '../src/lib/notices.js';
import { fixtureId } from './test-runtime.js';

const ZONE = 'UTC';
const uuid = (label: string) => {
	const hex = createHash('sha256').update(label).digest('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};
const pid = (label: string) => fixtureId('providers', uuid(`provider:${label}`));
const aid = (label: string) => fixtureId('appointments', uuid(`appointment:${label}`));

const P1 = pid('p1');
const P2 = pid('p2');
const P3 = pid('p3');

const StatusArb = Schema.Literals(['scheduled', 'in_progress', 'completed', 'cancelled']);
const AttentionArb = Schema.Literals([
	'none',
	'unassigned',
	'eta_risk',
	'provider_inactive',
	'awaiting_approval'
]);
const ShiftArb = Schema.Literals(['not_due', 'asked', 'confirmed', 'no_response', 'declined']);
const ProviderChoice = Schema.Literals(['none', 'p1', 'p2', 'p3']);
const OptionalProviderChoice = Schema.Literals(['omit', 'none', 'p1', 'p2', 'p3']);
const OptionalAttention = Schema.Literals([
	'omit',
	'none',
	'unassigned',
	'eta_risk',
	'provider_inactive',
	'awaiting_approval'
]);
const OptionalStatus = Schema.Literals([
	'omit',
	'scheduled',
	'in_progress',
	'completed',
	'cancelled'
]);

const toProvider = (c: 'none' | 'p1' | 'p2' | 'p3') =>
	c === 'none' ? null : c === 'p1' ? P1 : c === 'p2' ? P2 : P3;

const slotAt = (dayOffset: number, hour: number) => {
	const start = DateTime.add(DateTime.makeUnsafe('2026-09-29T08:00:00.000Z'), {
		days: dayOffset,
		hours: hour
	});
	return { start: toInstant(start), end: toInstant(DateTime.add(start, { hours: 1 })) };
};

const applyPatch = (before: AppointmentSnapshot, patch: AppointmentPatch): AppointmentSnapshot => ({
	status: patch.status ?? before.status,
	provider: patch.provider !== undefined ? patch.provider : before.provider,
	slot: patch.slot ?? before.slot,
	attention: patch.attention ?? before.attention,
	proposed_provider:
		patch.proposed_provider !== undefined ? patch.proposed_provider : before.proposed_provider,
	proposed_slot: patch.proposed_slot !== undefined ? patch.proposed_slot : before.proposed_slot,
	shift_check: patch.shift_check ?? before.shift_check,
	shift_asked_at: patch.shift_asked_at !== undefined ? patch.shift_asked_at : before.shift_asked_at,
	eta_minutes: patch.eta_minutes !== undefined ? patch.eta_minutes : before.eta_minutes,
	eta_checked_at: patch.eta_checked_at !== undefined ? patch.eta_checked_at : before.eta_checked_at
});

describe('appointment closed-system transition kernel', () => {
	it.prop(
		'enforces attention, proposal-pair, ETA/shift reset, and fixed-point idempotency invariants',
		{
			beforeProvider: ProviderChoice,
			beforeAttention: AttentionArb,
			beforeProposed: ProviderChoice,
			beforeShift: ShiftArb,
			hasEta: Schema.Boolean,
			setStatus: OptionalStatus,
			setProvider: OptionalProviderChoice,
			setAttention: OptionalAttention,
			setProposed: OptionalProviderChoice,
			dayChanged: Schema.Boolean,
			sameDayConfirmed: Schema.Boolean
		},
		(g) => {
			const baseSlot = slotAt(0, 2);
			const propSlot = slotAt(0, 4);
			const beforeProposed = toProvider(g.beforeProposed);
			const before: AppointmentSnapshot = {
				status: 'scheduled',
				provider: toProvider(g.beforeProvider),
				slot: baseSlot,
				attention: g.beforeAttention,
				proposed_provider: beforeProposed,
				proposed_slot: beforeProposed === null ? null : propSlot,
				shift_check: g.beforeShift,
				shift_asked_at: g.beforeShift === 'asked' ? Instant.make('2026-09-29T07:00:00.000Z') : null,
				eta_minutes: g.hasEta ? 25 : null,
				eta_checked_at: g.hasEta ? Instant.make('2026-09-29T09:00:00.000Z') : null
			};

			const set: AppointmentPatch = {
				...(g.setStatus === 'omit' || g.setStatus === 'completed' ? {} : { status: g.setStatus }),
				...(g.setProvider === 'omit' ? {} : { provider: toProvider(g.setProvider) }),
				...(g.setAttention === 'omit' ? {} : { attention: g.setAttention }),
				...(g.setProposed === 'omit'
					? {}
					: {
							proposed_provider: toProvider(g.setProposed),
							proposed_slot: g.setProposed === 'none' ? null : propSlot
						})
			};

			const derived = deriveAppointmentTransition(before, set, {
				dayChanged: g.dayChanged,
				sameDayConfirmed: g.sameDayConfirmed
			});
			const after = applyPatch(before, derived);

			expect(after.proposed_provider === null).toBe(after.proposed_slot === null);

			if (after.status === 'in_progress' || after.status === 'cancelled') {
				expect(after.attention).toBe('none');
				expect(after.proposed_provider).toBeNull();
				expect(after.proposed_slot).toBeNull();
			}

			if (after.status === 'scheduled') {
				if (after.provider === null) {
					expect(after.attention).not.toBe('none');
					expect(after.attention).not.toBe('eta_risk');
					if (after.proposed_provider === null) {
						expect(['unassigned', 'provider_inactive']).toContain(after.attention);
					}
				} else {
					expect(after.attention).not.toBe('unassigned');
					expect(after.attention).not.toBe('provider_inactive');
					if (after.proposed_provider === null) {
						expect(['none', 'eta_risk']).toContain(after.attention);
					}
				}

				if (
					set.provider !== undefined &&
					set.provider !== before.provider &&
					set.provider !== null &&
					set.proposed_provider === undefined &&
					set.attention === undefined
				) {
					expect(after.proposed_provider).toBeNull();
					expect(after.proposed_slot).toBeNull();
					expect(after.attention).toBe('none');
					expect(after.eta_minutes).toBeNull();
					expect(after.eta_checked_at).toBeNull();
					expect(after.shift_check).toBe(g.sameDayConfirmed ? 'confirmed' : 'not_due');
				}

				if (
					set.provider === null &&
					before.provider !== null &&
					set.proposed_provider === undefined &&
					set.attention === undefined
				) {
					expect(after.proposed_provider).toBeNull();
					expect(after.proposed_slot).toBeNull();
					expect(after.attention).toBe('unassigned');
					expect(after.eta_minutes).toBeNull();
					expect(after.shift_check).toBe('not_due');
				}
			}

			const again = deriveAppointmentTransition(
				after,
				{},
				{
					dayChanged: false,
					sameDayConfirmed: false
				}
			);
			expect(again).toEqual({});
		},
		{ arbitrary: { seed: 20260929, runs: 200 } }
	);

	it.prop(
		'derives coherent initial create state and inherits confirmed shifts on the same day',
		{
			provider: ProviderChoice,
			attention: AttentionArb,
			sameDayConfirmed: Schema.Boolean
		},
		({ provider, attention, sameDayConfirmed }) => {
			const p = toProvider(provider);
			const out = deriveAppointmentCreate({ provider: p, attention }, sameDayConfirmed);
			if (p === null) {
				expect(out.attention).not.toBe('none');
				expect(out.attention).not.toBe('eta_risk');
				expect(out.shift_check).toBe('not_due');
			} else {
				expect(out.attention).not.toBe('unassigned');
				expect(out.attention).not.toBe('provider_inactive');
				expect(out.shift_check).toBe(sameDayConfirmed ? 'confirmed' : 'not_due');
			}
		},
		{ arbitrary: { seed: 20260930, runs: 80 } }
	);
});

describe('per-(provider, day) shift_watch planner', () => {
	const RowSpec = Schema.Struct({
		provider: Schema.Literals(['p1', 'p2']),
		dayOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
		hourOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
		status: StatusArb,
		shift_check: ShiftArb
	});

	it.prop(
		'prompts at most once per (provider, day) and never re-asks asked or confirmed shifts',
		{ specs: Schema.Array(RowSpec).check(Schema.isMaxLength(10)) },
		({ specs }) => {
			const nowIso = '2026-09-29T08:00:00.000Z';
			const nowMs = epochMs(nowIso);
			const leadMs = 180 * 60_000;
			const replyMs = 30 * 60_000;
			const rows: ShiftWatchAppointment[] = specs.map((s, i) => ({
				id: aid(`sw-${i}`),
				provider: s.provider === 'p1' ? P1 : P2,
				status: s.status,
				shift_check: s.shift_check,
				shift_asked_at: s.shift_check === 'asked' ? Instant.make('2026-09-29T07:50:00.000Z') : null,
				slot: { start: slotAt(s.dayOffset, s.hourOffset).start }
			}));

			const plan = planShiftWatch(rows, nowMs, leadMs, replyMs, ZONE);
			const keyOf = (r: ShiftWatchAppointment) =>
				`${r.provider}|${DateTime.formatIsoDate(DateTime.makeZonedUnsafe(r.slot.start, { timeZone: ZONE }))}`;

			const askedKeys = plan.toAsk.map(keyOf);
			expect(new Set(askedKeys).size).toBe(askedKeys.length);

			for (const target of plan.toAsk) {
				const k = keyOf(target);
				const group = rows.filter((r) => r.status !== 'cancelled' && keyOf(r) === k);
				expect(
					group.some(
						(r) =>
							r.shift_check !== 'not_due' || r.status === 'in_progress' || r.status === 'completed'
					)
				).toBe(false);
				const startMs = epochMs(target.slot.start);
				expect(startMs).toBeGreaterThan(nowMs);
				expect(startMs).toBeLessThanOrEqual(nowMs + leadMs);
			}

			for (const synced of plan.syncConfirmed) {
				expect(synced.status).toBe('scheduled');
				expect(synced.shift_check).toBe('not_due');
				const k = keyOf(synced);
				const group = rows.filter((r) => r.status !== 'cancelled' && keyOf(r) === k);
				expect(
					group.some(
						(r) =>
							r.shift_check === 'confirmed' ||
							r.status === 'in_progress' ||
							r.status === 'completed'
					)
				).toBe(true);
			}
		},
		{ arbitrary: { seed: 20261001, runs: 150 } }
	);
});

describe('localized outbound notices', () => {
	it.prop(
		'formats every notice variant cleanly in EN and ZH without raw plural hacks',
		{
			locale: Schema.Literals(['en', 'zh']),
			repeat: Schema.Literals([...REPEATS]),
			count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
			sameTime: Schema.Boolean
		},
		({ locale, repeat, count, sameTime }) => {
			const start = '2026-09-30T10:00:00.000Z';
			const notices = [
				formatCustomerNotice(
					{
						kind: 'booking_confirmed',
						service: 'HVAC Tune-Up',
						start,
						address: '100 Market St',
						repeat,
						count: Math.max(1, count)
					},
					ZONE,
					locale
				),
				formatCustomerNotice(
					{ kind: 'booking_cancelled', number: 'BK-2026-0001', count },
					ZONE,
					locale
				),
				formatCustomerNotice(
					{ kind: 'appointment_cancelled', number: 'AP-2026-00010', start },
					ZONE,
					locale
				),
				formatCustomerNotice(
					{ kind: 'provider_updated', number: 'AP-2026-00010', start, provider: 'Charlie' },
					ZONE,
					locale
				),
				formatCustomerNotice(
					{
						kind: 'appointment_rebooked',
						number: 'AP-2026-00010',
						start,
						provider: 'Charlie',
						sameTime
					},
					ZONE,
					locale
				),
				formatCustomerNotice(
					{
						kind: 'provider_inactive_proposal',
						number: 'AP-2026-00010',
						originalStart: start,
						proposedStart: '2026-09-30T11:00:00.000Z',
						departingProvider: 'Alpha',
						proposedProvider: 'Charlie'
					},
					ZONE,
					locale
				),
				formatCustomerNotice(
					{ kind: 'portal_follow_up', number: 'RQ-2026-0001', name: 'Alex', start },
					ZONE,
					locale
				)
			];
			for (const n of notices) {
				expect(n.subject.length).toBeGreaterThan(0);
				expect(n.body.length).toBeGreaterThan(0);
				expect(n.body).not.toContain('appointment(s)');
				expect(n.body).not.toContain('undefined');
			}
			const staffMsg = formatUnlinkedProviderMessage(
				{
					kind: 'assigned',
					items: Array.from({ length: Math.max(1, count) }, (_, i) => ({
						number: `AP-2026-0000${i}`,
						start,
						address: '100 Market St'
					}))
				},
				ZONE,
				locale
			);
			expect(staffMsg.length).toBeGreaterThan(0);
			expect(staffMsg).not.toContain('undefined');
		},
		{ arbitrary: { seed: 20261002, runs: 60 } }
	);
});
