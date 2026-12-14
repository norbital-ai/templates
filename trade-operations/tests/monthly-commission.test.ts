import {
	beforeCommissionPlan,
	commissionStarts,
	commissionReview
} from '../src/lib/monthly-commission.js';
import { PlainDate } from '@norbital-ai/fuselage';
import { decimalText, fixtureId, firstRow } from './test-runtime.js';
import { BigDecimal as D, Effect, Result } from 'effect';
import { expect, it } from '@effect/vitest';
import { commissionRule, commissionSale, WEST } from './commission-kit.js';
import {
	direct,
	sourceOrder,
	sourcePayment,
	sourceTransaction,
	sync,
	setKingdeeOrder
} from './synced-kit.js';
import { businessRows } from './business-source.js';
import { committed, PRODUCT, workspace, draft, confirm } from './kit.js';
import { boardOf } from './reads.js';
import {
	estimateRead,
	readEstimates,
	boardRead,
	completeCommissionBoard,
	boardPeriodRead,
	completeCommissionBoardFromPeriod
} from '../src/lib/monthly-commission.js';
import { cashPortion, cashShare, remainingShare } from '../src/lib/commission-cash.js';
it('resolves the first rule by currency, independently of input order', () => {
	const dates = commissionStarts([
		{ currency: 'SGD', effective_on: PlainDate.make('2026-05-01') },
		{ currency: 'USD', effective_on: PlainDate.make('2024-01-01') },
		{ currency: 'SGD', effective_on: PlainDate.make('2026-01-01') }
	]);
	expect(dates.get('SGD')).toBe('2026-01-01');
	expect(dates.get('USD')).toBe('2024-01-01');
	expect(dates.has('EUR')).toBe(false);
});
it('uses the order date for the plan boundary even when cash arrives after launch', () => {
	const starts = commissionStarts([
		{ currency: 'SGD', effective_on: PlainDate.make('2026-05-01') }
	]);
	const order = {
		currency: 'SGD',
		ordered_on: PlainDate.make('2026-04-30'),
		commission: null
	} as const;
	expect(beforeCommissionPlan(order, starts)).toBe(true);
	expect(beforeCommissionPlan({ ...order, ordered_on: PlainDate.make('2026-05-01') }, starts)).toBe(
		false
	);
	expect(beforeCommissionPlan({ ...order, currency: 'USD' }, starts)).toBe(false);
});
it('reviews booked margin after freight and FX without leaking costs to the commercial output', () => {
	const publicFact = { currency: 'SGD', net_amount: '100', freight: '3' } as const;
	const f = { ...publicFact, booked_cost_currency: 'SGD', booked_cost: '98' } as const;
	expect(commissionReview(publicFact, 'include')).toBeNull();
	expect(commissionReview(f, 'include')).toBeNull();
	expect(commissionReview(f, 'deduct')).toBe('loss');
	expect(commissionReview({ ...f, booked_cost: null }, 'include')).toBe('missing_cost');
	expect(commissionReview({ ...f, booked_cost: '0' }, 'include')).toBeNull();
	expect(commissionReview({ ...f, booked_cost_currency: 'USD' }, 'include')).toBe('unknown_margin');
	expect(commissionReview({ ...f, booked_cost_currency: 'USD' }, 'include', '0.85')).toBe('loss');
	expect(commissionReview({ ...f, freight: null }, 'deduct')).toBe('unknown_margin');
});
const receipt = (
	amount: string,
	month: string,
	kind: 'receipt' | 'refund' | 'offset' | 'payment' = 'receipt',
	active = true
) => ({
	amount,
	settled_on: PlainDate.unsafe(`2026-${month}-02`),
	kind,
	active
});
it('settles 63 then 42 without replaying a redated or reimported receipt, including a later refund', () => {
	const a = { ...receipt('60', '01'), payment: 'A' };
	const b = { ...receipt('40', '02'), payment: 'B' };
	const first = remainingShare('L', '100', [a], '2026-01', []);
	if (!first?.allocation) throw Error('Missing first allocation');
	const full = D.fromStringUnsafe('105');
	expect(D.format(cashPortion(full, first, 2))).toBe('63');
	const paid = [first.allocation];
	const moved = { ...a, settled_on: b.settled_on };
	expect(remainingShare('L', '100', [moved], '2026-02', paid)).toBeNull();
	expect(
		remainingShare('L', '100', [{ ...moved, payment: 'replacement' }], '2026-02', paid)
	).toBeNull();
	const second = remainingShare('L', '100', [moved, b], '2026-02', paid);
	if (!second?.allocation) throw Error('Missing second allocation');
	expect(D.format(cashPortion(full, second, 2))).toBe('42');
	paid.push(second.allocation);
	expect(remainingShare('L', '100', [a, b], '2026-02', paid)).toBeNull();
	const rows = [a, b, { ...receipt('-20', '03', 'refund'), payment: 'refund' }];
	const refund = remainingShare('L', '100', rows, '2026-03', paid);
	if (!refund?.allocation) throw Error('Missing refund');
	expect(D.format(cashPortion(full, refund, 2))).toBe('-21');
	const repayment = [...rows, { ...receipt('20', '04'), payment: 'C' }];
	expect(remainingShare('L', '100', repayment, '2026-04', paid)).toBeNull();
	expect(
		remainingShare('L', '100', repayment, '2026-04', [...paid, refund.allocation])
	).toMatchObject({ before: '80', through: '100' });
});

