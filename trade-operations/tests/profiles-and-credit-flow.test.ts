import { PlainDate } from '@norbital-ai/fuselage';
import { createHash } from 'node:crypto';
import { expect, it, layer } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import type { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { committed, held } from '@norbital-ai/fuselage-cli/test';
import { evaluateSalesLineFloor, floorsFor } from '../src/lib/commercial.js';
import { planCreditFormula } from '../src/lib/credit-release.js';
import {
	kingdeeCreditPolicy,
	kingdeeOrgCreditPolicy
} from '../src/integration/kingdee/configuration.js';
import { testCreditLimitWrite } from '../src/integration/kingdee/credit-limit-write.js';
import { sourceOrderBatch } from '../src/integration/kingdee/order-batch.js';
import {
	directApprovedSalesOrderSql,
	sourceOrderSql,
	submitOrder,
	testDirectApproveOrder,
	testDirectApproveOrderSql
} from '../src/integration/kingdee/submission.js';
import { bindKingdeeOwner, confirm, CUSTOMER, PROBE_NET30, SUPPLIER, workspace } from './kit.js';
import { kingdeeFixture, Ledger } from './kingdee-fixture.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';

it('planCreditFormula accepts real KIS 当前单据金额合计 and rejects duplicate current-bill bits', () => {
	const realFields = [
		{ bit: 1, caption: '当前单据金额合计', operator: '+' },
		{ bit: 2, caption: '已审核发票金额', operator: '+' },
		{ bit: 4, caption: '已审核的已收款发票金额', operator: '-' },
		{ bit: 8, caption: '已审核未核销的应收退款单金额', operator: '+' },
		{ bit: 16, caption: '已审核未核销的收款单金额', operator: '-' },
		{ bit: 32, caption: '已审核未核销的预收单金额', operator: '-' },
		{ bit: 64, caption: '已审核的销售出库单金额', operator: '+' },
		{ bit: 128, caption: '已钩稽的销售出库单金额', operator: '-' }
	];
	const ok = planCreditFormula('255', realFields);
	expect(ok.ok).toBe(true);
	if (ok.ok) expect(ok.items[0]?.key).toBe('current_bill');

	const dup = planCreditFormula('3', [
		{ bit: 1, caption: '当前单据金额', operator: '+' },
		{ bit: 2, caption: '当前单据金额合计', operator: '+' }
	]);
	expect(dup.ok).toBe(false);
});

it.effect(
	'submitOrder writes the profile owner_binding employee, department and biller, with automatic approval',
	() =>
		Effect.gen(function* () {
			const account = '11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111111';
			const calls: DatabaseRequest[] = [];
			const baseConfig = {
				baseCurrency: 'CNY',
				writeAccount: account,
				branchNo: '0',
				billerId: '1',
				currencyBindings: JSON.stringify({ CNY: { id: '1', base: true } }),
				settlementRules: JSON.stringify({ NET30: { creditDays: 30, fromMonthEnd: false } })
			};
			const lookupRows = [
				{ kind: 'party', local: '', id: '101', unit_id: '', unit_name: '', rate: '' },
				{ kind: 'settlement', local: '', id: '1', unit_id: '', unit_name: '', rate: '' },
				{ kind: 'employee', local: '', id: '711', unit_id: '', unit_name: '', rate: '' },
				{ kind: 'department', local: '', id: '611', unit_id: '', unit_name: '', rate: '' },
				{ kind: 'currency', local: '', id: '1', unit_id: '', unit_name: '', rate: '1' },
				{ kind: 'item', local: 'line-1', id: '301', unit_id: '401', unit_name: 'kg', rate: '' }
			];
			const makeCtx = (extraConfig: Record<string, unknown> = {}) => ({
				configuration: { ...baseConfig, ...extraConfig },
				request: Effect.fnUntraced(function* (operation: DatabaseRequest) {
					calls.push(operation);
					if (operation.op !== 'call') throw new Error('Expected call');
					const stmt = operation.arguments.stmt;
					if (stmt === sourceOrderSql || stmt === directApprovedSalesOrderSql) {
						return { rows: [{ remote: '9100', hash: String(operation.arguments.fingerprint) }] };
					}
					return { rows: lookupRows };
				})
			});
			const payload = {
				order_id: 'order-profile',
				key: 'key-profile',
				reference: 'SO-PROF-1',
				direction: 'sales' as const,
				owner_binding: { employeeId: '711', departmentId: '611', billerId: '42' },
				ordered_on: '2026-10-26',
				currency: 'CNY',
				tax_inclusive: false,
				party_code: '101',
				payment_terms: 'NET30',
				write_target: { account, branch: '0' },
				lines: [
					{
						id: 'line-1',
						product_code: '301',
						unit: 'kg',
						quantity: '10',
						unit_price: '5',
						discount_pct: '0',
						tax_rate: '13',
						net: '50.00',
						tax: '6.50',
						total: '56.50'
					}
				]
			};

			// The profile biller supplies the audited header if no separate checker was configured.
			expect(yield* submitOrder(payload, makeCtx())).toBe('9100');
			const defaultWrite = calls.find(
				(c) => c.op === 'call' && c.arguments.stmt === directApprovedSalesOrderSql
			);
			expect(defaultWrite).toBeDefined();
			if (defaultWrite?.op === 'call') {
				expect(String(defaultWrite.arguments.document)).toContain('FEmpID="711"');
				expect(String(defaultWrite.arguments.document)).toContain('FDeptID="611"');
				expect(String(defaultWrite.arguments.document)).toContain('FBillerID="42"');
				expect(String(defaultWrite.arguments.document)).toContain('FCheckerID="42"');
			}

			calls.length = 0;
			// A dedicated checker writes FStatus=1, FCheckerID, FCheckDate via directApprovedSalesOrderSql
			expect(yield* submitOrder(payload, makeCtx({ approverId: '88' }))).toBe('9100');
			const approvedWrite = calls.find(
				(c) => c.op === 'call' && c.arguments.stmt === directApprovedSalesOrderSql
			);
			expect(approvedWrite).toBeDefined();
			if (approvedWrite?.op === 'call') {
				expect(String(approvedWrite.arguments.document)).toContain('FStatus="1"');
				expect(String(approvedWrite.arguments.document)).toContain('FCheckerID="88"');
				expect(String(approvedWrite.arguments.document)).toContain(
					'FCheckDate="2026-10-26T00:00:00"'
				);
			}
			expect(directApprovedSalesOrderSql).toContain(
				'FROM dbo.t_User WHERE FUserID=expected.FCheckerID'
			);
			// Verify batch helper directly
			const batch = sourceOrderBatch(payload, {
				branchNo: '0',
				billerId: '42',
				employeeId: '711',
				departmentId: '611',
				partyId: '101',
				settlementId: '1',
				currencyId: '1',
				baseCurrency: 'CNY',
				rate: '1',
				creditDays: 30,
				fromMonthEnd: false,
				directApprove: { checkerId: '88', checkDate: '2026-10-26' },
				items: [{ itemId: '301', unitId: '401' }]
			});
			expect(batch.header).toMatchObject({
				FStatus: '1',
				FCheckerID: '88',
				FCheckDate: '2026-10-26T00:00:00'
			});
		})
);

/** The releases the shared ledger was sent, by DO, and whether it now denies them. */
const creditWrites: { deny: boolean; readonly sent: string[] } = { deny: false, sent: [] };
// one scripted ledger for both Kingdee tests: the first reads only its own members, profile and order; the second
// configures the ledger to carry out credit releases, so it runs last
const credit = Layer.effect(
	Ledger,
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({
			source: (op) => {
				if (op.op === 'call' && String(op.arguments.stmt).includes('/* kingdee-credit-write */')) {
					if (creditWrites.deny) return Effect.succeed({ rows: [{ outcome: 'denied' }] });
					creditWrites.sent.push(String(op.arguments.fid));
					return Effect.succeed({ rows: [{ outcome: 'audited' }] });
				}
				return fixture.request(op);
			}
		});
		return { t, fixture };
	})
);

