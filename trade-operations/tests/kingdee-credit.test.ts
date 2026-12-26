import { createHash } from 'node:crypto';
import { expect, layer } from '@effect/vitest';
import { Effect, Exit } from 'effect';
import type { Json } from '@norbital-ai/fuselage';
import type { DatabaseRequest, DatabaseResult } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import {
	kingdeeCreditPolicy,
	kingdeeOrgCreditPolicy
} from '../src/integration/kingdee/configuration.js';
import { observeCredit } from '../src/integration/kingdee/credit-source.js';
import { Ledger, kingdeeFixture, ledger } from './kingdee-fixture.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';

const credit = {
	customer_id: '101',
	known_customer: true,
	currency: 'CNY',
	credit_limit: '100000.00',
	credit_days: 30,
	invoices_audited: '200.00',
	invoices_paid: '87.00',
	refunds_unsettled: '0',
	receipts_unsettled: '0',
	advances_unsettled: '0',
	stock_out_audited: '0',
	stock_out_hooked: '0',
	oldest_days: null,
	invalid_terms: 0
};
const fields = (
	[
		[1, '当前单据金额', '+'],
		[2, '已审核发票金额', '+'],
		[4, '已审核的已收款发票金额', '-'],
		[8, '已审核未核销的应收退款单金额', '+'],
		[16, '已审核未核销的收款单金额', '-'],
		[32, '已审核未核销的预收单金额', '-'],
		[64, '已审核的销售出库单金额', '+'],
		[128, '已钩稽的销售出库单金额', '-']
	] as const
).map(([bit, caption, operator]) => ({ bit, caption, operator }));
/** The credit statements this test's Kingdee answers itself; the rest reach the scripted ledger. */
let answer: (
	op: DatabaseRequest,
	fixture: ReturnType<typeof kingdeeFixture>
) => Effect.Effect<DatabaseResult, FacilityFailure> = (op, fixture) => fixture.request(op);
const credits = ledger({
	now: '2026-11-17T03:00:00.000Z',
	source: (fixture) => (op) => answer(op, fixture)
});
/** Kingdee's native credit payload over these terms: what one read of it makes of each customer, or its refusal. */
const observe = (terms: {
	readonly options: Json[];
	readonly fields: Json[];
	readonly customers: Json[];
}) => {
	const entries = JSON.stringify({ credit_enabled: '1', ...terms });
	const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
	return observeCredit(
		{
			request: () =>
				Effect.succeed({
					rows: [
						{ fingerprint, oversized: false, entries, observed_at: '2026-11-17T03:00:00.000Z' }
					]
				})
		},
		'account',
		kingdeeCreditPolicy
	);
};
/** The terms and customer each test's Kingdee starts from. */
const page = {
	options: [{ mask: '255', control_range: '3', control: 2 }],
	fields,
	customers: [credit]
};
const setup = Effect.fnUntraced(function* () {
	const { t, fixture } = yield* Ledger;
	const state: {
		rows: Json[];
		options: Json[];
		fields: Json[];
		observed: string;
		unavailable: boolean;
		reads: number;
		transfers: number;
	} = {
		rows: [credit],
		options: [{ mask: '255', control_range: '3', control: 2 }],
		fields,
		observed: '2026-11-17T03:00:00.000Z',
		unavailable: false,
		reads: 0,
		transfers: 0
	};
	/** As the SQL does: the payload travels only when its fingerprint differs from the caller's. */
	const snapshot = (prior: unknown, payload: object) => {
		const entries = JSON.stringify({ credit_enabled: '1', ...payload });
		const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
		const changed = fingerprint !== prior;
		return {
			changed,
			rows: [
				{
					fingerprint,
					oversized: false,
					entries: changed ? entries : null,
					observed_at: state.observed
				}
			]
		};
	};
	answer = (op) => {
		// the terms alone, which every pass of the connection reads
		if (op.op === 'call' && String(op.arguments.stmt).includes('kingdee-credit-control'))
			return Effect.succeed(
				snapshot(op.arguments.prior, { options: state.options, fields: state.fields })
			);
		if (op.op !== 'call' || !String(op.arguments.stmt).includes('kingdee-native-credit'))
			return fixture.request(op);
		expect(String(op.arguments.stmt)).not.toMatch(/FIsCreditMgr|FPassword|ICCreditManager/);
		for (const table of [
			'ICCreditOption',
			'ICCreditField',
			'ICCreditObject',
			't_Organization',
			't_Currency',
			'ICSale',
			't_RP_NewReceiveBill',
			'ICStockBill',
			'ICStockBillEntry',
			'v_IC_CreditPlan_AR'
		])
			expect(String(op.arguments.stmt)).toContain('dbo.' + table);
		state.reads++;
		if (state.unavailable)
			return Effect.fail(
				new FacilityFailure({ kind: 'upstream', message: 'Credit source is offline' })
			);
		expect(op.transaction).toBe('serializable');
		if (op.arguments.read_account !== fixture.configuration().writeAccount)
			return Effect.fail(new FacilityFailure({ kind: 'invalid', message: 'Wrong source account' }));
		const read = snapshot(op.arguments.prior, {
			options: state.options,
			fields: state.fields,
			customers: state.rows
		});
		if (read.changed) state.transfers++;
		return Effect.succeed(read);
	};
	const as = yield* t.as(t.admin),
		instance = fixtureId('sys_integration', 'kingdee');
	const configuration = {
		...fixture.configuration(),
		creditAccount: fixture.configuration().writeAccount,
		creditPolicy: kingdeeCreditPolicy
	};
	yield* as.update.sys_integration([{ target: { id: instance }, set: { configuration } }]);
	yield* t.pull('parties');
	const read = () =>
		as.query.credit_snapshots({ name: 'row', where: { source: { eq: instance } } });
	return { t, as, state, instance, configuration, read };
});

