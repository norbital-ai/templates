import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { RESIGNED } from '../kit.ts';
import { A, agree, held, hire, law, lines, pay, put } from './kit.ts';

// A formula reads the day the employment ends. A month before a later change of terms was not told of it: the last day
// hung on the stretch after that change, so the same exit was known in January or not by what was agreed in March.
it('a recorded last day is known in every month, whatever terms are agreed before it', () => {
	const january = (changes: boolean) => {
		const life = world(real);
		law(life, {
			statutory_contribution_catalog: {
				LEAVING: {
					kind: 'CONTRIBUTION',
					subtotal: 'NET',
					employer_cost_subtotal: 'NET',
					lookup: {},
					depends_on: [],
					employee_amount:
						"return get(ctx.subject.employment, 'effective_range.to', null) == null ? 1 : 2;",
					employer_amount: 'return 0;'
				}
			}
		});
		hire(life);
		const own = String(life.rows.employment?.[0]?.id);
		if (changes) agree(life, own, '2026-03-01', { rate: { amount: 3500, unit: 'MONTHLY' } });
		put(life, 'employment', {
			...held(life, 'employment', own),
			effective_range: { from: '2025-01-01', to: '2026-04-30' },
			ending: { ...RESIGNED, encash_leave: false }
		});
		return lines(pay(life, A, '2026-01'), 'LEAVING');
	};
	assert.deepEqual(january(false), ['-2 LEAVING']);
	assert.deepEqual(january(true), ['-2 LEAVING']);
});
