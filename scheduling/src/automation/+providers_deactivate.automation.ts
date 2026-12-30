import { automation, Instant, type WriteInput, type CreateInput } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { targetOf } from '../service/dispatch/+service.ts';
import { loadPool } from '../service/dispatch/io.ts';
import { epochMs } from '../service/pool/+service.ts';
import { formatCustomerNotice, toInstant, zoneClock } from '../service/pool/io.ts';
import { closedSlot, proposal, type Pool } from '../service/matching/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.providers_deactivate.description',
	input: {
		targets: { kind: 'rows', of: 'providers' },
		last_day: { kind: 'date' }
	},
	output: { kind: 'object', fields: { proposed: { kind: 'int' }, open: { kind: 'int' } } },
	policies: ['operations_automation', 'dispatch_automation'],
	starters: ['operations'],
	run: function* ({ last_day, targets }, ctx) {
		const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
		const notices: CreateInput<'customer_notices'>[] = [];
		for (const provider of targets) {
			if (provider.status !== 'active')
				return yield* ctx.refuse('errors.provider_already_inactive', {
					values: { name: provider.name }
				});
		}
		const after = toInstant(
			DateTime.add(
				DateTime.makeZonedUnsafe(last_day, { timeZone: ctx.tz, adjustForTimeZone: true }),
				{ days: 1 }
			)
		);
		const minStart = Instant.fromEpochMillis(Math.max(epochMs(ctx.now) + 1000, epochMs(after)));
		const leaving = new Set(targets.map((p) => p.id));
		const { rows: later, next } = yield* ctx.query.appointments({
			name: 'dispatch',
			where: {
				provider: { in: [...leaving] },
				status: { eq: 'scheduled' },
				slot: { overlaps: { start: after, end: null } }
			},
			limit: 2000
		});
		if (next !== null) return yield* ctx.refuse('errors.schedule_too_large');
		const starts = later.map((a) => a.slot.start).sort((a, b) => epochMs(a) - epochMs(b));
		const first = starts.at(0);
		const last = starts.at(-1);
		const pool: Pool =
			first === undefined || last === undefined
				? { providers: [], busy: [], off: [] }
				: yield* loadPool(
						ctx,
						first,
						last,
						later.map((a) => a.location)
					);
		const others = { ...pool, providers: pool.providers.filter((p) => !leaving.has(p.id)) };
		const moving = new Set<string>(later.map((a) => a.id));
		const busy = pool.busy.filter((b) => !moving.has(b.id));
		const names = new Map(others.providers.map((p) => [p.id, p.name]));
		const departing = new Map(targets.map((p) => [p.id, p]));
		let open = 0;
		for (const a of later) {
			const provider = a.provider === null ? undefined : departing.get(a.provider);
			const slot = closedSlot(a.slot);
			if (provider === undefined || slot === null) continue;
			const need = { skill: a.skill, slot, location: a.location, appointment: a.id };
			const found = proposal(
				need,
				provider.skills,
				{ ...others, busy },
				zoneClock(ctx.tz),
				minStart
			);
			if (found === null) open += 1;
			else
				busy.push({
					kind: 'proposal',
					id: a.id,
					provider: found.provider,
					slot: found.slot,
					location: a.location
				});
			updates.push({
				target: targetOf(a),
				set: {
					provider: null,
					proposed_provider: found?.provider ?? null,
					proposed_slot: found?.slot ?? null,
					shift_check: 'not_due' as const,
					attention: 'provider_inactive' as const
				}
			});
			if (found !== null && a.booking !== null) {
				notices.push({
					customer: a.booking.customer,
					appointment: a.id,
					...formatCustomerNotice(
						{
							kind: 'provider_inactive_proposal',
							number: a.number,
							originalStart: a.slot.start,
							proposedStart: found.slot.start,
							departingProvider: provider.name,
							proposedProvider: names.get(found.provider) ?? null
						},
						ctx.tz
					)
				});
			}
		}
		yield* ctx.transaction([
			ctx.update.providers(
				targets.map((provider) => ({
					target: provider,
					set: { status: 'inactive' as const, inactive_since: last_day }
				}))
			),
			...(updates.length > 0 ? [ctx.update.appointments(updates)] : []),
			...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
		]);
		return { proposed: updates.length - open, open };
	}
});
