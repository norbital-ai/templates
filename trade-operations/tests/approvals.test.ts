import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import {
	CUSTOMER,
	SUPPLIER,
	PRODUCT,
	SETTINGS,
	Trade,
	shared,
	draft,
	committed,
	NET30
} from './kit.js';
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

	test.effect(
		'SO creation and edits to a linked SO/PO require manager approval, while linking executes directly',
		() =>
			Effect.gen(function* () {
				const { t, seller, sales, manager } = yield* people;
				const buyer = yield* t.as(t.member(['procurement'], { teams: ['procurement'] }));
				// 1. Sales creating an SO waits for a commercial manager
				const createRequest = held(
					yield* sales.act({
						'orders.create': [
							{
								contract_remarks: 'New SO for approval',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								currency: 'SGD',
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '10', unit_price: '4', tax_rate: '9' }]
							}
						]
					})
				);
				yield* Effect.flip(sales.approvals.decide(createRequest, { decision: 'approve' }));
				yield* manager.approvals.decide(createRequest, { decision: 'approve' });
				const created = (yield* sales.query({
					orders: {
						where: { contract_remarks: { eq: 'New SO for approval' } },
						fields: ['id', 'linked']
					}
				})).orders.rows[0];
				if (!created) throw new Error('Expected approved SO');
				const createdLine = (yield* sales.query({
					order_lines: { where: { order: { eq: created.id } }, fields: ['id'] }
				})).order_lines.rows[0];
				if (!createdLine) throw new Error('Expected approved SO line');
				// 2. Linking an approved SO executes directly without approval
				committed(
					'orders',
					yield* sales.act({
						'orders.update': [{ target: yield* t.at('orders', created.id), set: { linked: true } }]
					})
				);
				expect(
					(yield* sales.query({ orders: { where: { id: { eq: created.id } } } })).orders.rows[0]
				).toMatchObject({ linked: true });
				// 3. Editing a linked SO or its lines goes through the same manager approval flow
				const lineEdit = held(
					yield* sales.act({
						'order_lines.update': [
							{ target: yield* t.at('order_lines', createdLine.id), set: { quantity: '12' } }
						]
					})
				);
				yield* manager.approvals.decide(lineEdit, { decision: 'approve' });
				const headerEdit = held(
					yield* sales.act({
						'orders.update': [
							{
								target: yield* t.at('orders', created.id),
								set: { trade: { kind: 'foreign', shipping_terms: 'cif' } }
							}
						]
					})
				);
				yield* manager.approvals.decide(headerEdit, { decision: 'approve' });
				expect(
					(yield* sales.query({ orders: { where: { id: { eq: created.id } } } })).orders.rows[0]
				).toMatchObject({ trade: { kind: 'foreign', shipping_terms: 'cif' } });
				// 4. Same creation -> direct link -> linked edit approval flow for Procurement POs
				const poCreate = held(
					yield* buyer.act({
						'orders.create': [
							{
								contract_remarks: 'New PO for approval',
								direction: 'purchasing',
								party: SUPPLIER,
								currency: 'SGD',
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '5', unit_price: '2', tax_rate: '9' }]
							}
						]
					})
				);
				yield* manager.approvals.decide(poCreate, { decision: 'approve' });
				const po = (yield* buyer.query({
					orders: { where: { contract_remarks: { eq: 'New PO for approval' } }, fields: ['id'] }
				})).orders.rows[0];
				if (!po) throw new Error('Expected approved PO');
				committed(
					'orders',
					yield* buyer.act({
						'orders.update': [{ target: yield* t.at('orders', po.id), set: { linked: true } }]
					})
				);
				const poEdit = held(
					yield* buyer.act({
						'orders.update': [
							{
								target: yield* t.at('orders', po.id),
								set: { contract_remarks: 'Updated delivery window' }
							}
						]
					})
				);
				yield* manager.approvals.decide(poEdit, { decision: 'approve' });
				expect(
					(yield* buyer.query({ orders: { where: { id: { eq: po.id } } } })).orders.rows[0]
				).toMatchObject({ contract_remarks: 'Updated delivery window' });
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
					yield* manager.act({
						'orders.create': [
							{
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
							'orders.update': [{ target: yield* t.at('orders', order), set: { linked: true } }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.lines_pending' });
				yield* manager.approvals.decide(request, { decision: 'approve' });
				committed(
					'orders',
					yield* sales.act({
						'orders.update': [{ target: yield* t.at('orders', order), set: { linked: true } }]
					})
				);
				expect(
					(yield* sales.query({ orders: { where: { id: { eq: order } } } })).orders.rows[0]
				).toMatchObject({ linked: true });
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
				// Commercial manager creates directly without waiting for approval
				const aboveId = committed(
					'orders',
					yield* manager.act({
						'orders.create': [
							{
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
								contract_remarks: 'Below tonne floor create',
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
					orders: {
						where: { contract_remarks: { eq: 'Below tonne floor create' } },
						fields: ['id', 'linked']
					}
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
				expect(approvedOrder?.linked).toBe(false);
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
