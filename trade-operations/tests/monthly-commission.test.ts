import { PlainDate } from '@norbital-ai/fuselage';
import { decimalText, fixtureId, firstRow } from './test-runtime.js';
import { Effect, Result } from 'effect';
import { expect, it } from '@effect/vitest';
import { commissionRule, commissionSale } from './commission-kit.js';
import { direct, sourceOrder, sourcePayment, sourceTransaction, sync } from './synced-kit.js';
import { businessRows } from './business-source.js';
import { committed, PRODUCT, workspace } from './kit.js';
import { boardOf } from './reads.js';
import {
	boardRead,
	completeCommissionBoard,
	invoiceSettlementDate
} from '../src/lib/monthly-commission.js';

it('invoiceSettlementDate triggers only on full settlement and handles partials, refunds and overpayments', () => {
	const inv = { id: fixtureId('transactions', 'inv-1'), total: '1000.00' };
	const pay = (id: string, amount: string, settled_on: string, active = true) => ({
		id: fixtureId('source_payments', id),
		invoice: inv.id,
		amount,
		settled_on: PlainDate.unsafe(settled_on),
		active
	});
	// unpaid or partial -> null
	expect(invoiceSettlementDate(inv, [])).toBeNull();
	expect(invoiceSettlementDate(inv, [pay('p1', '600.00', '2026-11-15')])).toBeNull();
	// 2nd receipt completes 100% -> settles on the final receipt date
	expect(
		invoiceSettlementDate(inv, [
			pay('p1', '600.00', '2026-11-15'),
			pay('p2', '400.00', '2026-12-05')
		])
	).toBe('2026-12-05');
	// later overpayment does not shift the original full-settlement date
	expect(
		invoiceSettlementDate(inv, [
			pay('p1', '600.00', '2026-11-15'),
			pay('p2', '400.00', '2026-12-05'),
			pay('p3', '50.00', '2027-01-03')
		])
	).toBe('2026-12-05');
	// refund drops cumulative payment below total -> no longer settled
	expect(
		invoiceSettlementDate(inv, [
			pay('p1', '1000.00', '2026-11-15'),
			pay('p2', '-100.00', '2026-12-02')
		])
	).toBeNull();
	// re-payment restores full settlement on the re-settlement date
	expect(
		invoiceSettlementDate(inv, [
			pay('p1', '1000.00', '2026-11-15'),
			pay('p2', '-100.00', '2026-12-02'),
			pay('p3', '100.00', '2026-12-10')
		])
	).toBe('2026-12-10');
	// inactive payment is ignored
	expect(invoiceSettlementDate(inv, [pay('p1', '1000.00', '2026-11-15', false)])).toBeNull();
	// negative credit note settles when cumulative negative refunds reach total
	const credit = { id: fixtureId('transactions', 'inv-credit'), total: '-200.00' };
	expect(
		invoiceSettlementDate(credit, [
			{
				id: fixtureId('source_payments', 'r1'),
				invoice: credit.id,
				amount: '-200.00',
				settled_on: PlainDate.make('2026-12-08'),
				active: true
			}
		])
	).toBe('2026-12-08');
});

