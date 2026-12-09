import { Effect, Schema } from 'effect';
import { TestWorkspace, expect, it } from '@norbital-ai/fuselage-cli/test';

const FileImportOutput = Schema.Struct({
	applied: Schema.Boolean,
	created: Schema.optionalKey(Schema.Number),
	findings: Schema.Array(
		Schema.Struct({
			at: Schema.Number,
			field: Schema.optionalKey(Schema.String),
			message: Schema.String,
			severity: Schema.String
		})
	)
});

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		now: '2026-11-16T02:00:00.000Z'
	})
)('purchase order CSV bulk import', (it) => {
	it.effect(
		'validates supplier aliases and payment days, refusing bad files and importing good ones',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury']));
				const purchasing = yield* t.as(t.member(['purchasing']));

				const supplierRes = yield* treasury.act({
					'business_partner.create': [
						{ name: 'Synthetic Polymers Ltd', aliases: ['SynPoly'], role: 'supplier' }
					]
				});
				const supplierId = supplierRes.records[0]?.id;
				if (supplierId === undefined) throw new Error('Expected supplier.');

				// Bad CSV: Wednesday payment_date (2026-11-25) and unknown supplier -> refused atomically
				const badCsv = [
					'po_number,po_date,supplier,currency,payment_date,lc_requested',
					'PO-BAD-1,2026-11-16,SynPoly,USD,2026-11-25,false',
					'PO-BAD-2,2026-11-16,Missing Partner,USD,2026-11-27,true'
				].join('\n');
				const badUp = yield* purchasing.upload('purchase_order.$import.import', {
					name: 'bad-pos.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode(badCsv)
				});
				if (badUp.kind !== 'committed') throw new Error('Expected bad CSV upload.');
				const badImp = yield* purchasing.sync_control('purchase_order', 'import', {
					mode: 'import',
					file: badUp.output.id
				});
				if (badImp.kind !== 'committed') throw new Error('Expected bad CSV import run.');
				yield* t.run_due();
				const badRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
					text: 'SELECT output FROM sys_run WHERE id = $1',
					params: [badImp.output.id]
				});
				expect(badRun[0]?.output.applied).toBe(false);
				expect(badRun[0]?.output.findings.map((f) => f.field)).toEqual([
					'payment_date',
					'supplier'
				]);

				// Good CSV: supplier matched by name and by alias, Tuesday (urgent) and Friday payment dates
				const goodCsv = [
					'po_number,po_date,supplier,salesperson,currency,ship_to_country,lc_requested,payment_date,notes',
					'PO-BULK-001,2026-11-16,Synthetic Polymers Ltd,Alice,USD,Vietnam,false,2026-11-24,Urgent lot',
					'PO-BULK-002,2026-11-16,synpoly,Bob,EUR,Malaysia,true,2026-11-27,LC shipment'
				].join('\n');
				const goodUp = yield* purchasing.upload('purchase_order.$import.import', {
					name: 'good-pos.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode(goodCsv)
				});
				if (goodUp.kind !== 'committed') throw new Error('Expected good CSV upload.');
				const goodImp = yield* purchasing.sync_control('purchase_order', 'import', {
					mode: 'import',
					file: goodUp.output.id
				});
				if (goodImp.kind !== 'committed') throw new Error('Expected good CSV import run.');
				yield* t.run_due();

				const goodRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
					text: 'SELECT output FROM sys_run WHERE id = $1',
					params: [goodImp.output.id]
				});
				expect(goodRun[0]?.output.applied).toBe(true);
				expect(goodRun[0]?.output.findings).toEqual([]);

				const imported = yield* purchasing.query({
					purchase_order: {
						where: { po_number: { in: ['PO-BULK-001', 'PO-BULK-002'] } },
						fields: [
							'po_number',
							'supplier',
							'currency',
							'lc_requested',
							'payment_date',
							'ship_to_country'
						],
						order_by: { po_number: 'asc' }
					}
				});
				expect(imported).toMatchObject({
					purchase_order: {
						rows: [
							{
								po_number: 'PO-BULK-001',
								supplier: supplierId,
								currency: 'USD',
								lc_requested: false,
								payment_date: '2026-11-24',
								ship_to_country: 'Vietnam'
							},
							{
								po_number: 'PO-BULK-002',
								supplier: supplierId,
								currency: 'EUR',
								lc_requested: true,
								payment_date: '2026-11-27',
								ship_to_country: 'Malaysia'
							}
						]
					}
				});

				// Re-importing an existing PO number is refused cleanly
				const dupUp = yield* purchasing.upload('purchase_order.$import.import', {
					name: 'dup-po.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode('po_number,currency\nPO-BULK-001,USD\n')
				});
				if (dupUp.kind !== 'committed') throw new Error('Expected duplicate CSV upload.');
				const dupImp = yield* purchasing.sync_control('purchase_order', 'import', {
					mode: 'import',
					file: dupUp.output.id
				});
				if (dupImp.kind !== 'committed') throw new Error('Expected duplicate CSV import run.');
				yield* t.run_due();
				const dupRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
					text: 'SELECT output FROM sys_run WHERE id = $1',
					params: [dupImp.output.id]
				});
				expect(dupRun[0]?.output.applied).toBe(false);
				expect(dupRun[0]?.output.findings[0]?.field).toBe('po_number');
			})
	);
});
