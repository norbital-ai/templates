import { Effect, Schema } from 'effect';
import { PlainDate, id_of } from '@norbital-ai/fuselage';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import {
	JobResult,
	TestWorkspace,
	expect,
	it,
	runAutomation
} from '@norbital-ai/fuselage-cli/test';
import { needsAttention } from '../src/lib/attention.js';
import { rateDates, ratesRead, usdOn } from '../src/lib/treasury.js';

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
			const colleague = t.member(['purchasing', 'viewer'], { teams: ['purchasing_readers'] });
			const reader = yield* t.as(colleague);
			const treasury = yield* t.as(t.member(['treasury'], { teams: ['treasury'] }));
			const order = first(
				(yield* owner.create.purchase_order([{ po_number: 'PO-OWN-1' }])).records
			);
			const po = Schema.decodeUnknownSync(id_of('purchase_order'))(order.id);
			const read = (who: typeof owner) =>
				runAutomation(t, who.run('purchase_order_read', { po: [po] }, JobResult));
			expect(
				yield* Effect.flip(other.run('purchase_order_read', { po: [po] }, JobResult))
			).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* read(reader)).toMatchObject({ state: 'failed', error: { code: 'refused' } });
			expect(yield* read(owner)).toMatchObject({ state: 'succeeded' });
			expect(yield* read(treasury)).toMatchObject({ state: 'succeeded' });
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
			yield* admin.update.purchase_order([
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
			]);
			expect(yield* read(owner)).toMatchObject({ state: 'failed', error: { code: 'refused' } });
			expect(yield* read(treasury)).toMatchObject({ state: 'succeeded' });
			const file = yield* owner.upload('po_document.file', {
				name: 'po.pdf',
				mime: 'application/pdf',
				bytes: new Uint8Array([1])
			});
			if (file.kind !== 'committed') throw new Error(file.kind);
			yield* owner.create.po_document([{ po, kind: 'purchase_order', file: file.output }]);
			expect((yield* Effect.flip(t.run_due())).runs).toMatchObject([
				{ automation: 'purchase_order_read', error: 'the host provides no ingest' }
			]);
		})
	);

	it.effect("a day's rates are each currency's latest on or before it", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.create.fx_rate([
				{ currency: 'SGD', rate_date: PlainDate.make('2026-01-30'), usd_per_unit: '0.70' },
				{ currency: 'SGD', rate_date: PlainDate.make('2026-02-27'), usd_per_unit: '0.75' },
				{ currency: 'SGD', rate_date: PlainDate.make('2026-03-02'), usd_per_unit: '0.80' },
				{ currency: 'EUR', rate_date: PlainDate.make('2026-01-15'), usd_per_unit: '1.10' },
				{ currency: 'JPY', rate_date: PlainDate.make('2026-03-03'), usd_per_unit: '0.0067' }
			]);
			const day = PlainDate.make('2026-02-28');
			const Latest = rows(
				Schema.Struct({
					key: Schema.Struct({ currency: Schema.String }),
					count: Schema.Number,
					max: Schema.Struct({ rate_date: Schema.String })
				})
			);
			const found = Schema.decodeUnknownSync(Latest)(
				yield* admin.query.fx_rate({ name: 'rates', ...rateDates(day) })
			).rows.flatMap((r) =>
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
			const Rates = rows(
				Schema.Struct({
					currency: Schema.String,
					rate_date: Schema.String,
					usd_per_unit: Schema.String
				})
			);
			const ratesOf = (read: ReturnType<typeof ratesRead>) =>
				read === null
					? Effect.succeed([])
					: admin.query
							.fx_rate({ name: 'rates', ...read })
							.pipe(Effect.map((answer) => Schema.decodeUnknownSync(Rates)(answer).rows));
			const rates = yield* ratesOf(ratesRead(found));
			expect(rates.map((r) => `${r.currency} ${r.rate_date}`).sort()).toEqual([
				'EUR 2026-01-15',
				'SGD 2026-02-27'
			]);
			expect(usdOn('SGD', day, rates)).toBe('0.75');
			expect(usdOn('JPY', day, rates)).toBeNull();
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
			yield* admin.create.purchase_order([
				{ po_number: 'PO-LC-OPEN', lc_requested: true },
				{ po_number: 'PO-UNFINANCED' }
			]);
			const covered = first(
				(yield* admin.create.purchase_order([{ po_number: 'PO-COVERED' }])).records
			);
			const line = first(
				(yield* admin.create.drawdown([{ status: 'earmarked', amount: '100.00' }])).records
			);
			yield* admin.create.po_financing([
				{
					purchase_order: Schema.decodeUnknownSync(id_of('purchase_order'))(covered.id),
					drawdown: Schema.decodeUnknownSync(id_of('drawdown'))(line.id)
				}
			]);
			const read = yield* treasury.query.purchase_order({
				name: 'attention',
				...needsAttention(PlainDate.make('2026-03-10')).purchase_order
			});
			const mine = ['PO-LC-OPEN', 'PO-UNFINANCED', 'PO-COVERED'];
			expect(
				Schema.decodeUnknownSync(rows(Schema.Struct({ po_number: Schema.NullOr(Schema.String) })))(
					read
				)
					.rows.flatMap((po) =>
						po.po_number !== null && mine.includes(po.po_number) ? [po.po_number] : []
					)
					.sort()
			).toEqual(['PO-LC-OPEN', 'PO-UNFINANCED']);
		})
	);

	it.effect('server report RPCs compute dated figures and refuse purchasing', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const viewer = yield* t.as(t.member(['viewer']));
			const purchasing = yield* t.as(t.member(['purchasing']));

			const bank = first((yield* admin.create.bank([{ code: 'RPCB', name: 'RPC Bank' }])).records);
			const facility = first(
				(yield* admin.create.facility([
					{
						bank: Schema.decodeUnknownSync(id_of('bank'))(bank.id),
						name: 'RPC Line',
						limit: '1000000'
					}
				])).records
			);
			const facilityId = Schema.decodeUnknownSync(id_of('facility'))(facility.id);
			const histLine = first(
				(yield* admin.create.drawdown([
					{
						facility: facilityId,
						bank_reference: 'RPC-HIST',
						status: 'active',
						start_date: PlainDate.make('2026-01-10'),
						due_date: PlainDate.make('2026-02-15'),
						amount: '250000',
						interest_rate_pct: '5',
						rate_source: 'manual'
					}
				])).records
			);
			const histLineId = Schema.decodeUnknownSync(id_of('drawdown'))(histLine.id);
			yield* admin.update.drawdown([
				{
					target: { id: histLineId, revision: histLine.revision },
					set: {
						status: 'settled',
						settled_by: 'repaid',
						settlement_date: PlainDate.make('2026-02-15')
					}
				}
			]);
			const deal = first(
				(yield* admin.create.fx_deal([
					{
						bank: Schema.decodeUnknownSync(id_of('bank'))(bank.id),
						pair: 'USDSGD',
						status: 'live',
						structure: 'fwd',
						side: 'sell',
						notional: '100000',
						strike: '1.30',
						fixings: [{ fixing_date: PlainDate.make('2026-04-15') }]
					}
				])).records
			);

			const pastOverview = yield* viewer.run(
				'treasury_overview',
				{
					as_of: PlainDate.make('2026-01-31'),
					from: PlainDate.make('2026-01-01'),
					to: PlainDate.make('2026-01-31')
				},
				Schema.Unknown
			);
			expect(pastOverview).toMatchObject({
				usage: {
					banks: expect.arrayContaining([expect.objectContaining({ bank: 'RPCB', used: '250000' })])
				}
			});
			const todayOverview = yield* viewer.run(
				'treasury_overview',
				{
					as_of: PlainDate.make('2026-03-10'),
					from: PlainDate.make('2026-03-01'),
					to: PlainDate.make('2026-03-10'),
					include_attention: true
				},
				Schema.Unknown
			);
			expect(todayOverview).toMatchObject({
				usage: {
					banks: expect.arrayContaining([expect.objectContaining({ bank: 'RPCB', used: '0' })])
				}
			});
			const costs = yield* viewer.run(
				'treasury_costs',
				{
					as_of: PlainDate.make('2026-03-10'),
					amount: '100000',
					tenor: 30,
					product: 'if'
				},
				Schema.Unknown
			);
			expect(costs).toMatchObject({
				quotes: expect.arrayContaining([expect.objectContaining({ bank: 'RPCB', ok: true })])
			});
			const preview = yield* viewer.run(
				'month_end_preview',
				{ month: PlainDate.make('2026-01-01') },
				Schema.Unknown
			);
			expect(preview).toMatchObject({ kind: 'live' });
			const analysis = yield* viewer.run(
				'drawdown_analysis',
				{ drawdown: Schema.decodeUnknownSync(id_of('drawdown'))(histLine.id) },
				Schema.Unknown
			);
			expect(analysis).toMatchObject({ tenor_days: 36 });
			const hedge = yield* viewer.run(
				'hedging_snapshot',
				{ scope: 'deal', deal: Schema.decodeUnknownSync(id_of('fx_deal'))(deal.id) },
				Schema.Unknown
			);
			expect(hedge).toMatchObject({ scope: 'deal', deal: { pair: 'USDSGD' } });

			for (const call of [
				purchasing.run(
					'treasury_overview',
					{
						as_of: PlainDate.make('2026-03-10'),
						from: PlainDate.make('2026-03-01'),
						to: PlainDate.make('2026-03-10')
					},
					Schema.Unknown
				),
				purchasing.run(
					'treasury_costs',
					{ as_of: PlainDate.make('2026-03-10'), product: 'if' },
					Schema.Unknown
				),
				purchasing.run(
					'month_end_preview',
					{ month: PlainDate.make('2026-01-01') },
					Schema.Unknown
				),
				purchasing.run(
					'drawdown_analysis',
					{ drawdown: Schema.decodeUnknownSync(id_of('drawdown'))(histLine.id) },
					Schema.Unknown
				),
				purchasing.run('hedging_snapshot', { scope: 'overview' }, Schema.Unknown)
			]) {
				expect(yield* Effect.flip(call)).toBeInstanceOf(ActRefused);
			}
		})
	);
});