it.live(
	'monthly commission accrues on full payment settlement, anchors floor on signing date, and seals immutable statements',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* commissionRule(t);
			const { sales, own } = yield* commissionSale(t);
			const as = yield* t.as(t.admin);
			const finance = t.member(['finance']);
			const f = yield* t.as(finance);
			const manager = yield* t.as(t.member(['manager']));

			// Two invoices issued in October (500 kg / 1,000 SGD each) against the Oct 10 Kingdee-linked order.
			const parent = yield* sourceOrder(t, own.order);
			const inv1 = yield* sourceTransaction(t, own, parent, 'invoice', '500', {
				reference: 'INV-1',
				issued_on: '2026-10-15',
				due_on: '2026-11-15',
				total: '1000.00'
			});
			const inv2 = yield* sourceTransaction(t, own, parent, 'invoice', '500', {
				reference: 'INV-2',
				issued_on: '2026-10-15',
				due_on: '2026-11-15',
				total: '1000.00'
			});
			yield* businessRows(
				t,
				'source_sales_lines',
				['INV-1', 'INV-2'].map((reference) => ({
					external_code: `invoice:${reference}:1`,
					order_id: own.order,
					order_line_id: own.line,
					kind: 'invoice',
					reference: `${reference}/1`,
					business_on: '2026-10-15',
					source_updated_at: '2026-10-15T00:00:00Z',
					unit: 'kg',
					quantity: '500',
					currency: 'SGD',
					net_amount: '1000',
					tax_amount: '0',
					freight: '0',
					active: true
				}))
			);

			// Unpaid in October -> zero commission in October.
			expect(yield* boardOf(f, { period: '2026-10-01' })).toEqual([]);

			// Partial payment (600 / 1,000 on INV-1 in October) -> still zero commission (full settlement only).
			yield* sourcePayment(t, parent, inv1.id, '600.00', 'RCPT-1A', {
				settled_on: '2026-10-20',
				source_updated_at: '2026-10-20T00:00:00Z'
			});
			expect(yield* boardOf(f, { period: '2026-10-01' })).toEqual([]);

			// Remaining 400 on INV-1 arrives Nov 5; full 1,000 on INV-2 arrives Nov 10 -> both attribute to November.
			const pay1b = yield* sourcePayment(t, parent, inv1.id, '400.00', 'RCPT-1B', {
				settled_on: '2026-11-05',
				source_updated_at: '2026-11-05T00:00:00Z'
			});
			const pay2 = yield* sourcePayment(t, parent, inv2.id, '1000.00', 'RCPT-2', {
				settled_on: '2026-11-10',
				source_updated_at: '2026-11-10T00:00:00Z'
			});
			expect(yield* boardOf(f, { period: '2026-10-01' })).toEqual([]);

			const period = PlainDate.make('2026-11-01');
			const board = () => boardOf(f, { period: '2026-11-15' });
			const current = firstRow(yield* board());
			const paged = boardRead(period, false, undefined, 1);
			const first = yield* f.query(paged);
			expect(first.source_sales_lines.next).not.toBeNull();
			expect(yield* completeCommissionBoard(f, paged, first, period)).toEqual([current]);

			expect(current).toMatchObject({
				owner: fixtureId('sys_user', sales.id),
				period: '2026-11-01',
				currency: 'SGD',
				amount: decimalText('210.00'),
				order_count: 1,
				state: 'unacknowledged'
			});
			expect(current.lines.map((l) => l.settled_on).toSorted()).toEqual([
				'2026-11-05',
				'2026-11-10'
			]);
			expect(current.lines).toMatchObject(
				['INV', 'INV'].map(() => ({
					order: own.order,
					basis_quantity: decimalText('0.5'),
					reason: 'resolved'
				}))
			);
			expect(yield* boardOf(yield* t.as(sales), { period, commercial: true })).toMatchObject([
				{ owner: fixtureId('sys_user', sales.id), amount: decimalText('210.00') }
			]);
			expect(
				yield* boardOf(yield* t.as(t.member(['sales'])), {
					period,
					commercial: true
				})
			).toEqual([]);

			const input = {
				owner: current.owner,
				period: current.period,
				currency: current.currency,
				calculation_hash: current.calculation_hash
			};
			expect(
				yield* Effect.flip((yield* t.as(sales)).act({ 'commission_statements.create': [input] }))
			).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* Effect.flip(
					f.act({ 'commission_statements.create': [{ ...input, calculation_hash: 'stale' }] })
				)
			).toMatchObject({ _tag: 'ActRefused' });
			const concurrent = yield* Effect.all(
				[
					f.act({ 'commission_statements.create': [input] }),
					f.act({ 'commission_statements.create': [input] })
				],
				{ concurrency: 'unbounded', mode: 'result' }
			);
			const signed = concurrent.flatMap((result) =>
				Result.isSuccess(result) && result.success.kind === 'committed'
					? [committed('commission_statements', result.success)]
					: []
			);
			expect(signed).toHaveLength(1);
			const [signedId] = signed;
			if (signedId === undefined) throw new Error('Signed statement required');
			const statement = (yield* as.query({
				commission_statements: { where: { id: { eq: signedId } }, limit: 1 }
			})).commission_statements.rows[0];
			expect(statement).toMatchObject({
				amount: decimalText('210.00'),
				acknowledged_by: finance.id,
				snapshot: [{ order: own.order, amount: '210.00' }]
			});
			expect((yield* board())[0]).toMatchObject({ state: 'current' });

			// Updating the price book effective <= signing date (Oct 10) recalculates via the anchor; sealed statement stays untouched.
			committed(
				'pricing_floors',
				yield* as.act({
					'pricing_floors.create': [
						{
							product: PRODUCT,
							currency: 'SGD',
							group_code: 'WEST',
							effective_on: PlainDate.make('2026-10-05'),
							unit: 'kg',
							floor_price: '1.5',
							tax_inclusive: false
						}
					]
				})
			);
			expect(firstRow(yield* board())).toMatchObject({
				state: 'changed',
				amount: decimalText('110.00'),
				latest_amount: decimalText('210.00')
			});
			expect(
				(yield* as.query({ commission_statements: { where: { id: { eq: signedId } }, limit: 1 } }))
					.commission_statements.rows[0]
			).toEqual(statement);

			// Withdrawing the November receipts drops both invoices back to unpaid -> board reflects 0.00 delta for a revised statement.
			yield* sync(t, 'source_payments', [
				{ ...pay1b.input, source_updated_at: '2026-11-11T00:00:00Z', active: false },
				{ ...pay2.input, source_updated_at: '2026-11-11T00:00:00Z', active: false }
			]);
			const changed = firstRow(yield* board());
			expect(changed).toMatchObject({
				state: 'changed',
				amount: decimalText('0.00'),
				latest_amount: decimalText('210.00'),
				order_count: 0
			});
			expect(yield* Effect.flip(f.act({ 'commission_statements.create': [input] }))).toMatchObject({
				_tag: 'ActRefused'
			});
			committed(
				'commission_statements',
				yield* manager.act({
					'commission_statements.create': [{ ...input, calculation_hash: changed.calculation_hash }]
				})
			);
			expect((yield* board())[0]).toMatchObject({ state: 'current', amount: decimalText('0.00') });
			expect(
				(yield* as.query({ commission_statements: { where: { id: { eq: signedId } }, limit: 1 } }))
					.commission_statements.rows[0]
			).toEqual(statement);
			expect(
				yield* direct(t, as.authority, {
					model: 'commission_statements',
					verb: 'update',
					input: [{ target: signedId, set: { amount: '999' } }]
				})
			).not.toMatchObject({ kind: 'committed' });
		})
);
