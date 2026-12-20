import { createHash } from 'node:crypto';
import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import type { Json } from '@norbital-ai/fuselage';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import {
	computeCreditExposure,
	creditReleaseContentHash,
	evaluateCreditBlock,
	isAdvanceSettlement,
	orderCreditAssessment,
	parseKingdeeReleaseLog,
	planCreditFormula
} from '../src/lib/credit-release.js';
import {
	kingdeeCreditPolicy,
	kingdeeOrgCreditPolicy
} from '../src/integration/kingdee/configuration.js';
import { bindKingdeeOwner, workspace, committed, PROBE_NET30 } from './kit.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';

const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

const fields = (
	[
		[1, '当前单据金额', '+'],
		[2, '已审核发票金额', '+'],
		[4, '已审核的已收款发票金额', '-'],
		[64, '已审核未核销的应收退款单金额', '+'],
		[256, '已审核未核销的收款单金额', '-'],
		[1024, '已审核未核销的预收单金额', '-'],
		[16384, '已审核的销售出库单金额', '+'],
		[65536, '已钩稽的销售出库单金额', '-']
	] as const
).map(([bit, caption, operator]) => ({ bit, caption, operator }));

type MockBill = {
	readonly fid: string;
	readonly status: number;
	readonly cancelled: boolean;
	readonly bill_no: string;
	readonly bill_on: string;
	readonly customer_id: string;
	readonly oper_date: string;
	readonly lines: readonly {
		readonly entry_id: number;
		readonly item_id: string;
		readonly quantity: string;
		readonly amount: string;
		readonly source_type: string | null;
		readonly source_fid: string | null;
		readonly settle_name: string | null;
	}[];
};

type MockCustomer = {
	readonly customer_id: string;
	readonly currency: string;
	readonly credit_limit: string;
	readonly credit_days: number;
	readonly day_control?: boolean;
	readonly invoices_audited: string;
	readonly invoices_paid: string;
	readonly refunds_unsettled: string;
	readonly receipts_unsettled: string;
	readonly advances_unsettled: string;
	readonly stock_out_audited: string;
	readonly stock_out_hooked: string;
	readonly invalid_terms: number;
	readonly overdue_invoices: readonly {
		readonly bill_no: string;
		readonly basis_date: string;
		readonly amount: string;
	}[];
};

type MockLog = {
	readonly log_id: string;
	readonly logged_at: string;
	readonly description: string;
};

const setup = Effect.fnUntraced(function* () {
	const fixture = kingdeeFixture();
	const state: {
		today: string;
		observed: string;
		creditEnabled: string;
		options: Json[];
		orgOptions: Json[];
		bills: MockBill[];
		customers: MockCustomer[];
		logs: MockLog[];
		maxLogId: string;
		snapshotReads: number;
		snapshotTransfers: number;
		logReads: number;
	} = {
		today: '2026-10-15',
		observed: '2026-10-15T04:00:00.000Z',
		creditEnabled: '1',
		options: [{ mask: '83271', control_range: '3', control: 2 }],
		orgOptions: [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }],
		bills: [],
		customers: [],
		logs: [],
		maxLogId: '100',
		snapshotReads: 0,
		snapshotTransfers: 0,
		logReads: 0
	};

	const parseXmlIds = (xml: unknown): string[] =>
		typeof xml === 'string'
			? [...xml.matchAll(/<id>([^<]+)<\/id>/g)].map((m) => m[1] ?? '').filter(Boolean)
			: [];

	const t = yield* workspace({
		now: state.observed,
		source: (op) => {
			if (op.op !== 'call') return fixture.request(op);
			const stmt = String(op.arguments.stmt);
			if (stmt.includes('kingdee-credit-release-test')) {
				expect(stmt).not.toMatch(/ICCreditManager|FPassword/);
				return Effect.succeed({ rows: [] });
			}
			if (stmt.includes('kingdee-credit-release-log-')) {
				state.logReads++;
				const inc = stmt.includes('log-inc');
				const after = inc ? BigInt(String(op.arguments.last_log_id)) : 0n;
				const entries = state.logs
					.filter((row) => BigInt(row.log_id) > after)
					.sort((a, b) =>
						inc
							? Number(BigInt(a.log_id) - BigInt(b.log_id))
							: Number(BigInt(b.log_id) - BigInt(a.log_id))
					)
					.slice(0, inc ? 201 : 200);
				return Effect.succeed({
					rows: [{ max_log_id: state.maxLogId, entries: JSON.stringify(entries) }]
				});
			}
			if (stmt.includes('kingdee-credit-release-bills')) {
				const nos = new Set(parseXmlIds(op.arguments.ids));
				const matched = state.bills.filter((b) => nos.has(b.bill_no));
				return Effect.succeed({ rows: [{ bills: JSON.stringify(matched) }] });
			}
			if (stmt.includes('kingdee-org-credit-release')) {
				expect(stmt).not.toMatch(/ICCreditManager|FPassword/);
				state.snapshotReads++;
				const watchedIds = new Set(parseXmlIds(op.arguments.ids));
				const lastFidText = String(op.arguments.last_fid ?? '');
				const lastFid = lastFidText !== '' ? Number(lastFidText) : null;
				const limitedIds = new Set(state.customers.map((c) => c.customer_id));
				const unaudited = state.bills
					.filter((b) => b.status === 0 && !b.cancelled && limitedIds.has(b.customer_id))
					.map(({ status: _s, cancelled: _c, ...rest }) => rest);
				const watched = state.bills.filter((b) => watchedIds.has(b.fid));
				const recent_audited =
					lastFid === null
						? []
						: state.bills
								.filter(
									(b) =>
										b.status !== 0 &&
										!b.cancelled &&
										limitedIds.has(b.customer_id) &&
										Number(b.fid) > lastFid
								)
								.sort((a, b) => Number(a.fid) - Number(b.fid))
								.slice(0, 501);
				const activeCustomers = new Set([
					...unaudited.map((b) => b.customer_id),
					...watched.map((b) => b.customer_id),
					...recent_audited.map((b) => b.customer_id)
				]);
				const customers = state.customers.filter((c) => activeCustomers.has(c.customer_id));
				const maxDoFid = state.bills
					.filter((b) => b.status !== 0)
					.reduce((max, b) => Math.max(max, Number(b.fid)), 0);
				const entries = JSON.stringify({
					today: state.today,
					credit_enabled: state.creditEnabled,
					options: state.orgOptions,
					fields,
					unaudited,
					customers,
					watched,
					recent_audited
				});
				const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
				const changed = fingerprint !== op.arguments.prior;
				if (changed) state.snapshotTransfers++;
				return Effect.succeed({
					rows: [
						{
							fingerprint,
							oversized: false,
							entries: changed ? entries : null,
							max_do_fid: String(maxDoFid),
							observed_at: state.observed
						}
					]
				});
			}
			if (stmt.includes('kingdee-credit-release')) {
				expect(stmt).not.toMatch(/ICCreditManager|FPassword/);
				state.snapshotReads++;
				const watchedIds = new Set(parseXmlIds(op.arguments.ids));
				const limitedIds = new Set(state.customers.map((c) => c.customer_id));
				const unaudited = state.bills
					.filter((b) => b.status === 0 && !b.cancelled && limitedIds.has(b.customer_id))
					.map(({ status: _s, cancelled: _c, ...rest }) => rest);
				const activeCustomers = new Set(unaudited.map((b) => b.customer_id));
				const customers = state.customers.filter((c) => activeCustomers.has(c.customer_id));
				const watched = state.bills.filter((b) => watchedIds.has(b.fid));
				const entries = JSON.stringify({
					today: state.today,
					credit_enabled: state.creditEnabled,
					options: state.options,
					fields,
					unaudited,
					customers,
					watched
				});
				const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
				const changed = fingerprint !== op.arguments.prior;
				if (changed) state.snapshotTransfers++;
				return Effect.succeed({
					rows: [
						{
							fingerprint,
							oversized: false,
							entries: changed ? entries : null,
							observed_at: state.observed
						}
					]
				});
			}
			return fixture.request(op);
		}
	});

	const admin = yield* t.as(t.admin);
	const seller = t.member(['sales'], { teams: ['sales'] });
	const manager = t.member(['manager'], { teams: ['commercial_managers'] });
	const finance = t.member(['finance'], { teams: ['finance'] });
	const crc = t.member(['crc'], { teams: ['crc'] });
	const logistics = t.member(['logistics'], { teams: ['logistics'] });
	const salesAs = yield* t.as(seller);
	const managerAs = yield* t.as(manager);
	const financeAs = yield* t.as(finance);
	const crcAs = yield* t.as(crc);
	const logisticsAs = yield* t.as(logistics);

	const instance = fixtureId('sys_integration', 'kingdee');
	yield* bindKingdeeOwner(t, fixtureId('sys_user', seller.id));
	const configuration = {
		...fixture.configuration(),
		creditAccount: fixture.configuration().writeAccount,
		creditPolicy: kingdeeCreditPolicy
	};
	yield* admin.act({
		'sys_integration.update': [{ target: { id: instance }, set: { configuration } }]
	});
	yield* t.pull('parties');
	const read = () =>
		admin.query({
			credit_releases: { where: { source: { eq: instance } }, order_by: { observed_at: 'asc' } }
		});
	const notices = () =>
		t.db.rows(Schema.Struct({ member: Schema.String, title: Schema.String }), {
			text: 'SELECT member, title FROM sys_notification ORDER BY at, member',
			params: []
		});
	const syncHealth = () =>
		t.db
			.rows(
				Schema.Struct({
					health: Schema.NullOr(
						Schema.Struct({
							state: Schema.String,
							code: Schema.optionalKey(Schema.String),
							message: Schema.optionalKey(Schema.String)
						})
					)
				}),
				{
					text: 'SELECT health FROM sys_sync WHERE instance=$1 AND sync=$2',
					params: [instance, 'credit_releases.sync.kingdee']
				}
			)
			.pipe(Effect.map((rows) => rows[0]?.health ?? null));
	return {
		t,
		fixture,
		state,
		instance,
		configuration,
		admin,
		seller,
		manager,
		finance,
		crc,
		logistics,
		salesAs,
		managerAs,
		financeAs,
		crcAs,
		logisticsAs,
		read,
		notices,
		syncHealth
	};
});

