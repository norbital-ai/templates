import { expect, layer } from '@effect/vitest';
import { Effect } from 'effect';
import type { Json } from '@norbital-ai/fuselage';
import {
	Ledger,
	kingdeeCatalogue,
	kingdeeFixture,
	ledger,
	type KingdeeRecords
} from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

/** One master's contact columns as the `contacts` projection reads them: a customer's, or a supplier's. */
const master = (
	external_code: string,
	side: 'customer' | 'supplier',
	contact: { name: string | null; mobile?: string; phone?: string; email?: string }
): Json => ({
	external_code,
	item_class: side === 'customer' ? 1 : 8,
	customer_contact: side === 'customer' ? contact.name : null,
	customer_mobile: side === 'customer' ? (contact.mobile ?? null) : null,
	customer_phone: side === 'customer' ? (contact.phone ?? null) : null,
	customer_email: side === 'customer' ? (contact.email ?? null) : null,
	supplier_contact: side === 'supplier' ? contact.name : null,
	supplier_mobile: side === 'supplier' ? (contact.mobile ?? null) : null,
	supplier_phone: side === 'supplier' ? (contact.phone ?? null) : null,
	supplier_email: side === 'supplier' ? (contact.email ?? null) : null
});

/** The masters Kingdee holds now: each test sets its own catalogue before it reads. */
let catalogue: () => KingdeeRecords = kingdeeCatalogue;
const masters = ledger({ fixture: () => kingdeeFixture(() => catalogue()) });

