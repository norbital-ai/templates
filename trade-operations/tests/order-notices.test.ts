import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, layer } from '@effect/vitest';
import { held } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { CUSTOMER, NET30, PRODUCT, type T } from './kit.js';
import { WEST, Office, buy, listener, numbers, office, sell, settle, stock } from './office.js';
import { fromKingdee, inKingdee } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

const lineOf = (t: T, order: Id<'orders'>) =>
	Effect.gen(function* () {
		const order_lines = yield* (yield* t.as(t.admin)).query.order_lines({
			name: 'row',
			where: { order: { eq: order } },
			limit: 1
		});
		const [line] = order_lines.rows;
		if (!line) throw new Error('Expected a line');
		return line;
	});

layer(office('2026-10-10T02:00:00Z'), { excludeTestServices: true })('order notices', (test) => {
	test.effect(
		'an order someone makes is told by email to its salesperson, the managers and all of logistics, and not to them',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const heard = yield* listener(t, people, 'orders');
				const order = yield* sell(t, people.anna, '30', '2026-11-20');
				// sent immediately via model effect (no batch delay)
				const news = yield* heard;
				const num = (yield* numbers(t, [order]))(order);
				const title = `Created SO-anna · Northline Manufacturing · ${num}`;
				expect(news.who).toEqual([`anna: ${title}`, `leo: ${title}`, `mia: ${title}`]);
				expect(news.said.every(({ email, order: opens }) => email && opens === order)).toBe(true);
				expect(news.body(`leo: ${title}`)).toBe(
					'`SO` `anna` **Northline Manufacturing**\n\n| Date | Item |\n| --- | --- |\n| 2026-11-20 | Resin A 30 MT |'
				);
				// told once
				yield* settle(t);
				expect((yield* heard).who).toEqual([]);
			})
	);

	test.effect('a purchase order is told the same way', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const heard = yield* listener(t, people, 'orders');
			const order = yield* buy(t, people.pat, '60', '2026-11-20');
			const news = yield* heard;
			const num = (yield* numbers(t, [order]))(order);
			// `buy` creates the PO and immediately links it (`confirm`), emitting both real-time notices
			expect(news.who).toEqual([
				`leo: Created PO-pat · Meridian Materials · ${num}`,
				`leo: Sent to Kingdee PO-pat · Meridian Materials · ${num}`,
				`mia: Created PO-pat · Meridian Materials · ${num}`,
				`mia: Sent to Kingdee PO-pat · Meridian Materials · ${num}`,
				`pat: Created PO-pat · Meridian Materials · ${num}`,
				`pat: Sent to Kingdee PO-pat · Meridian Materials · ${num}`
			]);
		})
	);

	test.effect(
		'an order that waits for approval is told only once it stands, and not to who asked or who approved',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const { anna, mia } = people;
				const heard = yield* listener(t, people, 'orders');
				const review = yield* listener(t, people);
				const on = PlainDate.unsafe('2026-11-20');
				const asked = yield* (yield* t.as(anna)).create.orders([
					{
						direction: 'sales',
						party: CUSTOMER,
						warehouse: WEST,
						owner: fixtureId('sys_user', anna.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: on,
						groups: [{ sequence: 1, estimated_delivery_date: on }],
						lines: [
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: '20000',
								unit_price: '4',
								tax_rate: '9'
							}
						]
					}
				]);
				if (asked.kind !== 'pending_approval') throw new Error(JSON.stringify(asked));
				yield* settle(t);
				expect((yield* heard).who).toEqual([]);
				// approvals speak for themselves: whoever may decide is asked, by email too
				expect((yield* review).said.map(({ member, email }) => [member, email])).toEqual([
					[mia.id, true]
				]);
				yield* (yield* t.as(mia)).approvals.decide(asked.request_id, { decision: 'approve' });
				yield* settle(t);
				// and who asked hears what was decided
				expect((yield* review).said.map(({ member }) => member)).toEqual([anna.id]);
				// mia approved it and anna asked for it: both took part, and neither is told
				expect((yield* heard).who).toEqual([expect.stringMatching(/^leo: Created SO-anna · /)]);

				// so is a change of it: 20 MT to 25 MT
				const order = asked.records.find(({ model }) => model === 'orders')?.id;
				if (!order) throw new Error('Expected the order');
				const id = fixtureId('orders', order);
				const line = yield* lineOf(t, id);
				const change = yield* (yield* t.as(anna)).update.orders([
					{
						target: yield* t.target('orders', id),
						set: {
							lines: {
								update: [
									{ target: { id: line.id, revision: line.revision }, set: { quantity: '25000' } }
								]
							}
						}
					}
				]);
				if (change.kind !== 'pending_approval') throw new Error(JSON.stringify(change));
				yield* settle(t);
				expect((yield* heard).who).toEqual([]);
				yield* (yield* t.as(mia)).approvals.decide(change.request_id, { decision: 'approve' });
				yield* settle(t);
				const news = yield* heard;
				expect(news.who).toEqual([expect.stringMatching(/^leo: Edited SO-anna · /)]);
				expect(news.body(news.who[0] ?? '')).toBe(
					'`SO` `anna` **Northline Manufacturing**\n\n| Item | Change |\n| --- | --- |\n| Resin A | 20 MT → 25 MT |'
				);

				// and so is its end: the delete is done in the approver's name, and who asked for it hears nothing either
				const gone = yield* (yield* t.as(anna)).delete.orders([
					{ target: yield* t.target('orders', id) }
				]);
				if (gone.kind !== 'pending_approval') throw new Error(JSON.stringify(gone));
				yield* settle(t);
				expect((yield* heard).who).toEqual([]);
				yield* (yield* t.as(mia)).approvals.decide(gone.request_id, { decision: 'approve' });
				yield* settle(t);
				expect((yield* heard).who).toEqual([expect.stringMatching(/^leo: Deleted SO-anna · /)]);
			})
	);

	test.effect(
		'a line or a batch changed on its own is told the same way once approved, and not to who asked or who approved',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const { anna, mia } = people;
				const order = yield* sell(t, anna, '30', '2026-11-20');
				yield* settle(t);
				yield* t.run_due();
				const heard = yield* listener(t, people, 'orders');
				const asAnna = yield* t.as(anna);
				/** Who is told what, once mia approves what anna asked for. */
				const told = (asked: Parameters<typeof held>[0]) =>
					Effect.gen(function* () {
						yield* settle(t);
						expect((yield* heard).who).toEqual([]);
						yield* (yield* t.as(mia)).approvals.decide(held(asked), { decision: 'approve' });
						yield* settle(t);
						const news = yield* heard;
						return news.who.map((who) => [who.replace(/SO-.*$/, ''), news.body(who)]);
					});
				const { id: line, group } = yield* lineOf(t, order);
				if (!group) throw new Error('Expected a batch');
				const header =
					'`SO` `anna` **Northline Manufacturing**\n\n| Item | Change |\n| --- | --- |\n';
				expect(
					yield* told(
						yield* asAnna.update.order_lines([
							{ target: yield* t.target('order_lines', line), set: { quantity: '31000' } }
						])
					)
				).toEqual([['leo: Edited ', `${header}| Resin A | 30 MT → 31 MT |`]]);
				expect(
					yield* told(
						yield* asAnna.create.order_lines([
							{ order, group, product: PRODUCT, quantity: '5000', unit_price: '4', tax_rate: '9' }
						])
					)
				).toEqual([['leo: Edited ', `${header}| — | + Resin A 5 MT |`]]);
				expect(
					yield* told(
						yield* asAnna.update.order_groups([
							{
								target: yield* t.target('order_groups', group),
								set: { estimated_delivery_date: PlainDate.unsafe('2026-11-25') }
							}
						])
					)
				).toEqual([['leo: Edited ', `${header}| — | 2026-11-20 → 2026-11-25 |`]]);
				// the delete is done in the approver's name, and the line is gone when its order is asked for
				expect(
					yield* told(
						yield* asAnna.delete.order_lines([{ target: yield* t.target('order_lines', line) }])
					)
				).toEqual([['leo: Edited ', `${header}| — | − Resin A 31 MT |`]]);
			})
	);

	test.effect(
		'a request about several orders is told to neither who asked for it nor who approved it, of any of them',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const { anna, mia } = people;
				const orders = [
					yield* sell(t, anna, '30', '2026-11-20'),
					yield* sell(t, anna, '30', '2026-11-20')
				];
				yield* settle(t);
				yield* t.run_due();
				const heard = yield* listener(t, people, 'orders');
				const asAnna = yield* t.as(anna);
				/** Who is told, once mia approves what anna asked for. */
				const told = (asked: Parameters<typeof held>[0]) =>
					Effect.gen(function* () {
						yield* settle(t);
						expect((yield* heard).who).toEqual([]);
						yield* (yield* t.as(mia)).approvals.decide(held(asked), { decision: 'approve' });
						yield* settle(t);
						return (yield* heard).who;
					});
				/** Each order as it stands, with its line. */
				const both = Effect.forEach(orders, (order) =>
					Effect.gen(function* () {
						const { id } = yield* lineOf(t, order);
						return {
							target: yield* t.target('orders', order),
							line: yield* t.target('order_lines', id)
						};
					})
				);
				// the lines of two orders, edited through their orders: the request holds both
				expect(
					yield* told(
						yield* asAnna.update.orders(
							(yield* both).map(({ target, line }) => ({
								target,
								set: { lines: { update: [{ target: line, set: { quantity: '31000' } }] } }
							}))
						)
					)
				).toEqual(['leo: Orders edited: 2']);
				// and on their own
				expect(
					yield* told(
						yield* asAnna.update.order_lines(
							(yield* both).map(({ line }) => ({
								target: line,
								set: { quantity: '32000' }
							}))
						)
					)
				).toEqual(['leo: Orders edited: 2']);
				// deleted through their orders: the lines are gone when their orders are asked for
				expect(
					yield* told(
						yield* asAnna.update.orders(
							(yield* both).map(({ target, line }) => ({
								target,
								set: { lines: { delete: [line] } }
							}))
						)
					)
				).toEqual(['leo: Orders edited: 2']);
				expect(
					yield* told(
						yield* asAnna.delete.orders(
							yield* Effect.forEach(orders, (order) =>
								Effect.map(t.target('orders', order), (target) => ({ target }))
							)
						)
					)
				).toEqual(['leo: Orders deleted: 2']);
			})
	);

	test.effect('one save of an order, its dates and its lines is one notice of what changed', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const { anna, ben, leo } = people;
			const order = yield* sell(t, anna, '30', '2026-11-20');
			yield* settle(t);
			yield* t.run_due();
			const heard = yield* listener(t, people, 'orders');
			const line = yield* lineOf(t, order);
			const later = PlainDate.unsafe('2026-11-25');
			yield* (yield* t.as(t.admin)).update.orders([
				{
					target: yield* t.target('orders', order),
					set: {
						estimated_delivery_date: later,
						owner: fixtureId('sys_user', ben.id),
						logistics_handler: fixtureId('sys_user', leo.id),
						lines: {
							update: [
								{ target: { id: line.id, revision: line.revision }, set: { quantity: '40000' } }
							],
							create: [
								{
									...(line.group ? { group: line.group } : {}),
									product: PRODUCT,
									quantity: '5000',
									unit_price: '4',
									tax_rate: '9'
								}
							]
						}
					}
				}
			]);
			yield* settle(t);
			const news = yield* heard;
			// whoever it was taken from hears of it too
			const title = `Edited SO-leo-ben · Northline Manufacturing · ${(yield* numbers(t, [order]))(order)}`;
			expect(news.who).toEqual(['anna', 'ben', 'leo', 'mia'].map((who) => `${who}: ${title}`));
			expect(news.body(`mia: ${title}`).split('\n').toSorted()).toEqual(
				[
					'`SO` `leo` `ben` **Northline Manufacturing**',
					'',
					'| Item | Change |',
					'| --- | --- |',
					'| — | 2026-11-20 → 2026-11-25 |',
					'| — | anna → ben |',
					'| — | — → leo |',
					'| Resin A | 30 MT → 40 MT |',
					'| — | + Resin A 5 MT |'
				].toSorted()
			);

			// a reservation is no change of the order
			yield* stock(t, '50');
			const now = yield* lineOf(t, order);
			yield* (yield* t.as(t.admin)).update.order_lines([
				{ target: { id: now.id, revision: now.revision }, set: { reserved: '1000' } }
			]);
			yield* settle(t);
			expect((yield* heard).who).toEqual([]);
		})
	);

	test.effect('several orders are one notice, and each person hears of their own', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const { anna, ben } = people;
			const mine = yield* sell(t, anna, '1', '2026-11-20');
			const others = [
				yield* sell(t, ben, '2', '2026-11-21'),
				yield* sell(t, ben, '3', '2026-11-22')
			];
			yield* settle(t);
			yield* t.run_due();
			const heard = yield* listener(t, people, 'orders');
			const admin = yield* t.as(t.admin);
			const targets = [];
			for (const id of [mine, ...others]) targets.push(yield* t.target('orders', id));
			yield* admin.update.orders(targets.map((target) => ({ target, set: { archived: true } })));
			yield* settle(t);
			const news = yield* heard;
			const number = yield* numbers(t, [mine, ...others]);
			expect(news.who).toEqual([
				`anna: Archived SO-anna · Northline Manufacturing · ${number(mine)}`,
				'ben: Orders archived: 2',
				'leo: Orders archived: 3',
				'mia: Orders archived: 3'
			]);
			const body = news.body('mia: Orders archived: 3');
			for (const id of [mine, ...others]) expect(body).toContain(`| ${number(id)} |`);

			// two separate saves emit real-time notices independently as each commits
			yield* admin.update.orders([
				{ target: yield* t.target('orders', mine), set: { archived: false } }
			]);
			t.clock.advance('10s');
			yield* admin.update.orders([
				{ target: yield* t.target('orders', others[0] ?? mine), set: { archived: false } }
			]);
			expect((yield* heard).who).toEqual([
				`anna: Restored SO-anna · Northline Manufacturing · ${number(mine)}`,
				`ben: Restored SO-ben · Northline Manufacturing · ${number(others[0] ?? mine)}`,
				`leo: Restored SO-anna · Northline Manufacturing · ${number(mine)}`,
				`leo: Restored SO-ben · Northline Manufacturing · ${number(others[0] ?? mine)}`,
				`mia: Restored SO-anna · Northline Manufacturing · ${number(mine)}`,
				`mia: Restored SO-ben · Northline Manufacturing · ${number(others[0] ?? mine)}`
			]);
		})
	);

	test.effect('a manager who changes an order does not hear of it, and the other people do', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const order = yield* sell(t, people.mia, '7', '2026-11-20');
			yield* settle(t);
			yield* t.run_due();
			const heard = yield* listener(t, people, 'orders');
			yield* (yield* t.as(people.mia)).update.orders([
				{ target: yield* t.target('orders', order), set: { party_order_no: 'PO-77' } }
			]);
			yield* settle(t);
			const news = yield* heard;
			expect(news.who).toEqual([expect.stringMatching(/^leo: Edited /)]);
			expect(news.body(news.who[0] ?? '')).toBe(
				'`SO` `mia` **Northline Manufacturing**\n\n| Item | Change |\n| --- | --- |\n| — | — → PO-77 |'
			);
		})
	);

	test.effect(
		'a draft someone deletes is told by its name, and one deleted at once only as deleted',
		() =>
			Effect.gen(function* () {
				const { t, people } = yield* Office;
				const order = yield* sell(t, people.anna, '7', '2026-11-20');
				const number = (yield* numbers(t, [order]))(order);
				yield* settle(t);
				yield* t.run_due();
				const heard = yield* listener(t, people, 'orders');
				yield* (yield* t.as(t.admin)).delete.orders([{ target: yield* t.target('orders', order) }]);
				yield* settle(t);
				const title = `Deleted SO-anna · Northline Manufacturing · ${number}`;
				expect((yield* heard).who).toEqual(['anna', 'leo', 'mia'].map((who) => `${who}: ${title}`));

				const mistake = yield* sell(t, people.anna, '7', '2026-11-20');
				yield* t.run_due();
				yield* (yield* t.as(t.admin)).delete.orders([
					{ target: yield* t.target('orders', mistake) }
				]);
				expect((yield* heard).who.map((who) => who.split(' SO-')[0])).toEqual([
					'anna: Created',
					'anna: Deleted',
					'leo: Created',
					'leo: Deleted',
					'mia: Created',
					'mia: Deleted'
				]);
			})
	);

	test.effect('what Kingdee does to an order is told once, and reading it again says nothing', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const { anna, ben } = people;
			const [voided, closed, taken, over, cut] = [
				yield* sell(t, anna, '10', '2026-11-20'),
				yield* sell(t, anna, '10', '2026-11-20'),
				yield* sell(t, anna, '10', '2026-11-20'),
				yield* sell(t, anna, '10', '2026-11-20'),
				yield* sell(t, anna, '10', '2026-11-20')
			];
			const all = [voided, closed, taken, over, cut];
			yield* settle(t);
			yield* t.run_due();
			const heard = yield* listener(t, people, 'orders');
			for (const [index, order] of all.entries())
				yield* inKingdee(t, order, { fid: String(9001 + index) });
			const sent = yield* heard;
			const number = yield* numbers(t, all);
			const told = (action: string, order: Id<'orders'>, owner = 'anna') =>
				`${action} SO-${owner} · Northline Manufacturing · ${number(order)}`;
			const everyone = (title: string) => ['anna', 'leo', 'mia'].map((who) => `${who}: ${title}`);
			// each link writes immediately and emits its real-time notice
			expect(sent.who).toEqual(
				['anna', 'leo', 'mia'].flatMap((who) =>
					all.map((order) => `${who}: ${told('Sent to Kingdee', order)}`)
				)
			);

			yield* inKingdee(t, voided, { fid: '9001', status: 'void' });
			yield* settle(t);
			expect((yield* heard).who).toEqual(everyone(told('Voided or closed', voided)));
			yield* inKingdee(t, closed, { fid: '9002', closed: true });
			yield* settle(t);
			expect((yield* heard).who).toEqual(everyone(told('Voided or closed', closed)));
			// the one it was taken from hears who has it now
			yield* inKingdee(t, taken, { fid: '9003', owner: ben.id });
			yield* settle(t);
			const reassigned = yield* heard;
			expect(reassigned.who).toEqual(
				['anna', 'ben', 'leo', 'mia'].map((who) => `${who}: ${told('Edited', taken, 'ben')}`)
			);
			expect(reassigned.body(`anna: ${told('Edited', taken, 'ben')}`)).toBe(
				'`SO` `ben` **Northline Manufacturing**\n\n| Item | Change |\n| --- | --- |\n| — | anna → ben |'
			);
			// a DO of 12 against 10
			yield* fromKingdee(t, over, { shipped_quantity: '12000' });
			yield* settle(t);
			const beyond = yield* heard;
			expect(beyond.who).toEqual(everyone(told('More shipped than ordered', over)));
			expect(beyond.body(`mia: ${told('More shipped than ordered', over)}`)).toContain(
				'Resin A 12 MT > 10 MT'
			);
			// someone changes the quantity in Kingdee itself
			yield* fromKingdee(t, cut, { quantity: '8000' });
			yield* settle(t);
			const less = yield* heard;
			expect(less.who).toEqual(everyone(told('Edited', cut)));
			expect(less.body(`leo: ${told('Edited', cut)}`)).toBe(
				'`SO` `anna` **Northline Manufacturing**\n\n| Item | Change |\n| --- | --- |\n| Resin A | 10 MT → 8 MT |'
			);

			yield* inKingdee(t, voided, { fid: '9001', status: 'void' });
			yield* fromKingdee(t, over, { shipped_quantity: '12000' });
			yield* fromKingdee(t, cut, { quantity: '8000' });
			yield* settle(t);
			expect((yield* heard).who).toEqual([]);
		})
	);

	test.effect('a save that lands while people are being told is told next, and nothing twice', () =>
		Effect.gen(function* () {
			const { t, people } = yield* Office;
			const heard = yield* listener(t, people, 'orders');
			const first = yield* sell(t, people.anna, '11', '2026-11-20');
			yield* t.run_due();
			t.clock.advance('31s');
			// the notices of the first are due now, and so is the note of the second
			const second = yield* sell(t, people.anna, '12', '2026-11-20');
			const number = yield* numbers(t, [first, second]);
			const created = (order: Id<'orders'>) =>
				`Created SO-anna · Northline Manufacturing · ${number(order)}`;
			const said = [...(yield* heard).who];
			yield* settle(t);
			said.push(...(yield* heard).who);
			yield* settle(t);
			said.push(...(yield* heard).who);
			expect(said.toSorted()).toEqual(
				[first, second]
					.flatMap((order) => ['anna', 'leo', 'mia'].map((who) => `${who}: ${created(order)}`))
					.toSorted()
			);
		})
	);
});
