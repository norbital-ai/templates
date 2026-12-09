import { automation, type ActInput } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { loadPool } from '../lib/dispatch.js';
import { epochMs } from '../lib/format.js';
import { closedSlot, rank, type Slot } from '../lib/matching.js';

export default automation({
	mode: 'call',
	description: 'Prepares a replacement provider recommendation for dispatcher approval.',
	input: {
		targets: { kind: 'rows', of: 'appointments' }
	},
	policies: ['operations'],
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
		// One pool for every target: each proposal holds its provider for the targets after it.
		const pool = yield* loadPool(
			ctx,
			first,
			last,
			needs.map(({ a }) => a.location)
		);
		const busy = [...pool.busy];
		const updates: Extract<ActInput<'appointments.update'>, readonly unknown[]>[number][] = [];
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
				ctx.tz
			)[0];
			if (best !== undefined)
				busy.push({ id: a.id, provider: best.provider, slot, location: a.location });
			updates.push({
				target: a,
				set: {
					proposed_provider: best?.provider ?? null,
					proposed_slot: best === undefined ? null : a.slot,
					attention: best === undefined ? 'unassigned' : 'awaiting_approval'
				}
			});
		}
		yield* ctx.act({ 'appointments.update': updates });
	}
});
