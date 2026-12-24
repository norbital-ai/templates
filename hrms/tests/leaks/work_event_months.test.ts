import assert from 'node:assert/strict';
import { it } from 'vitest';
import { addDays, real, world } from '../lives/world.ts';
import { A, B, WORKER, hire, id, law, lines, pay, put } from './kit.ts';

// A month reads the work events of the days it prices, and no other: one of last year, or one recorded for a day to
// come, is no reason for this month's pay.
const flooded = (from: string, to: string, group = A) => {
	const life = world(real);
	const own = hire(life, WORKER, { group });
	law(life, {
		work_event_catalog: { FLOOD: { description: 'The site is under water.' } },
		statutory_contribution_catalog: {
			FUND: { employee_amount: 'return ctx.work_events.length * 10;' }
		},
		leave_catalog: {
			FLOODED: {
				description: 'Kept from work by water.',
				paid_share:
					'return ctx.work_events.some((event) => event.from <= ctx.as_of && ctx.as_of <= event.to) ? 0.5 : 1;'
			}
		}
	});
	put(life, 'work_event', {
		id: id(),
		entity_id: life.rows.pay_group?.[0]?.entity_id ?? null,
		catalog_code: 'FLOOD',
		from,
		to
	});
	return { life, own };
};

it('a work event counts in the month it falls in, not in those before or after it', () => {
	const { life } = flooded('2026-02-10', '2026-02-12');
	assert.deepEqual(
		['2026-01', '2026-02', '2026-03'].map((period) => lines(pay(life, A, period), 'FUND')),
		[[], ['-10 FUND'], []]
	);
});

it('leave a month without pay left over is priced later by the events of its own day', () => {
	const { life, own } = flooded('2026-01-27', '2026-01-27', B);
	const away = (code: string, from: string, to: string) => {
		const days = [];
		for (let day = from; day <= to; day = addDays(day, 1))
			if (![0, 6].includes(new Date(day).getUTCDay()))
				for (const part of ['AM', 'PM']) days.push({ id: id(), incurred_on: day, part });
		put(life, 'leave_catalog_entry', {
			id: id(),
			entity_id: life.rows.pay_group?.[0]?.entity_id ?? null,
			employment_id: own,
			catalog_code: code,
			encashment: false,
			leave_catalog_entry_day: days
		});
	};
	away('FLOODED', '2026-01-27', '2026-01-27');
	away('NPL', '2026-02-01', '2026-02-28');
	pay(life, B, '2026-02');
	assert.deepEqual(lines(pay(life, B, '2026-03'), 'FLOODED'), ['-48.39 FLOODED']);
});