it('only actual receipts accrue, overpayment is capped, and a later refund reverses its portion in its own month', () => {
	const rows = [
		receipt('40', '01'),
		receipt('70', '02'),
		receipt('-30', '03', 'refund'),
		receipt('20', '04'),
		receipt('50', '01', 'offset'),
		receipt('50', '01', 'payment'),
		receipt('80', '01', 'receipt', false)
	];
	const earned = (month: string, total = '100', full = '10') => {
		const share = cashShare(total, rows, '2026-' + month);
		return share ? D.format(cashPortion(D.fromStringUnsafe(full), share, 2)) : '0';
	};
	expect(['01', '02', '03', '04', '05'].map((m) => earned(m))).toEqual(['4', '6', '-2', '2', '0']);
	expect(earned('01', '0')).toBe('0');
	expect(cashShare(null, rows, '2026-01')).toBeNull();
	expect(cashShare('100', [receipt('100', '01', 'offset')], '2026-01')).toBeNull();
	const credit = cashShare('-60', [receipt('-30', '01', 'refund')], '2026-01');
	expect(credit && D.format(cashPortion(D.fromStringUnsafe('-15'), credit, 2))).toBe('-7.5');
});
it('conserves cents across split receipts regardless of arrival order and duplicate reads', () => {
	for (let i = 1; i <= 311; i++) {
		const a = 1 + ((i * 541) % 997),
			b = 1 + ((i * 131) % 733),
			c = 1 + ((i * 53) % 401);
		const rows = [receipt(String(c), '03'), receipt(String(a), '01'), receipt(String(b), '02')];
		const full = D.make(BigInt(i * 71), 2);
		const parts = ['01', '02', '03'].map((month) => {
			const cash = cashShare(String(a + b + c), rows, '2026-' + month);
			expect(cash).toEqual(cashShare(String(a + b + c), rows.toReversed(), '2026-' + month));
			if (!cash) throw new Error('Missing receipt');
			return cashPortion(full, cash, 2);
		});
		expect(D.equals(D.sumAll(parts), full)).toBe(true);
	}
});

