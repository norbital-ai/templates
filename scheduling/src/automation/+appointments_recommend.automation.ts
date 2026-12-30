import { automation, type WriteInput } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { loadPool } from '../service/dispatch/io.ts';
import { epochMs } from '../service/pool/+service.ts';
import { zoneClock } from '../service/pool/io.ts';
import { closedSlot, rank, type Slot } from '../service/matching/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.appointments_recommend.description',
	input: {
		targets: { kind: 'rows', of: 'appointments' }
	},
	policies: ['operations_automation'],
	starters: ['operations'],
	run: function* ({ targets }, ctx) {
		const now = DateTime.makeUnsafe(ctx.now);
		const needs: { readonly a: (typeof targets)[number]; readonly slot: Slot }[] = [];
		for (const a of targets) {
			if (a.status !== 'scheduled') return yield* ctx.refuse('errors.recommend_not_scheduled');
			if (DateTime.isLessThanOrEqualTo(DateTime.makeUnsafe(a.slot.start), now))
				return yield* ctx.refuse('errors.appointment_started');
			const slot = closedSlot(a.slot);
			if (slot === null) return yield* ctx.refuse('errors.appointment_open_ended');
			needs.push({ a, slot });
		}
		const starts = needs.map(({ slot }) => slot.start).sort((x, y) => epochMs(x) - epochMs(y));
		const first = starts.at(0);
		const last = starts.at(-1);
		if (first === undefined || last === undefined) return;
		const pool = yield* loadPool(
			ctx,
			first,
			last,
			needs.map(({ a }) => a.location)
		);
		const moving = new Set<string>(needs.map(({ a }) => a.id));
		const busy = pool.busy.filter((b) => !(moving.has(b.id) && b.kind === 'proposal'));
		const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
		for (const { a, slot } of needs) {
			const best = rank(
				{ skill: a.skill, slot, location: a.location, appointment: a.id },
				{
					...pool,
					busy,
					providers: pool.providers.filter(
						(p) => p.id !== a.provider && p.id !== a.unavailable_provider
					)
				},
				zoneClock(ctx.tz)
			)[0];
			if (best !== undefined)
				busy.push({
					kind: 'proposal',
					id: a.id,
					provider: best.provider,
					slot,
					location: a.location
				});
			updates.push({
				target: a,
				set: {
					proposed_provider: best?.provider ?? null,
					proposed_slot: best === undefined ? null : a.slot,
					attention:
						best !== undefined
							? 'awaiting_approval'
							: a.provider === null
								? 'unassigned'
								: a.attention === 'eta_risk'
									? 'eta_risk'
									: 'none'
				}
			});
		}
		yield* ctx.update.appointments(updates);
	}
});
