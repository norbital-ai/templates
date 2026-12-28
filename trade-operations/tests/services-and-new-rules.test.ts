import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { committed, held } from '@norbital-ai/fuselage-cli/test';
import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import {
	commissionTimeline,
	findCommissionRuleFault
} from '../src/lib/services/commission-rules.js';
import { missingCreditReleaseLinks } from '../src/lib/services/credit-release-links.js';
import { buildCreditReleaseNotices } from '../src/lib/services/order-notices.js';
import {
	releasedReservationFindings,
	selectReservationsWithoutDo
} from '../src/lib/services/reservation-release.js';
import { commissionRule, inCommissionGap } from '../src/lib/commission-expressions.js';
import { commissionReceipts, type CommissionInput } from '../src/lib/monthly-commission.js';
import { CUSTOMER, PRODUCT, SUPPLIER, workspace } from './kit.js';
import { buy, listener, numbers, open, sell, stock } from './office.js';
import { sync } from './synced-kit.js';
import { fixtureId, ledgerId } from './test-runtime.js';

const under = (body: string, heading: string) => {
	const lines = body.split('\n');
	const at = lines.findIndex((line) => line === `### ${heading}`);
	if (at < 0) return [];
	const rows: string[] = [];
	for (const line of lines.slice(at + 3)) {
		if (!line.startsWith('| ')) break;
		rows.push(line);
	}
	return rows;
};

// ── 1. CommissionRuleService: non-overlap, gaps, timeline, no_rule_gap & paid_late ──

it('forbids overlapping active commission rules while permitting chronological gaps and showcasing them on the timeline', () => {
	const r1 = {
		id: fixtureId('commission_rules', 'r1'),
		currency: 'CNY' as const,
		effective_on: PlainDate.make('2026-01-01'),
		effective_until: PlainDate.make('2026-03-31'),
		active: true
	};
	const r2 = {
		id: fixtureId('commission_rules', 'r2'),
		currency: 'CNY' as const,
		effective_on: PlainDate.make('2026-05-01'),
		effective_until: PlainDate.make('2026-08-31'),
		active: true
	};
	// Valid chronological gap (2026-04-01 .. 2026-04-30)
	expect(findCommissionRuleFault([r1, r2])).toBeNull();

	// Sensitivity: reversed date order refused
	expect(
		findCommissionRuleFault([
			{
				...r1,
				effective_on: PlainDate.make('2026-04-10'),
				effective_until: PlainDate.make('2026-04-01')
			}
		])
	).toEqual({ kind: 'date_order', ruleId: r1.id });

	// Sensitivity: open-ended rule + later rule overlaps
	expect(findCommissionRuleFault([{ ...r1, effective_until: null }, r2])).toMatchObject({
		kind: 'overlap',
		ruleId: r2.id,
		to: '∞'
	});

	// Sensitivity: exact boundary overlap (effective_until === next effective_on) is refused
	expect(
		findCommissionRuleFault([{ ...r1, effective_until: PlainDate.make('2026-05-01') }, r2])
	).toMatchObject({ kind: 'overlap', ruleId: r2.id });

	// Inactive overlapping rule or different currency is permitted
	expect(
		findCommissionRuleFault([
			r1,
			{ ...r2, effective_on: PlainDate.make('2026-02-01'), active: false },
			{
				...r2,
				id: fixtureId('commission_rules', 'usd'),
				currency: 'USD',
				effective_on: PlainDate.make('2026-02-01')
			}
		])
	).toBeNull();

	// Timeline showcases both internal April gap and trailing open gap after August
	const timeline = commissionTimeline([r1, r2], PlainDate.make('2026-10-10'));
	expect(
		timeline.map((e) =>
			e.kind === 'gap'
				? ['gap', e.from, e.until, e.days, e.current]
				: ['rule', e.from, e.until, e.state]
		)
	).toEqual([
		['gap', '2026-09-01', null, 40, true],
		['rule', '2026-05-01', '2026-08-31', 'ended'],
		['gap', '2026-04-01', '2026-04-30', 30, false],
		['rule', '2026-01-01', '2026-03-31', 'ended']
	]);
});