// One workspace and one scripted Kingdee: each test reads its own catalogue's masters
layer(masters, { excludeTestServices: true })('Kingdee masters', (it) => {
	it.effect(
		"a Kingdee master's contact is its party's primary contact; local contacts sit beside it",
		() =>
			Effect.gen(function* () {
				let contacts: Json[] = [
					master('101', 'customer', {
						name: '王经理',
						mobile: '13800000000',
						phone: '021-55550000',
						email: 'wang@example.com'
					}),
					master('201', 'supplier', { name: '李工', phone: '0532-5550000' })
				];
				const { t, fixture } = yield* Ledger;
				catalogue = () => ({ ...kingdeeCatalogue(), '/contacts': contacts });
				const as = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				yield* as.act({
					'sys_integration.update': [
						{ target: { id: instance }, set: { configuration: fixture.configuration() } }
					]
				});
				yield* t.pull('parties');
				yield* t.pull('contacts');
				const partyOf = (code: string) =>
					as
						.query({
							parties: {
								where: { source: { eq: instance }, external_code: { eq: code } },
								limit: 1
							}
						})
						.pipe(Effect.map(({ parties }) => firstRow(parties.rows).id));
				const customer = yield* partyOf('101');
				const supplier = yield* partyOf('201');
				committed(
					yield* as.act({ 'contacts.create': [{ party: customer, name: 'Local buyer' }] })
				).of('contacts');
				const read = (party: typeof customer) =>
					as
						.query({
							contacts: {
								where: { party: { eq: party } },
								fields: ['name', 'phone', 'email', 'primary'],
								order_by: [{ primary: 'desc' }, { name: 'asc' }]
							}
						})
						.pipe(Effect.map(({ contacts }) => contacts.rows));
				// a mobile is preferred to the landline
				expect(yield* read(customer)).toMatchObject([
					{ name: '王经理', phone: '13800000000', email: 'wang@example.com', primary: true },
					{ name: 'Local buyer', primary: false }
				]);
				expect(yield* read(supplier)).toMatchObject([
					{ name: '李工', phone: '0532-5550000', email: null, primary: true }
				]);
				// a change in Kingdee follows; a contact blanked there leaves, the local one stays
				contacts = [
					master('101', 'customer', { name: null }),
					master('201', 'supplier', {
						name: '李工',
						phone: '0532-5550000',
						email: 'li@example.com'
					})
				];
				yield* t.pull('contacts');
				expect(yield* read(customer)).toMatchObject([{ name: 'Local buyer', primary: false }]);
				expect(yield* read(supplier)).toMatchObject([{ name: '李工', email: 'li@example.com' }]);
			})
	);

	it.effect("Kingdee's settlement methods mirror read-only, and a deleted one goes inactive", () =>
		Effect.gen(function* () {
			const method = (deleted: 0 | 1): Json[] => [
				{ external_code: '1', code: 'PROBE-NET30', name: '月结30天', deleted: 0 },
				{ external_code: '7', code: 'JF17', name: '月结30天收180天承兑汇票', deleted }
			];
			let settlements = method(0);
			const { t, fixture } = yield* Ledger;
			catalogue = () => ({ ...kingdeeCatalogue(), '/settlements': settlements });
			const as = yield* t.as(t.admin);
			const instance = fixtureId('sys_integration', 'kingdee');
			yield* as.act({
				'sys_integration.update': [
					{ target: { id: instance }, set: { configuration: fixture.configuration() } }
				]
			});
			yield* t.pull('settlements');
			const read = () =>
				as
					.query({
						settlements: {
							where: { source: { eq: instance }, code: { in: ['PROBE-NET30', 'JF17'] } },
							fields: ['code', 'name', 'active'],
							order_by: { code: 'asc' }
						}
					})
					.pipe(Effect.map(({ settlements }) => settlements.rows));
			// the test pack's PROBE-NET30 row is the same method: the read keeps its identity and takes Kingdee's name
			expect(yield* read()).toMatchObject([
				{ code: 'JF17', name: '月结30天收180天承兑汇票', active: true },
				{ id: fixtureId('settlements', '019b76dc-3a58-7000-91cb-3a64f6ffefe1'), name: '月结30天' }
			]);
			settlements = method(1);
			yield* t.pull('settlements');
			expect(yield* read()).toMatchObject([{ code: 'JF17', active: false }, { active: true }]);
		})
	);

	it.effect(
		'Kingdee mirrors a party’s phone, its mobile where it has no other, and product category while local related_party belongs to finance and survives re-sync',
		() =>
			Effect.gen(function* () {
				let mobile = '13800000000';
				let category: string | null = 'Polymers';
				const { t, fixture } = yield* Ledger;
				catalogue = () => {
					const base = kingdeeCatalogue();
					return {
						...base,
						'/parties': (base['/parties'] ?? []).map((row) =>
							typeof row === 'object' && row !== null && 'item_class' in row && row.item_class === 1
								? { ...row, customer_mobile: mobile }
								: row
						),
						'/products': (base['/products'] ?? []).map((row) =>
							typeof row === 'object' && row !== null && 'external_code' in row
								? { ...row, category }
								: row
						)
					};
				};
				const as = yield* t.as(t.admin);
				const finance = yield* t.as(t.member(['finance']));
				const sales = yield* t.as(t.member(['sales']));
				const procurement = yield* t.as(t.member(['procurement']));
				const manager = yield* t.as(t.member(['manager']));
				const instance = fixtureId('sys_integration', 'kingdee');
				yield* as.act({
					'sys_integration.update': [
						{ target: { id: instance }, set: { configuration: fixture.configuration() } }
					]
				});
				yield* t.pull('parties');
				yield* t.pull('products');

				const readParty = (code: string) =>
					as
						.query({
							parties: {
								where: { source: { eq: instance }, external_code: { eq: code } },
								fields: ['name', 'phone', 'related_party'],
								limit: 1
							}
						})
						.pipe(Effect.map(({ parties }) => firstRow(parties.rows)));
				const readProduct = () =>
					as
						.query({
							products: {
								where: { source: { eq: instance }, external_code: { eq: '301' } },
								fields: ['name', 'category'],
								limit: 1
							}
						})
						.pipe(Effect.map(({ products }) => firstRow(products.rows)));

				const customer = yield* readParty('101');
				const supplier = yield* readParty('201');
				expect(customer).toMatchObject({ phone: '13800000000', related_party: false });
				expect(supplier).toMatchObject({ phone: null, related_party: false });
				expect(yield* readProduct()).toMatchObject({ category: 'Polymers' });

				// Finance marks supplier as a related party, but cannot touch Kingdee-mirrored fields.
				committed(
					yield* finance.act({
						'parties.update': [
							{ target: yield* t.target('parties', supplier.id), set: { related_party: true } }
						]
					})
				).of('parties');
				expect(yield* readParty('201')).toMatchObject({ related_party: true });
				expect(
					yield* Effect.flip(
						finance.act({
							'parties.update': [
								{ target: yield* t.target('parties', customer.id), set: { name: 'Edited' } }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Non-finance roles cannot change related_party.
				for (const actor of [sales, procurement, manager]) {
					expect(
						yield* Effect.flip(
							actor.act({
								'parties.update': [
									{ target: yield* t.target('parties', customer.id), set: { related_party: true } }
								]
							})
						)
					).toMatchObject({ _tag: 'ActRefused' });
				}

				// Re-syncing Kingdee updates the phone and clears '*' category while preserving local related_party.
				mobile = '13900000000';
				category = '*';
				yield* t.pull('parties');
				yield* t.pull('products');
				expect(yield* readParty('101')).toMatchObject({
					phone: '13900000000',
					related_party: false
				});
				expect(yield* readParty('201')).toMatchObject({ related_party: true });
				expect(yield* readProduct()).toMatchObject({ category: null });
			})
	);

	it.effect('Kingdee mirrors warehouse address from t_Stock.FAddress and updates on re-sync', () =>
		Effect.gen(function* () {
			let address: string | null = 'No. 88 Logistics Park Road';
			const { t, fixture } = yield* Ledger;
			catalogue = () => {
				const base = kingdeeCatalogue();
				return {
					...base,
					'/warehouses': (base['/warehouses'] ?? []).map((row) =>
						typeof row === 'object' && row !== null ? { ...row, address } : row
					)
				};
			};
			const as = yield* t.as(t.admin);
			const instance = fixtureId('sys_integration', 'kingdee');
			yield* as.act({
				'sys_integration.update': [
					{ target: { id: instance }, set: { configuration: fixture.configuration() } }
				]
			});
			yield* t.pull('warehouses');
			const readWarehouse = () =>
				as
					.query({
						warehouses: {
							where: { source: { eq: instance }, external_code: { eq: '502' } },
							fields: ['name', 'address'],
							limit: 1
						}
					})
					.pipe(Effect.map(({ warehouses }) => firstRow(warehouses.rows)));
			expect(yield* readWarehouse()).toMatchObject({ address: 'No. 88 Logistics Park Road' });
			address = '   ';
			yield* t.pull('warehouses');
			expect(yield* readWarehouse()).toMatchObject({ address: null });
		})
	);
});
