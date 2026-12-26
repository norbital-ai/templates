import { Effect, Layer, Schema } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { committed, held } from '@norbital-ai/fuselage-cli/test';
import { Instant, instance_id, PlainDate, type Id } from '@norbital-ai/fuselage';
import { brandHandlers, logisticsAssignments } from '../src/lib/logistics.js';
import { PROBE_NET30, workspace } from './kit.js';
import { kingdeeCatalogue, kingdeeFixture, Ledger } from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';

// a Kingdee ledger of two products, each of its own brand; the credit test reads only its own order and release
const brands = Layer.effect(
	Ledger,
	Effect.gen(function* () {
		const catalogue = kingdeeCatalogue();
		const prodRows = catalogue['/products'] ?? [];
		const baseProd = prodRows[0];
		if (!baseProd || typeof baseProd !== 'object' || Array.isArray(baseProd))
			throw new Error('Expected fixture product');
		catalogue['/brands'] = [
			{ external_code: '11', source_number: '01', name: 'BrandAlpha', deleted: 0, unused: 0 },
			{ external_code: '12', source_number: '02', name: 'BrandBeta', deleted: 0, unused: 0 }
		];
		catalogue['/products'] = [
			{ ...baseProd, brand: '11', brand_en: 'ALPHA' },
			{
				...baseProd,
				external_code: '302',
				source_number: 'SKU-302',
				name: 'Resin Beta',
				brand: '12',
				brand_en: 'BETA'
			}
		];
		const fixture = kingdeeFixture(() => catalogue);
		return { t: yield* workspace({ source: fixture.request }), fixture };
	})
);

it('whoever handles most of the order’s brands is offered first, and leads only when nobody handles as many', () => {
	const [alpha, beta, gamma] = ['a1', 'a2', 'a3'].map((end) =>
		fixtureId('brands', `019b76dc-0000-7000-8000-0000000000${end}`)
	);
	const [ada, ben] = ['b1', 'b2'].map((end) =>
		fixtureId('sys_user', `019b76dc-0000-7000-8000-0000000000${end}`)
	);
	if (!alpha || !beta || !gamma || !ada || !ben) throw new Error('fixture ids');
	const handles = [
		{ brand: { id: alpha }, profile: { user_id: { id: ada } } },
		{ brand: { id: beta }, profile: { user_id: { id: ben } } },
		{ brand: { id: gamma }, profile: { user_id: { id: ben } } }
	];
	expect(brandHandlers([alpha, alpha, beta, gamma], handles)).toEqual({
		all: [ben, ada],
		lead: ben
	});
	expect(brandHandlers([alpha], handles)).toEqual({ all: [ada], lead: ada });
	expect(brandHandlers([alpha, beta], handles)).toEqual({ all: [ada, ben], lead: null });
	expect(brandHandlers([null], handles)).toEqual({ all: [], lead: null });
});