it('scores orders inside a chronological gap as ineligible (no_rule_gap, CNY 0) and late customer payments as paid_late (CNY 0)', () => {
	const seller = fixtureId('sys_user', 'seller');
	const baseRule = {
		currency: 'CNY' as const,
		active: true,
		basis_unit: 't',
		fixed_rate: '0',
		spread_pct: '0',
		paid_by: 'payment_terms' as const,
		eligibility_expression: 'true',
		amount_expression: 'net * decimal("0.1")',
		parameters: []
	};
	const rules = [
		{
			...baseRule,
			effective_on: PlainDate.make('2026-01-01'),
			effective_until: PlainDate.make('2026-03-31')
		},
		{
			...baseRule,
			effective_on: PlainDate.make('2026-05-01'),
			effective_until: PlainDate.make('2026-12-31')
		}
	];

	expect(
		commissionRule(rules, { currency: 'CNY', ordered_on: PlainDate.make('2026-04-15') })
	).toBeUndefined();
	expect(
		inCommissionGap(rules, { currency: 'CNY', ordered_on: PlainDate.make('2026-04-15') })
	).toBe(true);
	expect(
		inCommissionGap(rules, { currency: 'CNY', ordered_on: PlainDate.make('2026-02-15') })
	).toBe(false);

	const makeSale = (tag: string, orderedOn: string, dueOn: string, receivedOn: string) => {
		const order = fixtureId('orders', `ord-${tag}`);
		const line = fixtureId('order_lines', `line-${tag}`);
		const invoice = fixtureId('transactions', `inv-${tag}`);
		return {
			order: {
				id: order,
				number: `TR-${tag}`,
				direction: 'sales' as const,
				linked: true,
				kingdee: {
					fid: tag,
					reference: `SO-${tag}`,
					version: '1',
					status: 'issued' as const,
					closed: false,
					exchange_rate: '1',
					owner_verified: true
				},
				owner: seller,
				warehouse: null,
				currency: 'CNY' as const,
				ordered_on: PlainDate.unsafe(orderedOn),
				party: { external_code: 'C1' },
				lines: [
					{
						id: line,
						product: fixtureId('products', 'p1'),
						product_code: 'P1',
						product_name: 'Resin A',
						unit: 'kg',
						quantity: '1000',
						net: '1000.00',
						floor_net: null
					}
				]
			},
			invoice: {
				id: invoice,
				order,
				erp_id: `inv:${tag}`,
				reference: `INV-${tag}`,
				currency: 'CNY' as const,
				employee: '701',
				due_on: PlainDate.unsafe(dueOn)
			},
			fact: {
				id: fixtureId('trade_lines', `tl-${tag}`),
				external_code: `inv:${tag}:1`,
				order_line: line,
				reference: `INV-${tag}`,
				unit: 'kg',
				quantity: '1000',
				currency: 'CNY' as const,
				net: '1000.00',
				tax: '0',
				dated_on: PlainDate.unsafe(orderedOn),
				order
			},
			payment: {
				id: fixtureId('source_payments', `pay-${tag}`),
				order,
				invoice,
				kind: 'receipt' as const,
				reference: `REC-${tag}`,
				amount: '1000.00',
				allocations: [{ line: `inv:${tag}:1`, gross: '1000.00', amount: '1000.00' }],
				received_on: PlainDate.unsafe(receivedOn),
				settled_on: PlainDate.make('2026-06-15'),
				active: true
			}
		};
	};

	const onTime = makeSale('1', '2026-02-15', '2026-06-20', '2026-06-10');
	const inGap = makeSale('2', '2026-04-15', '2026-06-20', '2026-06-10');
	const paidLate = makeSale('3', '2026-05-15', '2026-06-05', '2026-06-15');
	const sales = [onTime, inGap, paidLate];

	const input: CommissionInput = {
		orders: sales.map((s) => s.order),
		invoices: sales.map((s) => s.invoice),
		facts: sales.map((s) => s.fact),
		payments: sales.map((s) => s.payment),
		sellers: new Map([['701', seller]]),
		book: { rules, floors: [], warehouses: [] }
	};

	const rows = commissionReceipts(input);
	const byRef = new Map(rows.map((r) => [r.reference, r]));
	expect(byRef.get('INV-1')).toMatchObject({ status: 'earned', amount: '100.00', reason: null });
	expect(byRef.get('INV-2')).toMatchObject({
		status: 'ineligible',
		reason: 'no_rule_gap',
		amount: '0.00'
	});
	expect(byRef.get('INV-3')).toMatchObject({
		status: 'ineligible',
		reason: 'paid_late',
		amount: '0.00'
	});
});

