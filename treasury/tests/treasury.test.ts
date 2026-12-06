import { Effect, Exit, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { TestWorkspace, expect, it } from '@norbital-ai/fuselage-cli/test';

/**
 * Treasury and purchasing rules: a line is drawn against a facility with its charge,
 * a bank code stays unique, a settled line cannot go back to active, a purchaser cannot touch
 * treasury's records, and the morning alert runs.
 */
it.layer(TestWorkspace.layer({ root: new URL('..', import.meta.url).pathname }))(
	'treasury',
	(it) => {
		it.effect(
			'a line is drawn against a facility with its charge, and a bank code stays unique',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const treasury = yield* t.as(t.member(['treasury']));

					const bank = yield* treasury.act({
						'bank.create': [{ code: 'BKA', name: 'Bank A' }]
					});
					const bankRow = bank.records[0];
					if (bankRow === undefined) throw new Error('Expected the created bank.');

					const duplicate = yield* Effect.exit(
						treasury.act({ 'bank.create': [{ code: 'BKA', name: 'Bank A again' }] })
					);
					expect(Exit.isFailure(duplicate)).toBe(true);

					const facility = yield* treasury.act({
						'facility.create': [
							{
								bank: Schema.decodeUnknownSync(id_of('bank'))(bankRow.id),
								name: 'Bank A trade line',
								limit: '5000000.00',
								max_tenor_days: 150
							}
						]
					});
					const facilityRow = facility.records[0];
					if (facilityRow === undefined) throw new Error('Expected the created facility.');

					const supplier = yield* treasury.act({
						'business_partner.create': [{ name: 'Acme Polymers' }]
					});
					const supplierRow = supplier.records[0];
					if (supplierRow === undefined) throw new Error('Expected the created supplier.');

					const line = yield* treasury.act({
						'drawdown.create': [
							{
								facility: Schema.decodeUnknownSync(id_of('facility'))(facilityRow.id),
								supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplierRow.id),
								product: 'if',
								status: 'active',
								bank_reference: 'IF-0001',
								amount: '250000.00',
								start_date: PlainDate.make('2026-11-01'),
								due_date: PlainDate.make('2026-12-01'),
								interest_rate_pct: '5.25',
								rate_source: 'manual',
								charges: [{ charge_type: 'commission', amount: '125.00' }]
							}
						]
					});
					expect(line.records).toHaveLength(2);
				})
		);

		it.effect('a settled line cannot go back to active', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));

				const created = yield* treasury.act({
					'drawdown.create': [{ bank_reference: 'IF-0002', amount: '1000.00', status: 'active' }]
				});
				const line = created.records[0];
				if (line === undefined) throw new Error('Expected the created line.');

				const settled = yield* treasury.act({
					'drawdown.update': [
						{
							target: {
								id: Schema.decodeUnknownSync(id_of('drawdown'))(line.id),
								revision: line.revision
							},
							set: {
								status: 'settled',
								settlement_date: PlainDate.make('2026-11-15'),
								settled_by: 'repaid'
							}
						}
					]
				});
				const afterSettle = settled.records[0];
				if (afterSettle === undefined) throw new Error('Expected the settled line.');

				const refused = yield* Effect.exit(
					treasury.act({
						'drawdown.update': [
							{
								target: {
									id: Schema.decodeUnknownSync(id_of('drawdown'))(afterSettle.id),
									revision: afterSettle.revision
								},
								set: { status: 'active' }
							}
						]
					})
				);
				expect(Exit.isFailure(refused)).toBe(true);
			})
		);

		it.effect('a purchaser cannot create a treasury line', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const purchasing = yield* t.as(t.member(['purchasing']));

				const refused = yield* Effect.exit(
					purchasing.act({
						'drawdown.create': [{ bank_reference: 'IF-0003', amount: '500.00' }]
					})
				);
				expect(Exit.isFailure(refused)).toBe(true);
			})
		);

		it.effect('a purchaser raises a purchase order with its item lines', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const purchasing = yield* t.as(t.member(['purchasing']));

				const supplier = yield* treasury.act({
					'business_partner.create': [{ name: 'Supplier Two' }]
				});
				const supplierRow = supplier.records[0];
				if (supplierRow === undefined) throw new Error('Expected the created supplier.');

				const po = yield* purchasing.act({
					'purchase_order.create': [
						{
							po_number: 'PO-2002',
							po_date: PlainDate.make('2026-11-02'),
							supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplierRow.id),
							lc_requested: true,
							lines: [
								{ item: 'Grade A natural', quantity: '18000.000', amount: '25000.00' },
								{ item: 'Grade A black', quantity: '2000.000', amount: '3000.00' }
							]
						}
					]
				});
				expect(po.records).toHaveLength(3);
			})
		);

		it.effect("a purchaser cannot read another purchaser's items or change their order", () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const owner = yield* t.as(t.member(['purchasing']));
				const other = yield* t.as(t.member(['purchasing']));
				const supplier = (yield* treasury.act({
					'business_partner.create': [{ name: 'Scope supplier' }]
				})).records[0];
				if (supplier === undefined) throw new Error('Expected supplier.');
				const order = (yield* owner.act({
					'purchase_order.create': [
						{
							po_number: 'SCOPE-001',
							po_date: PlainDate.make('2026-11-01'),
							supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplier.id),
							lines: [{ item: 'Private item', quantity: '1', amount: '100' }]
						}
					]
				})).records[0];
				if (order === undefined) throw new Error('Expected order.');
				const read = yield* other.query({ po_line: { fields: ['item'] } });
				expect(read).toMatchObject({ po_line: { rows: [] } });
				expect(
					yield* owner.query({
						po_line: {
							where: { po: { eq: Schema.decodeUnknownSync(id_of('purchase_order'))(order.id) } },
							fields: ['item']
						}
					})
				).toMatchObject({ po_line: { rows: [{ item: 'Private item' }] } });
				const file = yield* owner.upload('po_document.file', {
					name: 'scope.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF synthetic')
				});
				if (file.kind !== 'committed') throw new Error('Expected document upload.');
				const document = {
					po: Schema.decodeUnknownSync(id_of('purchase_order'))(order.id),
					kind: 'supporting' as const,
					file: file.output
				};
				const saved = (yield* owner.act({ 'po_document.create': [document] })).records[0];
				if (saved === undefined) throw new Error('Expected document.');
				expect(yield* other.query({ po_document: { fields: ['kind'] } })).toMatchObject({
					po_document: { rows: [] }
				});
				expect(
					Exit.isFailure(yield* Effect.exit(other.act({ 'po_document.create': [document] })))
				).toBe(true);
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							other.act({
								'po_document.update': [
									{
										target: {
											id: Schema.decodeUnknownSync(id_of('po_document'))(saved.id),
											revision: saved.revision
										},
										set: { kind: 'other' }
									}
								]
							})
						)
					)
				).toBe(true);
				const refused = yield* Effect.exit(
					other.act({
						'purchase_order.update': [
							{
								target: {
									id: Schema.decodeUnknownSync(id_of('purchase_order'))(order.id),
									revision: order.revision
								},
								set: { notes: 'Changed by somebody else' }
							}
						]
					})
				);
				expect(Exit.isFailure(refused)).toBe(true);
				// the issued LC is Accounts' to file; a purchaser removes only what they filed
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							owner.act({ 'po_document.create': [{ ...document, kind: 'issued_lc' as const }] })
						)
					)
				).toBe(true);
				const target = {
					id: Schema.decodeUnknownSync(id_of('po_document'))(saved.id),
					revision: saved.revision
				};
				expect(
					Exit.isFailure(yield* Effect.exit(other.act({ 'po_document.delete': [{ target }] })))
				).toBe(true);
				yield* owner.act({ 'po_document.delete': [{ target }] });
				expect(yield* owner.query({ po_document: { fields: ['kind'] } })).toMatchObject({
					po_document: { rows: [] }
				});
				const lc = yield* treasury.upload('po_document.file', {
					name: 'issued-lc.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF synthetic issued LC')
				});
				if (lc.kind !== 'committed') throw new Error('Expected issued LC file.');
				const issued = (yield* treasury.act({
					'po_document.create': [{ ...document, kind: 'issued_lc', file: lc.output }]
				})).records[0];
				if (issued === undefined) throw new Error('Expected issued LC record.');
				const issuedTarget = {
					id: Schema.decodeUnknownSync(id_of('po_document'))(issued.id),
					revision: issued.revision
				};
				expect(
					Exit.isFailure(
						yield* Effect.exit(
							owner.act({
								'po_document.update': [{ target: issuedTarget, set: { kind: 'supporting' } }]
							})
						)
					)
				).toBe(true);
				expect(yield* owner.query({ po_document: { fields: ['kind'] } })).toMatchObject({
					po_document: { rows: [{ kind: 'issued_lc' }] }
				});
			})
		);

		it.effect('ledger figures cannot be written directly by Treasury or Purchasing', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const purchasing = yield* t.as(t.member(['purchasing']));
				for (const caller of [treasury, purchasing]) {
					expect(
						Exit.isFailure(
							yield* Effect.exit(
								caller.act({
									'month_end.create': [
										{
											month: PlainDate.make('2026-10-01'),
											is_locked: true,
											bank_borrowings: '1250000'
										}
									]
								})
							)
						)
					).toBe(true);
				}
			})
		);

		it.effect('the morning alert runs without failing', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				t.clock.set('2026-11-15T00:00:00Z');
				const { failed } = yield* t.run_due();
				expect(failed).toEqual([]);
			})
		);
	}
);
