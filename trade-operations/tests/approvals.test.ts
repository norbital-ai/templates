import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { CUSTOMER, PRODUCT, SETTINGS, Trade, shared, draft, committed, NET30 } from './kit.js';
import { fixtureId } from './test-runtime.js';
const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};
// which writes the sales policy holds and who decides them; what a decision does is Fuselage's
layer(shared(), { excludeTestServices: true })('commercial review', (test) => {
	const people = Effect.gen(function* () {
		const t = yield* Trade;
		const seller = t.member(['sales'], { teams: ['sales'] });
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
		return { t, seller, sales: yield* t.as(seller), manager };
	});
	const contact = (name: string) => ({ party: CUSTOMER, name, job_title: 'Buyer' });

	test.effect('a sales rep adds contacts directly; the Kingdee contact changes only there', () =>
		Effect.gen(function* () {
			const { t, sales } = yield* people;
			committed('contacts', yield* sales.act({ 'contacts.create': [contact('Buyer 1')] }));
			const admin = yield* t.as(t.admin);
			const kingdee = committed(
				'contacts',
				yield* admin.act({ 'contacts.create': [{ ...contact('Kingdee buyer'), primary: true }] })
			);
			expect(
				yield* Effect.flip(
					sales.act({
						'contacts.update': [
							{ target: yield* t.at('contacts', kingdee), set: { job_title: 'Owner' } }
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.kingdee_contact' });
		})
	);

	test.effect('a sales rep deleting an own draft waits for a commercial manager', () =>
		Effect.gen(function* () {
			const { t, seller, sales, manager } = yield* people;
			const { order } = yield* draft(t, 'sales', fixtureId('sys_user', seller.id));
			const request = held(
				yield* sales.act({ 'orders.delete': [{ target: yield* t.at('orders', order) }] })
			);
			yield* Effect.flip(sales.approvals.decide(request, { decision: 'approve' }));
			yield* manager.approvals.decide(request, { decision: 'approve' });
		})
	);

	test.effect('an ordinary SO waits for a different manager to approve before linking', () =>
		Effect.gen(function* () {
			const { t, seller, sales, manager } = yield* people;
			const { order, line } = yield* draft(t, 'sales', fixtureId('sys_user', seller.id));
			const link = held(
				yield* sales.act({
					'orders.update': [{ target: yield* t.at('orders', order), set: { reviewed: true } }]
				})
			);
			yield* Effect.flip(sales.approvals.decide(link, { decision: 'approve' }));
			yield* manager.approvals.decide(link, { decision: 'approve' });
			expect(
				(yield* sales.query({ orders: { where: { id: { eq: order } } } })).orders.rows[0]
			).toMatchObject({ reviewed: true, status: 'draft' });
			committed(
				'orders',
				yield* sales.act({
					'orders.update': [{ target: yield* t.at('orders', order), set: { status: 'confirmed' } }]
				})
			);
			committed(
				'order_lines',
				yield* sales.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', line), set: { quantity: '12' } }
					]
				})
			);
			committed(
				'orders',
				yield* sales.act({
					'orders.update': [
						{
							target: yield* t.at('orders', order),
							set: { trade: { kind: 'foreign', shipping_terms: 'cif' } }
						}
					]
				})
			);
		})
	);

	test.effect(
		'under the approve floor rule a line without a floor waits, and so does the sync',
		() =>
			Effect.gen(function* () {
				const { t, seller, sales, manager } = yield* people;
				const admin = yield* t.as(t.admin);
				const rule = (floor_rule: 'warn' | 'approve') =>
					Effect.gen(function* () {
						committed(
							'commercial_settings',
							yield* admin.act({
								'commercial_settings.update': [
									{ target: yield* t.at('commercial_settings', SETTINGS), set: { floor_rule } }
								]
							})
						);
					});
				yield* rule('approve');
				const order = committed(
					'orders',
					yield* sales.act({
						'orders.create': [
							{
								title: 'Below floor',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								currency: 'SGD',
								payment_terms: NET30
							}
						]
					})
				);
				const request = held(
					yield* sales.act({
						'order_lines.create': [
							{ order, product: PRODUCT, quantity: '10', unit_price: '2', tax_rate: '9' }
						]
					})
				);
				expect(
					yield* Effect.flip(
						sales.act({
							'orders.update': [{ target: yield* t.at('orders', order), set: { reviewed: true } }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.lines_pending' });
				yield* manager.approvals.decide(request, { decision: 'approve' });
				const link = held(
					yield* sales.act({
						'orders.update': [{ target: yield* t.at('orders', order), set: { reviewed: true } }]
					})
				);
				yield* Effect.flip(sales.approvals.decide(link, { decision: 'approve' }));
				yield* manager.approvals.decide(link, { decision: 'approve' });
				expect(
					(yield* sales.query({ orders: { where: { id: { eq: order } } } })).orders.rows[0]
				).toMatchObject({ reviewed: true, status: 'draft' });
				committed(
					'orders',
					yield* sales.act({
						'orders.update': [
							{ target: yield* t.at('orders', order), set: { status: 'confirmed' } }
						]
					})
				);
				yield* rule('warn');
			})
	);

	test.effect(
		'holds kg orders against tonne floors and requires a new approval after rejection',
		() =>
			Effect.gen(function* () {
				const { t, seller, sales, manager } = yield* people;
				const admin = yield* t.as(t.admin);
				const west = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
				const rule = (floor_rule: 'warn' | 'approve') =>
					Effect.gen(function* () {
						committed(
							'commercial_settings',
							yield* admin.act({
								'commercial_settings.update': [
									{ target: yield* t.at('commercial_settings', SETTINGS), set: { floor_rule } }
								]
							})
						);
					});
				// 22,000 CNY/吨 tax-exclusive floor -> 22.00 CNY/kg for kg product
				committed(
					'pricing_floors',
					yield* admin.act({
						'pricing_floors.create': [
							{
								product: PRODUCT,
								currency: 'CNY',
								group_code: 'WEST',
								effective_on: PlainDate.make('2026-10-01'),
								unit: '吨',
								floor_price: '22000',
								tax_inclusive: false
							}
						]
					})
				);
				yield* rule('approve');
				// Above floor (25 CNY/kg > 22 CNY/kg) saves directly without approval
				const aboveId = committed(
					'orders',
					yield* sales.act({
						'orders.create': [
							{
								title: 'Above tonne floor',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								warehouse: west,
								currency: 'CNY',
								tax_inclusive: false,
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '4000', unit_price: '25', tax_rate: '13' }]
							}
						]
					})
				);
				expect(aboveId).toBeTruthy();
				const submit = (price: string) =>
					sales.act({
						'orders.create': [
							{
								title: 'Below tonne floor create',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								warehouse: west,
								currency: 'CNY',
								tax_inclusive: false,
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '4000', unit_price: price, tax_rate: '13' }]
							}
						]
					});
				const denied = held(yield* submit('19'));
				yield* Effect.flip(sales.approvals.decide(denied, { decision: 'approve' }));
				yield* manager.approvals.decide(denied, { decision: 'reject', reason: 'Revise the price' });
				const matching = sales.query({
					orders: { where: { title: { eq: 'Below tonne floor create' } }, fields: ['id', 'status'] }
				});
				expect((yield* matching).orders.rows).toHaveLength(0);
				const createRequest = held(yield* submit('20'));
				expect(createRequest).not.toBe(denied);
				yield* manager.approvals.decide(createRequest, { decision: 'approve' });
				const approved = (yield* matching).orders.rows;
				expect(approved).toHaveLength(1);
				const approvedOrder = approved[0];
				if (!approvedOrder) throw new Error('Missing approved order');
				const details = yield* sales.query({
					order_lines: { where: { order: { eq: approvedOrder.id } }, fields: ['unit_price'] }
				});
				expect(details.order_lines.rows.map((line) => Number(line.unit_price))).toEqual([20]);
				expect(approvedOrder?.status).toBe('draft');
				expect(approvedOrder?.$approval).toBeUndefined();

				// Incompatible floor unit (box vs kg) still refuses with errors.unit_mismatch
				committed(
					'pricing_floors',
					yield* admin.act({
						'pricing_floors.create': [
							{
								product: PRODUCT,
								currency: 'EUR',
								group_code: 'WEST',
								effective_on: PlainDate.make('2026-10-01'),
								unit: 'box',
								floor_price: '100',
								tax_inclusive: false
							}
						]
					})
				);
				expect(
					yield* Effect.flip(
						sales.act({
							'orders.create': [
								{
									title: 'Incompatible unit floor',
									direction: 'sales',
									party: CUSTOMER,
									owner: fixtureId('sys_user', seller.id),
									warehouse: west,
									currency: 'EUR',
									tax_inclusive: false,
									payment_terms: NET30,
									lines: [{ product: PRODUCT, quantity: '10', unit_price: '120', tax_rate: '0' }]
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.unit_mismatch' });

				yield* rule('warn');
			})
	);
});