it.live('enforces commission rule date order and chronological non-overlap in the database', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ links: null });
		const as = yield* t.as(t.admin);
		// Rule 1: Jan–Mar
		committed(
			yield* as.create.commission_rules([
				{
					currency: 'CNY',
					effective_on: PlainDate.make('2026-01-01'),
					effective_until: PlainDate.make('2026-03-31'),
					fixed_rate: '5',
					spread_pct: '10',
					active: true
				}
			])
		).of('commission_rules');

		// Reversed dates refused
		expect(
			yield* Effect.flip(
				as.create.commission_rules([
					{
						currency: 'CNY',
						effective_on: PlainDate.make('2026-06-10'),
						effective_until: PlainDate.make('2026-06-01'),
						fixed_rate: '5',
						spread_pct: '10',
						active: true
					}
				])
			)
		).toMatchObject({ _tag: 'ActRefused', key: 'errors.commission_date_order' });

		// Overlapping rule refused
		expect(
			yield* Effect.flip(
				as.create.commission_rules([
					{
						currency: 'CNY',
						effective_on: PlainDate.make('2026-03-15'),
						effective_until: PlainDate.make('2026-05-31'),
						fixed_rate: '6',
						spread_pct: '10',
						active: true
					}
				])
			)
		).toMatchObject({ _tag: 'ActRefused', key: 'errors.commission_overlap' });

		// Rule 2 leaving an April gap succeeds
		committed(
			yield* as.create.commission_rules([
				{
					currency: 'CNY',
					effective_on: PlainDate.make('2026-05-01'),
					effective_until: PlainDate.make('2026-12-31'),
					fixed_rate: '8',
					spread_pct: '12',
					active: true
				}
			])
		).of('commission_rules');
	})
);

// ── 2. OrderNoticeService + CreditReleaseLinksService: strictly 1 email per credit_releases record ──

it('builds strictly one email per credit_releases record (never grouped across releases) and computes missing links idempotently', () => {
	const party1 = fixtureId('parties', 'p1');
	const party2 = fixtureId('parties', 'p2');
	const order1 = fixtureId('orders', 'o1');
	const order2 = fixtureId('orders', 'o2');
	const rel1 = fixtureId('credit_releases', 'rel1');
	const rel2 = fixtureId('credit_releases', 'rel2');
	const mgr = fixtureId('sys_user', 'mgr');
	const fin = fixtureId('sys_user', 'fin');
	const log = fixtureId('sys_user', 'log');
	const rep = fixtureId('sys_user', 'rep');

	const notices = buildCreditReleaseNotices(
		{
			kind: 'member',
			id: mgr,
			admin: false,
			external: false,
			email: null,
			phone: null,
			teams: [],
			team_path: [],
			party: null
		},
		[
			{
				action: 'credit_approved',
				release: {
					id: rel1,
					revision: 2,
					party: party1,
					currency: 'CNY',
					route: 'one_time',
					raise_from: null,
					raise_to: null,
					bill_numbers: 'XOUT-001, XOUT-002',
					released_by: null
				},
				deliveries: [
					{
						fid: '1',
						bill_number: 'XOUT-001',
						order: order1,
						order_number: 'SO-1',
						block_reasons: ['over_limit'],
						released_by: null
					},
					{
						fid: '2',
						bill_number: 'XOUT-002',
						order: order1,
						order_number: 'SO-1',
						block_reasons: ['over_limit'],
						released_by: null
					}
				]
			},
			{
				action: 'credit_approved',
				release: {
					id: rel2,
					revision: 2,
					party: party2,
					currency: 'CNY',
					route: 'permanent',
					raise_from: '100000.00',
					raise_to: '150000.00',
					bill_numbers: 'XOUT-003',
					released_by: null
				},
				deliveries: [
					{
						fid: '3',
						bill_number: 'XOUT-003',
						order: order2,
						order_number: 'SO-2',
						block_reasons: ['over_limit'],
						released_by: null
					}
				]
			}
		],
		new Map([
			[party1, 'Alpha Plastics'],
			[party2, 'Beta Polymer']
		]),
		new Map([
			[order1, rep],
			[order2, rep]
		]),
		{ roles: { managers: [mgr], finance: [fin], logistics: [log] } }
	);

	// Strictly 2 separate notices (1 per credit_releases record), never merged into 1 grouped email
	expect(notices).toHaveLength(2);
	expect(notices.map((n) => n.link)).toEqual([
		{ model: 'credit_releases', id: rel1 },
		{ model: 'credit_releases', id: rel2 }
	]);
	// Approving manager `mgr` is excluded; Finance, Logistics, and Salesperson receive each individual notice
	for (const notice of notices) {
		expect(notice.to).toEqual(
			[{ user: fin }, { user: log }, { user: rep }].toSorted((a, b) => a.user.localeCompare(b.user))
		);
	}

	// CreditReleaseLinksService pure kernel idempotency
	const links = missingCreditReleaseLinks(
		[
			{
				id: rel1,
				deliveries: [
					{
						fid: '1',
						bill_number: 'XOUT-001',
						bill_on: null,
						content_hash: 'h1',
						block_reasons: ['over_limit'],
						delivery: null,
						order: order1,
						order_number: 'SO-1',
						status: 'blocked',
						released_by: null,
						released_at: null
					},
					{
						fid: '2',
						bill_number: 'XOUT-002',
						bill_on: null,
						content_hash: 'h2',
						block_reasons: ['over_limit'],
						delivery: null,
						order: order1,
						order_number: 'SO-1',
						status: 'blocked',
						released_by: null,
						released_at: null
					},
					{
						fid: '3',
						bill_number: 'XOUT-003',
						bill_on: null,
						content_hash: 'h3',
						block_reasons: ['over_limit'],
						delivery: null,
						order: null,
						order_number: null,
						status: 'blocked',
						released_by: null,
						released_at: null
					}
				]
			}
		],
		[]
	);
	expect(links).toEqual([{ release: rel1, order: order1 }]);
	expect(missingCreditReleaseLinks([{ id: rel1, deliveries: [] }], links)).toEqual([]);
});

