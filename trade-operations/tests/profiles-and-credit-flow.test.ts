import { PlainDate } from '@norbital-ai/fuselage';
import { createHash } from 'node:crypto';
import { expect, it, layer } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import type { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { evaluateSalesLineFloor } from '../src/lib/commercial.js';
import { planCreditFormula } from '../src/lib/credit-release.js';
import { kingdeeCreditPolicy } from '../src/integration/kingdee/configuration.js';
import {
	testCreditLimitWrite,
	testCreditLimitWriteSql,
	writeCreditLimitSql
} from '../src/integration/kingdee/credit-limit-write.js';
import { sourceOrderBatch } from '../src/integration/kingdee/order-batch.js';
import {
	directApprovedSalesOrderSql,
	sourceOrderSql,
	submitOrder,
	testDirectApproveOrder,
	testDirectApproveOrderSql
} from '../src/integration/kingdee/submission.js';
import {
	bindKingdeeOwner,
	committed,
	confirm,
	CUSTOMER,
	PROBE_NET30,
	SUPPLIER,
	workspace
} from './kit.js';
import { kingdeeFixture, Ledger } from './kingdee-fixture.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';

const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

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

/** What the shared ledger did with the credit limits written to `ICCreditObject`, and whether it now denies them. */
const creditLimits: {
	deny: boolean;
	readonly writes: { party: string; amount: string; days: string }[];
} = { deny: false, writes: [] };
// one scripted ledger for both Kingdee tests: the first reads only its own members, profile and order; the second
// configures the ledger to write credit limits, so it runs last
const credit = Layer.effect(
	Ledger,
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({
			source: (op) => {
				if (op.op === 'call' && String(op.arguments.stmt).includes('kingdee-credit-limit-write')) {
					expect(op.arguments.stmt).toBe(writeCreditLimitSql);
					if (creditLimits.deny) {
						return Effect.succeed({
							rows: [
								{
									status: 'denied',
									detail:
										'Msg 229: SELECT/INSERT/UPDATE permission was denied on dbo.ICCreditObject',
									customer_id: '',
									credit_limit: '',
									credit_days: 0
								}
							]
						});
					}
					const party = String(op.arguments.party);
					const amount = String(op.arguments.amount);
					const days = String(op.arguments.credit_days);
					creditLimits.writes.push({ party, amount, days });
					return Effect.succeed({
						rows: [
							{
								status: 'ok',
								detail: '',
								customer_id: party,
								credit_limit: amount || '0',
								credit_days: days || '0'
							}
						]
					});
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
				const profiles = (yield* asManager.query({ user_profiles: {} })).user_profiles.rows.length;

				// Reject invalid non-numeric Kingdee ID even for a profile manager
				expect(
					yield* Effect.flip(
						asManager.act({
							'user_profiles.create': [
								{ user_id: salesAId, name: 'Seller A', kingdee_employee_id: 'abc' }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Reject creating someone else's profile as sales
				expect(
					yield* Effect.flip(
						asA.act({
							'user_profiles.create': [
								{ user_id: salesBId, name: 'Spoof B', kingdee_employee_id: '701' }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Self-service cannot claim an ERP identity when creating a profile.
				expect(
					yield* Effect.flip(
						asA.act({
							'user_profiles.create': [
								{ user_id: salesAId, name: 'Seller A', kingdee_employee_id: '701' }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				// A seller may still maintain their own contact information.
				const profileId = committed(
					'user_profiles',
					yield* asA.act({
						'user_profiles.create': [
							{
								user_id: salesAId,
								name: 'Seller A',
								phone: '+65 9123 4567',
								notes: 'Primary export desk'
							}
						]
					})
				);

				expect(
					yield* Effect.flip(
						asA.act({
							'user_profiles.update': [
								{
									target: yield* t.at('user_profiles', profileId),
									set: { kingdee_employee_id: '701' }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				yield* asManager.act({
					'user_profiles.update': [
						{
							target: yield* t.at('user_profiles', profileId),
							set: {
								kingdee_employee_id: '701',
								kingdee_department_id: '601',
								kingdee_biller_id: '1',
								kingdee_customer_id: '101'
							}
						}
					]
				});
				// Sales B cannot see or update Sales A's profile
				expect((yield* asB.query({ user_profiles: {} })).user_profiles.rows).toHaveLength(0);
				expect(
					yield* Effect.flip(
						asB.act({
							'user_profiles.update': [
								{ target: yield* t.at('user_profiles', profileId), set: { notes: 'Tampered' } }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Manager sees all profiles
				expect((yield* asManager.query({ user_profiles: {} })).user_profiles.rows).toHaveLength(
					profiles + 1
				);

				// order push resolves the owner from user_profiles
				yield* admin.act({
					'sys_integration.update': [
						{ target: { id: instance }, set: { configuration: fixture.configuration() } }
					]
				});
				yield* t.pull('parties');
				yield* t.pull('products');
				yield* t.pull('settlements');
				const party = firstRow(
					(yield* admin.query({
						parties: { where: { source: { eq: instance }, external_code: { eq: '101' } } }
					})).parties.rows
				);
				const product = firstRow(
					(yield* admin.query({
						products: { where: { source: { eq: instance }, external_code: { eq: '301' } } }
					})).products.rows
				);
				const created = yield* asA.act({
					'orders.create': [
						{
							contract_remarks: 'Profile-bound SO',
							direction: 'sales',
							party: party.id,
							currency: 'CNY',
							payment_terms: PROBE_NET30
						}
					]
				});
				if (created.kind !== 'pending_approval') throw new Error(JSON.stringify(created));
				yield* asManager.approvals.decide(created.request_id, { decision: 'approve' });
				const order = firstRow(
					(yield* asA.query({
						orders: { where: { contract_remarks: { eq: 'Profile-bound SO' } }, limit: 1 }
					})).orders.rows
				).id;
				const lineReq = held(
					yield* asA.act({
						'order_lines.create': [
							{
								order,
								product: product.id,
								quantity: '10',
								unit_price: '5',
								discount_pct: '0',
								tax_rate: '13'
							}
						]
					})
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
		'supports partner extra profile fields surviving Kingdee re-sync and permanent credit release Msg 229 surfacing',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const written = creditLimits.writes.length;
				const creditWrites = () => creditLimits.writes.slice(written);
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const crc = t.member(['crc'], { teams: ['crc'] });
				const asManager = yield* t.as(manager);
				const asCrc = yield* t.as(crc);
				const admin = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				const cfg = fixture.configuration();
				yield* admin.act({
					'sys_integration.update': [
						{
							target: { id: instance },
							set: { configuration: { ...cfg, directWriteCreditLimit: true } }
						}
					]
				});
				yield* t.pull('parties');
				const customer = firstRow(
					(yield* admin.query({
						parties: { where: { source: { eq: instance }, external_code: { eq: '101' } } }
					})).parties.rows
				);

				// Direct local profile edits by Manager without approval, surviving Kingdee re-sync
				committed(
					'parties',
					yield* asManager.act({
						'parties.update': [
							{
								target: yield* t.at('parties', customer.id),
								set: {
									tax_id: '91310000SYNTH001X',
									bank_name: 'Bank of China',
									bank_account: '6222000100020003',
									profile_notes: 'Key synthetic customer'
								}
							}
						]
					})
				);
				yield* t.pull('parties');
				const afterPull = firstRow(
					(yield* admin.query({ parties: { where: { id: { eq: customer.id } } } })).parties.rows
				);
				expect(afterPull).toMatchObject({
					tax_id: '91310000SYNTH001X',
					bank_name: 'Bank of China',
					profile_notes: 'Key synthetic customer'
				});

				// Seed two blocked credit releases: one approved permanently via dual approval, one hitting Msg 229
				yield* t.syncs.write('credit_releases.sync.kingdee', [
					{
						external_code: 'do:8001:1',
						source: instance,
						delivery_fid: '8001',
						source_oper_date: '0x0000000000000001',
						bill_number: 'XOUT-8001',
						party: customer.id,
						currency: 'CNY',
						source_status: 'blocked',
						credit_limit: '100000.00',
						credit_days: 30,
						credit_used: '120000.00',
						over_limit: '20000.00',
						observed_at: '2026-10-15T04:00:00.000Z'
					},
					{
						external_code: 'do:8002:1',
						source: instance,
						delivery_fid: '8002',
						source_oper_date: '0x0000000000000001',
						bill_number: 'XOUT-8002',
						party: customer.id,
						currency: 'CNY',
						source_status: 'blocked',
						credit_limit: '100000.00',
						credit_days: 30,
						credit_used: '150000.00',
						over_limit: '50000.00',
						observed_at: '2026-10-15T04:00:00.000Z'
					}
				]);
				const releases = (yield* admin.query({
					credit_releases: { where: { source: { eq: instance } } }
				})).credit_releases.rows;
				const firstRelease = releases.find((r) => r.bill_number === 'XOUT-8001');
				const secondRelease = releases.find((r) => r.bill_number === 'XOUT-8002');
				if (!firstRelease || !secondRelease) throw new Error('Expected seeded credit releases');

				// Manager proposes permanent cap raise on credit release -> held for Finance approval -> synced to ICCreditObject
				const raiseReq = held(
					yield* asManager.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', firstRelease.id),
								set: {
									approval_status: 'approved',
									route: 'permanent',
									proposed_limit: '250000.00',
									reason: 'Customer volume grew'
								}
							}
						]
					})
				);
				yield* asCrc.approvals.decide(raiseReq, { decision: 'approve' });
				yield* t.deliver();
				expect(creditWrites()).toEqual([{ party: '101', amount: '250000.00', days: '' }]);

				// Editing non-credit profile fields never touches ICCreditObject
				committed(
					'parties',
					yield* asManager.act({
						'parties.update': [
							{
								target: yield* t.at('parties', customer.id),
								set: { tax_id: '91310000SYNTH002Y', profile_notes: 'Updated notes only' }
							}
						]
					})
				);
				yield* t.deliver();
				expect(creditWrites()).toHaveLength(1);

				// When DBA hasn't granted ICCreditObject, Msg 229 surfaces clearly on credit_releases.$sync.kingdee
				creditLimits.deny = true;
				committed(
					'credit_releases',
					yield* admin.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', secondRelease.id),
								set: {
									approval_status: 'approved',
									route: 'permanent',
									proposed_limit: '300000.00',
									reason: 'Test Msg 229'
								}
							}
						]
					})
				);
				yield* t.deliver();
				const failedRelease = firstRow(
					(yield* admin.query({
						credit_releases: { where: { id: { eq: secondRelease.id } } }
					})).credit_releases.rows
				);
				expect(failedRelease.$sync?.kingdee?.status).toBe('failed');
				expect(failedRelease.$sync?.kingdee?.message).toContain(
					'GRANT SELECT, INSERT, UPDATE ON dbo.ICCreditObject'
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

it.effect(
	'connection test helpers fail fast on missing ICCreditObject grants or unknown approverId',
	() =>
		Effect.gen(function* () {
			const account = '11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111111';
			const deniedCredit = yield* Effect.flip(
				testCreditLimitWrite(
					{
						request: (op) => {
							expect(op.op === 'call' && op.arguments.stmt).toBe(testCreditLimitWriteSql);
							return Effect.succeed({
								rows: [
									{
										status: 'denied',
										detail:
											'Msg 229: SELECT/INSERT/UPDATE permission was denied on dbo.ICCreditObject',
										customer_id: '',
										credit_limit: '',
										credit_days: '0'
									}
								]
							});
						}
					},
					account
				)
			);
			expect(deniedCredit._tag).toBe('SourceUnavailable');
			if (deniedCredit._tag === 'SourceUnavailable')
				expect(deniedCredit.reason).toContain('GRANT SELECT, INSERT, UPDATE ON dbo.ICCreditObject');

			yield* testCreditLimitWrite(
				{
					request: () =>
						Effect.succeed({
							rows: [
								{
									status: 'ok',
									detail: '',
									customer_id: '',
									credit_limit: '0',
									credit_days: '0'
								}
							]
						})
				},
				account
			);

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
