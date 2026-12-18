import type { Id } from '@norbital-ai/fuselage';
import { Effect, Exit } from 'effect';
import { expect, layer } from '@effect/vitest';
import { commissionRead, monthOf } from '../src/lib/monthly-commission.js';
import { Trade, bindKingdeeOwner, confirm, draft, shared, type T } from './kit.js';
import { sourceOrder, sourcePayment, sourceTransaction } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

// the money a dashboard's commission is counted from, as the page reads it
const { source_payments } = commissionRead(monthOf('2026-10-01'), false, 200, true);

layer(shared(), { excludeTestServices: true })('commission on the dashboard', (test) => {
	test.effect(
		'a salesperson reads the money of their own orders, the lead of their team the whole team’s',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const seller = t.member(['sales'], { teams: ['sales'] });
				// a salesperson whose team is under no one
				const apart = t.member(['sales'], { teams: ['procurement'] });
				// the kit's members carry no team tree; a signed-in one's is their team and every team under it
				const lead = {
					...t.member(['manager', 'team_commission'], { teams: ['commercial_managers'] }),
					teamTree: ['commercial_managers', 'sales']
				};
				const paid = Effect.fnUntraced(function* (owner: Id<'sys_user'>, employee: string) {
					yield* bindKingdeeOwner(t, owner, employee);
					const own = yield* draft(t, 'sales', owner);
					yield* confirm(t, own.order);
					const parent = yield* sourceOrder(t, own.order);
					const invoice = yield* sourceTransaction(t, own, parent);
					return (yield* sourcePayment(t, parent, invoice.id, '2')).id;
				});
				const theirs = yield* paid(fixtureId('sys_user', seller.id), '701');
				const others = yield* paid(fixtureId('sys_user', apart.id), '702');
				const reads = (who: Parameters<T['as']>[0]) =>
					t.as(who).pipe(
						Effect.flatMap((as) => as.query({ source_payments })),
						Effect.map((answer) => answer.source_payments.rows.map((row) => row.id))
					);
				expect(yield* reads(seller)).toEqual([theirs]);
				expect(yield* reads(apart)).toEqual([others]);
				expect(yield* reads(lead)).toEqual([theirs]);
				// a manager who leads no salespeople is granted no such read
				expect(
					Exit.isFailure(
						yield* Effect.exit(reads(t.member(['manager'], { teams: ['commercial_managers'] })))
					)
				).toBe(true);
			})
	);
});