it.live(
	'sends one separate email per credit_releases record when two releases are approved back-to-back',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-15T02:00:00Z');
			const admin = yield* t.as(t.admin);
			const miaAs = yield* t.as(people.mia);
			const fayAs = yield* t.as(people.fay);
			const heard = yield* listener(t, people, 'orders');

			const makeRelease = (party: typeof CUSTOMER, fid: string, bill: string, ext: string) =>
				Effect.gen(function* () {
					const id = committed(
						yield* admin.create.credit_releases([
							{
								source: ledgerId('kingdee'),
								external_code: ext,
								party,
								currency: 'CNY',
								source_status: 'blocked',
								deliveries: [
									{
										fid,
										bill_number: bill,
										bill_on: '2026-10-15',
										content_hash: `hash-${fid}`,
										block_reasons: ['over_limit'],
										delivery: null,
										order: null,
										order_number: null,
										status: 'blocked',
										released_by: null,
										released_at: null
									}
								],
								delivery_amounts: [{ fid, amount: '50000.00' }],
								delivery_count: 1,
								bill_numbers: bill,
								total_amount: '50000.00',
								block_reasons: ['over_limit'],
								observed_at: Instant.make('2026-10-15T02:00:00.000Z')
							}
						])
					).of('credit_releases').id;
					yield* t.run_due();
					return id;
				});

			const rel1 = yield* makeRelease(CUSTOMER, '8801', 'XOUT-SEP-1', 'sep-1');
			const rel2 = yield* makeRelease(SUPPLIER, '8802', 'XOUT-SEP-2', 'sep-2');
			// Drain creation notices
			yield* heard;

			// Approve both back-to-back via Finance request + Manager approval
			const req1 = held(
				yield* fayAs.update.credit_releases([
					{
						target: yield* t.target('credit_releases', rel1),
						set: { approval_status: 'approved', route: 'one_time', reason: 'Urgent ship 1' }
					}
				])
			);
			const req2 = held(
				yield* fayAs.update.credit_releases([
					{
						target: yield* t.target('credit_releases', rel2),
						set: { approval_status: 'approved', route: 'one_time', reason: 'Urgent ship 2' }
					}
				])
			);
			yield* miaAs.approvals.decide(req1, { decision: 'approve' });
			yield* miaAs.approvals.decide(req2, { decision: 'approve' });
			const news = yield* heard;

			// Strictly 2 separate individual emails to Leo (Logistics), never grouped; Mia (approver) and Fay (requester) excluded
			expect(news.who).toEqual([
				'leo: Credit release approved · Meridian Materials · XOUT-SEP-2',
				'leo: Credit release approved · Northline Manufacturing · XOUT-SEP-1'
			]);
			expect(news.said.every(({ email }) => email)).toBe(true);
		})
);

// ── 3. ReservationReleaseService: 08:00 auto-release without DO & threshold config ──