layer(brands, { excludeTestServices: true })('brand logistics and credit', (test) => {
	test.effect(
		'auto-assigns the logistics person who handles most of its brands, tells the whole logistics team, and writes handler biller ID as Kingdee 制单 (FBillerID)',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const seller = t.member(['sales'], { teams: ['sales'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const logisticsA = t.member(['logistics'], { teams: ['logistics'] });
				const logisticsB = t.member(['logistics'], { teams: ['logistics'] });
				const logisticsC = t.member(['logistics'], { teams: ['logistics'] });
				const salesAs = yield* t.as(seller);
				const managerAs = yield* t.as(manager);

				const instance = fixtureId('sys_integration', 'kingdee');
				yield* admin.update.sys_integration([
					{ target: { id: instance }, set: { configuration: fixture.configuration() } }
				]);
				yield* t.pull('parties');
				// a product whose brand is not here yet waits for the brands
				yield* t.pull('products');
				const synced = { external_code: { in: ['301', '302'] } };
				expect(
					(yield* admin.query.products({
						name: 'row',
						where: { external_code: { eq: '302' } },
						limit: 1
					})).rows
				).toEqual([]);
				yield* t.pull('brands');
				yield* t.pull('products');
				const { products, brands } = yield* Effect.all(
					{
						products: admin.query.products({
							name: 'default',
							where: synced,
							limit: 10,
							omit: ['source', 'pricing_floors']
						}),
						brands: admin.query.brands({ name: 'row', limit: 10 })
					},
					{ concurrency: 'unbounded' }
				);
				expect(
					products.rows.map(({ external_code, brand }) => [external_code, brand?.name]).sort()
				).toEqual([
					['301', 'BrandAlpha'],
					['302', 'BrandBeta']
				]);
				const brandNamed = (name: string) =>
					firstRow(brands.rows.filter((row) => row.name === name)).id;
				yield* t.pull('settlements');

				const sellerId = fixtureId('sys_user', seller.id);
				const logisticsAId = fixtureId('sys_user', logisticsA.id);
				const logisticsBId = fixtureId('sys_user', logisticsB.id);
				const logisticsCId = fixtureId('sys_user', logisticsC.id);
				// each member's Kingdee identity and the brands they handle, kept on their profile: anyone may handle one
				committed(
					yield* managerAs.create.user_profiles([
						{
							user_id: sellerId,
							kingdee_employee_id: '701',
							kingdee_department_id: '601',
							kingdee_biller_id: '900',
							brands: [{ brand: brandNamed('BrandAlpha') }]
						},
						{
							user_id: logisticsAId,
							kingdee_biller_id: '777',
							brands: [{ brand: brandNamed('BrandAlpha') }, { brand: brandNamed('BrandBeta') }]
						},
						{
							user_id: logisticsBId,
							kingdee_biller_id: '778',
							brands: [{ brand: brandNamed('BrandBeta') }]
						},
						{ user_id: logisticsCId }
					])
				).of('user_profiles');
				// a salesperson reads who in logistics handles what, and gives nobody a brand
				const seen = yield* salesAs.query.brand_assignments(logisticsAssignments);
				expect(seen.rows.map(({ profile }) => profile?.user_id?.id).sort()).toEqual(
					[logisticsAId, logisticsAId, logisticsBId].sort()
				);
				const own = firstRow(
					(yield* admin.query.user_profiles({ name: 'row', where: { user_id: { eq: sellerId } } }))
						.rows
				);
				expect(
					yield* Effect.flip(
						salesAs.update.user_profiles([
							{
								target: { id: own.id, revision: own.revision },
								set: { brands: { create: [{ brand: brandNamed('BrandBeta') }] } }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });

				const party = firstRow(
					(yield* admin.query.parties({ name: 'default', where: { external_code: { eq: '101' } } }))
						.rows
				);
				const prodAlpha = firstRow(
					(yield* admin.query.products({ name: 'row', where: { external_code: { eq: '301' } } }))
						.rows
				);
				const prodBeta = firstRow(
					(yield* admin.query.products({ name: 'row', where: { external_code: { eq: '302' } } }))
						.rows
				);

				// Sales creates an SO with both BrandAlpha and BrandBeta lines, without specifying logistics_handler
				const createReq = held(
					yield* salesAs.create.orders([
						{
							contract_remarks: 'Multi-brand SO',
							direction: 'sales',
							party: party.id,
							currency: 'CNY',
							payment_terms: PROBE_NET30,
							lines: [
								{
									product: prodAlpha.id,
									quantity: '10',
									unit_price: '5',
									discount_pct: '0',
									tax_rate: '13'
								},
								{
									product: prodBeta.id,
									quantity: '8',
									unit_price: '6',
									discount_pct: '0',
									tax_rate: '13'
								}
							]
						}
					])
				);
				yield* managerAs.approvals.decide(createReq, { decision: 'approve' });
				yield* t.run_due();

				// logisticsA handles both brands and logisticsB one
				const created = firstRow(
					(yield* admin.query.orders({
						name: 'row',
						where: { contract_remarks: { eq: 'Multi-brand SO' } }
					})).rows
				);
				expect(created.logistics_handler).toBe(logisticsAId);

				// one notice of the new order to all of logistics, and none to who made it or to the manager who approved it
				t.clock.advance('31s');
				yield* t.run_due();
				const told = (key: string) =>
					Effect.map(
						t.db.rows(Schema.Struct({ member: Schema.String }), {
							text: `SELECT member FROM sys_notification WHERE recipient #>> '{i18n,title,key}' = $1`,
							params: [key]
						}),
						(rows) => rows.map(({ member }) => member).sort()
					);
				const logistics = [logisticsA.id, logisticsB.id, logisticsC.id].sort();
				expect(yield* told('notifications.orders.created_one')).toEqual(logistics);

				// Link SO to Kingdee -> writes logisticsA's kingdee_biller_id ('777') as FBillerID (制单), not owner's ('900')
				committed(
					yield* salesAs.update.orders([
						{ target: yield* t.target('orders', created.id), set: { linked: true } }
					])
				).of('orders');
				yield* t.run_due();
				yield* t.deliver();

				expect(fixture.submissions.size).toBe(1);
				const submission = [...fixture.submissions.values()][0];
				expect(submission?.header).toMatchObject({
					FEmpID: '701',
					FDeptID: '601',
					FBillerID: '777'
				});

				// and of its going to Kingdee, which the manager had no part in: they hear of it too
				t.clock.advance('31s');
				yield* t.run_due();
				expect(yield* told('notifications.orders.sent_one')).toEqual(
					[...logistics, manager.id].sort()
				);

				// someone else takes over the logistics: Kingdee's 制单 follows in place, its 业务员 stays, and no version is made
				const handTo = (logistics_handler: Id<'sys_user'>) =>
					Effect.flatMap(t.target('orders', created.id), (target) =>
						salesAs.update.orders([{ target, set: { logistics_handler } }])
					);
				yield* managerAs.approvals.decide(held(yield* handTo(logisticsBId)), {
					decision: 'approve'
				});
				yield* t.run_due();
				yield* t.deliver();
				const notes = fixture.calls.flatMap((call) =>
					call.op === 'call' && String(call.arguments.stmt).includes('kingdee-order-notes')
						? [call.arguments]
						: []
				);
				expect(notes).toHaveLength(1);
				expect(notes[0]).toMatchObject({ biller: '778', party_order: null });
				expect(fixture.submissions.size).toBe(1);
				expect([...fixture.submissions.values()][0]?.header).toMatchObject({ FEmpID: '701' });
				// and one Kingdee does not know cannot be named on an order it holds
				expect(yield* Effect.flip(handTo(logisticsCId))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.kingdee_logistics_unbound'
				});
			})
	);

	test.effect(
		'Finance notes a customer’s ageing directly, and a credit release takes one manager’s approval and nobody else’s',
		() =>
			Effect.gen(function* () {
				const { t } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const seller = t.member(['sales'], { teams: ['sales'] });
				const finance = t.member(['finance'], { teams: ['finance'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const salesAs = yield* t.as(seller);
				const financeAs = yield* t.as(finance);
				const managerAs = yield* t.as(manager);

				// the ledger's customer: a pull leaves a party it no longer lists inactive
				const party = firstRow(
					(yield* admin.query.parties({ name: 'default', where: { external_code: { eq: '101' } } }))
						.rows
				);
				const ledger = firstRow(
					(yield* admin.query.sys_integration({
						name: 'default',
						where: { integration: { eq: 'kingdee' } },
						limit: 1
					})).rows
				);
				const instance = instance_id('kingdee', ledger);
				const order = committed(
					yield* admin.create.orders([
						{
							contract_remarks: 'Credit test SO',
							direction: 'sales',
							party: party.id,
							owner: fixtureId('sys_user', seller.id),
							currency: 'CNY',
							payment_terms: PROBE_NET30
						}
					])
				).of('orders').id;
				const releaseId = committed(
					yield* admin.create.credit_releases([
						{
							external_code: 'party:101:credit-test',
							source: instance,
							party: party.id,
							currency: 'CNY',
							source_status: 'blocked',
							deliveries: [
								{
									fid: '99001',
									bill_number: 'XOUT-CREDIT-1',
									bill_on: '2026-10-15',
									order,
									order_number: null,
									delivery: null,
									block_reasons: ['over_limit', 'overdue'],
									content_hash: 'A'.repeat(64),
									status: 'blocked',
									released_by: null,
									released_at: null
								}
							],
							delivery_amounts: [{ fid: '99001', amount: '50000.00' }],
							delivery_count: 1,
							bill_numbers: 'XOUT-CREDIT-1',
							total_amount: '50000.00',
							block_reasons: ['over_limit', 'overdue'],
							observed_at: Instant.make('2026-10-15T04:00:00.000Z')
						}
					])
				).of('credit_releases').id;
				// the salesperson reads it by its link to their order, made once it is saved
				yield* t.run_due();

				// Finance can record an AR ageing note directly without approval
				committed(
					yield* financeAs.update.credit_releases([
						{
							target: yield* t.target('credit_releases', releaseId),
							set: {
								ageing_note: 'Customer has 12d overdue INV-OLD-1; remittance confirmed for Friday'
							}
						}
					])
				).of('credit_releases');
				expect(
					firstRow(
						(yield* financeAs.query.credit_releases({
							name: 'row',
							where: { id: { eq: releaseId } }
						})).rows
					).ageing_note
				).toBe('Customer has 12d overdue INV-OLD-1; remittance confirmed for Friday');

				// Sales asks for the release
				const req = held(
					yield* salesAs.update.credit_releases([
						{
							target: yield* t.target('credit_releases', releaseId),
							set: {
								approval_status: 'approved',
								route: 'one_time',
								reason: 'Confirmed with sales rep'
							}
						}
					])
				);
				yield* Effect.flip(financeAs.approvals.decide(req, { decision: 'approve' }));
				yield* managerAs.approvals.decide(req, { decision: 'approve' });

				expect(
					firstRow(
						(yield* financeAs.query.credit_releases({
							name: 'row',
							where: { id: { eq: releaseId } }
						})).rows
					)
				).toMatchObject({ status: 'approved', approval_status: 'approved' });
			})
	);
});