it.effect(
	'computes exact KIS exposure including current DO, boundaries, content hash and log parsing',
	() =>
		Effect.gen(function* () {
			const plan = planCreditFormula('83271', fields);
			expect(plan.ok).toBe(true);
			if (!plan.ok) return;
			// Matches verified KIS TEST arithmetic: 2400 (inv) + 2400 + 13560 (audited DOs) + 12204 (current DO) = 30564
			const used = computeCreditExposure(
				plan.items,
				{
					invoices_audited: '5560330.00',
					invoices_paid: '5557930.00',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '5573890.00',
					stock_out_hooked: '5557930.00'
				},
				'12204.00'
			);
			expect(used).toBe('30564.00');
			// Exactly at limit passes; 0.01 over blocks
			expect(
				evaluateCreditBlock({
					controlRange: 3,
					limit: '30564.00',
					used,
					creditDays: 30,
					overdueInvoices: [],
					today: '2026-10-15'
				})
			).toEqual({ blocked: false });
			expect(
				evaluateCreditBlock({
					controlRange: 3,
					limit: '30563.99',
					used,
					creditDays: 30,
					overdueInvoices: [{ bill_no: 'INV-1', basis_date: '2026-09-14', amount: '2400.00' }],
					today: '2026-10-15'
				})
			).toEqual({
				blocked: true,
				reasons: ['over_limit', 'overdue'],
				over_limit: '0.01',
				overdue_days: 1,
				oldest_overdue_bill: 'INV-1'
			});
			// Content hash is line-order independent and changes when quantity/amount changes
			const h1 = creditReleaseContentHash('100.00', [
				{ item_id: '301', quantity: '10.000', amount: '60.00' },
				{ item_id: '302', quantity: '5', amount: '40' }
			]);
			const h2 = creditReleaseContentHash('100', [
				{ item_id: '302', quantity: '5.0', amount: '40.00' },
				{ item_id: '301', quantity: '10', amount: '60' }
			]);
			const h3 = creditReleaseContentHash('100.00', [
				{ item_id: '301', quantity: '9', amount: '60.00' },
				{ item_id: '302', quantity: '5', amount: '40' }
			]);
			expect(h1).toBe(h2);
			expect(h1).not.toBe(h3);
			// KIS XS100016 log parsing & advance settlement predicate
			expect(
				parseKingdeeReleaseLog({
					log_id: '9001',
					logged_at: '2026-10-15T05:00:00.000Z',
					description: '销售出库 - XOUT-10001 由 controller_a 授信通过信用检查'
				})
			).toEqual({
				logId: '9001',
				billNo: 'XOUT-10001',
				kisUser: 'controller_a',
				releasedAt: '2026-10-15T05:00:00.000Z'
			});
			expect(
				parseKingdeeReleaseLog({
					log_id: '9002',
					logged_at: '2026-10-15T05:01:00.000Z',
					description: '销售出库 - XOUT/2026.10-01 由 controller_a 授信通过信用检查'
				})
			).toEqual({
				logId: '9002',
				billNo: 'XOUT/2026.10-01',
				kisUser: 'controller_a',
				releasedAt: '2026-10-15T05:01:00.000Z'
			});
			expect(isAdvanceSettlement('款到发货')).toBe(true);
			expect(isAdvanceSettlement('预付30%，发货前付清')).toBe(true);
			expect(isAdvanceSettlement('月结30天')).toBe(false);
			// Order-level early warning assessment
			expect(
				orderCreditAssessment(
					{ currency: 'CNY', credit_limit: '10000.00', credit_used: '4000.00', credit_hold: false },
					'CNY',
					'5000.00'
				)
			).toBeNull();
			expect(
				orderCreditAssessment(
					{ currency: 'CNY', credit_limit: '10000.00', credit_used: '4000.00', credit_hold: false },
					'CNY',
					'6500.00'
				)
			).toEqual({
				held: false,
				currency: 'CNY',
				creditLimit: '10000.00',
				creditUsed: '4000.00',
				currentOver: null,
				projectedUsed: '10500.00',
				projectedOver: '500.00'
			});
			expect(
				orderCreditAssessment(
					{ currency: 'CNY', credit_limit: '10000.00', credit_used: '4000.00', credit_hold: false },
					'USD',
					'50000.00'
				)
			).toBeNull();
			expect(
				orderCreditAssessment(
					{ currency: 'CNY', credit_limit: '10000.00', credit_used: '12500.00', credit_hold: true },
					'CNY',
					null
				)
			).toEqual({
				held: true,
				currency: 'CNY',
				creditLimit: '10000.00',
				creditUsed: '12500.00',
				currentOver: '2500.00',
				projectedUsed: null,
				projectedOver: null
			});
		})
);

