import { fixtureId, decimalText, sameDecimal } from './test-runtime.js';
import { Schema, Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { direct } from './synced-kit.js';
import { commissionRule, WEST } from './commission-kit.js';
import type { Id } from '@norbital-ai/fuselage';
import { linkDrafts } from '../src/app/operations/trade/link-orders.js';
import { Trade, shared, draft, confirm, committed, CUSTOMER, NET30 } from './kit.js';
import { commissionOf, documentOf } from './reads.js';
const rejects = (effect: Effect.Effect<unknown, unknown>, message?: string) =>
	Effect.tryPromise({
		try: () => expect(Effect.runPromise(effect)).rejects.toThrow(message),
		catch: (cause) => new TestIoFailed({ message: String(cause) })
	});
layer(shared(), { excludeTestServices: true })('access and ledger', (test) => {
	test.effect(
		'sales is scoped through every child and configuration never grants commercial rows',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const sales = t.member(['sales']);
				const as = yield* t.as(sales);
				const mine = yield* draft(t, 'sales', fixtureId('sys_user', sales.id));
				const other = yield* draft(t);
				expect((yield* as.query({ orders: {} })).orders.rows.map((r) => r.id)).toEqual([
					mine.order
				]);
				expect((yield* as.query({ order_lines: {} })).order_lines.rows.map((r) => r.id)).toEqual([
					mine.line
				]);
				expect(
					yield* Effect.flip(
						as.act({
							'order_lines.update': [
								{
									target: yield* t.at('order_lines', other.line),
									set: { unit_price: '1' }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						as.act({
							'activities.create': [{ order: other.order, title: 'Sneak in', kind: 'note' }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				yield* rejects(documentOf(as, { order: other.order }));
				yield* rejects(as.query({ source_lot_costs: { fields: ['currency'], limit: 1 } }));
				yield* rejects((yield* t.as(t.member(['configuration']))).query({ orders: {} }));
				expect(
					yield* direct(t, as.authority, {
						model: 'products',
						verb: 'update',
						input: [
							{
								target: fixtureId('products', '019b76dc-5d80-7000-b01f-e12b4af40d08'),
								set: { name: 'Overwrite ERP' }
							}
						]
					})
				).not.toMatchObject({ kind: 'committed' });
			})
	);
	test.effect(
		'logistics reads quantities through its output but not prices; with sales it cannot calculate foreign commission',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				yield* commissionRule(t);
				const foreign = yield* draft(t, 'sales', undefined, undefined, WEST);
				yield* confirm(t, foreign.order);
				const logistics = yield* t.as(t.member(['logistics']));
				const line = (yield* logistics.query({
					order_lines: { output: 'logistics', where: { id: { eq: foreign.line } }, limit: 1 }
				})).order_lines.rows[0];
				expect(sameDecimal(line?.quantity, '10')).toBe(true);
				expect(line).not.toHaveProperty('unit_price');
				yield* rejects(logistics.query({ order_lines: {} }));
				expect(
					yield* direct(t, logistics.authority, {
						model: 'transactions',
						verb: 'create',
						input: [{ order: foreign.order }]
					})
				).not.toMatchObject({ kind: 'committed' });
				const mixed = t.member(['sales', 'logistics']);
				const actor = yield* t.as(mixed);
				// sales' default output admits only its own orders; the logistics output carries no terms
				expect(
					(yield* actor.query({ orders: { where: { id: { eq: foreign.order } } } })).orders.rows
				).toEqual([]);
				const shipped = (yield* actor.query({
					orders: { output: 'logistics', where: { id: { eq: foreign.order } }, limit: 1 }
				})).orders.rows[0];
				expect(shipped).toMatchObject({ id: foreign.order, linked: true });
				expect(shipped).not.toHaveProperty('payment_terms');
				expect(shipped).not.toHaveProperty('commission');
				yield* rejects(documentOf(actor, { order: foreign.order }));
				const personal = yield* draft(t, 'sales', fixtureId('sys_user', mixed.id), undefined, WEST);
				yield* confirm(t, personal.order);
				expect(yield* commissionOf(actor, {})).toMatchObject([
					{ order: personal.order, amount: decimalText('2.10') }
				]);
				// Logistics filters orders by archived=false (Orders & Dashboard pages) and resolves owner names
				const activeLogisticsOrders = (yield* logistics.query({
					orders: {
						output: 'logistics',
						where: { archived: { eq: false }, id: { eq: foreign.order } },
						limit: 1
					}
				})).orders.rows;
				expect(activeLogisticsOrders).toHaveLength(1);
				expect(activeLogisticsOrders[0]?.archived).toBe(false);
				const salesUser = t.member(['sales'], { teams: ['sales'] });
				const salesUserId = fixtureId('sys_user', salesUser.id);
				const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
				const managerUsers = (yield* manager.query({
					sys_user: { where: { id: { eq: salesUserId } }, fields: ['name'] }
				})).sys_user.rows;
				expect(managerUsers.map((u) => u.id)).toEqual([salesUserId]);
				const logisticsUsers = (yield* logistics.query({
					sys_user: { where: { id: { eq: salesUserId } }, fields: ['name'] }
				})).sys_user.rows;
				expect(logisticsUsers.map((u) => u.id)).toEqual([salesUserId]);
			})
	);
	test.effect(
		'a manager reads the sales orders of their team and of every team under it, a salesperson only their own',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				// Sales is under Commercial Managers in the seed; Procurement answers to no one
				const seller = t.member(['sales'], { teams: ['sales'] });
				const colleague = t.member(['sales'], { teams: ['sales'] });
				const apart = t.member(['sales'], { teams: ['procurement'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const sold = (who: { readonly id: string }) =>
					draft(t, 'sales', fixtureId('sys_user', who.id)).pipe(Effect.map((own) => own.order));
				const [theirs, colleagues, others, managers, bought] = [
					yield* sold(seller),
					yield* sold(colleague),
					yield* sold(apart),
					yield* sold(manager),
					(yield* draft(t, 'purchasing')).order
				];
				const all = [theirs, colleagues, others, managers, bought];
				const reads = (who: Parameters<typeof t.as>[0]) =>
					t.as(who).pipe(
						Effect.flatMap((as) =>
							as.query({ orders: { where: { id: { in: all } }, fields: ['direction'] } })
						),
						Effect.map((answer) => new Set(answer.orders.rows.map((row) => row.id)))
					);
				expect(yield* reads(seller)).toEqual(new Set([theirs]));
				// purchasing is the managers' own desk, whoever wrote the order
				expect(yield* reads(manager)).toEqual(new Set([theirs, colleagues, managers, bought]));
				// the lines and whatever else hangs on an order follow it
				const lines = (yield* (yield* t.as(manager)).query({
					order_lines: { where: { order: { in: all } }, fields: ['order'] }
				})).order_lines.rows.map((row) => row.order);
				expect(new Set(lines)).toEqual(new Set([theirs, colleagues, managers, bought]));
			})
	);
	test.effect('linking a selection links the ready drafts and names each other one with why', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const sales = t.member(['sales']);
			const owner = fixtureId('sys_user', sales.id);
			const as = yield* t.as(sales);
			const select = Effect.fnUntraced(function* (ids: readonly Id<'orders'>[]) {
				return (yield* as.query({
					orders: {
						where: { id: { in: ids } },
						fields: ['revision', 'linked'],
						limit: ids.length
					}
				})).orders.rows;
			});
			const link = (drafts: Effect.Success<ReturnType<typeof select>>) =>
				linkDrafts(drafts, (some) =>
					as.act({
						'orders.update': some.map((target) => ({
							target,
							set: { linked: true }
						}))
					})
				);
			const ready = [
				(yield* draft(t, 'sales', owner)).order,
				(yield* draft(t, 'sales', owner)).order
			];
			const admin = yield* t.as(t.admin);
			const empty = committed(
				'orders',
				yield* admin.act({
					'orders.create': [
						{
							direction: 'sales',
							party: CUSTOMER,
							owner,
							currency: 'SGD',
							payment_terms: NET30
						}
					]
				})
			);
			const selected = yield* select([...ready, empty]);
			expect((yield* link(selected)).unlinked).toMatchObject([
				{ draft: { id: empty }, failure: { _tag: 'ActRefused', key: 'errors.lines_required' } }
			]);
			const after = yield* select([...ready, empty]);
			expect(new Map(after.map((row) => [row.id, row.linked]))).toEqual(
				new Map([...ready.map((id) => [id, true] as const), [empty, false] as const])
			);
			// a selection that is all ready goes as one act
			const more = [
				(yield* draft(t, 'sales', owner)).order,
				(yield* draft(t, 'sales', owner)).order
			];
			const all = yield* link(yield* select(more));
			expect(all.unlinked).toEqual([]);
			expect(all.linked).toMatchObject({ kind: 'committed' });
			expect((yield* select(more)).map((row) => row.linked)).toEqual([true, true]);
		})
	);
	test.effect(
		'orders.create and order_lines.create refuse missing required refs cleanly instead of failing internally',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.member(['manager']));
				const missingParty = yield* direct(t, as.authority, {
					model: 'orders',
					verb: 'create',
					input: [{ direction: 'sales', currency: 'CNY', payment_terms: NET30 }]
				});
				expect(missingParty).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.party_inactive',
					field: 'party'
				});
				const missingBoth = yield* direct(t, as.authority, {
					model: 'orders',
					verb: 'create',
					input: [{ direction: 'sales', currency: 'CNY' }]
				});
				expect(missingBoth).toMatchObject({ _tag: 'ActRefused' });
				const missingLineRefs = yield* direct(t, as.authority, {
					model: 'order_lines',
					verb: 'create',
					input: [{ quantity: '1' }]
				});
				expect(missingLineRefs).toMatchObject({ _tag: 'ActRefused' });
			})
	);
});
class TestIoFailed extends Schema.TaggedError<TestIoFailed>()('TestIoFailed', {
	message: Schema.String
}) {}
