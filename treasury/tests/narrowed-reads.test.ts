import { Effect, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import {
	JobResult,
	TestWorkspace,
	expect,
	it,
	runAutomation
} from '@norbital-ai/fuselage-cli/test';
import { attentionRead } from '../src/lib/attention.js';
import { rateDates, ratesRead, usdPerUnit } from '../src/lib/treasury.js';

/**
 * Reads narrowed to what they decide on, with synthetic figures: a person's PO reading reaches only the orders they may
 * change, a day's rates are each currency's latest on or before it, and the attention list reads only the orders and
 * forms that need attention.
 */
/** A read's answer for one root, decoded to the fields an assertion uses. */
const rows = <S extends Schema.Top>(row: S) => Schema.Struct({ rows: Schema.Array(row) });
const isCurrency = (code: string): code is Uppercase<string> => /^[A-Z]{3}$/.test(code);
const first = <R>(records: readonly R[]) => {
	const row = records[0];
	if (row === undefined) throw new Error('Expected a created row.');
	return row;
};

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		now: '2026-03-10T02:00:00.000Z'
	})
)('narrowed reads', (it) => {
	it.effect('a purchaser reads only their own orders until invoiced; Treasury reads any', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const buyer = t.member(['purchasing'], { teams: ['purchasing'] });
			const owner = yield* t.as(buyer);
			const other = yield* t.as(t.member(['purchasing'], { teams: ['purchasing'] }));
			// a purchaser whose team also reads every order, though it changes only its own
			const colleague = t.member(['purchasing', 'viewer'], { teams: ['purchasing_readers'] });
			const reader = yield* t.as(colleague);
			const treasury = yield* t.as(t.member(['treasury'], { teams: ['treasury'] }));
			const order = first(
				(yield* owner.act({ 'purchase_order.create': [{ po_number: 'PO-OWN-1' }] })).records
			);
			const po = Schema.decodeUnknownSync(id_of('purchase_order'))(order.id);
			const read = (who: typeof owner) =>
				runAutomation(t, who.run('purchase_order_read', { po: [po] }, JobResult));
			// another purchaser cannot even name the order; one who reads it is refused by the run itself
			expect(
				yield* Effect.flip(other.run('purchase_order_read', { po: [po] }, JobResult))
			).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* read(reader)).toMatchObject({ state: 'failed', error: { code: 'refused' } });
			expect(yield* read(owner)).toMatchObject({ state: 'succeeded' });
			expect(yield* read(treasury)).toMatchObject({ state: 'succeeded' });
			// an administrator keeps every order; an envoy's direct message reads as the member it speaks for, and in a
			// group it speaks for nobody (the desk itself reads every order, so the run is what refuses it)
			expect(yield* read(admin)).toMatchObject({ state: 'succeeded' });
			const desk = (speaksFor: typeof buyer, how: 'direct' | 'group') =>
				t.as({
					actor: {
						kind: 'envoy',
						envoy: 'desk',
						instance: 'wa',
						sender: '+6590000001',
						member: speaksFor.id,
						...(how === 'direct' && speaksFor.actor.kind === 'member'
							? { linked: speaksFor.actor }
							: {})
					},
					policies: ['purchasing', 'viewer'],
					admin: false
				});
			expect(yield* read(yield* desk(buyer, 'direct'))).toMatchObject({ state: 'succeeded' });
			expect(yield* read(yield* desk(colleague, 'direct'))).toMatchObject({
				state: 'failed',
				error: { code: 'refused' }
			});
			expect(yield* read(yield* desk(buyer, 'group'))).toMatchObject({
				state: 'failed',
				error: { code: 'refused' }
			});
			// an invoice makes the order Accounts': its purchaser's reading is refused, Treasury's still runs
			yield* admin.act({
				'purchase_order.update': [
					{
						target: { id: po, revision: order.revision },
						set: {
							invoices: {
								create: [
									{
										invoice_number: 'INV-OWN-1',
										invoice_date: PlainDate.make('2026-03-02'),
										amount: '10'
									}
								]
							}
						}
					}
				]
			});
			expect(yield* read(owner)).toMatchObject({ state: 'failed', error: { code: 'refused' } });
			expect(yield* read(treasury)).toMatchObject({ state: 'succeeded' });
			// a reading nobody started is not asked whose order it is: a filed PO document queues one, and it gets as far as
			// reading the file (this host reads none)
			const file = yield* owner.upload('po_document.file', {
				name: 'po.pdf',
				mime: 'application/pdf',
				bytes: new Uint8Array([1])
			});
			if (file.kind !== 'committed') throw new Error(file.kind);
			yield* owner.act({
				'po_document.create': [{ po, kind: 'purchase_order', file: file.output }]
			});
			expect((yield* Effect.flip(t.run_due())).runs).toMatchObject([
				{ automation: 'purchase_order_read', error: 'the host provides no ingest' }
			]);
		})
	);

	it.effect("a day's rates are each currency's latest on or before it", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'fx_rate.create': [
					{ currency: 'SGD', rate_date: PlainDate.make('2026-01-30'), usd_per_unit: '0.70' },
					{ currency: 'SGD', rate_date: PlainDate.make('2026-02-27'), usd_per_unit: '0.75' },
					{ currency: 'SGD', rate_date: PlainDate.make('2026-03-02'), usd_per_unit: '0.80' },
					{ currency: 'EUR', rate_date: PlainDate.make('2026-01-15'), usd_per_unit: '1.10' },
					{ currency: 'JPY', rate_date: PlainDate.make('2026-03-03'), usd_per_unit: '0.0067' }
				]
			});
			const day = PlainDate.make('2026-02-28');
			const Latest = Schema.Struct({
				fx_rate: rows(
					Schema.Struct({
						key: Schema.Struct({ currency: Schema.String }),
						count: Schema.Number,
						max: Schema.Struct({ rate_date: Schema.String })
					})
				)
			});
			const found = Schema.decodeUnknownSync(Latest)(
				yield* admin.query({ fx_rate: rateDates(day) })
			).fx_rate.rows.flatMap((r) =>
				isCurrency(r.key.currency)
					? [
							{
								key: { currency: r.key.currency },
								count: r.count,
								max: { rate_date: PlainDate.unsafe(r.max.rate_date) }
							}
						]
					: []
			);
			const Rates = Schema.Struct({
				fx_rate: rows(
					Schema.Struct({
						currency: Schema.String,
						rate_date: Schema.String,
						usd_per_unit: Schema.String
					})
				)
			});
			const ratesOf = (read: ReturnType<typeof ratesRead>) =>
				read === null
					? Effect.succeed([])
					: admin
							.query({ fx_rate: read })
							.pipe(Effect.map((answer) => Schema.decodeUnknownSync(Rates)(answer).fx_rate.rows));
			const rates = yield* ratesOf(ratesRead(found));
			expect(rates.map((r) => `${r.currency} ${r.rate_date}`).sort()).toEqual([
				'EUR 2026-01-15',
				'SGD 2026-02-27'
			]);
			expect(usdPerUnit('SGD', day, rates)).toBe('0.75');
			// a window adds every later rate of its currencies
			const later = yield* ratesOf(ratesRead(found, { day, currencies: ['SGD'] }));
			expect(later.map((r) => `${r.currency} ${r.rate_date}`).sort()).toEqual([
				'EUR 2026-01-15',
				'SGD 2026-02-27',
				'SGD 2026-03-02'
			]);
		})
	);

	it.effect('the attention list reads only the orders needing attention', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const treasury = yield* t.as(t.member(['treasury']));
			yield* admin.act({
				'purchase_order.create': [
					{ po_number: 'PO-LC-OPEN', lc_requested: true },
					{ po_number: 'PO-UNFINANCED' }
				]
			});
			// an earmark pays this one and no LC was asked for: nothing to do
			const covered = first(
				(yield* admin.act({ 'purchase_order.create': [{ po_number: 'PO-COVERED' }] })).records
			);
			const line = first(
				(yield* admin.act({ 'drawdown.create': [{ status: 'earmarked', amount: '100.00' }] }))
					.records
			);
			yield* admin.act({
				'po_financing.create': [
					{
						purchase_order: Schema.decodeUnknownSync(id_of('purchase_order'))(covered.id),
						drawdown: Schema.decodeUnknownSync(id_of('drawdown'))(line.id)
					}
				]
			});
			const read = yield* treasury.query({
				purchase_order: attentionRead(PlainDate.make('2026-03-10')).purchase_order
			});
			// the orders this test raised (others in the workspace keep their own attention)
			const mine = ['PO-LC-OPEN', 'PO-UNFINANCED', 'PO-COVERED'];
			expect(
				Schema.decodeUnknownSync(
					Schema.Struct({
						purchase_order: rows(Schema.Struct({ po_number: Schema.NullOr(Schema.String) }))
					})
				)(read)
					.purchase_order.rows.flatMap((po) =>
						po.po_number !== null && mine.includes(po.po_number) ? [po.po_number] : []
					)
					.sort()
			).toEqual(['PO-LC-OPEN', 'PO-UNFINANCED']);
		})
	);
});
