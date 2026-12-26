import { Effect, Exit, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import { TestWorkspace, expect, it } from '@norbital-ai/fuselage-cli/test';

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		now: '2026-11-14T23:00:00Z'
	})
)('treasury', (it) => {
	it.effect(
		'a line is drawn against a facility with its charge, a bank code stays unique, and non-positive FX rates are refused',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));

				const bank = yield* treasury.create.bank([{ code: 'BKA', name: 'Bank A' }]);
				const bankRow = bank.records[0];
				if (bankRow === undefined) throw new Error('Expected the created bank.');

				const duplicate = yield* Effect.exit(
					treasury.create.bank([{ code: 'BKA', name: 'Bank A again' }])
				);
				expect(Exit.isFailure(duplicate)).toBe(true);

				for (const badRate of ['0', '-0.5']) {
					expect(
						Exit.isFailure(
							yield* Effect.exit(
								treasury.create.fx_rate([
									{
										currency: 'SGD',
										rate_date: PlainDate.make('2026-11-01'),
										usd_per_unit: badRate
									}
								])
							)
						)
					).toBe(true);
				}

				const facility = yield* treasury.create.facility([
					{
						bank: Schema.decodeUnknownSync(id_of('bank'))(bankRow.id),
						name: 'Bank A trade line',
						limit: '5000000.00',
						max_tenor_days: 150
					}
				]);
				const facilityRow = facility.records[0];
				if (facilityRow === undefined) throw new Error('Expected the created facility.');

				const supplier = yield* treasury.create.business_partner([{ name: 'Acme Polymers' }]);
				const supplierRow = supplier.records[0];
				if (supplierRow === undefined) throw new Error('Expected the created supplier.');

				const line = yield* treasury.create.drawdown([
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
				]);
				expect(line.records).toHaveLength(2);
			})
	);

	it.effect(
		'treasury cannot bypass advice approval via direct drawdown.update, and a settled line stays sealed',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const treasury = yield* t.as(t.member(['treasury']));

				const applied = (yield* treasury.create.drawdown([
					{ bank_reference: 'IF-BYPASS', amount: '1000.00', status: 'applied' }
				])).records[0];
				if (applied === undefined) throw new Error('Expected applied line.');
				const appliedId = Schema.decodeUnknownSync(id_of('drawdown'))(applied.id);

				expect(
					yield* Effect.flip(
						treasury.update.drawdown([
							{ target: { id: appliedId, revision: applied.revision }, set: { status: 'active' } }
						])
					)
				).toBeInstanceOf(ActRefused);

				const active = (yield* treasury.create.drawdown([
					{ bank_reference: 'IF-0002', amount: '1000.00', status: 'active' }
				])).records[0];
				if (active === undefined) throw new Error('Expected active line.');
				const activeId = Schema.decodeUnknownSync(id_of('drawdown'))(active.id);

				expect(
					yield* Effect.flip(
						treasury.update.drawdown([
							{
								target: { id: activeId, revision: active.revision },
								set: { status: 'settled' }
							}
						])
					)
				).toBeInstanceOf(ActRefused);

				const settled = (yield* admin.update.drawdown([
					{
						target: { id: activeId, revision: active.revision },
						set: {
							status: 'settled',
							settlement_date: PlainDate.make('2026-11-15'),
							settled_by: 'repaid'
						}
					}
				])).records[0];
				if (settled === undefined) throw new Error('Expected settled line.');

				expect(
					Exit.isFailure(
						yield* Effect.exit(
							admin.update.drawdown([
								{
									target: { id: activeId, revision: settled.revision },
									set: { status: 'active' }
								}
							])
						)
					)
				).toBe(true);
			})
	);

	it.effect('a purchaser cannot create a treasury line', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const purchasing = yield* t.as(t.member(['purchasing']));

			const refused = yield* Effect.exit(
				purchasing.create.drawdown([{ bank_reference: 'IF-0003', amount: '500.00' }])
			);
			expect(Exit.isFailure(refused)).toBe(true);
		})
	);

	it.effect('a purchaser raises a purchase order with its item lines', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const treasury = yield* t.as(t.member(['treasury']));
			const purchasing = yield* t.as(t.member(['purchasing']));

			const supplier = yield* treasury.create.business_partner([{ name: 'Supplier Two' }]);
			const supplierRow = supplier.records[0];
			if (supplierRow === undefined) throw new Error('Expected the created supplier.');

			const po = yield* purchasing.create.purchase_order([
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
			]);
			expect(po.records).toHaveLength(3);
		})
	);

	it.effect('letter_of_offer review dates converge across out-of-order saves and deletes', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const treasury = yield* t.as(t.member(['treasury']));
			const bank = (yield* treasury.create.bank([{ code: 'REV', name: 'Review Bank' }])).records[0];
			if (bank === undefined) throw new Error('Expected bank.');
			const bankId = Schema.decodeUnknownSync(id_of('bank'))(bank.id);
			const fac = (yield* treasury.create.facility([
				{ bank: bankId, name: 'Review Facility', limit: '1000000' }
			])).records[0];
			if (fac === undefined) throw new Error('Expected facility.');
			const facId = Schema.decodeUnknownSync(id_of('facility'))(fac.id);
			const readReview = () =>
				treasury.query.facility({ name: 'row', where: { id: { eq: facId } }, limit: 1 });

			const newer = (yield* treasury.create.letter_of_offer([
				{
					bank: bankId,
					facility: facId,
					title: '2027 Renewal',
					next_review_date: PlainDate.make('2027-06-30')
				}
			])).records[0];
			if (newer === undefined) throw new Error('Expected newer letter.');
			expect(yield* readReview()).toMatchObject({
				rows: [{ review_date: '2027-06-30' }]
			});

			yield* treasury.create.letter_of_offer([
				{
					bank: bankId,
					facility: facId,
					title: '2026 Historical Offer',
					next_review_date: PlainDate.make('2026-12-31')
				}
			]);
			expect(yield* readReview()).toMatchObject({
				rows: [{ review_date: '2027-06-30' }]
			});

			yield* treasury.delete.letter_of_offer([
				{
					target: {
						id: Schema.decodeUnknownSync(id_of('letter_of_offer'))(newer.id),
						revision: newer.revision
					}
				}
			]);
			expect(yield* readReview()).toMatchObject({
				rows: [{ review_date: '2026-12-31' }]
			});
		})
	);

	it.effect(
		'facility_form converges purchase_order.lc_requested and isolates purchasers across forms and attachments',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const owner = yield* t.as(t.member(['purchasing']));
				const other = yield* t.as(t.member(['purchasing']));

				const supplier = (yield* treasury.create.business_partner([{ name: 'Form Supplier' }]))
					.records[0];
				if (supplier === undefined) throw new Error('Expected supplier.');
				const po = (yield* owner.create.purchase_order([
					{
						po_number: 'PO-LC-CONV',
						po_date: PlainDate.make('2026-11-01'),
						supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplier.id),
						lines: [{ item: 'Resin', quantity: '10', amount: '1000' }]
					}
				])).records[0];
				if (po === undefined) throw new Error('Expected PO.');
				const poId = Schema.decodeUnknownSync(id_of('purchase_order'))(po.id);

				const file = yield* owner.upload('facility_attachment.file', {
					name: 'private-form.pdf',
					mime: 'application/pdf',
					bytes: new TextEncoder().encode('%PDF-1.7 private')
				});
				if (file.kind !== 'committed') throw new Error('Expected attachment upload.');

				const form = (yield* owner.create.facility_form([
					{
						purchase_order: poId,
						po_number: 'PO-LC-CONV',
						facility_required: 'lc',
						attachments: [{ kind: 'purchase_order', file: file.output }]
					}
				])).records[0];
				if (form === undefined) throw new Error('Expected form.');
				const formId = Schema.decodeUnknownSync(id_of('facility_form'))(form.id);

				expect(
					yield* owner.query.purchase_order({ name: 'row', where: { id: { eq: poId } } })
				).toMatchObject({ rows: [{ lc_requested: true }] });

				expect(
					yield* Effect.all(
						{
							facility_form: other.query.facility_form({
								name: 'row',
								where: { id: { eq: formId } }
							}),
							facility_attachment: other.query.facility_attachment({
								name: 'row',
								where: { form: { eq: formId } }
							})
						},
						{ concurrency: 'unbounded' }
					)
				).toMatchObject({
					facility_form: { rows: [] },
					facility_attachment: { rows: [] }
				});
				expect(
					yield* Effect.flip(
						other.update.facility_form([
							{ target: { id: formId, revision: form.revision }, set: { remarks: 'tamper' } }
						])
					)
				).toBeInstanceOf(ActRefused);
				expect(
					yield* Effect.flip(other.run('facility_form_read', { form: [formId] }, Schema.Unknown))
				).toBeInstanceOf(ActRefused);

				yield* owner.update.facility_form([
					{
						target: { id: formId, revision: form.revision },
						set: { facility_required: 'tt' }
					}
				]);
				expect(
					yield* owner.query.purchase_order({ name: 'row', where: { id: { eq: poId } } })
				).toMatchObject({ rows: [{ lc_requested: false }] });
			})
	);

	it.effect("a purchaser cannot read another purchaser's items or change their order", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const treasury = yield* t.as(t.member(['treasury']));
			const owner = yield* t.as(t.member(['purchasing']));
			const other = yield* t.as(t.member(['purchasing']));
			const supplier = (yield* treasury.create.business_partner([{ name: 'Scope supplier' }]))
				.records[0];
			if (supplier === undefined) throw new Error('Expected supplier.');
			const order = (yield* owner.create.purchase_order([
				{
					po_number: 'SCOPE-001',
					po_date: PlainDate.make('2026-11-01'),
					supplier: Schema.decodeUnknownSync(id_of('business_partner'))(supplier.id),
					lines: [{ item: 'Private item', quantity: '1', amount: '100' }]
				}
			])).records[0];
			if (order === undefined) throw new Error('Expected order.');
			const read = yield* other.query.po_line({ name: 'default' });
			expect(read).toMatchObject({ rows: [] });
			expect(
				yield* owner.query.po_line({
					name: 'default',
					where: { po: { eq: Schema.decodeUnknownSync(id_of('purchase_order'))(order.id) } }
				})
			).toMatchObject({ rows: [{ item: 'Private item' }] });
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
			const saved = (yield* owner.create.po_document([document])).records[0];
			if (saved === undefined) throw new Error('Expected document.');
			expect(yield* other.query.po_document({ name: 'row' })).toMatchObject({ rows: [] });
			expect(Exit.isFailure(yield* Effect.exit(other.create.po_document([document])))).toBe(true);
			expect(
				Exit.isFailure(
					yield* Effect.exit(
						other.update.po_document([
							{
								target: {
									id: Schema.decodeUnknownSync(id_of('po_document'))(saved.id),
									revision: saved.revision
								},
								set: { kind: 'other' }
							}
						])
					)
				)
			).toBe(true);
			const refused = yield* Effect.exit(
				other.update.purchase_order([
					{
						target: {
							id: Schema.decodeUnknownSync(id_of('purchase_order'))(order.id),
							revision: order.revision
						},
						set: { notes: 'Changed by somebody else' }
					}
				])
			);
			expect(Exit.isFailure(refused)).toBe(true);
			expect(
				Exit.isFailure(
					yield* Effect.exit(
						owner.create.po_document([{ ...document, kind: 'issued_lc' as const }])
					)
				)
			).toBe(true);
			const target = {
				id: Schema.decodeUnknownSync(id_of('po_document'))(saved.id),
				revision: saved.revision
			};
			expect(Exit.isFailure(yield* Effect.exit(other.delete.po_document([{ target }])))).toBe(true);
			yield* owner.delete.po_document([{ target }]);
			expect(yield* owner.query.po_document({ name: 'row' })).toMatchObject({ rows: [] });
			const lc = yield* treasury.upload('po_document.file', {
				name: 'issued-lc.pdf',
				mime: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF synthetic issued LC')
			});
			if (lc.kind !== 'committed') throw new Error('Expected issued LC file.');
			const issued = (yield* treasury.create.po_document([
				{ ...document, kind: 'issued_lc', file: lc.output }
			])).records[0];
			if (issued === undefined) throw new Error('Expected issued LC record.');
			const issuedTarget = {
				id: Schema.decodeUnknownSync(id_of('po_document'))(issued.id),
				revision: issued.revision
			};
			expect(
				Exit.isFailure(
					yield* Effect.exit(
						owner.update.po_document([{ target: issuedTarget, set: { kind: 'supporting' } }])
					)
				)
			).toBe(true);
			expect(yield* owner.query.po_document({ name: 'row' })).toMatchObject({
				rows: [{ kind: 'issued_lc' }]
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
							caller.create.month_end([
								{
									month: PlainDate.make('2026-10-01'),
									is_locked: true,
									bank_borrowings: '1250000'
								}
							])
						)
					)
				).toBe(true);
			}
		})
	);
});