// One workspace and one scripted Kingdee: each test sets its own credit payload and the ledger's configuration first,
// and reads the one customer's snapshot it last wrote. The test that writes the read's cursor itself runs last.
layer(credits, { excludeTestServices: true })('Kingdee credit', (it) => {
	it.effect(
		'publishes RMB invoice/payment credit, writes nothing for an unchanged position, and retains the last good position on failure',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				yield* s.t.pull('credit_snapshots');
				let row = firstRow((yield* s.read()).rows);
				expect(sameDecimal(row.credit_used, '113')).toBe(true);
				expect(sameDecimal(row.credit_available, '99887')).toBe(true);
				const identity = row.id;
				s.state.rows = [{ ...credit, invoices_paid: '112.00' }];
				s.state.observed = '2026-11-17T03:10:00.000Z';
				s.t.clock.advance('10min');
				yield* s.t.run_due();
				row = firstRow((yield* s.read()).rows);
				expect(row.id).toBe(identity);
				expect(sameDecimal(row.credit_used, '88')).toBe(true);
				expect(sameDecimal(row.credit_available, '99912')).toBe(true);
				s.state.observed = '2026-11-17T03:11:00.000Z';
				const transfers = s.state.transfers;
				const changed = row;
				yield* s.t.pull('credit_snapshots');
				// an unchanged position does not cross the link again and writes nothing: its row keeps the time it
				// changed, and its freshness is the feed's health on the ledger
				expect(s.state.transfers).toBe(transfers);
				row = firstRow((yield* s.read()).rows);
				expect(row).toEqual(changed);
				expect(row.as_of).toBe('2026-11-17T03:10:00.000Z');
				const retained = row;
				// a customer this ledger does not hold refuses the whole read, and the last good position stands
				s.state.rows = [{ ...credit, customer_id: '999' }];
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect(firstRow((yield* s.read()).rows)).toEqual(retained);
				// and so does each malformed row, read for read
				expect(Exit.isSuccess(yield* Effect.exit(observe(page)))).toBe(true);
				for (const broken of [
					[{ ...credit, known_customer: false }],
					[{ ...credit, invoices_paid: '1e3' }],
					[{ ...credit, currency: 'USD' }],
					[{ ...credit, credit_days: -1 }],
					[{ ...credit, credit_limit: '-1' }],
					[{ ...credit, invalid_terms: 1 }],
					[credit, credit]
				])
					expect(Exit.isFailure(yield* Effect.exit(observe({ ...page, customers: broken })))).toBe(
						true
					);
				s.state.rows = [{ ...credit, oldest_days: 31 }];
				s.state.unavailable = true;
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect(firstRow((yield* s.read()).rows)).toEqual(retained);
				s.state.unavailable = false;
				yield* s.t.pull('credit_snapshots');
				expect(firstRow((yield* s.read()).rows).credit_hold).toBe(true);
			})
	);

	it.effect(
		'uses the native selected formula, amount/term controls, and clears a removed limit',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const owed = {
					...credit,
					refunds_unsettled: '20',
					receipts_unsettled: '10',
					advances_unsettled: '5',
					stock_out_audited: '200',
					stock_out_hooked: '80'
				};
				s.state.rows = [owed];
				yield* s.t.pull('credit_snapshots');
				expect(sameDecimal(firstRow((yield* s.read()).rows).credit_used, '238')).toBe(true);
				// the snapshot is what the read makes of each customer: by the formula and controls selected
				const customer = (terms: { readonly options: Json[]; readonly customers: Json[] }) =>
					observe({ ...page, ...terms }).pipe(Effect.map(({ rows }) => firstRow(rows ?? [])));
				for (const [mask, used] of [
					['6', '113'],
					['2', '200'],
					['1', '0']
				] as const) {
					const { credit_used } = yield* customer({
						options: [{ mask, control_range: '3', control: 2 }],
						customers: [owed]
					});
					expect(sameDecimal(credit_used, used)).toBe(true);
				}
				for (const [range, oldest, limit, blocked] of [
					['1', 31, '113', false],
					['1', 0, '112', true],
					['2', 30, '1', false],
					['2', 31, '100000', true]
				] as const) {
					const { credit_hold } = yield* customer({
						options: [{ mask: '6', control_range: range, control: 2 }],
						customers: [{ ...credit, credit_limit: limit, oldest_days: oldest }]
					});
					expect(credit_hold).toBe(blocked);
				}
				s.state.rows = [];
				yield* s.t.pull('credit_snapshots');
				const row = firstRow((yield* s.read()).rows);
				expect(row.credit_limit).toBeNull();
				expect(row.credit_used).toBeNull();
				expect(row.credit_available).toBeNull();
				expect(row.credit_hold).toBe(false);
			})
	);

	it.effect(
		'rejects unsupported native options and catalogue changes without updating any balance or timestamp',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				yield* s.t.pull('credit_snapshots');
				const retained = (yield* s.read()).rows;
				s.state.options = [];
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect((yield* s.read()).rows).toEqual(retained);
				// the read refuses each of them, as it refuses the one above
				for (const options of [
					[],
					[{ mask: '255', control_range: '3', control: 9 }],
					[{ mask: '255', control_range: '4', control: 2 }],
					[{ mask: '256', control_range: '3', control: 2 }],
					[{ mask: '2147483648', control_range: '3', control: 2 }],
					[{ mask: '-1', control_range: '3', control: 2 }],
					[
						{ mask: '255', control_range: '3', control: 2 },
						{ mask: '255', control_range: '3', control: 2 }
					]
				])
					expect(Exit.isFailure(yield* Effect.exit(observe({ ...page, options })))).toBe(true);
				for (const catalogue of [
					fields.slice(1),
					[...fields, firstRow(fields)],
					fields.map((f) => (f.bit === 4 ? { ...f, operator: '+' } : f)),
					fields.map((f) => (f.bit === 4 ? { ...f, caption: 'unmapped' } : f)),
					fields.map((f) => (f.bit === 4 ? { ...f, caption: '已审核发票金额', operator: '+' } : f))
				])
					expect(Exit.isFailure(yield* Effect.exit(observe({ ...page, fields: catalogue })))).toBe(
						true
					);
			})
	);

	it.effect(
		'supports kis-org-credit-v1 customer master credit and fails loudly on malformed FCreditLimit',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const state: { rows: Json[]; observed: string } = {
					rows: [
						{
							customer_id: '101',
							currency: 'CNY',
							credit_limit: '100000.00',
							invoices_audited: '150000.00',
							invoices_paid: '20000.00',
							refunds_unsettled: '0',
							receipts_unsettled: '0',
							advances_unsettled: '0',
							stock_out_audited: '0',
							stock_out_hooked: '0'
						}
					],
					observed: '2026-11-17T03:00:00.000Z'
				};
				answer = (op) => {
					if (op.op !== 'call' || !String(op.arguments.stmt).includes('kingdee-org-credit'))
						return fixture.request(op);
					expect(String(op.arguments.stmt)).toContain(
						"REPLACE(LTRIM(RTRIM(o.FCreditLimit)),',','')"
					);
					expect(String(op.arguments.stmt)).not.toContain("NOT LIKE '%[^0-9.]%'");
					// the customer card's limit is the one Kingdee enforces, whatever an earlier write left elsewhere
					expect(String(op.arguments.stmt)).not.toContain('ic.FAmount');
					const entries = JSON.stringify({
						credit_enabled: '1',
						options: [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }],
						customers: state.rows
					});
					const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
					const changed = fingerprint !== op.arguments.prior;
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
				};
				const as = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				const configuration = {
					...fixture.configuration(),
					creditAccount: fixture.configuration().writeAccount,
					creditPolicy: kingdeeOrgCreditPolicy
				};
				yield* as.update.sys_integration([{ target: { id: instance }, set: { configuration } }]);
				yield* t.pull('parties');
				yield* t.pull('credit_snapshots');
				const read = () =>
					as.query.credit_snapshots({ name: 'row', where: { source: { eq: instance } } });
				const good = firstRow((yield* read()).rows);
				expect(sameDecimal(good.credit_used, '130000')).toBe(true);
				expect(good.credit_hold).toBe(true);

				// Within limit but past-due open AR invoice still flags credit_hold under kis-org-credit-v1
				state.observed = '2026-11-17T03:05:00.000Z';
				state.rows = [
					{
						customer_id: '101',
						currency: 'CNY',
						credit_limit: '100000.00',
						credit_days: 0,
						invoices_audited: '40000.00',
						invoices_paid: '0',
						refunds_unsettled: '0',
						receipts_unsettled: '0',
						advances_unsettled: '0',
						stock_out_audited: '0',
						stock_out_hooked: '0',
						oldest_days: 5,
						invalid_terms: 0
					}
				];
				yield* t.pull('credit_snapshots');
				const overdue = firstRow((yield* read()).rows);
				expect(sameDecimal(overdue.credit_used, '40000')).toBe(true);
				expect(overdue.credit_hold).toBe(true);

				// Non-numeric FCreditLimit fails loudly instead of silently dropping the customer
				state.rows = [
					{
						customer_id: '101',
						currency: 'CNY',
						credit_limit: '50万',
						invoices_audited: '150000.00',
						invoices_paid: '20000.00',
						refunds_unsettled: '0',
						receipts_unsettled: '0',
						advances_unsettled: '0',
						stock_out_audited: '0',
						stock_out_hooked: '0'
					}
				];
				expect(Exit.isFailure(yield* Effect.exit(t.pull('credit_snapshots')))).toBe(true);
				expect(firstRow((yield* read()).rows)).toEqual(overdue);
			})
	);

	it.effect(
		'raises the limit where Kingdee keeps it: on the customer’s card, or in the credit table',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const writes: Extract<DatabaseRequest, { op: 'call' }>[] = [];
				const settings = JSON.stringify({
					credit_enabled: '1',
					options: page.options,
					fields: page.fields
				});
				answer = (op) => {
					if (op.op !== 'call') return fixture.request(op);
					const stmt = String(op.arguments.stmt);
					if (stmt.includes('kingdee-credit-control'))
						return Effect.succeed({
							rows: [
								{
									fingerprint: '2'.repeat(64),
									oversized: false,
									entries: settings,
									observed_at: '2026-11-17T03:00:00.000Z'
								}
							]
						});
					if (!stmt.includes('/* kingdee-credit-write */')) return fixture.request(op);
					writes.push(op);
					return Effect.succeed({ rows: [{ outcome: 'audited' }] });
				};
				const as = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				yield* t.pull('parties');
				const party = firstRow(
					(yield* as.query.parties({ name: 'default', where: { external_code: { eq: '101' } } }))
						.rows
				);
				yield* t.syncs.write('credit_snapshots.sync.kingdee', [
					{
						$id: '101',
						external_code: '101',
						source: instance,
						party: party.id,
						currency: 'CNY',
						credit_limit: '100000.00',
						credit_days: 30,
						credit_used: '90000.00',
						as_of: '2026-11-17T03:00:00.000Z'
					}
				]);
				for (const [creditPolicy, fid, table] of [
					[kingdeeOrgCreditPolicy, '9001', 'UPDATE dbo.t_Organization SET FCreditLimit='],
					[kingdeeCreditPolicy, '9002', 'UPDATE dbo.ICCreditObject SET FAmount=']
				] as const) {
					yield* as.update.sys_integration([
						{
							target: { id: instance },
							set: {
								configuration: {
									...fixture.configuration(),
									creditAccount: fixture.configuration().writeAccount,
									creditPolicy,
									directWriteCreditLimit: true
								}
							}
						}
					]);
					yield* t.syncs.write('credit_releases.sync.kingdee', [
						{
							external_code: `party:101:${fid}`,
							source: instance,
							party: party.id,
							currency: 'CNY',
							source_status: 'blocked',
							deliveries: [
								{
									fid,
									bill_number: `XOUT-${fid}`,
									bill_on: '2026-11-17',
									order: null,
									order_number: null,
									delivery: null,
									block_reasons: ['over_limit'],
									content_hash: 'A'.repeat(64),
									status: 'blocked',
									released_by: null,
									released_at: null
								}
							],
							delivery_amounts: [{ fid, amount: '30000.00' }],
							delivery_count: 1,
							bill_numbers: `XOUT-${fid}`,
							total_amount: '30000.00',
							block_reasons: ['over_limit'],
							observed_at: '2026-11-17T03:00:00.000Z'
						}
					]);
					const release = firstRow(
						(yield* as.query.credit_releases({
							name: 'row',
							where: { external_code: { eq: `party:101:${fid}` } }
						})).rows
					);
					yield* as.update.credit_releases([
						{
							target: yield* t.target('credit_releases', release.id),
							set: { approval_status: 'approved', route: 'permanent', reason: 'Volume grew' }
						}
					]);
					yield* t.deliver();
					const write = writes.at(-1);
					// the limit is worked out in Kingdee: it is sent what was agreed, never the limit to set
					expect(write?.transaction).toBe('serializable');
					expect(write?.arguments).toMatchObject({
						fid,
						party: '101',
						seen: 'A'.repeat(64),
						release_id: `${release.id}_${fid}`,
						approved: expect.stringContaining(
							`<do seq="1" id="${fid}" contents="${'A'.repeat(64)}" from="100000.00" to="`
						),
						formula: expect.stringContaining('<item name="invoices_paid" sign="-1"/>')
					});
					expect(write?.arguments.stmt).toContain(table);
					expect(write?.arguments.stmt).toContain('IF @status>0 OR @checker>0');
					expect(write?.arguments.stmt).toContain(
						"IF EXISTS(SELECT 1 FROM dbo.t_Log WHERE FFunctionID='K030501' AND CHARINDEX(@tag,FDescription)>0)"
					);
					// under either policy the limit Kingdee holds deliveries to is raised, never lowered
					expect(write?.arguments.stmt).toContain(
						'UPDATE dbo.ICCreditObject SET FAmount=@raise WHERE FItemID=@customer AND ISNULL(FCreditClass,0)=0 AND FAmount<@raise;'
					);
					// Kingdee counts what it let through: the DO goes from its unaudited to its audited totals
					expect(write?.arguments.stmt).toMatch(
						/UPDATE t SET FMainAmtPara1=t\.FMainAmtPara1-d\.total,FMainAmtPara2=t\.FMainAmtPara2\+d\.total/
					);
					expect(write?.arguments.stmt).toMatch(
						/UPDATE l SET FEntryQtyPara1=l\.FEntryQtyPara1-n\.quantity,FEntryQtyPara2=l\.FEntryQtyPara2\+n\.quantity/
					);
					// Close this cycle so the next policy iteration can open a fresh blocked cycle for the same customer
					yield* t.syncs.write('credit_releases.sync.kingdee', [
						{
							external_code: `party:101:${fid}`,
							source: instance,
							source_status: 'released',
							observed_at: '2026-11-17T03:05:00.000Z'
						}
					]);
				}
				expect(writes).toHaveLength(2);
				expect(String(writes[1]?.arguments.stmt)).not.toContain('UPDATE dbo.t_Organization');
			})
	);

	it.effect(
		'mirrors global Kingdee credit control state and per-customer day_control / enforcement settings',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const state: {
					creditEnabled: string;
					options: Json[];
					rows: Record<string, Json>[];
					observed: string;
				} = {
					creditEnabled: '1',
					options: [{ mask: '83271', control_range: '1', control: 3, credit_object: 1 }],
					rows: [
						{
							customer_id: '101',
							currency: 'CNY',
							credit_limit: '50000.00',
							credit_days: 30,
							credit_object_present: true,
							day_control: false,
							invoices_audited: '40000.00',
							invoices_paid: '0',
							refunds_unsettled: '0',
							receipts_unsettled: '0',
							advances_unsettled: '0',
							stock_out_audited: '0',
							stock_out_hooked: '0',
							oldest_days: 45,
							invalid_terms: 0
						}
					],
					observed: '2026-11-17T03:00:00.000Z'
				};
				answer = (op) => {
					if (op.op !== 'call') return fixture.request(op);
					const stmt = String(op.arguments.stmt);
					if (stmt.includes('kingdee-credit-control')) {
						const entries = JSON.stringify({
							credit_enabled: state.creditEnabled,
							options: state.options,
							fields: []
						});
						const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
						const changed = fingerprint !== op.arguments.prior;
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
					if (stmt.includes('kingdee-org-credit')) {
						const entries = JSON.stringify({
							credit_enabled: state.creditEnabled,
							options: state.options,
							fields: [],
							customers: state.rows
						});
						const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
						const changed = fingerprint !== op.arguments.prior;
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
				};
				const as = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				const configuration = {
					...fixture.configuration(),
					creditAccount: fixture.configuration().writeAccount,
					creditPolicy: kingdeeOrgCreditPolicy
				};
				yield* as.update.sys_integration([{ target: { id: instance }, set: { configuration } }]);
				yield* t.pull('parties');
				const readControl = () =>
					as.query.credit_controls({ name: 'row', where: { source: { eq: instance } } });
				const readSnap = () =>
					as.query.credit_snapshots({ name: 'row', where: { source: { eq: instance } } });

				// 1. Hard block (3) + Amount only (1): overdue AR does NOT set credit_hold; mirrors exact config
				yield* t.pull('credit_controls');
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readControl()).rows)).toMatchObject({
					enforcement: 'block',
					control_scope: 'amount',
					customer_targeted: true
				});
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: false,
					credit_managed: true,
					credit_object_present: true,
					day_control: false,
					control_mode: 'block',
					control_scope: 'amount'
				});

				// 2. Global scope = Both (3) + customer FDayControl = 0 -> customer still amount-only (not overdue held)
				state.observed = '2026-11-17T03:05:00.000Z';
				state.options = [{ mask: '83271', control_range: '3', control: 3, credit_object: 1 }];
				yield* t.pull('credit_controls');
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readControl()).rows)).toMatchObject({
					enforcement: 'block',
					control_scope: 'both'
				});
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: false,
					day_control: false,
					control_scope: 'amount'
				});

				// 3. Turn customer FDayControl = 1 -> customer scope becomes 'both' and overdue AR sets credit_hold = true
				state.observed = '2026-11-17T03:10:00.000Z';
				state.rows = [{ ...state.rows[0], day_control: true }];
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: true,
					day_control: true,
					control_scope: 'both'
				});

				// 4. Disable global CreditEnable = '0' -> control_mode = 'disabled', scope = 'none', credit_hold = false
				state.observed = '2026-11-17T03:15:00.000Z';
				state.creditEnabled = '0';
				yield* t.pull('credit_controls');
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readControl()).rows)).toMatchObject({
					enforcement: 'disabled',
					control_scope: 'none'
				});
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: false,
					control_mode: 'disabled',
					control_scope: 'none'
				});

				// 5. Enabled globally but FCreditControl = 1 (Warn only) -> non-blocking, credit_hold = false
				state.observed = '2026-11-17T03:20:00.000Z';
				state.creditEnabled = '1';
				state.options = [{ mask: '83271', control_range: '3', control: 1, credit_object: 1 }];
				yield* t.pull('credit_controls');
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readControl()).rows)).toMatchObject({
					enforcement: 'warn',
					control_scope: 'both'
				});
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: false,
					control_mode: 'warn',
					control_scope: 'both'
				});

				// 6. Customer object unchecked (FCreditObject = 0) -> customer_targeted = false, control_scope = 'none'
				state.observed = '2026-11-17T03:25:00.000Z';
				state.options = [{ mask: '83271', control_range: '3', control: 3, credit_object: 0 }];
				yield* t.pull('credit_controls');
				yield* t.pull('credit_snapshots');
				expect(firstRow((yield* readControl()).rows)).toMatchObject({
					enforcement: 'block',
					control_scope: 'none',
					customer_targeted: false
				});
				expect(firstRow((yield* readSnap()).rows)).toMatchObject({
					credit_hold: false,
					control_scope: 'none'
				});
			})
	);

	it.effect(
		'resumes an account-pinned full snapshot when an earlier cursor carries extra profile metadata',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				yield* s.t.pull('credit_snapshots');
				yield* s.t.db.write({
					text: 'UPDATE sys_sync SET cursor=$2::jsonb WHERE instance=$1 AND sync=$3',
					params: [
						s.instance,
						JSON.stringify({ account: s.configuration.creditAccount, protocol: 'prior-profile' }),
						'credit_snapshots.sync.kingdee'
					]
				});
				s.state.observed = '2026-11-17T03:03:00.000Z';
				yield* s.t.pull('credit_snapshots');
				const row = firstRow((yield* s.read()).rows);
				expect(row.as_of).toBe(s.state.observed);
				expect(sameDecimal(row.credit_used, '113')).toBe(true);
			})
	);
});

