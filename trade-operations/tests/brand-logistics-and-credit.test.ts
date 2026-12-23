import { Effect, Layer, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { Instant, instance_id, PlainDate } from '@norbital-ai/fuselage';
import { committed, PROBE_NET30, workspace } from './kit.js';
import { kingdeeCatalogue, kingdeeFixture, Ledger } from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';

const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

// a Kingdee ledger of two products, each of its own brand; the credit test reads only its own order and release
const brands = Layer.effect(
	Ledger,
	Effect.gen(function* () {
		const catalogue = kingdeeCatalogue();
		const prodRows = catalogue['/products'] ?? [];
		const baseProd = prodRows[0];
		if (!baseProd || typeof baseProd !== 'object' || Array.isArray(baseProd))
			throw new Error('Expected fixture product');
		catalogue['/products'] = [
			{ ...baseProd, brand: 'BrandAlpha', brand_en: 'ALPHA' },
			{
				...baseProd,
				external_code: '302',
				source_number: 'SKU-302',
				name: 'Resin Beta',
				brand: 'BrandBeta',
				brand_en: 'BETA'
			}
		];
		const fixture = kingdeeFixture(() => catalogue);
		return { t: yield* workspace({ source: fixture.request }), fixture };
	})
);

layer(brands, { excludeTestServices: true })('brand logistics and credit', (it) => {
	it.effect(
		'auto-assigns first matched brand logistics handler, tells the whole logistics team, and writes handler biller ID as Kingdee 制单 (FBillerID)',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const seller = t.member(['sales'], { teams: ['sales'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const logisticsA = t.member(['logistics'], { teams: ['logistics'] });
				const logisticsB = t.member(['logistics'], { teams: ['logistics'] });
				const salesAs = yield* t.as(seller);
				const managerAs = yield* t.as(manager);

				const instance = fixtureId('sys_integration', 'kingdee');
				yield* admin.act({
					'sys_integration.update': [
						{ target: { id: instance }, set: { configuration: fixture.configuration() } }
					]
				});
				yield* t.pull('parties');
				yield* t.pull('products');
				yield* t.pull('settlements');

				const sellerId = fixtureId('sys_user', seller.id);
				const logisticsAId = fixtureId('sys_user', logisticsA.id);
				const logisticsBId = fixtureId('sys_user', logisticsB.id);
				// Bind salesperson employee/dept AND logisticsA's Kingdee biller ID (制单)
				committed(
					'user_profiles',
					yield* admin.act({
						'user_profiles.create': [
							{
								user_id: sellerId,
								kingdee_employee_id: '701',
								kingdee_department_id: '601',
								kingdee_biller_id: '900'
							},
							{ user_id: logisticsAId, kingdee_biller_id: '777' }
						]
					})
				);

				// Non-logistics user is refused in brand_logistics
				expect(
					yield* Effect.flip(
						managerAs.act({
							'brand_logistics.create': [{ brand: 'BrandAlpha', logistics_handler: sellerId }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.logistics_handler' });

				// Map BrandAlpha -> logisticsA, BrandBeta -> logisticsB
				committed(
					'brand_logistics',
					yield* managerAs.act({
						'brand_logistics.create': [
							{ brand: 'BrandAlpha', logistics_handler: logisticsAId },
							{ brand: 'BrandBeta', logistics_handler: logisticsBId }
						]
					})
				);

				const party = firstRow(
					(yield* admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties
						.rows
				);
				const prodAlpha = firstRow(
					(yield* admin.query({ products: { where: { external_code: { eq: '301' } } } })).products
						.rows
				);
				const prodBeta = firstRow(
					(yield* admin.query({ products: { where: { external_code: { eq: '302' } } } })).products
						.rows
				);

				// Sales creates an SO with both BrandAlpha and BrandBeta lines, without specifying logistics_handler
				const createReq = held(
					yield* salesAs.act({
						'orders.create': [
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
						]
					})
				);
				yield* managerAs.approvals.decide(createReq, { decision: 'approve' });
				yield* t.run_due();

				// Auto-selected the first matched logistics handler (logisticsA)
				const created = firstRow(
					(yield* admin.query({
						orders: { where: { contract_remarks: { eq: 'Multi-brand SO' } } }
					})).orders.rows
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
				const logistics = [logisticsA.id, logisticsB.id].sort();
				expect(yield* told('notifications.orders.created_one')).toEqual(logistics);

				// Link SO to Kingdee -> writes logisticsA's kingdee_biller_id ('777') as FBillerID (制单), not owner's ('900')
				committed(
					'orders',
					yield* salesAs.act({
						'orders.update': [{ target: yield* t.at('orders', created.id), set: { linked: true } }]
					})
				);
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
			})
	);

	it.effect(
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
					(yield* admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties
						.rows
				);
				const ledger = firstRow(
					(yield* admin.query({
						sys_integration: {
							where: { integration: { eq: 'kingdee' } },
							fields: ['integration'],
							limit: 1
						}
					})).sys_integration.rows
				);
				const instance = instance_id('kingdee', ledger);
				const order = committed(
					'orders',
					yield* admin.act({
						'orders.create': [
							{
								contract_remarks: 'Credit test SO',
								direction: 'sales',
								party: party.id,
								owner: fixtureId('sys_user', seller.id),
								currency: 'CNY',
								payment_terms: PROBE_NET30
							}
						]
					})
				);
				const releaseId = committed(
					'credit_releases',
					yield* admin.act({
						'credit_releases.create': [
							{
								external_code: 'do:99001',
								source: instance,
								delivery_fid: '99001',
								bill_number: 'XOUT-CREDIT-1',
								bill_on: PlainDate.make('2026-10-15'),
								party: party.id,
								order,
								currency: 'CNY',
								source_status: 'blocked',
								bill_amount: '50000.00',
								block_reasons: ['over_limit', 'overdue'],
								observed_at: Instant.make('2026-10-15T04:00:00.000Z')
							}
						]
					})
				);

				// Finance can record an AR ageing note directly without approval
				committed(
					'credit_releases',
					yield* financeAs.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', releaseId),
								set: {
									ageing_note: 'Customer has 12d overdue INV-OLD-1; remittance confirmed for Friday'
								}
							}
						]
					})
				);
				expect(
					firstRow(
						(yield* financeAs.query({ credit_releases: { where: { id: { eq: releaseId } } } }))
							.credit_releases.rows
					).ageing_note
				).toBe('Customer has 12d overdue INV-OLD-1; remittance confirmed for Friday');

				// Sales asks for the release
				const req = held(
					yield* salesAs.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', releaseId),
								set: {
									approval_status: 'approved',
									route: 'one_time',
									reason: 'Confirmed with sales rep'
								}
							}
						]
					})
				);
				yield* Effect.flip(financeAs.approvals.decide(req, { decision: 'approve' }));
				yield* managerAs.approvals.decide(req, { decision: 'approve' });

				expect(
					firstRow(
						(yield* financeAs.query({ credit_releases: { where: { id: { eq: releaseId } } } }))
							.credit_releases.rows
					)
				).toMatchObject({ status: 'approved', approval_status: 'approved' });
			})
	);
});