it('selects only non-held reserved lines within threshold that have no draft DO', () => {
	const orderA = fixtureId('orders', 'ord-a');
	const orderB = fixtureId('orders', 'ord-b');
	const lineA = fixtureId('order_lines', 'line-a');
	const lineB = fixtureId('order_lines', 'line-b');
	const base = {
		product: PRODUCT,
		unit: 'kg',
		quantity: '20000',
		shipped_quantity: '0',
		line_closed: false,
		reserved: '10000'
	};
	const lines = [
		{
			...base,
			id: lineA,
			revision: 1,
			group: { estimated_delivery_date: PlainDate.make('2026-10-11') },
			order: {
				id: orderA,
				number: 'SO-A',
				direction: 'sales' as const,
				linked: true,
				active: true,
				estimated_delivery_date: PlainDate.make('2026-10-11'),
				warehouse: null,
				owner: null,
				party: null
			}
		},
		{
			...base,
			id: lineB,
			revision: 1,
			group: { estimated_delivery_date: PlainDate.make('2026-10-11') },
			order: {
				id: orderB,
				number: 'SO-B',
				direction: 'sales' as const,
				linked: true,
				active: true,
				estimated_delivery_date: PlainDate.make('2026-10-11'),
				warehouse: null,
				owner: null,
				party: null
			}
		}
	];

	// Without DOs, both are selected; adding lineB to `onDeliveryOrder` keeps only lineA (sensitivity)
	const selected = selectReservationsWithoutDo({
		lines,
		heldOrderIds: new Set(),
		onDeliveryOrder: new Set([lineB]),
		today: PlainDate.make('2026-10-10'),
		thresholdDays: 1
	});
	expect(selected.map((l) => l.id)).toEqual([lineA]);

	const findings = releasedReservationFindings(
		[
			{
				lineId: lineA,
				orderId: orderA,
				product: PRODUCT,
				productName: 'Resin A',
				ownerId: null,
				date: PlainDate.make('2026-10-11'),
				releasedQty: '10000',
				unit: 'kg',
				thresholdDays: 1
			}
		],
		() => []
	);
	expect(findings[0]?.line).toContain('No DO within 1d');
});

it.live(
	'releases no-DO reservations at 08:00 while preserving reservations with a draft DO, outside threshold, or held for approval',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-09T10:00:00Z');
			const admin = yield* t.as(t.admin);
			const heard = yield* listener(t, people);
			yield* stock(t, '100');

			// 1. Due 2026-10-11, 20 MT reserved, NO DO -> released at 2026-10-10 08:00 (threshold = 1d)
			const noDo = yield* sell(t, people.anna, '30', '2026-10-11', '20');
			// 2. Due 2026-10-11, 15 MT reserved, HAS draft DO -> KEPT
			const withDo = yield* sell(t, people.anna, '25', '2026-10-11', '15');
			// 3. Due 2026-10-15, 10 MT reserved, NO DO (outside 1d threshold) -> KEPT
			const farOut = yield* sell(t, people.ben, '20', '2026-10-15', '10');
			// 4. Due 2026-10-11, 10 MT reserved, NO DO, held by approval -> KEPT
			const heldOrder = yield* sell(t, people.anna, '15', '2026-10-11', '10');
			held(
				yield* (yield* t.as(people.anna)).update.orders([
					{
						target: yield* t.target('orders', heldOrder),
						set: { contract_remarks: 'Pending edit' }
					}
				])
			);

			const withDoLine = (yield* admin.query.order_lines({
				name: 'row',
				where: { order: { eq: withDo } },
				limit: 1
			})).rows[0];
			yield* sync(t, 'transactions', [
				{
					erp_id: 'do-keep-1',
					order: withDo,
					kind: 'delivery',
					reference: 'DO-KEEP-1',
					currency: 'SGD',
					status: 'draft',
					issued_on: '2026-10-09',
					total: '100000',
					items: [
						{
							order_line_id: withDoLine?.id ?? '',
							product_name: 'Resin A',
							unit: 'kg',
							quantity: '15000'
						}
					]
				}
			]);
			t.clock.advance('15s');
			yield* heard;

			// 08:00 Asia/Shanghai on 2026-10-10
			t.clock.set('2026-10-10T00:00:30Z');
			const morning = yield* heard;
			const number = yield* numbers(t, [noDo, withDo, farOut, heldOrder]);

			const reservedOf = (orderId: typeof noDo) =>
				Effect.map(
					admin.query.order_lines({ name: 'row', where: { order: { eq: orderId } }, limit: 1 }),
					(res) => Number(res.rows[0]?.reserved ?? 0)
				);

			expect(yield* reservedOf(noDo)).toBe(0);
			expect(yield* reservedOf(withDo)).toBe(15000);
			expect(yield* reservedOf(farOut)).toBe(10000);
			expect(yield* reservedOf(heldOrder)).toBe(10000);

			const miaTitle = morning.who.find((w) => w.startsWith('mia: '));
			expect(miaTitle).toBeDefined();
			const releasedRows = under(
				morning.body(miaTitle ?? ''),
				'Reservations released at 08:00 (no delivery order)'
			);
			expect(releasedRows.join('\n')).toContain(number(noDo));
			expect(releasedRows.join('\n')).not.toContain(number(withDo));
		})
);