// a second ledger account on this workspace refuses every credit read: this test has a workspace of its own
layer(credits, { excludeTestServices: true })('Kingdee credit, before any position', (it) => {
	it.effect(
		'refuses an unbound policy, wrong account, account changes and duplicate account ledgers',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				yield* s.as.update.sys_integration([
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditPolicy: null } }
					}
				]);
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect(s.state.reads).toBe(0);
				expect((yield* s.read()).rows).toHaveLength(0);
				const wrong = '00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002';
				yield* s.as.update.sys_integration([
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditAccount: wrong } }
					}
				]);
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect((yield* s.read()).rows).toHaveLength(0);
				yield* s.as.update.sys_integration([
					{ target: { id: s.instance }, set: { configuration: s.configuration } }
				]);
				yield* s.t.pull('credit_snapshots');
				const retained = (yield* s.read()).rows;
				yield* s.as.update.sys_integration([
					{
						target: { id: s.instance },
						set: { configuration: { ...s.configuration, creditAccount: wrong } }
					}
				]);
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect((yield* s.read()).rows).toEqual(retained);
				yield* s.as.transaction([
					s.as.update.sys_integration([
						{ target: { id: s.instance }, set: { configuration: s.configuration } }
					]),
					s.as.create.sys_integration([
						{
							integration: 'kingdee',
							name: 'Duplicate credit account',
							configuration: s.configuration
						}
					])
				]);
				expect(Exit.isFailure(yield* Effect.exit(s.t.pull('credit_snapshots')))).toBe(true);
				expect((yield* s.read()).rows).toEqual(retained);
			})
	);
});