layer(credit, { excludeTestServices: true })('profiles and credit releases', (test) => {
	test.effect(
		'enforces user_profiles policies, validates Kingdee IDs, and resolves order sync from profile',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const submitted = fixture.submissions.size;
				const salesA = t.member(['sales'], { teams: ['sales'] });
				const salesB = t.member(['sales'], { teams: ['sales'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const salesAId = fixtureId('sys_user', salesA.id);
				const salesBId = fixtureId('sys_user', salesB.id);
				const asA = yield* t.as(salesA);
				const asB = yield* t.as(salesB);
				const asManager = yield* t.as(manager);
				const admin = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				const profiles = (yield* asManager.query.user_profiles({ name: 'row' })).rows.length;

				// Reject invalid non-numeric Kingdee ID even for a profile manager
				expect(
					yield* Effect.flip(
						asManager.create.user_profiles([{ user_id: salesAId, kingdee_employee_id: 'abc' }])
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Reject creating someone else's profile as sales
				expect(
					yield* Effect.flip(
						asA.create.user_profiles([{ user_id: salesBId, kingdee_employee_id: '701' }])
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Self-service cannot claim an ERP identity when creating a profile.
				expect(
					yield* Effect.flip(
						asA.create.user_profiles([{ user_id: salesAId, kingdee_employee_id: '701' }])
					)
				).toMatchObject({ _tag: 'ActRefused' });
				// A seller may still maintain their own notes.
				const profileId = committed(
					yield* asA.create.user_profiles([
						{
							user_id: salesAId,
							notes: 'Primary export desk'
						}
					])
				).of('user_profiles').id;

				expect(
					yield* Effect.flip(
						asA.update.user_profiles([
							{
								target: yield* t.target('user_profiles', profileId),
								set: { kingdee_employee_id: '701' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
				yield* asManager.update.user_profiles([
					{
						target: yield* t.target('user_profiles', profileId),
						set: {
							kingdee_employee_id: '701',
							kingdee_department_id: '601',
							kingdee_biller_id: '1'
						}
					}
				]);
				// Sales B cannot see or update Sales A's profile
				expect((yield* asB.query.user_profiles({ name: 'row' })).rows).toHaveLength(0);
				expect(
					yield* Effect.flip(
						asB.update.user_profiles([
							{ target: yield* t.target('user_profiles', profileId), set: { notes: 'Tampered' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Manager sees all profiles
				expect((yield* asManager.query.user_profiles({ name: 'row' })).rows).toHaveLength(
					profiles + 1
				);

				// order push resolves the owner from user_profiles
				yield* admin.update.sys_integration([
					{ target: { id: instance }, set: { configuration: fixture.configuration() } }
				]);
				yield* t.pull('parties');
				yield* t.pull('products');
				yield* t.pull('settlements');
				const party = firstRow(
					(yield* admin.query.parties({
						name: 'default',
						where: { source: { eq: instance }, external_code: { eq: '101' } }
					})).rows
				);
				const product = firstRow(
					(yield* admin.query.products({
						name: 'row',
						where: { source: { eq: instance }, external_code: { eq: '301' } }
					})).rows
				);
				const created = yield* asA.create.orders([
					{
						contract_remarks: 'Profile-bound SO',
						direction: 'sales',
						party: party.id,
						currency: 'CNY',
						payment_terms: PROBE_NET30
					}
				]);
				if (created.kind !== 'pending_approval') throw new Error(JSON.stringify(created));
				yield* asManager.approvals.decide(created.request_id, { decision: 'approve' });
				const order = firstRow(
					(yield* asA.query.orders({
						name: 'row',
						where: { contract_remarks: { eq: 'Profile-bound SO' } },
						limit: 1
					})).rows
				).id;
				const lineReq = held(
					yield* asA.create.order_lines([
						{
							order,
							product: product.id,
							quantity: '10',
							unit_price: '5',
							discount_pct: '0',
							tax_rate: '13'
						}
					])
				);
				yield* asManager.approvals.decide(lineReq, { decision: 'approve' });
				yield* confirm(t, order);
				yield* t.deliver();
				expect(fixture.submissions.size).toBe(submitted + 1);
				const sub = [...fixture.submissions.values()][submitted];
				expect(sub?.header).toMatchObject({ FEmpID: '701', FDeptID: '601', FBillerID: '1' });

				// reading Kingdee orders back resolves the owner via user_profiles
				yield* t.pull('orders');
			})
	);

	test.effect(
		'keeps what Finance says of a partner across a Kingdee re-sync, and shows a release Kingdee’s login may not write',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const colleague = t.member(['manager'], { teams: ['commercial_managers'] });
				const asManager = yield* t.as(manager);
				const asColleague = yield* t.as(colleague);
				const admin = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				const cfg = fixture.configuration();
				yield* admin.update.sys_integration([
					{
						target: { id: instance },
						set: {
							configuration: {
								...cfg,
								creditAccount: cfg.writeAccount,
								creditPolicy: kingdeeOrgCreditPolicy,
								directWriteCreditLimit: true
							}
						}
					}
				]);
				yield* t.pull('parties');
				const customer = firstRow(
					(yield* admin.query.parties({
						name: 'default',
						where: { source: { eq: instance }, external_code: { eq: '101' } }
					})).rows
				);

				// what Finance says of a partner survives the next read of Kingdee
				const asFinance = yield* t.as(t.member(['finance']));
				committed(
					yield* asFinance.update.parties([
						{
							target: yield* t.target('parties', customer.id),
							set: { related_party: true }
						}
					])
				).of('parties');
				yield* t.pull('parties');
				const afterPull = firstRow(
					(yield* admin.query.parties({ name: 'default', where: { id: { eq: customer.id } } })).rows
				);
				expect(afterPull.related_party).toBe(true);

				// Two blocked releases: one its approvers let through, one Kingdee's login may not write
				yield* t.syncs.write('credit_snapshots.sync.kingdee', [
					{
						external_code: '101',
						source: instance,
						party: customer.id,
						currency: 'CNY',
						credit_limit: '100000.00',
						credit_days: 30,
						credit_used: '100000.00',
						as_of: '2026-10-15T04:00:00.000Z'
					}
				]);
				yield* t.syncs.write('credit_releases.sync.kingdee', [
					{
						external_code: 'party:101:1',
						source: instance,
						party: customer.id,
						currency: 'CNY',
						source_status: 'blocked',
						deliveries: [
							{
								fid: '8001',
								bill_number: 'XOUT-8001',
								bill_on: '2026-10-15',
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
						delivery_amounts: [{ fid: '8001', amount: '20000.00' }],
						delivery_count: 1,
						bill_numbers: 'XOUT-8001',
						total_amount: '20000.00',
						block_reasons: ['over_limit'],
						observed_at: '2026-10-15T04:00:00.000Z'
					}
				]);
				const firstRelease = firstRow(
					(yield* admin.query.credit_releases({
						name: 'row',
						where: { external_code: { eq: 'party:101:1' } }
					})).rows
				);

				// A manager asks for a raise, which another manager agrees to, and then it is sent to Kingdee
				const raiseReq = held(
					yield* asManager.update.credit_releases([
						{
							target: yield* t.target('credit_releases', firstRelease.id),
							set: {
								approval_status: 'approved',
								route: 'permanent',
								reason: 'Customer volume grew'
							}
						}
					])
				);
				yield* Effect.flip(asManager.approvals.decide(raiseReq, { decision: 'approve' }));
				yield* asColleague.approvals.decide(raiseReq, { decision: 'approve' });
				yield* t.deliver();
				expect(creditWrites.sent).toEqual(['8001']);

				// Editing a partner's own fields sends no release
				committed(
					yield* asFinance.update.parties([
						{
							target: yield* t.target('parties', customer.id),
							set: { related_party: false }
						}
					])
				).of('parties');
				yield* t.deliver();
				expect(creditWrites.sent).toHaveLength(1);

				// Close cycle 1 so a second cycle opens for the denied-grant test
				yield* t.syncs.write('credit_releases.sync.kingdee', [
					{
						external_code: 'party:101:1',
						source: instance,
						source_status: 'released',
						observed_at: '2026-10-15T04:05:00.000Z'
					}
				]);
				yield* t.syncs.write('credit_releases.sync.kingdee', [
					{
						external_code: 'party:101:2',
						source: instance,
						party: customer.id,
						currency: 'CNY',
						source_status: 'blocked',
						deliveries: [
							{
								fid: '8002',
								bill_number: 'XOUT-8002',
								bill_on: '2026-10-15',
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
						delivery_amounts: [{ fid: '8002', amount: '50000.00' }],
						delivery_count: 1,
						bill_numbers: 'XOUT-8002',
						total_amount: '50000.00',
						block_reasons: ['over_limit'],
						observed_at: '2026-10-15T04:10:00.000Z'
					}
				]);
				const secondRelease = firstRow(
					(yield* admin.query.credit_releases({
						name: 'row',
						where: { external_code: { eq: 'party:101:2' } }
					})).rows
				);

				// A right the database administrator has not given is said on the release
				creditWrites.deny = true;
				committed(
					yield* admin.update.credit_releases([
						{
							target: yield* t.target('credit_releases', secondRelease.id),
							set: {
								approval_status: 'approved',
								route: 'permanent',
								reason: 'The login has no right to write it'
							}
						}
					])
				).of('credit_releases');
				yield* t.deliver();
				const failedRelease = firstRow(
					(yield* admin.query.credit_releases({
						name: 'row',
						where: { id: { eq: secondRelease.id } }
					})).rows
				);
				expect(failedRelease.$sync?.kingdee?.status).toBe('failed');
				expect(failedRelease.$sync?.kingdee?.message).toContain(
					'login may not write credit limits'
				);
			})
	);
});

it('evaluateSalesLineFloor classifies met/below/missing and tolerates partial numeric input', () => {
	const prod1 = fixtureId('products', 'prod-1');
	const prodOther = fixtureId('products', 'prod-other');
	const floors = [
		{
			product: prod1,
			currency: 'CNY' as const,
			group_code: 'EAST',
			effective_on: PlainDate.make('2026-10-01'),
			unit: 'kg',
			floor_net: '10.00'
		}
	];
	const base = {
		order: {
			direction: 'sales' as const,
			currency: 'CNY',
			ordered_on: PlainDate.make('2026-10-15'),
			tax_inclusive: false
		},
		groupCode: 'EAST',
		product: prod1,
		unit: 'kg',
		floors
	};
	const gross = { ...base, order: { ...base.order, tax_inclusive: true }, unitPrice: '12.43' };
	for (const taxRate of [null, '', '  '])
		expect(evaluateSalesLineFloor({ ...gross, taxRate }).status).toBe('guide');
	for (const [taxRate, spread] of [
		['0', 2.43],
		['13', 1],
		['13.0000000000', 1]
	] as const) {
		const quote = evaluateSalesLineFloor({ ...gross, taxRate });
		expect(quote.status).toBe('met');
		if (quote.status === 'met') expect(Number(quote.deltaNet)).toBe(spread);
	}
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '10.00' })).toMatchObject({
		status: 'met',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '9.99' })).toMatchObject({
		status: 'below',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '12.' })).toMatchObject({
		status: 'met',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '.' })).toMatchObject({
		status: 'guide',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '-' })).toMatchObject({
		status: 'guide',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, unitPrice: '' })).toMatchObject({
		status: 'guide',
		floorNet: '10.00'
	});
	expect(evaluateSalesLineFloor({ ...base, product: prodOther, unitPrice: '10.00' })).toEqual({
		status: 'missing'
	});
});

it('says there is no floor only of a product and region its read was asked for', () => {
	const book = { groups: ['EAST'], products: ['asked'], floors: [] };
	expect(floorsFor(null, 'EAST', 'asked')).toBeNull();
	expect(floorsFor(book, 'EAST', 'picked since')).toBeNull();
	expect(floorsFor(book, 'WEST', 'asked')).toBeNull();
	expect(floorsFor(book, 'EAST', 'asked')).toEqual([]);
});

it.effect(
	'connection test helpers fail fast on missing credit write grants or unknown approverId',
	() =>
		Effect.gen(function* () {
			const account = '11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111111';
			const answering = (outcome: 'granted' | 'denied') => ({
				request: () => Effect.succeed({ rows: [{ outcome }] })
			});
			// a customer's card is written only where the card holds the limit
			for (const [policy, card] of [
				[kingdeeOrgCreditPolicy, true],
				[kingdeeCreditPolicy, false]
			] as const) {
				const denied = yield* Effect.flip(
					testCreditLimitWrite(answering('denied'), account, policy)
				);
				if (denied._tag !== 'SourceUnavailable') throw new Error(denied._tag);
				for (const table of ['ICStockBill', 'ICCreditInstant', 'ICCreditInstantEntry'])
					expect(denied.reason).toContain(`GRANT UPDATE ON dbo.${table} TO <write_login>;`);
				expect(denied.reason).toContain('GRANT SELECT ON dbo.t_Log TO <write_login>;');
				expect(denied.reason).toContain('GRANT INSERT ON dbo.t_Log TO <write_login>;');
				expect(denied.reason.includes('ON dbo.t_Organization')).toBe(card);
				yield* testCreditLimitWrite(answering('granted'), account, policy);
			}

			const missingUser = yield* Effect.flip(
				testDirectApproveOrder(
					{
						configuration: { approverId: '9999' },
						request: (op) => {
							expect(op.op === 'call' && op.arguments.stmt).toBe(testDirectApproveOrderSql);
							return Effect.succeed({ rows: [] });
						}
					},
					account
				)
			);
			expect(missingUser._tag).toBe('SourceUnavailable');
			if (missingUser._tag === 'SourceUnavailable')
				expect(missingUser.reason).toContain('approverId 9999');

			yield* testDirectApproveOrder(
				{
					configuration: { approverId: '16394' },
					request: () => Effect.succeed({ rows: [{ id: '16394' }] })
				},
				account
			);
		})
);