it.live(
	'monthly commission accrues in proportion to receipts, anchors floor on signing date, and seals immutable statements',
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
			const estimate = estimateRead(PlainDate.make('2026-10-01'), false);
			expect(yield* readEstimates(f, estimate, yield* f.query(estimate))).toMatchObject([
				{ id: own.order, amount: '210.00' }
			]);
			const { own: draft } = yield* commissionSale(t, false);
			const drafts = estimateRead(PlainDate.make('2026-10-01'), true);
			expect(yield* readEstimates(as, drafts, yield* as.query(drafts))).toMatchObject([
				{ id: draft.order, amount: '210.00' }
			]);
			const inv1 = yield* sourceTransaction(t, own, parent, 'invoice', '500', {
				erp_id: 'invoice:1',
				reference: 'INV-1',
				issued_on: '2026-10-15',
				due_on: '2026-11-15',
				total: '1000.00'
			});
			const inv2 = yield* sourceTransaction(t, own, parent, 'invoice', '500', {
				erp_id: 'invoice:2',
				reference: 'INV-2',
				issued_on: '2026-10-15',
				due_on: '2026-11-15',
				total: '1000.00'
			});
			// Unpaid in October -> zero commission in October.
			expect(yield* boardOf(f, { period: '2026-10-01' })).toEqual([]);

			// Partial payment (600 / 1,000 on INV-1 in October) earns 60% of the first line.
			yield* sourcePayment(t, parent, inv1.id, '600.00', 'RCPT-1A', {
				allocations: [{ line: 'invoice:1:1', gross: '1000', amount: '600' }],
				settled_on: '2026-10-20',
				source_updated_at: '2026-10-20T00:00:00Z'
			});
			const october = PlainDate.make('2026-10-01');
			const octoberLive = boardPeriodRead(october);
			const beforeLines = yield* f.query(octoberLive);
			expect(beforeLines.source_payments.rows.length).toBe(1);
			expect(
				yield* Effect.flip(
					completeCommissionBoardFromPeriod(f, octoberLive, beforeLines, october, false)
				)
			).toMatchObject({ _tag: 'ReportRowsChanged' });
			yield* businessRows(
				t,
				'source_sales_lines',
				['INV-1', 'INV-2'].map((reference, index) => ({
					...(index === 0 ? { booked_cost: '1050', booked_cost_currency: 'SGD' } : {}),
					external_code: `invoice:${index + 1}:${index + 1}`,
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

			// Even another invoice line on the same SO cannot earn the first line's allocation.
			const afterLines = yield* f.query(octoberLive);
			expect(afterLines.source_payments).toEqual(beforeLines.source_payments);
			expect(afterLines.source_sales_lines).not.toEqual(beforeLines.source_sales_lines);
			expect(
				yield* completeCommissionBoardFromPeriod(f, octoberLive, afterLines, october, false)
			).toMatchObject([{ amount: decimalText('63.00') }]);
			expect(yield* boardOf(f, { period: '2026-10-01' })).toMatchObject([
				{ amount: decimalText('63.00') }
			]);

			// Remaining 400 on INV-1 arrives Nov 5; full 1,000 on INV-2 arrives Nov 10 -> only the balance and the second invoice accrue in November.
			const pay1b = yield* sourcePayment(t, parent, inv1.id, '400.00', 'RCPT-1B', {
				allocations: [{ line: 'invoice:1:1', gross: '1000', amount: '400' }],
				settled_on: '2026-11-05',
				source_updated_at: '2026-11-05T00:00:00Z'
			});
			const pay2 = yield* sourcePayment(t, parent, inv2.id, '1000.00', 'RCPT-2', {
				allocations: [{ line: 'invoice:2:2', gross: '1000', amount: '1000' }],
				settled_on: '2026-11-10',
				source_updated_at: '2026-11-10T00:00:00Z'
			});
			expect(yield* boardOf(f, { period: '2026-10-01' })).toMatchObject([
				{ amount: decimalText('63.00') }
			]);

			const period = PlainDate.make('2026-11-01');
			const board = () => boardOf(f, { period: '2026-11-15' });
			const current = firstRow(yield* board());
			const live = boardPeriodRead(period, undefined, 1);
			expect(
				yield* completeCommissionBoardFromPeriod(f, live, yield* f.query(live), period, false)
			).toEqual([current]);
			const seller = yield* t.as(sales);
			const scoped = boardPeriodRead(period, undefined, 1, true);
			const salesPage = yield* seller.query(scoped);
			expect(salesPage.source_sales_lines.count).toBe(2);
			expect(
				yield* completeCommissionBoardFromPeriod(seller, scoped, salesPage, period, true)
			).toMatchObject([{ owner: current.owner, amount: decimalText('147.00') }]);
			const otherSeller = yield* t.as(t.member(['sales']));
			expect((yield* otherSeller.query(scoped)).source_sales_lines.count).toBe(0);
			const paged = boardRead(period, false, undefined, 1);
			const first = yield* f.query(paged);
			expect(first.source_sales_lines.next).not.toBeNull();
			expect(yield* completeCommissionBoard(f, paged, first, period)).toEqual([current]);

			expect(current).toMatchObject({
				owner: fixtureId('sys_user', sales.id),
				period: '2026-11-01',
				currency: 'SGD',
				amount: decimalText('147.00'),
				order_count: 1,
				state: 'unacknowledged'
			});
			expect(current.review_count).toBe(2);
			expect(current.lines.map((l) => l.review).toSorted()).toEqual(['loss', 'missing_cost']);
			const restricted = yield* completeCommissionBoardFromPeriod(
				seller,
				scoped,
				salesPage,
				period,
				true
			);
			expect(firstRow(restricted).lines.every((l) => l.review === null)).toBe(true);
			expect(current.lines.map((l) => l.settled_on).toSorted()).toEqual([
				'2026-11-05',
				'2026-11-10'
			]);
			expect(current.lines.map((l) => Number(l.basis_quantity)).toSorted()).toEqual([0.2, 0.5]);
			expect(current.lines).toMatchObject(
				['INV', 'INV'].map(() => ({
					order: own.order,

					reason: 'resolved'
				}))
			);
			expect(yield* boardOf(yield* t.as(sales), { period, commercial: true })).toMatchObject([
				{ owner: fixtureId('sys_user', sales.id), amount: decimalText('147.00') }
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
			// A fallback assignment neither exposes another seller's invoices nor authorizes a payout.
			const linked = firstRow(
				(yield* as.query({
					orders: { where: { id: { eq: own.order } }, fields: ['source_order_key'] }
				})).orders.rows
			);
			const orderKey = linked.source_order_key;
			if (!orderKey) throw Error('Expected linked order key');
			// A pre-upgrade mirror without a marker has the same restriction until verified.
			for (const marker of [null, false]) {
				yield* setKingdeeOrder(t, orderKey, 'issued', '1', marker);
				expect(firstRow(yield* board())).toMatchObject({
					state: 'unresolved',
					amount: null,
					lines: [{ reason: 'owner_unverified' }, { reason: 'owner_unverified' }]
				});
				expect(yield* boardOf(yield* t.as(sales), { period, commercial: true })).toEqual([]);
				expect(
					yield* Effect.flip(f.act({ 'commission_statements.create': [input] }))
				).toMatchObject({
					_tag: 'ActRefused'
				});
			}
			yield* setKingdeeOrder(t, orderKey, 'issued');
			expect(firstRow(yield* board())).toMatchObject({
				amount: current.amount,
				calculation_hash: current.calculation_hash
			});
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
				amount: decimalText('147.00'),
				acknowledged_by: finance.id,
				snapshot: [{ order: own.order, amount: '147.00' }]
			});
			expect((yield* board())[0]).toMatchObject({ state: 'current' });
			const signedSeller = yield* completeCommissionBoardFromPeriod(
				seller,
				scoped,
				yield* seller.query(scoped),
				period,
				true
			);
			expect(firstRow(signedSeller)).toMatchObject({ state: 'current', review_count: 0 });
			expect(firstRow(signedSeller).calculation_hash).not.toBe(current.calculation_hash);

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
				amount: decimalText('77.00'),
				latest_amount: decimalText('147.00')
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
				latest_amount: decimalText('147.00'),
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
			// Stale approvals cannot be recorded. Only the approved cash is consumed.
			expect(
				yield* Effect.flip(
					f.act({ 'commission_payouts.create': [{ statement: signedId, order: own.order }] })
				)
			).toMatchObject({ _tag: 'ActRefused' });
			const octRow = firstRow(yield* boardOf(f, { period: october }));
			const octId = committed(
				'commission_statements',
				yield* f.act({
					'commission_statements.create': [
						{ ...input, period: october, calculation_hash: octRow.calculation_hash }
					]
				})
			);
			const payment = { 'commission_payouts.create': [{ statement: octId, order: own.order }] };
			expect(yield* Effect.flip(seller.act(payment))).toMatchObject({ _tag: 'ActRefused' });
			const race = yield* Effect.all([f.act(payment), manager.act(payment)], {
				concurrency: 'unbounded',
				mode: 'result'
			});
			expect(
				race.filter((r) => Result.isSuccess(r) && r.success.kind === 'committed')
			).toHaveLength(1);
			expect(yield* Effect.flip(f.act(payment))).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* boardOf(f, { period: october })).toMatchObject([
				{ state: 'paid', amount: octRow.amount, lines: [] }
			]);
			expect(yield* boardOf(seller, { period: october, commercial: true })).toMatchObject([
				{ state: 'paid' }
			]);
			// A second receipt on exactly the same invoice detail after reassignment.
			const replacement = t.member(['sales']);
			const change = (id: string) =>
				t.syncs.write('orders.sync.kingdee', [{ source_order_key: orderKey, owner: id }]);
			yield* change(replacement.id);
			const octoberBoard = () => boardOf(f, { period: october });
			expect(yield* octoberBoard()).toMatchObject([
				{ state: 'paid', owner: sales.id, amount: octRow.amount }
			]);
			yield* sourcePayment(t, parent, inv1.id, '100.00', 'RCPT-1C', {
				allocations: [{ line: 'invoice:1:1', gross: '1000', amount: '100' }],
				settled_on: '2026-10-25',
				source_updated_at: '2026-10-25T00:00:00Z'
			});
			const next = firstRow((yield* octoberBoard()).filter((r) => r.state !== 'paid'));
			expect(next).toMatchObject({ owner: replacement.id, amount: decimalText('5.50') });
			expect(
				yield* boardOf(yield* t.as(replacement), { period: october, commercial: true })
			).toMatchObject([{ amount: next.amount }]);
			const nextId = committed(
				'commission_statements',
				yield* f.act({
					'commission_statements.create': [
						{
							...input,
							owner: next.owner,
							period: october,
							calculation_hash: next.calculation_hash
						}
					]
				})
			);
			const nextPayment = {
				'commission_payouts.create': [{ statement: nextId, order: own.order }]
			};
			expect((yield* f.act(nextPayment)).kind).toBe('committed');
			yield* change(sales.id);
			expect(yield* Effect.flip(f.act(nextPayment))).toMatchObject({ _tag: 'ActRefused' });
			expect((yield* octoberBoard()).filter((r) => r.state !== 'paid')).toEqual([]);
			expect((yield* octoberBoard()).find((r) => r.owner === sales.id)).toMatchObject({
				amount: octRow.amount,
				state: 'paid'
			});
			// 300 of the 400 now fits under invoice 1's cap. The other invoice earns its full 55.
			yield* sync(t, 'source_payments', [
				{ ...pay1b.input, source_updated_at: '2026-11-12T00:00:00Z', active: true },
				{ ...pay2.input, source_updated_at: '2026-11-12T00:00:00Z', active: true }
			]);
			const nov = firstRow(yield* board());
			expect(nov).toMatchObject({ order_count: 1, amount: decimalText('71.50') });
			const novId = committed(
				'commission_statements',
				yield* f.act({
					'commission_statements.create': [{ ...input, calculation_hash: nov.calculation_hash }]
				})
			);
			expect(
				(yield* f.act({ 'commission_payouts.create': [{ statement: novId, order: own.order }] }))
					.kind
			).toBe('committed');
			yield* change(replacement.id);
			expect((yield* board()).filter((r) => r.state !== 'paid' && r.order_count)).toEqual([]);
			expect((yield* f.query({ commission_payouts: {} })).commission_payouts.rows).toHaveLength(3);
		})
);

it.live(
	'a payment is atomic over the approved SO list and stays with the original beneficiary on reassignment',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* commissionRule(t);
			const f = yield* t.as(t.member(['finance']));
			const sales = t.member(['sales']),
				replacement = t.member(['sales']);
			const period = PlainDate.make('2026-10-01');
			const makeSale = Effect.fnUntraced(function* (n: number) {
				const own = yield* draft(t, 'sales', fixtureId('sys_user', sales.id), undefined, WEST);
				yield* confirm(t, own.order);
				const parent = yield* sourceOrder(t, own.order);
				const invoice = yield* sourceTransaction(t, own, parent, 'invoice', '1', {
					erp_id: 'invoice:' + n,
					reference: 'INV-' + n,
					issued_on: '2026-10-10',
					total: '20.00'
				});
				const line = 'invoice:' + n + ':1';
				yield* businessRows(t, 'source_sales_lines', [
					{
						external_code: line,
						order_id: own.order,
						order_line_id: own.line,
						kind: 'invoice',
						reference: 'INV-' + n + '/1',
						business_on: '2026-10-10',
						source_updated_at: '2026-10-10T00:00:00Z',
						unit: 'kg',
						quantity: '1',
						currency: 'SGD',
						net_amount: '20',
						tax_amount: '0',
						freight: '0',
						active: true
					}
				]);
				yield* sourcePayment(t, parent, invoice.id, '20.00', 'RCPT-' + n, {
					allocations: [{ line, gross: '20', amount: '20' }],
					settled_on: '2026-10-11'
				});
				return own.order;
			});
			const a = yield* makeSale(11),
				b = yield* makeSale(12);
			const board = () => boardOf(f, { period });
			const row = firstRow(yield* board());
			expect(row.order_count).toBe(2);
			const input = {
				owner: row.owner,
				currency: row.currency,
				period,
				calculation_hash: row.calculation_hash
			};
			const statement = committed(
				'commission_statements',
				yield* f.act({ 'commission_statements.create': [input] })
			);
			const pay = (orders: (typeof a)[]) =>
				f.act({ 'commission_payouts.create': orders.map((order) => ({ order, statement })) });
			expect(yield* Effect.flip(pay([a]))).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* Effect.flip(pay([a, a]))).toMatchObject({ _tag: 'ActRefused' });
			const key = firstRow(
				(yield* f.query({ orders: { where: { id: { eq: a } }, fields: ['source_order_key'] } }))
					.orders.rows
			).source_order_key;
			if (!key) throw Error('Missing order key');
			const change = (id: string) =>
				t.syncs.write('orders.sync.kingdee', [{ source_order_key: key, owner: id }]);
			yield* change(replacement.id);
			expect((yield* board()).some((x) => x.owner === replacement.id && x.order_count === 1)).toBe(
				true
			);
			expect(yield* Effect.flip(pay([a, b]))).toMatchObject({ _tag: 'ActRefused' });
			yield* change(sales.id);
			expect((yield* pay([a, b])).kind).toBe('committed');
			yield* change(replacement.id);
			expect(yield* board()).toMatchObject([
				{ owner: sales.id, order_count: 2, amount: row.amount, state: 'paid' }
			]);
			const seller = yield* t.as(replacement);
			expect(yield* boardOf(seller, { period, commercial: true })).toEqual([]);
			const estimates = estimateRead(period, false);
			expect(yield* readEstimates(f, estimates, yield* f.query(estimates))).toEqual([]);
			expect(yield* Effect.flip(f.act({ 'commission_statements.create': [input] }))).toMatchObject({
				_tag: 'ActRefused'
			});
			const c = yield* makeSale(13);
			expect((yield* board()).filter((r) => r.state !== 'paid')).toMatchObject([
				{ order_count: 1, lines: [{ order: c }] }
			]);
		})
);