it.live(
	'detects blocked unaudited DOs, runs two-step formal approval, confirms XS100016 release with grace, and isolates logistics',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			// Create and confirm an owned sales order by the sales rep so sales policy scopes this DO
			yield* s.t.pull('products');
			yield* s.t.pull('warehouses');
			yield* s.t.pull('settlements');
			const party = firstRow(
				(yield* s.admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties
					.rows
			).id;
			const product = firstRow(
				(yield* s.admin.query({ products: { where: { external_code: { eq: '301' } } } })).products
					.rows
			).id;
			const warehouse = firstRow(
				(yield* s.admin.query({ warehouses: { where: { external_code: { eq: '502' } } } }))
					.warehouses.rows
			).id;
			const order = committed(
				'orders',
				yield* s.admin.act({
					'orders.create': [
						{
							contract_remarks: 'Credit release order',
							direction: 'sales',
							party,
							owner: fixtureId('sys_user', s.seller.id),
							warehouse,
							currency: 'CNY',
							payment_terms: PROBE_NET30,
							lines: [{ product, quantity: '1000', unit_price: '13.56', tax_rate: '13' }]
						}
					]
				})
			);
			committed(
				'orders',
				yield* s.salesAs.act({
					'orders.update': [{ target: yield* s.t.at('orders', order), set: { linked: true } }]
				})
			);
			yield* s.t.deliver();
			yield* s.t.pull('orders');
			const soFid = [...s.fixture.submissions.values()].at(-1)?.remote;
			if (!soFid) throw new Error('Expected submitted SO');

			// Dormant check: with no unaudited DOs, quiet poll transfers once (baseline) then stays quiet
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);
			const transfersBefore = s.state.snapshotTransfers;
			yield* s.t.pull('credit_releases');
			expect(s.state.snapshotTransfers).toBe(transfersBefore);

			// Customer 101 has baseline used 4800 < limit 5000 (NOT held before DO!),
			// plus an unaudited DO of 100 (total 4900 <= 5000 -> NOT blocked)
			// and an unaudited DO of 13560 (total 18360 > 5000 -> BLOCKED!)
			// plus a non-CNY customer 999 that is refused individually without breaking customer 101.
			s.state.customers = [
				{
					customer_id: '101',
					currency: 'CNY',
					credit_limit: '5000.00',
					credit_days: 30,
					invoices_audited: '4800.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				},
				{
					customer_id: '999',
					currency: 'USD',
					credit_limit: '1000.00',
					credit_days: 0,
					invoices_audited: '2000.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				}
			];
			s.state.bills = [
				{
					fid: '70001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-OK-1',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000001',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '100.00',
							source_type: '81',
							source_fid: soFid,
							settle_name: '月结30天'
						}
					]
				},
				{
					fid: '70002',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-BLK-2',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000002',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '1000',
							amount: '13560.00',
							source_type: '81',
							source_fid: soFid,
							settle_name: '月结30天'
						}
					]
				}
			];

			yield* s.t.pull('credit_releases');
			const created = (yield* s.read()).credit_releases.rows;
			expect(created).toHaveLength(1);
			const blocked = firstRow(created);
			expect(blocked).toMatchObject({
				bill_number: 'XOUT-BLK-2',
				delivery_fid: '70002',
				order,
				status: 'blocked',
				block_reasons: ['over_limit']
			});
			expect(sameDecimal(blocked.bill_amount, '13560.00')).toBe(true);
			expect(sameDecimal(blocked.credit_used, '18360.00')).toBe(true);
			expect(sameDecimal(blocked.over_limit, '13360.00')).toBe(true);

			// Logistics reads credit_releases via its price-free output
			const logRows = (yield* s.logisticsAs.query({
				credit_releases: { where: { id: { eq: blocked.id } }, output: 'logistics' }
			})).credit_releases.rows;
			expect(logRows).toHaveLength(1);
			expect(logRows[0]).toMatchObject({ bill_number: 'XOUT-BLK-2', status: 'blocked' });
			expect('credit_limit' in (logRows[0] ?? {})).toBe(false);

			// Sales requests permanent limit <= current -> refused
			expect(
				yield* Effect.flip(
					s.salesAs.act({
						'credit_releases.update': [
							{
								target: yield* s.t.at('credit_releases', blocked.id),
								set: {
									approval_status: 'approved',
									route: 'permanent',
									proposed_limit: '5000.00'
								}
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_proposed_limit' });

			// Sales requests one-time special release -> held for 2-step approval (crc -> commercial_managers)
			const reqId = held(
				yield* s.salesAs.act({
					'credit_releases.update': [
						{
							target: yield* s.t.at('credit_releases', blocked.id),
							set: {
								approval_status: 'approved',
								route: 'one_time',
								reason: 'Confirmed shipment with payment due next week'
							}
						}
					]
				})
			);
			// Requester cannot approve own request; Sales Manager cannot jump Step 1 before CRC
			yield* Effect.flip(s.salesAs.approvals.decide(reqId, { decision: 'approve' }));
			yield* Effect.flip(s.managerAs.approvals.decide(reqId, { decision: 'approve' }));
			yield* s.crcAs.approvals.decide(reqId, { decision: 'approve' });
			yield* s.managerAs.approvals.decide(reqId, { decision: 'approve' });
			yield* s.t.run_due();

			const approved = firstRow((yield* s.read()).credit_releases.rows);
			expect(approved).toMatchObject({
				status: 'approved',
				route: 'one_time',
				approved_content_hash: blocked.content_hash
			});
			// Notifications reached CRC, Finance, Logistics and the order's salesperson on approval
			const approvedNotices = (yield* s.notices()).filter(
				(n) => n.title === 'Credit release approved: XOUT-BLK-2'
			);
			expect(approvedNotices.map((n) => n.member).sort()).toEqual(
				[s.crc.id, s.finance.id, s.logistics.id, s.seller.id].sort()
			);

			// Tick 1 after KIS audit BEFORE t_Log arrives: 1-tick grace stamps audit_seen_at without closing
			s.state.observed = '2026-10-15T04:01:00.000Z';
			s.state.bills = s.state.bills.map((b) => (b.fid === '70002' ? { ...b, status: 1 } : b));
			yield* s.t.pull('credit_releases');
			const graced = firstRow((yield* s.read()).credit_releases.rows);
			expect(graced.status).toBe('approved');
			expect(graced.audit_seen_at).toBe('2026-10-15T04:01:00.000Z');

			// Tick 2: t_Log XS100016 arrives -> closes as released with KIS user
			s.state.observed = '2026-10-15T04:02:00.000Z';
			s.state.maxLogId = '105';
			s.state.logs = [
				{
					log_id: '105',
					logged_at: '2026-10-15T04:01:05.000Z',
					description: '销售出库 - XOUT-BLK-2 由 kis_controller 授信通过信用检查'
				}
			];
			yield* s.t.pull('credit_releases');
			const released = firstRow((yield* s.read()).credit_releases.rows);
			expect(released).toMatchObject({
				status: 'released',
				released_by: 'kis_controller',
				release_log_key: '105'
			});
		})
);

it.live(
	'supersedes an approval when KIS edits a DO and records unapproved XS100016 releases as bypassed',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			s.state.customers = [
				{
					customer_id: '101',
					currency: 'CNY',
					credit_limit: '1000.00',
					credit_days: 30,
					invoices_audited: '900.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				}
			];
			s.state.bills = [
				{
					fid: '80001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-EDIT-1',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000010',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			const initial = firstRow((yield* s.read()).credit_releases.rows);
			// Manager requests permanent limit increase -> Finance approves
			const req = held(
				yield* s.managerAs.act({
					'credit_releases.update': [
						{
							target: yield* s.t.at('credit_releases', initial.id),
							set: {
								approval_status: 'approved',
								route: 'permanent',
								proposed_limit: '5000.00',
								reason: 'Annual volume expansion'
							}
						}
					]
				})
			);
			yield* s.crcAs.approvals.decide(req, { decision: 'approve' });
			expect(firstRow((yield* s.read()).credit_releases.rows).status).toBe('approved');

			// Clerk edits DO amount in KIS (500 -> 900, oper_date bumps) -> prior approval invalidates in-place on the single DO record
			s.state.observed = '2026-10-15T04:05:00.000Z';
			s.state.bills = [
				{
					...firstRow(s.state.bills),
					oper_date: '0x0000000000000020',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '18',
							amount: '900.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			const afterEdit = (yield* s.read()).credit_releases.rows;
			expect(afterEdit).toHaveLength(1);
			const reopened = firstRow(afterEdit);
			expect(reopened.id).toBe(initial.id);
			expect(reopened.status).toBe('blocked');
			expect(reopened.approval_status).toBe('none');
			expect(sameDecimal(reopened.bill_amount ?? null, '900.00')).toBe(true);

			// Clerk releases the unapproved reopened DO in KIS with 特批 password -> same single record transitions to bypassed
			s.state.observed = '2026-10-15T04:06:00.000Z';
			s.state.bills = [{ ...firstRow(s.state.bills), status: 1 }];
			s.state.maxLogId = '201';
			s.state.logs = [
				{
					log_id: '201',
					logged_at: '2026-10-15T04:05:50.000Z',
					description: '销售出库 - XOUT-EDIT-1 由 bypass_user 授信通过信用检查'
				}
			];
			yield* s.t.pull('credit_releases');
			const afterBypass = (yield* s.read()).credit_releases.rows;
			expect(afterBypass).toHaveLength(1);
			expect(afterBypass.find((r) => r.id === reopened.id)).toMatchObject({
				status: 'bypassed',
				released_by: 'bypass_user'
			});

			// Direct bypass of a brand-new DO never seen unaudited -> opens a bypassed audit row directly
			s.state.observed = '2026-10-15T04:07:00.000Z';
			s.state.bills = [
				...s.state.bills,
				{
					fid: '80002',
					status: 1,
					cancelled: false,
					bill_no: 'XOUT-DIRECT-2',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000030',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '20',
							amount: '1200.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			s.state.maxLogId = '202';
			s.state.logs = [
				...s.state.logs,
				{
					log_id: '202',
					logged_at: '2026-10-15T04:06:50.000Z',
					description: '销售出库 - XOUT-DIRECT-2 由 bypass_user 授信通过信用检查'
				}
			];
			yield* s.t.pull('credit_releases');
			const direct = (yield* s.read()).credit_releases.rows.find(
				(r) => r.bill_number === 'XOUT-DIRECT-2'
			);
			expect(direct).toMatchObject({
				status: 'bypassed',
				released_by: 'bypass_user',
				release_log_key: '202'
			});
			yield* s.t.run_due();
			const bypassNotices = (yield* s.notices()).filter(
				(n) => n.title === 'Unapproved Kingdee credit release: XOUT-DIRECT-2'
			);
			expect(bypassNotices.map((n) => n.member).sort()).toEqual(
				[s.crc.id, s.finance.id, s.manager.id].sort()
			);
		})
);

it.live(
	'stays dormant when credit policy is off, enforces sales scoping, clears on payment or normal audit, and withdraws deleted DOs',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			// Dormant when creditPolicy is cleared -> zero SQL calls
			yield* s.admin.act({
				'sys_integration.update': [
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditPolicy: null } }
					}
				]
			});
			yield* s.t.pull('credit_releases');
			expect(s.state.snapshotReads).toBe(0);
			expect(s.state.logReads).toBe(0);

			// Re-enable native credit policy
			yield* s.admin.act({
				'sys_integration.update': [
					{ target: { id: s.instance }, set: { configuration: s.configuration } }
				]
			});
			const otherSeller = s.t.member(['sales'], { teams: ['sales'], email: 'other@test.example' });
			const otherSalesAs = yield* s.t.as(otherSeller);

			s.state.customers = [
				{
					customer_id: '101',
					currency: 'CNY',
					credit_limit: '1000.00',
					credit_days: 30,
					invoices_audited: '800.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				}
			];
			s.state.bills = [
				{
					fid: '90001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-PAY-1',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000001',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '90002',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-DEL-2',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000002',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '600.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '90003',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-CLR-3',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000003',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '700.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];

			yield* s.t.pull('credit_releases');
			const rows = (yield* s.read()).credit_releases.rows;
			expect(rows).toHaveLength(3);

			// Unrelated salesperson sees none of these unlinked credit releases
			expect(
				(yield* otherSalesAs.query({ credit_releases: {} })).credit_releases.rows
			).toHaveLength(0);
			const clearTarget = rows.find((r) => r.bill_number === 'XOUT-CLR-3');
			if (!clearTarget) throw new Error('Expected XOUT-CLR-3');

			// Member cannot spoof approved_content_hash directly
			expect(
				yield* Effect.flip(
					s.managerAs.act({
						'credit_releases.update': [
							{
								target: yield* s.t.at('credit_releases', clearTarget.id),
								set: {
									approval_status: 'approved',
									route: 'one_time',
									approved_content_hash: 'deadbeef'
								}
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused' });

			// Approve XOUT-CLR-3 (manager -> crc)
			const req = held(
				yield* s.managerAs.act({
					'credit_releases.update': [
						{
							target: yield* s.t.at('credit_releases', clearTarget.id),
							set: { approval_status: 'approved', route: 'one_time', reason: 'Cleared on receipt' }
						}
					]
				})
			);
			yield* s.crcAs.approvals.decide(req, { decision: 'approve' });

			// 1) Customer pays 500 -> XOUT-PAY-1 (300 + 500 <= 1000) clears while still unaudited
			// 2) XOUT-DEL-2 is deleted in KIS -> withdraws
			// 3) XOUT-CLR-3 audits normally without XS100016 -> grace tick 1, then clears on tick 2
			const clrBill = s.state.bills[2];
			if (!clrBill) throw new Error('Expected third bill');
			s.state.customers = [{ ...firstRow(s.state.customers), invoices_paid: '500.00' }];
			s.state.bills = [firstRow(s.state.bills), { ...clrBill, status: 1 }];
			s.state.observed = '2026-10-15T04:10:00.000Z';
			yield* s.t.pull('credit_releases');
			let after = (yield* s.read()).credit_releases.rows;
			expect(after.find((r) => r.bill_number === 'XOUT-PAY-1')?.status).toBe('cleared');
			expect(after.find((r) => r.bill_number === 'XOUT-DEL-2')?.status).toBe('withdrawn');
			expect(after.find((r) => r.bill_number === 'XOUT-CLR-3')?.status).toBe('approved');
			expect(after.find((r) => r.bill_number === 'XOUT-CLR-3')?.audit_seen_at).toBe(
				'2026-10-15T04:10:00.000Z'
			);

			// Tick 2 with NOTHING changed in Kingdee and still no XS100016 -> grace expires and closes as cleared
			s.state.observed = '2026-10-15T04:11:00.000Z';
			yield* s.t.pull('credit_releases');
			after = (yield* s.read()).credit_releases.rows;
			expect(after.find((r) => r.bill_number === 'XOUT-CLR-3')?.status).toBe('cleared');
		})
);

it.live(
	'surfaces creditDetection attention on KIS misconfiguration, invalid customer profiles, unmatched/unparseable logs, and pages >200 t_Log entries',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			// 1. Malformed ICCreditOption (unsupported control = 9) -> attention health, recovers to ready when fixed
			s.state.options = [{ mask: '83271', control_range: '3', control: 9 }];
			yield* s.t.pull('credit_releases');
			expect(yield* s.syncHealth()).toMatchObject({
				state: 'attention',
				code: 'creditDetection'
			});
			s.state.options = [{ mask: '83271', control_range: '3', control: 2 }];
			yield* s.t.pull('credit_releases');
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });

			// 2. Unusable non-CNY customer with an unaudited DO raises attention without breaking valid CNY customer detection
			s.state.customers = [
				{
					customer_id: '101',
					currency: 'CNY',
					credit_limit: '1000.00',
					credit_days: 30,
					invoices_audited: '900.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				},
				{
					customer_id: '999',
					currency: 'USD',
					credit_limit: '1000.00',
					credit_days: 30,
					invoices_audited: '2000.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				}
			];
			s.state.bills = [
				{
					fid: '71001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-GOOD-101',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000101',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '71002',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-BAD-999',
					bill_on: '2026-10-15',
					customer_id: '999',
					oper_date: '0x0000000000000102',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows.map((r) => r.bill_number)).toEqual([
				'XOUT-GOOD-101'
			]);
			const badCustHealth = yield* s.syncHealth();
			expect(badCustHealth).toMatchObject({ state: 'attention', code: 'creditDetection' });
			expect(badCustHealth?.message).toContain('XOUT-BAD-999');

			// Remove the bad-customer DO -> attention clears
			s.state.bills = [firstRow(s.state.bills)];
			yield* s.t.pull('credit_releases');
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });

			// 3. Unmatched + unparseable XS100016 logs raise attention
			s.state.maxLogId = '302';
			s.state.logs = [
				{
					log_id: '301',
					logged_at: '2026-10-15T04:15:00.000Z',
					description: '销售出库 - XOUT-GHOST-1 由 ghost_user 授信通过信用检查'
				},
				{
					log_id: '302',
					logged_at: '2026-10-15T04:15:01.000Z',
					description: '销售出库 异常格式 信用检查'
				}
			];
			yield* s.t.pull('credit_releases');
			const logHealth = yield* s.syncHealth();
			expect(logHealth).toMatchObject({ state: 'attention', code: 'creditDetection' });
			expect(logHealth?.message).toContain('#302');
			expect(logHealth?.message).toContain('XOUT-GHOST-1');

			// 4. Incremental t_Log pagination (>200 rows) pulls page 2 without skipping entry #201
			const fillerLogs: MockLog[] = Array.from({ length: 200 }, (_, i) => ({
				log_id: String(1001 + i),
				logged_at: '2026-10-15T04:20:00.000Z',
				description: `销售订单 - SO-${i} 信用记录`
			}));
			const targetLog: MockLog = {
				log_id: '1201',
				logged_at: '2026-10-15T04:21:00.000Z',
				description: '销售出库 - XOUT-PAGE2-201 由 late_user 授信通过信用检查'
			};
			s.state.bills = [
				...s.state.bills,
				{
					fid: '71201',
					status: 1,
					cancelled: false,
					bill_no: 'XOUT-PAGE2-201',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000201',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '400.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			s.state.maxLogId = '1201';
			s.state.logs = [...s.state.logs, ...fillerLogs, targetLog];
			const logReadsBefore = s.state.logReads;
			yield* s.t.pull('credit_releases');
			expect(s.state.logReads - logReadsBefore).toBeGreaterThanOrEqual(2);
			const page2Row = (yield* s.read()).credit_releases.rows.find(
				(r) => r.bill_number === 'XOUT-PAGE2-201'
			);
			expect(page2Row).toMatchObject({
				status: 'bypassed',
				released_by: 'late_user',
				release_log_key: '1201'
			});
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });
		})
);

it.live(
	'detects blocked DOs, approved releases, unapproved & direct fast-audit bypasses, and clears under kis-org-credit-v1',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			yield* s.admin.act({
				'sys_integration.update': [
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditPolicy: kingdeeOrgCreditPolicy } }
					}
				]
			});
			// Pre-existing historical audited DO before watermark must NOT be flagged
			s.state.customers = [
				{
					customer_id: '101',
					currency: 'CNY',
					credit_limit: '5000.00',
					credit_days: 0,
					invoices_audited: '4800.00',
					invoices_paid: '0',
					refunds_unsettled: '0',
					receipts_unsettled: '0',
					advances_unsettled: '0',
					stock_out_audited: '0',
					stock_out_hooked: '0',
					invalid_terms: 0,
					overdue_invoices: []
				}
			];
			s.state.bills = [
				{
					fid: '80000',
					status: 1,
					cancelled: false,
					bill_no: 'XOUT-OLD-0',
					bill_on: '2026-10-01',
					customer_id: '101',
					oper_date: '0x0000000000000001',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '1000.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);
			expect(s.state.logReads).toBe(0);

			// Add 1 within-limit DO and 3 over-limit unaudited DOs
			s.state.bills = [
				...s.state.bills,
				{
					fid: '81001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-OK',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000011',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '1',
							amount: '100.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '81002',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-APP',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000012',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '5',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '81003',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-BYP',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000013',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '6',
							amount: '600.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '81004',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-CLR',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000014',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '4',
							amount: '400.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			const opened = (yield* s.read()).credit_releases.rows;
			expect(opened.map((r) => r.bill_number).sort()).toEqual([
				'XOUT-ORG-APP',
				'XOUT-ORG-BYP',
				'XOUT-ORG-CLR'
			]);

			// Approve XOUT-ORG-APP (manager -> crc)
			const appRow = opened.find((r) => r.bill_number === 'XOUT-ORG-APP');
			if (!appRow) throw new Error('Expected XOUT-ORG-APP');
			const req = held(
				yield* s.managerAs.act({
					'credit_releases.update': [
						{
							target: yield* s.t.at('credit_releases', appRow.id),
							set: { approval_status: 'approved', route: 'one_time', reason: 'Approved release' }
						}
					]
				})
			);
			yield* s.crcAs.approvals.decide(req, { decision: 'approve' });

			// In Kingdee:
			// - XOUT-ORG-APP (approved) audits while over limit -> released
			// - XOUT-ORG-BYP (unapproved) audits while over limit -> bypassed
			// - XOUT-ORG-FAST (brand-new, created & audited between polls!) -> bypassed directly
			s.state.observed = '2026-10-15T04:05:00.000Z';
			s.state.customers = [{ ...firstRow(s.state.customers), stock_out_audited: '1800.00' }];
			s.state.bills = [
				...s.state.bills.map((b) =>
					b.fid === '81002' || b.fid === '81003' ? { ...b, status: 1 } : b
				),
				{
					fid: '81005',
					status: 1,
					cancelled: false,
					bill_no: 'XOUT-ORG-FAST',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000015',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '7',
							amount: '700.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			yield* s.t.run_due();
			const afterAudit = (yield* s.read()).credit_releases.rows;
			expect(afterAudit.find((r) => r.bill_number === 'XOUT-ORG-APP')).toMatchObject({
				status: 'released',
				released_by: 'kingdee-audit'
			});
			expect(afterAudit.find((r) => r.bill_number === 'XOUT-ORG-BYP')).toMatchObject({
				status: 'bypassed',
				released_by: 'kingdee-audit'
			});
			const fastBypass = afterAudit.find((r) => r.bill_number === 'XOUT-ORG-FAST');
			expect(fastBypass).toMatchObject({
				status: 'bypassed',
				released_by: 'kingdee-audit',
				block_reasons: ['over_limit']
			});
			expect(sameDecimal(fastBypass?.over_limit ?? null, '1600.00')).toBe(true);
			const bypassTitles = (yield* s.notices())
				.filter((n) => n.title.startsWith('Unapproved Kingdee credit release:'))
				.map((n) => n.title);
			expect(bypassTitles).toContain('Unapproved Kingdee credit release: XOUT-ORG-BYP');
			expect(bypassTitles).toContain('Unapproved Kingdee credit release: XOUT-ORG-FAST');

			// Customer pays down within limit and XOUT-ORG-CLR audits -> cleared (not bypassed)
			s.state.observed = '2026-10-15T04:10:00.000Z';
			s.state.customers = [
				{ ...firstRow(s.state.customers), invoices_paid: '3000.00', stock_out_audited: '2200.00' }
			];
			s.state.bills = s.state.bills.map((b) => (b.fid === '81004' ? { ...b, status: 1 } : b));
			yield* s.t.pull('credit_releases');
			const finalRows = (yield* s.read()).credit_releases.rows;
			expect(finalRows.find((r) => r.bill_number === 'XOUT-ORG-CLR')?.status).toBe('cleared');
			// Unlinked unaudited DO within credit limit is still blocked when customer has an overdue AR invoice
			s.state.observed = '2026-10-15T04:15:00.000Z';
			s.state.customers = [
				{
					...firstRow(s.state.customers),
					invoices_audited: '1000.00',
					invoices_paid: '0',
					stock_out_audited: '0',
					overdue_invoices: [
						{ bill_no: 'INV-OVERDUE-1', basis_date: '2026-10-05', amount: '1000.00' }
					]
				}
			];
			s.state.bills = [
				...s.state.bills,
				{
					fid: '81006',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-OVD',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000016',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '1',
							amount: '100.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* s.t.pull('credit_releases');
			const overdueRow = (yield* s.read()).credit_releases.rows.find(
				(r) => r.bill_number === 'XOUT-ORG-OVD'
			);
			expect(overdueRow).toMatchObject({
				status: 'blocked',
				block_reasons: ['overdue'],
				overdue_days: 10,
				oldest_overdue_bill: 'INV-OVERDUE-1',
				order: null
			});
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });
		})
);

it.live(
	'applies permanent raises and temporary one-time bumps with auto-restore under kis-org-credit-v1',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const writes: Array<{ kind: string; args: Record<string, unknown> }> = [];
			const state: {
				today: string;
				observed: string;
				bills: MockBill[];
				customers: MockCustomer[];
			} = {
				today: '2026-10-15',
				observed: '2026-10-15T04:00:00.000Z',
				bills: [],
				customers: [
					{
						customer_id: '101',
						currency: 'CNY',
						credit_limit: '5000.00',
						credit_days: 0,
						invoices_audited: '4800.00',
						invoices_paid: '0',
						refunds_unsettled: '0',
						receipts_unsettled: '0',
						advances_unsettled: '0',
						stock_out_audited: '0',
						stock_out_hooked: '0',
						invalid_terms: 0,
						overdue_invoices: []
					}
				]
			};
			const parseXmlIds = (xml: unknown): string[] =>
				typeof xml === 'string'
					? [...xml.matchAll(/<id>([^<]+)<\/id>/g)].map((m) => m[1] ?? '').filter(Boolean)
					: [];

			const t = yield* workspace({
				now: state.observed,
				source: (op) => {
					if (op.op !== 'call') return fixture.request(op);
					const stmt = String(op.arguments.stmt);
					if (stmt.includes('kingdee-credit-limit-write')) {
						writes.push({ kind: 'permanent', args: { ...op.arguments } });
						return Effect.succeed({
							rows: [
								{
									status: 'ok',
									detail: '',
									customer_id: String(op.arguments.party ?? ''),
									credit_limit: String(op.arguments.amount || '0'),
									credit_days: String(op.arguments.credit_days || '0')
								}
							]
						});
					}
					if (stmt.includes('kingdee-temp-credit-bump-apply')) {
						writes.push({ kind: 'temp_apply', args: { ...op.arguments } });
						const bumpedLimit = String(op.arguments.amount || '0');
						state.customers = state.customers.map((c) =>
							c.customer_id === String(op.arguments.party ?? '')
								? { ...c, credit_limit: bumpedLimit }
								: c
						);
						return Effect.succeed({
							rows: [
								{
									status: 'ok',
									detail: '',
									customer_id: String(op.arguments.party ?? ''),
									credit_limit: bumpedLimit,
									credit_days: String(op.arguments.credit_days || '0')
								}
							]
						});
					}
					if (stmt.includes('kingdee-temp-credit-bump-restore')) {
						writes.push({ kind: 'temp_restore', args: { ...op.arguments } });
						const restoredLimit = String(op.arguments.floor_amount || '0');
						state.customers = state.customers.map((c) =>
							c.customer_id === String(op.arguments.party ?? '')
								? { ...c, credit_limit: restoredLimit }
								: c
						);
						return Effect.succeed({
							rows: [
								{
									status: 'ok',
									detail: '',
									customer_id: String(op.arguments.party ?? ''),
									credit_limit: restoredLimit,
									credit_days: String(op.arguments.floor_days || '0')
								}
							]
						});
					}
					if (stmt.includes('kingdee-org-credit-release')) {
						const watchedIds = new Set(parseXmlIds(op.arguments.ids));
						const lastFidText = String(op.arguments.last_fid ?? '');
						const lastFid = lastFidText !== '' ? Number(lastFidText) : null;
						const limitedIds = new Set(state.customers.map((c) => c.customer_id));
						const unaudited = state.bills
							.filter((b) => b.status === 0 && !b.cancelled && limitedIds.has(b.customer_id))
							.map(({ status: _s, cancelled: _c, ...rest }) => rest);
						const watched = state.bills.filter((b) => watchedIds.has(b.fid));
						const recent_audited =
							lastFid === null
								? []
								: state.bills.filter(
										(b) =>
											b.status !== 0 &&
											!b.cancelled &&
											limitedIds.has(b.customer_id) &&
											Number(b.fid) > lastFid
									);
						const maxDoFid = state.bills
							.filter((b) => b.status !== 0)
							.reduce((max, b) => Math.max(max, Number(b.fid)), 0);
						const entries = JSON.stringify({
							today: state.today,
							credit_enabled: '1',
							options: [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }],
							fields: [],
							unaudited,
							customers: state.customers,
							watched,
							recent_audited
						});
						const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
						const changed = fingerprint !== op.arguments.prior;
						return Effect.succeed({
							rows: [
								{
									fingerprint,
									oversized: false,
									entries: changed ? entries : null,
									max_do_fid: String(maxDoFid),
									observed_at: state.observed
								}
							]
						});
					}
					return fixture.request(op);
				}
			});

			const admin = yield* t.as(t.admin);
			const manager = t.member(['manager'], { teams: ['commercial_managers'] });
			const crc = t.member(['crc'], { teams: ['crc'] });
			const managerAs = yield* t.as(manager);
			const crcAs = yield* t.as(crc);
			const instance = fixtureId('sys_integration', 'kingdee');
			const configuration = {
				...fixture.configuration(),
				creditAccount: fixture.configuration().writeAccount,
				creditPolicy: kingdeeOrgCreditPolicy,
				directWriteCreditLimit: true
			};
			yield* admin.act({
				'sys_integration.update': [{ target: { id: instance }, set: { configuration } }]
			});
			yield* t.pull('parties');

			// Two blocked unaudited DOs: one for one_time bump + auto-restore, one for permanent raise
			state.bills = [
				{
					fid: '82001',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-BUMP',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000021',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '10',
							amount: '500.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				},
				{
					fid: '82002',
					status: 0,
					cancelled: false,
					bill_no: 'XOUT-ORG-PERM',
					bill_on: '2026-10-15',
					customer_id: '101',
					oper_date: '0x0000000000000022',
					lines: [
						{
							entry_id: 1,
							item_id: '301',
							quantity: '20',
							amount: '1000.00',
							source_type: null,
							source_fid: null,
							settle_name: null
						}
					]
				}
			];
			yield* t.pull('credit_releases');
			const read = () =>
				admin.query({
					credit_releases: { where: { source: { eq: instance } }, order_by: { bill_number: 'asc' } }
				});
			const rows = (yield* read()).credit_releases.rows;
			const bumpRow = rows.find((r) => r.bill_number === 'XOUT-ORG-BUMP');
			const permRow = rows.find((r) => r.bill_number === 'XOUT-ORG-PERM');
			if (!bumpRow || !permRow) throw new Error('Expected both org credit releases');

			// 1. Approve one_time credit pass -> delivers applyTempCreditBump with sync_org='1'
			const reqBump = held(
				yield* managerAs.act({
					'credit_releases.update': [
						{
							target: yield* t.at('credit_releases', bumpRow.id),
							set: { approval_status: 'approved', route: 'one_time', reason: 'One-time pass' }
						}
					]
				})
			);
			yield* crcAs.approvals.decide(reqBump, { decision: 'approve' });
			yield* t.deliver();

			expect(writes.filter((w) => w.kind === 'temp_apply')).toHaveLength(1);
			expect(writes.find((w) => w.kind === 'temp_apply')?.args).toMatchObject({
				party: '101',
				amount: '5300.00',
				sync_org: '1'
			});
			// Next poll observes the bumped 5300.00 limit in Kingdee and stamps temp_bump_status = 'active'
			state.observed = '2026-10-15T04:02:00.000Z';
			yield* t.pull('credit_releases');
			const bumped = (yield* read()).credit_releases.rows.find(
				(r) => r.bill_number === 'XOUT-ORG-BUMP'
			);
			expect(bumped?.temp_bump_status).toBe('active');
			expect(sameDecimal(bumped?.temp_bump_amount ?? null, '300.00')).toBe(true);

			// Audit XOUT-ORG-BUMP in Kingdee -> next pull automatically restores temp bump with sync_org='1'
			state.observed = '2026-10-15T04:05:00.000Z';
			state.customers = [{ ...firstRow(state.customers), stock_out_audited: '500.00' }];
			state.bills = state.bills.map((b) => (b.fid === '82001' ? { ...b, status: 1 } : b));
			yield* t.pull('credit_releases');
			// the read records the restore; the outbox writes it to Kingdee
			expect(writes.filter((w) => w.kind === 'temp_restore')).toHaveLength(0);
			yield* t.deliver();

			expect(writes.filter((w) => w.kind === 'temp_restore')).toHaveLength(1);
			expect(writes.find((w) => w.kind === 'temp_restore')?.args).toMatchObject({
				party: '101',
				floor_amount: '5000.00',
				bump_amount: '300.00',
				sync_org: '1'
			});
			const restored = (yield* read()).credit_releases.rows.find(
				(r) => r.bill_number === 'XOUT-ORG-BUMP'
			);
			expect(restored).toMatchObject({
				status: 'released',
				temp_bump_status: 'restored'
			});

			// 2. Approve permanent credit raise -> delivers writeCustomerCreditLimit with sync_org='1'
			const reqPerm = held(
				yield* managerAs.act({
					'credit_releases.update': [
						{
							target: yield* t.at('credit_releases', permRow.id),
							set: {
								approval_status: 'approved',
								route: 'permanent',
								proposed_limit: '8000.00',
								reason: 'Permanent limit raise'
							}
						}
					]
				})
			);
			yield* crcAs.approvals.decide(reqPerm, { decision: 'approve' });
			yield* t.deliver();

			expect(writes.filter((w) => w.kind === 'permanent')).toHaveLength(1);
			expect(writes.find((w) => w.kind === 'permanent')?.args).toMatchObject({
				party: '101',
				amount: '8000.00',
				sync_org: '1',
				raise_only: '1'
			});
			// Re-running deliver() is strictly idempotent: no duplicate Kingdee writes occur
			yield* t.deliver();
			expect(writes.filter((w) => w.kind === 'permanent')).toHaveLength(1);
			expect(writes.filter((w) => w.kind === 'temp_apply')).toHaveLength(1);
			expect(writes.filter((w) => w.kind === 'temp_restore')).toHaveLength(1);
		})
);

/** Customer 101 over its limit by the 13,560 delivery: 4,800 used of `limit`. */
const customer101 = (limit: string): MockCustomer => ({
	customer_id: '101',
	currency: 'CNY',
	credit_limit: limit,
	credit_days: 30,
	invoices_audited: '4800.00',
	invoices_paid: '0',
	refunds_unsettled: '0',
	receipts_unsettled: '0',
	advances_unsettled: '0',
	stock_out_audited: '0',
	stock_out_hooked: '0',
	invalid_terms: 0,
	overdue_invoices: []
});
const unauditedDelivery = (fid: string, soFid: string | null): MockBill => ({
	fid,
	status: 0,
	cancelled: false,
	bill_no: `XOUT-${fid}`,
	bill_on: '2026-10-15',
	customer_id: '101',
	oper_date: '0x0000000000000001',
	lines: [
		{
			entry_id: 1,
			item_id: '301',
			quantity: '1000',
			amount: '13560.00',
			source_type: soFid === null ? null : '81',
			source_fid: soFid,
			settle_name: '月结30天'
		}
	]
});

it.live(
	'links a blocked delivery to its sales order however many sales orders the ledger holds',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			yield* s.t.pull('products');
			yield* s.t.pull('settlements');
			const party = firstRow(
				(yield* s.admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties
					.rows
			).id;
			const product = firstRow(
				(yield* s.admin.query({ products: { where: { external_code: { eq: '301' } } } })).products
					.rows
			).id;
			const order = committed(
				'orders',
				yield* s.admin.act({
					'orders.create': [
						{
							contract_remarks: 'Linked delivery order',
							direction: 'sales',
							party,
							owner: fixtureId('sys_user', s.seller.id),
							currency: 'CNY',
							payment_terms: PROBE_NET30,
							lines: [{ product, quantity: '1000', unit_price: '13.56', tax_rate: '13' }]
						}
					]
				})
			);
			committed(
				'orders',
				yield* s.salesAs.act({
					'orders.update': [{ target: yield* s.t.at('orders', order), set: { linked: true } }]
				})
			);
			yield* s.t.deliver();
			yield* s.t.pull('orders');
			const soFid = [...s.fixture.submissions.values()].at(-1)?.remote;
			if (!soFid) throw new Error('Expected submitted SO');
			// 5,000 other sales orders of the ledger whose ids sort ahead of the delivery's own
			yield* s.t.db.write({
				text: `INSERT INTO orders (id, number, direction, source_order_key, linked, currency, kingdee, party, owner, ledger)
					SELECT ('00000000-0000-7000-8000-' || lpad(g::text, 12, '0'))::uuid, 'BULK-' || g, 'sales', 'bulk-' || g,
						false, 'CNY', jsonb_build_object('fid', (900000 + g)::text, 'reference', 'SO-BULK-' || g, 'version', '000',
						'status', 'issued', 'closed', false, 'exchange_rate', '1'), $1::uuid, $2, $3
					FROM generate_series(1, 5000) g`,
				params: [party, s.seller.id, s.instance]
			});
			s.state.customers = [customer101('5000.00')];
			s.state.bills = [unauditedDelivery('70020', soFid)];
			yield* s.t.pull('credit_releases');
			expect(firstRow((yield* s.read()).credit_releases.rows)).toMatchObject({
				delivery_fid: '70020',
				status: 'blocked',
				order
			});
		})
);

it.live(
	'reopens a re-blocked delivery in-place (one release per DO) however much newer release history exists',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			const party = firstRow(
				(yield* s.admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties
					.rows
			).id;
			const releases = () =>
				s.admin.query({
					credit_releases: {
						where: { delivery_fid: { eq: '70030' } },
						fields: ['external_code', 'source_status', 'approval_status'],
						order_by: { observed_at: 'asc' }
					}
				});
			// blocked, then cleared when the limit rises
			s.state.customers = [customer101('5000.00')];
			s.state.bills = [unauditedDelivery('70030', null)];
			yield* s.t.pull('credit_releases');
			const originalId = firstRow((yield* releases()).credit_releases.rows).id;
			s.state.customers = [customer101('50000.00')];
			yield* s.t.pull('credit_releases');
			expect((yield* releases()).credit_releases.rows).toMatchObject([
				{ id: originalId, external_code: 'do:70030', source_status: 'cleared' }
			]);
			// 5,000 newer releases of other deliveries push the cleared one out of any newest-first window
			yield* s.t.db.write({
				text: `INSERT INTO credit_releases (id, external_code, delivery_fid, bill_number, currency, source_status, observed_at, source, party)
					SELECT ('00000000-0000-7000-8000-' || lpad(g::text, 12, '0'))::uuid, 'do:' || (800000 + g), (800000 + g)::text,
						'XOUT-HIST-' || g, 'CNY', 'withdrawn', '2026-12-01T00:00:00Z'::timestamptz, $1, $2::uuid
					FROM generate_series(1, 5000) g`,
				params: [s.instance, party]
			});
			// the limit falls back: the SAME canonical release reopens in-place (never a duplicate row)
			s.state.observed = '2026-10-15T04:05:00.000Z';
			s.state.customers = [customer101('5000.00')];
			yield* s.t.pull('credit_releases');
			expect((yield* releases()).credit_releases.rows).toMatchObject([
				{
					id: originalId,
					external_code: 'do:70030',
					source_status: 'blocked',
					approval_status: 'none'
				}
			]);
		})
);

it.live(
	'keeps strictly one credit release record per DO across repeated un-audit and re-audit cycles under kis-org-credit-v1',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			yield* s.admin.act({
				'sys_integration.update': [
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditPolicy: kingdeeOrgCreditPolicy } }
					}
				]
			});
			s.state.customers = [customer101('5000.00')];
			const readDo = () =>
				s.admin.query({
					credit_releases: {
						where: { delivery_fid: { eq: '70040' } },
						fields: ['external_code', 'source_status', 'approval_status', 'release_log_key']
					}
				});

			// Cycle 1: DO starts unaudited (blocked), then audited over-limit -> bypassed
			s.state.bills = [unauditedDelivery('70040', null)];
			yield* s.t.pull('credit_releases');
			const first = firstRow((yield* readDo()).credit_releases.rows);
			expect(first).toMatchObject({ external_code: 'do:70040', source_status: 'blocked' });

			s.state.observed = '2026-10-15T04:02:00.000Z';
			s.state.customers = [{ ...customer101('5000.00'), stock_out_audited: '13560.00' }];
			s.state.bills = [
				{ ...unauditedDelivery('70040', null), status: 1, oper_date: '0x0000000000000002' }
			];
			yield* s.t.pull('credit_releases');
			expect((yield* readDo()).credit_releases.rows).toMatchObject([
				{ id: first.id, external_code: 'do:70040', source_status: 'bypassed' }
			]);

			// Cycle 2: Un-audited in Kingdee (new oper_date) -> reopens SAME record to blocked; re-audited -> SAME record returns to bypassed
			s.state.observed = '2026-10-15T04:04:00.000Z';
			s.state.customers = [customer101('5000.00')];
			s.state.bills = [
				{ ...unauditedDelivery('70040', null), status: 0, oper_date: '0x0000000000000003' }
			];
			yield* s.t.pull('credit_releases');
			expect((yield* readDo()).credit_releases.rows).toMatchObject([
				{
					id: first.id,
					external_code: 'do:70040',
					source_status: 'blocked',
					approval_status: 'none'
				}
			]);

			s.state.observed = '2026-10-15T04:06:00.000Z';
			s.state.customers = [{ ...customer101('5000.00'), stock_out_audited: '13560.00' }];
			s.state.bills = [
				{ ...unauditedDelivery('70040', null), status: 1, oper_date: '0x0000000000000004' }
			];
			yield* s.t.pull('credit_releases');
			expect((yield* readDo()).credit_releases.rows).toMatchObject([
				{ id: first.id, external_code: 'do:70040', source_status: 'bypassed' }
			]);

			// Cycle 3: Un-audited again while still over-limit, then formally approved (Manager -> Finance) -> 1 record total
			s.state.observed = '2026-10-15T04:08:00.000Z';
			s.state.customers = [customer101('5000.00')];
			s.state.bills = [
				{ ...unauditedDelivery('70040', null), status: 0, oper_date: '0x0000000000000005' }
			];
			yield* s.t.pull('credit_releases');
			const reopened = firstRow((yield* readDo()).credit_releases.rows);
			expect(reopened).toMatchObject({
				id: first.id,
				source_status: 'blocked',
				approval_status: 'none'
			});

			const req = held(
				yield* s.managerAs.act({
					'credit_releases.update': [
						{
							target: yield* s.t.at('credit_releases', reopened.id),
							set: {
								approval_status: 'approved',
								route: 'one_time',
								reason: 'Approved after un-audit'
							}
						}
					]
				})
			);
			yield* s.crcAs.approvals.decide(req, { decision: 'approve' });
			expect((yield* readDo()).credit_releases.rows).toMatchObject([
				{
					id: first.id,
					external_code: 'do:70040',
					source_status: 'blocked',
					approval_status: 'approved'
				}
			]);
		})
);

it.live(
	'respects Kingdee global enable, non-blocking modes, hard block (3), scope bitmask, and per-customer FDayControl',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			yield* s.admin.act({
				'sys_integration.update': [
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditPolicy: kingdeeOrgCreditPolicy } }
					}
				]
			});
			const makeCustomer = (over: Partial<MockCustomer> = {}): MockCustomer => ({
				customer_id: '101',
				currency: 'CNY',
				credit_limit: '50000.00',
				credit_days: 30,
				day_control: false,
				invoices_audited: '10000.00',
				invoices_paid: '0',
				refunds_unsettled: '0',
				receipts_unsettled: '0',
				advances_unsettled: '0',
				stock_out_audited: '0',
				stock_out_hooked: '0',
				invalid_terms: 0,
				overdue_invoices: [{ bill_no: 'INV-OLD-1', basis_date: '2026-08-01', amount: '10000.00' }],
				...over
			});
			const makeDo = (fid: string, amount: string, status = 0): MockBill => ({
				fid,
				status,
				cancelled: false,
				bill_no: `XOUT-${fid}`,
				bill_on: '2026-10-15',
				customer_id: '101',
				oper_date: '0x0000000000000001',
				lines: [
					{
						entry_id: 1,
						item_id: '301',
						quantity: '10',
						amount,
						source_type: null,
						source_fid: null,
						settle_name: null
					}
				]
			});

			// 1. CreditEnable = '0' -> over-limit DO raises ZERO credit releases and sync stays ready
			s.state.creditEnabled = '0';
			s.state.orgOptions = [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }];
			s.state.customers = [makeCustomer({ day_control: true })];
			s.state.bills = [makeDo('71001', '60000.00', 0)];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });

			// 2. CreditEnable = '1' but FCreditControl = 1 (Warn only) -> still ZERO credit releases
			s.state.observed = '2026-10-15T04:05:00.000Z';
			s.state.creditEnabled = '1';
			s.state.orgOptions = [{ mask: '83271', control_range: '3', control: 1, credit_object: 1 }];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });

			// 3. Hard block (3) + Amount only (1): under-limit DO with overdue AR is NOT blocked
			s.state.observed = '2026-10-15T04:10:00.000Z';
			s.state.orgOptions = [{ mask: '83271', control_range: '1', control: 3, credit_object: 1 }];
			s.state.bills = [makeDo('71001', '10000.00', 0)];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);

			// 4. Hard block (3) + Both (3) + customer FDayControl = false: under-limit DO with overdue AR is NOT blocked
			s.state.observed = '2026-10-15T04:15:00.000Z';
			s.state.orgOptions = [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }];
			s.state.customers = [makeCustomer({ day_control: false })];
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toHaveLength(0);

			// 5. Turn customer FDayControl = true: now overdue AR blocks the DO with ['overdue']
			s.state.observed = '2026-10-15T04:20:00.000Z';
			s.state.customers = [makeCustomer({ day_control: true })];
			yield* s.t.pull('credit_releases');
			const overdueRows = (yield* s.read()).credit_releases.rows;
			expect(overdueRows).toMatchObject([
				{
					delivery_fid: '71001',
					source_status: 'blocked',
					block_reasons: ['overdue'],
					oldest_overdue_bill: 'INV-OLD-1'
				}
			]);

			// 6. Disable Kingdee CreditEnable = '0' while DO is open -> cleanly clears the open blocked release
			s.state.observed = '2026-10-15T04:25:00.000Z';
			s.state.creditEnabled = '0';
			yield* s.t.pull('credit_releases');
			expect((yield* s.read()).credit_releases.rows).toMatchObject([
				{ delivery_fid: '71001', source_status: 'cleared' }
			]);
			expect(yield* s.syncHealth()).toMatchObject({ state: 'ready' });

			// 7. orderCreditAssessment suppresses false warnings when credit control is disabled or off
			expect(
				orderCreditAssessment(
					{
						currency: 'CNY',
						credit_limit: '50000.00',
						credit_used: '80000.00',
						credit_hold: false,
						control_mode: 'disabled',
						control_scope: 'none'
					},
					'CNY',
					'20000.00'
				)
			).toBeNull();
		})
);