// ── 4. FulfillmentWarningService: daily unfulfilled SO & PO warnings with downstream impact ──

it.live(
	'warns every morning on unfulfilled POs and SOs with exact simulated downstream shortage impact',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-09T10:00:00Z');
			const heard = yield* listener(t, people);
			// 20 MT on hand; linked PO brings 40 MT on 2026-10-12 (due in 2d <= 3d); SO-1 needs 50 MT on 2026-10-15
			yield* stock(t, '20');
			const po = yield* buy(t, people.pat, '40', '2026-10-12');
			const so = yield* sell(t, people.ben, '50', '2026-10-15');
			t.clock.advance('15s');
			yield* heard;

			t.clock.set('2026-10-10T00:00:30Z');
			const morning = yield* heard;
			const number = yield* numbers(t, [po, so]);
			const miaTitle = morning.who.find((w) => w.startsWith('mia: '));
			expect(miaTitle).toBeDefined();
			const poRows = under(
				morning.body(miaTitle ?? ''),
				'Unfulfilled purchase orders & downstream impact'
			);
			expect(poRows).toHaveLength(1);
			expect(poRows[0]).toContain(number(po));
			expect(poRows[0]).toContain(`1 downstream SO short: ${number(so)} (−30 MT)`);

			// Sensitivity: if physical stock rises to 100 MT, losing the PO causes no downstream shortage
			yield* stock(t, '100');
			t.clock.set('2026-10-11T00:00:30Z');
			const nextMorning = yield* heard;
			const nextMia = nextMorning.who.find((w) => w.startsWith('mia: '));
			const nextPoRows = under(
				nextMorning.body(nextMia ?? ''),
				'Unfulfilled purchase orders & downstream impact'
			);
			expect(nextPoRows[0]).toContain('No downstream shortage');
		})
);

it.live(
	'ranks shortage-causing POs first and omits non-shortage overdue duplicates from unfulfilled impact tables',
	() =>
		Effect.gen(function* () {
			const { t, people } = yield* open('2026-10-09T10:00:00Z');
			const heard = yield* listener(t, people);
			// 20 MT on hand; old overdue PO (2026-09-01, no shortage relief since upcoming PO covers);
			// upcoming PO-A (due in 1d, 5 MT, no shortage if lost); upcoming PO-B (due in 2d, 40 MT, causes -30 MT shortage!)
			yield* stock(t, '20');
			const stalePo = yield* buy(t, people.pat, '10', '2026-09-01');
			const smallPo = yield* buy(t, people.pat, '5', '2026-10-11');
			const criticalPo = yield* buy(t, people.pat, '40', '2026-10-12');
			const so = yield* sell(t, people.ben, '50', '2026-10-15');
			t.clock.advance('15s');
			yield* heard;

			t.clock.set('2026-10-10T00:00:30Z');
			const morning = yield* heard;
			const number = yield* numbers(t, [stalePo, smallPo, criticalPo, so]);
			const miaTitle = morning.who.find((w) => w.startsWith('mia: ')) ?? '';
			const poRows = under(
				morning.body(miaTitle),
				'Unfulfilled purchase orders & downstream impact'
			);
			// Critical shortage-causing PO must appear FIRST ahead of non-shortage upcoming PO
			expect(poRows[0]).toContain(number(criticalPo));
			expect(poRows[0]).toContain(`1 downstream SO short: ${number(so)}`);
			// Non-shortage stale overdue PO must NOT duplicate into unfulfilled impact table (it lives in Purchase overdue)
			expect(poRows.join('\n')).not.toContain(number(stalePo));
			const overduePoRows = under(morning.body(miaTitle), 'Purchase overdue');
			expect(overduePoRows.join('\n')).toContain(number(stalePo));
		})
);
