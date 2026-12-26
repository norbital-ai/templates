import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { committed, held } from '@norbital-ai/fuselage-cli/test';
import { CUSTOMER, SUPPLIER, PRODUCT, SETTINGS, Trade, shared, draft, NET30 } from './kit.js';
import { fixtureId } from './test-runtime.js';
// which writes the sales policy holds and who decides them; what a decision does is Fuselage's
layer(shared(), { excludeTestServices: true })('commercial review', (test) => {
	const people = Effect.gen(function* () {
		const t = yield* Trade;
		const seller = t.member(['sales'], { teams: ['sales'] });
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
		return { t, seller, sales: yield* t.as(seller), manager };
	});
	const contact = (name: string) => ({ party: CUSTOMER, name });

	test.effect('a sales rep adds contacts directly; the Kingdee contact changes only there', () =>
		Effect.gen(function* () {
			const { t, sales } = yield* people;
			committed(yield* sales.create.contacts([contact('Buyer 1')])).of('contacts');
			const admin = yield* t.as(t.admin);
			const kingdee = committed(
				yield* admin.create.contacts([{ ...contact('Kingdee buyer'), primary: true }])
			).of('contacts').id;
			expect(
				yield* Effect.flip(
					sales.update.contacts([
						{ target: yield* t.target('contacts', kingdee), set: { name: 'Owner' } }
					])
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.kingdee_contact' });
		})
	);

	test.effect('a sales rep deleting an own draft waits for a commercial manager', () =>
		Effect.gen(function* () {
			const { t, seller, sales, manager } = yield* people;
			const { order } = yield* draft(t, 'sales', fixtureId('sys_user', seller.id));
			const request = held(
				yield* sales.delete.orders([{ target: yield* t.target('orders', order) }])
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
					yield* sales.create.orders([
						{
							contract_remarks: 'New SO for approval',
							direction: 'sales',
							party: CUSTOMER,
							owner: fixtureId('sys_user', seller.id),
							currency: 'SGD',
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '10', unit_price: '4', tax_rate: '9' }]
						}
					])
				);
				yield* Effect.flip(sales.approvals.decide(createRequest, { decision: 'approve' }));
				yield* manager.approvals.decide(createRequest, { decision: 'approve' });
				const created = (yield* sales.query.orders({
					name: 'row',
					where: { contract_remarks: { eq: 'New SO for approval' } }
				})).rows[0];
				if (!created) throw new Error('Expected approved SO');
				const createdLine = (yield* sales.query.order_lines({
					name: 'row',
					where: { order: { eq: created.id } }
				})).rows[0];
				if (!createdLine) throw new Error('Expected approved SO line');
				// 2. Linking an approved SO executes directly without approval
				committed(
					yield* sales.update.orders([
						{ target: yield* t.target('orders', created.id), set: { linked: true } }
					])
				).of('orders');
				expect(
					(yield* sales.query.orders({ name: 'row', where: { id: { eq: created.id } } })).rows[0]
				).toMatchObject({ linked: true });
				// 3. Editing a linked SO or its lines goes through the same manager approval flow
				const lineEdit = held(
					yield* sales.update.order_lines([
						{ target: yield* t.target('order_lines', createdLine.id), set: { quantity: '12' } }
					])
				);
				yield* manager.approvals.decide(lineEdit, { decision: 'approve' });
				const headerEdit = held(
					yield* sales.update.orders([
						{
							target: yield* t.target('orders', created.id),
							set: { trade: { kind: 'foreign', shipping_terms: 'cif' } }
						}
					])
				);
				yield* manager.approvals.decide(headerEdit, { decision: 'approve' });
				expect(
					(yield* sales.query.orders({ name: 'row', where: { id: { eq: created.id } } })).rows[0]
				).toMatchObject({ trade: { kind: 'foreign', shipping_terms: 'cif' } });
				// 4. Same creation -> direct link -> linked edit approval flow for Procurement POs
				const poCreate = held(
					yield* buyer.create.orders([
						{
							contract_remarks: 'New PO for approval',
							direction: 'purchasing',
							party: SUPPLIER,
							currency: 'SGD',
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '5', unit_price: '2', tax_rate: '9' }]
						}
					])
				);
				yield* manager.approvals.decide(poCreate, { decision: 'approve' });
				const po = (yield* buyer.query.orders({
					name: 'row',
					where: { contract_remarks: { eq: 'New PO for approval' } }
				})).rows[0];
				if (!po) throw new Error('Expected approved PO');
				committed(
					yield* buyer.update.orders([
						{ target: yield* t.target('orders', po.id), set: { linked: true } }
					])
				).of('orders');
				const poEdit = held(
					yield* buyer.update.orders([
						{
							target: yield* t.target('orders', po.id),
							set: { contract_remarks: 'Updated delivery window' }
						}
					])
				);
				yield* manager.approvals.decide(poEdit, { decision: 'approve' });
				expect(
					(yield* buyer.query.orders({ name: 'row', where: { id: { eq: po.id } } })).rows[0]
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
							yield* admin.update.commercial_settings([
								{ target: yield* t.target('commercial_settings', SETTINGS), set: { floor_rule } }
							])
						).of('commercial_settings');
					});
				yield* rule('approve');
				const order = committed(
					yield* admin.create.orders([
						{
							contract_remarks: 'Below floor',
							direction: 'sales',
							party: CUSTOMER,
							owner: fixtureId('sys_user', seller.id),
							currency: 'SGD',
							payment_terms: NET30
						}
					])
				).of('orders').id;
				const request = held(
					yield* sales.create.order_lines([
						{ order, product: PRODUCT, quantity: '10', unit_price: '2', tax_rate: '9' }
					])
				);
				expect(
					yield* Effect.flip(
						sales.update.orders([
							{ target: yield* t.target('orders', order), set: { linked: true } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.lines_pending' });
				yield* manager.approvals.decide(request, { decision: 'approve' });
				committed(
					yield* sales.update.orders([
						{ target: yield* t.target('orders', order), set: { linked: true } }
					])
				).of('orders');
				expect(
					(yield* sales.query.orders({ name: 'row', where: { id: { eq: order } } })).rows[0]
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
							yield* admin.update.commercial_settings([
								{ target: yield* t.target('commercial_settings', SETTINGS), set: { floor_rule } }
							])
						).of('commercial_settings');
					});
				// 22,000 CNY/吨 tax-exclusive floor -> 22.00 CNY/kg for kg product
				committed(
					yield* admin.create.pricing_floors([
						{
							product: PRODUCT,
							currency: 'CNY',
							group_code: 'WEST',
							effective_on: PlainDate.make('2026-10-01'),
							unit: '吨',
							floor_price: '22000',
							tax_inclusive: false
						}
					])
				).of('pricing_floors');
				yield* rule('approve');
				// Commercial manager creates their own SO directly without waiting for approval,
				// but cannot create an SO owned by another salesperson.
				expect(
					yield* Effect.flip(
						manager.create.orders([
							{
								contract_remarks: 'Other rep SO',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								warehouse: west,
								currency: 'CNY',
								tax_inclusive: false,
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '4000', unit_price: '25', tax_rate: '13' }]
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				const aboveId = committed(
					yield* manager.create.orders([
						{
							contract_remarks: 'Above tonne floor',
							direction: 'sales',
							party: CUSTOMER,
							warehouse: west,
							currency: 'CNY',
							tax_inclusive: false,
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '4000', unit_price: '25', tax_rate: '13' }]
						}
					])
				).of('orders').id;
				expect(aboveId).toBeTruthy();
				const submit = (price: string) =>
					sales.create.orders([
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
					]);
				const denied = held(yield* submit('19'));
				yield* Effect.flip(sales.approvals.decide(denied, { decision: 'approve' }));
				yield* manager.approvals.decide(denied, { decision: 'reject', reason: 'Revise the price' });
				const matching = sales.query.orders({
					name: 'row',
					where: { contract_remarks: { eq: 'Below tonne floor create' } }
				});
				expect((yield* matching).rows).toHaveLength(0);
				const createRequest = held(yield* submit('20'));
				expect(createRequest).not.toBe(denied);
				yield* manager.approvals.decide(createRequest, { decision: 'approve' });
				const approved = (yield* matching).rows;
				expect(approved).toHaveLength(1);
				const approvedOrder = approved[0];
				if (!approvedOrder) throw new Error('Missing approved order');
				const details = yield* sales.query.order_lines({
					name: 'row',
					where: { order: { eq: approvedOrder.id } }
				});
				expect(details.rows.map((line) => Number(line.unit_price))).toEqual([20]);
				expect(approvedOrder?.linked).toBe(false);
				expect(approvedOrder?.$approval).toBeUndefined();

				// Incompatible floor unit (box vs kg) still refuses with errors.unit_mismatch
				committed(
					yield* admin.create.pricing_floors([
						{
							product: PRODUCT,
							currency: 'EUR',
							group_code: 'WEST',
							effective_on: PlainDate.make('2026-10-01'),
							unit: 'box',
							floor_price: '100',
							tax_inclusive: false
						}
					])
				).of('pricing_floors');
				expect(
					yield* Effect.flip(
						sales.create.orders([
							{
								contract_remarks: 'Incompatible unit floor',
								direction: 'sales',
								party: CUSTOMER,
								owner: fixtureId('sys_user', seller.id),
								warehouse: west,
								currency: 'EUR',
								tax_inclusive: false,
								payment_terms: NET30,
								lines: [{ product: PRODUCT, quantity: '10', unit_price: '120', tax_rate: '0' }]
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.unit_mismatch' });

				yield* rule('warn');
			})
	);

	test.effect(
		'unlinked SO and PO edits require manager approval, while manager cannot edit or link another salesperson’s SO',
		() =>
			Effect.gen(function* () {
				const { t, seller, sales, manager } = yield* people;
				const buyer = yield* t.as(t.member(['procurement'], { teams: ['procurement'] }));
				// Sales creates an SO -> manager approves
				const createReq = held(
					yield* sales.create.orders([
						{
							contract_remarks: 'Unlinked approval SO',
							direction: 'sales',
							party: CUSTOMER,
							owner: fixtureId('sys_user', seller.id),
							currency: 'SGD',
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '10', unit_price: '10', tax_rate: '9' }]
						}
					])
				);
				yield* manager.approvals.decide(createReq, { decision: 'approve' });
				const created = (yield* sales.query.orders({
					name: 'row',
					where: { contract_remarks: { eq: 'Unlinked approval SO' } }
				})).rows[0];
				if (!created) throw new Error('Expected approved SO');
				const createdLine = (yield* sales.query.order_lines({
					name: 'row',
					where: { order: { eq: created.id } }
				})).rows[0];
				if (!createdLine) throw new Error('Expected approved SO line');

				// Item 12: Editing an UNLINKED SO header or lines still requires manager approval
				const unlinkedHeaderEdit = held(
					yield* sales.update.orders([
						{
							target: yield* t.target('orders', created.id),
							set: { contract_remarks: 'Changed before link' }
						}
					])
				);
				yield* manager.approvals.decide(unlinkedHeaderEdit, { decision: 'approve' });

				const unlinkedLineEdit = held(
					yield* sales.update.order_lines([
						{ target: yield* t.target('order_lines', createdLine.id), set: { quantity: '15' } }
					])
				);
				yield* manager.approvals.decide(unlinkedLineEdit, { decision: 'approve' });

				const unlinkedLineAdd = held(
					yield* sales.create.order_lines([
						{
							order: created.id,
							product: PRODUCT,
							quantity: '5',
							unit_price: '10',
							tax_rate: '9'
						}
					])
				);
				yield* manager.approvals.decide(unlinkedLineAdd, { decision: 'approve' });
				const extraLine = (yield* sales.query.order_lines({
					name: 'row',
					where: { order: { eq: created.id }, id: { ne: createdLine.id } }
				})).rows[0];
				if (!extraLine) throw new Error('Expected extra SO line');

				const unlinkedLineDelete = held(
					yield* sales.delete.order_lines([
						{ target: yield* t.target('order_lines', extraLine.id) }
					])
				);
				yield* manager.approvals.decide(unlinkedLineDelete, { decision: 'approve' });

				// Editing/adding/deleting a batch on an UNLINKED SO also requires manager approval
				const unlinkedGroupAdd = held(
					yield* sales.create.order_groups([
						{
							order: created.id,
							sequence: 1,
							estimated_delivery_date: PlainDate.unsafe('2026-12-01')
						}
					])
				);
				yield* manager.approvals.decide(unlinkedGroupAdd, { decision: 'approve' });
				const createdGroup = (yield* sales.query.order_groups({
					name: 'row',
					where: { order: { eq: created.id } }
				})).rows[0];
				if (!createdGroup) throw new Error('Expected created batch');
				const unlinkedGroupEdit = held(
					yield* sales.update.order_groups([
						{
							target: yield* t.target('order_groups', createdGroup.id),
							set: { estimated_delivery_date: PlainDate.unsafe('2026-12-05') }
						}
					])
				);
				yield* manager.approvals.decide(unlinkedGroupEdit, { decision: 'approve' });
				const unlinkedGroupDelete = held(
					yield* sales.delete.order_groups([
						{ target: yield* t.target('order_groups', createdGroup.id) }
					])
				);
				yield* manager.approvals.decide(unlinkedGroupDelete, { decision: 'approve' });

				// Manager cannot edit, delete, link, or touch lines/batches of another salesperson's SO (unlinked or linked)
				expect(
					yield* Effect.flip(
						manager.update.orders([
							{
								target: yield* t.target('orders', created.id),
								set: { contract_remarks: 'Manager hijack' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.update.orders([
							{ target: yield* t.target('orders', created.id), set: { linked: true } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.delete.orders([{ target: yield* t.target('orders', created.id) }])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.create.order_lines([
							{
								order: created.id,
								product: PRODUCT,
								quantity: '1',
								unit_price: '10',
								tax_rate: '9'
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.update.order_lines([
							{ target: yield* t.target('order_lines', createdLine.id), set: { quantity: '99' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.delete.order_lines([{ target: yield* t.target('order_lines', createdLine.id) }])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.create.order_groups([
							{
								order: created.id,
								sequence: 2,
								estimated_delivery_date: PlainDate.unsafe('2026-12-10')
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				// Even after Sales links the SO, manager still cannot edit it or its lines
				committed(
					yield* sales.update.orders([
						{ target: yield* t.target('orders', created.id), set: { linked: true } }
					])
				).of('orders');
				expect(
					yield* Effect.flip(
						manager.update.orders([
							{
								target: yield* t.target('orders', created.id),
								set: { contract_remarks: 'Manager hijack linked' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
				expect(
					yield* Effect.flip(
						manager.update.order_lines([
							{ target: yield* t.target('order_lines', createdLine.id), set: { quantity: '88' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });

				// Manager CAN create, edit, and link their OWN SO
				const ownSo = committed(
					yield* manager.create.orders([
						{
							contract_remarks: 'Manager own SO',
							direction: 'sales',
							party: CUSTOMER,
							currency: 'SGD',
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '5', unit_price: '10', tax_rate: '9' }]
						}
					])
				).of('orders').id;
				committed(
					yield* manager.update.orders([
						{ target: yield* t.target('orders', ownSo), set: { linked: true } }
					])
				).of('orders');

				// Item 12: Unlinked PO edits also require manager approval
				const poCreate = held(
					yield* buyer.create.orders([
						{
							contract_remarks: 'Unlinked approval PO',
							direction: 'purchasing',
							party: SUPPLIER,
							currency: 'SGD',
							payment_terms: NET30,
							lines: [{ product: PRODUCT, quantity: '8', unit_price: '3', tax_rate: '9' }]
						}
					])
				);
				yield* manager.approvals.decide(poCreate, { decision: 'approve' });
				const po = (yield* buyer.query.orders({
					name: 'row',
					where: { contract_remarks: { eq: 'Unlinked approval PO' } }
				})).rows[0];
				if (!po) throw new Error('Expected approved PO');
				const unlinkedPoEdit = held(
					yield* buyer.update.orders([
						{
							target: yield* t.target('orders', po.id),
							set: { contract_remarks: 'Edited before PO link' }
						}
					])
				);
				yield* manager.approvals.decide(unlinkedPoEdit, { decision: 'approve' });
			})
	);
});
