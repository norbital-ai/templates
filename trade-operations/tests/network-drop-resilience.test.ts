import { Effect } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import type { DatabaseRequest, DatabaseResult, Json } from '@norbital-ai/fuselage/engine';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { kingdeeCreditPolicy } from '../src/integration/kingdee/configuration.js';
import {
	kingdeeIntegrationRead,
	workspaceKingdeeSummary
} from '../src/integration/kingdee/connection-status.js';
import { committed, confirm } from './kit.js';
import {
	Ledger,
	kingdeeCatalogue,
	kingdeeDraft,
	kingdeeFixture,
	kingdeeSale,
	ledger
} from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';

const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

/** Kingdee's settlement methods, as its `t_Settle` holds them now. */
let settlements: Json[] = [...(kingdeeCatalogue()['/settlements'] ?? [])];
/** The statements this test's Kingdee answers itself; the rest reach the scripted ledger. */
let answer: (
	op: DatabaseRequest,
	fixture: ReturnType<typeof kingdeeFixture>
) => Effect.Effect<DatabaseResult, FacilityFailure> = (op, fixture) => fixture.request(op);
const dropping = ledger({
	fixture: () => kingdeeFixture(() => ({ ...kingdeeCatalogue(), '/settlements': settlements })),
	source: (fixture) => (op) => answer(op, fixture)
});

// One workspace and one scripted Kingdee: each test reads only what it made. The settlement Kingdee deletes and the
// connection switched off are the workspace's, so those run last.
layer(dropping, { excludeTestServices: true })('network drops', (it) => {
	it.effect(
		'recovers from a network drop after SO commit without creating a duplicate SEOrder',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const sale = yield* kingdeeSale(t, fixture);
				const known = new Set(fixture.submissions.keys());
				const lost = fixture.state.lostReceipts;
				const bills = fixture.tables.SEOrder?.length ?? 0;
				const added = () => [...fixture.submissions.keys()].filter((key) => !known.has(key));
				// Commit SEOrder on Kingdee, then lose the reply before Fuselage receives it.
				fixture.state.loseNextReceipt = true;
				yield* t.deliver();
				expect(fixture.state.lostReceipts - lost).toBe(1);
				expect(added()).toHaveLength(1);
				const afterDrop = firstRow(
					(yield* admin.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } })).orders
						.rows
				);
				expect(afterDrop.$sync?.kingdee?.status).toBe('pending');

				// Reconnect retry observes the committed SEOrder by FUUID and binds it with zero duplicate inserts.
				t.clock.advance('2min');
				yield* t.deliver();
				expect(added()).toHaveLength(1);
				expect(fixture.tables.SEOrder?.slice(bills)).toHaveLength(1);
				yield* t.pull('orders');
				const bound = firstRow(
					(yield* admin.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } })).orders
						.rows
				);
				expect(bound.$sync?.kingdee?.status).toBe('ok');
				expect(bound.kingdee?.fid).toBeTruthy();
			})
	);

	it.effect(
		'retries direct ICCreditObject permanent limit writes across transient upstream/timeout network drops without dead-lettering',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				t.clock.set('2026-10-15T04:00:00.000Z');
				let writeAttempts = 0;
				let kisLimit = '100.00';
				answer = (op) => {
					if (
						op.op === 'call' &&
						String(op.arguments.stmt).includes('kingdee-credit-limit-write')
					) {
						writeAttempts += 1;
						if (writeAttempts === 1)
							return Effect.fail(
								new FacilityFailure({ kind: 'upstream', message: 'TCP connection reset' })
							);
						if (writeAttempts === 2)
							return Effect.fail(
								new FacilityFailure({ kind: 'timeout', message: 'SQL Server timed out' })
							);
						kisLimit = String(op.arguments.amount);
						return Effect.succeed({
							rows: [
								{
									status: 'ok',
									detail: '',
									customer_id: String(op.arguments.party),
									credit_limit: kisLimit,
									credit_days: String(op.arguments.credit_days || '30')
								}
							]
						});
					}
					return fixture.request(op);
				};
				const admin = yield* t.as(t.admin);
				const crc = t.member(['crc'], { teams: ['crc'] });
				const manager = t.member(['manager'], { teams: ['commercial_managers'] });
				const crcAs = yield* t.as(crc);
				const managerAs = yield* t.as(manager);
				const instance = fixtureId('sys_integration', 'kingdee');
				const cfg = fixture.configuration();
				yield* admin.act({
					'sys_integration.update': [
						{
							target: { id: instance },
							set: {
								configuration: {
									...cfg,
									creditAccount: cfg.writeAccount,
									creditPolicy: kingdeeCreditPolicy,
									directWriteCreditLimit: true
								}
							}
						}
					]
				});
				yield* t.pull('parties');
				const customer = firstRow(
					(yield* admin.query({
						parties: { where: { source: { eq: instance }, external_code: { eq: '101' } }, limit: 1 }
					})).parties.rows
				);
				yield* t.syncs.write('credit_releases.sync.kingdee', [
					{
						external_code: 'do:7001:1',
						source: instance,
						delivery_fid: '7001',
						source_oper_date: '0x0000000000000001',
						bill_number: 'XOUT-RETRY-01',
						party: customer.id,
						currency: 'CNY',
						source_status: 'blocked',
						credit_limit: '100.00',
						credit_days: 30,
						credit_used: '250.00',
						over_limit: '150.00',
						observed_at: '2026-10-15T04:00:00.000Z'
					}
				]);
				const release = firstRow(
					(yield* admin.query({
						credit_releases: { where: { source: { eq: instance } }, limit: 1 }
					})).credit_releases.rows
				);
				const req = held(
					yield* crcAs.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', release.id),
								set: {
									approval_status: 'approved',
									route: 'permanent',
									proposed_limit: '500000.00',
									reason: 'Retry permanent limit raise across network drop'
								}
							}
						]
					})
				);
				yield* managerAs.approvals.decide(req, { decision: 'approve' });

				// Attempt 1 (upstream drop) and attempt 2 (timeout) must stay pending, never dead-lettered.
				yield* t.deliver();
				expect(writeAttempts).toBe(1);
				const afterDrop1 = firstRow(
					(yield* admin.query({
						credit_releases: { where: { id: { eq: release.id } }, limit: 1 }
					})).credit_releases.rows
				);
				expect(afterDrop1.$sync?.kingdee?.status).toBe('pending');

				t.clock.advance('2min');
				yield* t.deliver();
				expect(writeAttempts).toBe(2);
				const afterDrop2 = firstRow(
					(yield* admin.query({
						credit_releases: { where: { id: { eq: release.id } }, limit: 1 }
					})).credit_releases.rows
				);
				expect(afterDrop2.$sync?.kingdee?.status).toBe('pending');

				// Attempt 3 succeeds after network recovers.
				t.clock.advance('2min');
				yield* t.deliver();
				expect(writeAttempts).toBe(3);
				expect(kisLimit).toBe('500000.00');
				const recovered = firstRow(
					(yield* admin.query({
						credit_releases: { where: { id: { eq: release.id } }, limit: 1 }
					})).credit_releases.rows
				);
				expect(recovered.$sync?.kingdee?.status).toBe('ok');
			})
	);

	it.effect(
		'soft-deactivates a deleted Kingdee settlement instead of failing FK RESTRICT or hard-delete permission',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const instance = fixtureId('sys_integration', 'kingdee');
				yield* admin.act({
					'sys_integration.update': [
						{
							target: { id: instance },
							set: { configuration: fixture.configuration() }
						}
					]
				});
				yield* t.pull('settlements');
				const net60 = firstRow(
					(yield* admin.query({
						settlements: {
							where: { source: { eq: instance }, code: { eq: 'PROBE-NET60' } },
							limit: 1
						}
					})).settlements.rows
				);
				expect(net60.active).toBe(true);

				// Bind a confirmed order to NET60 so a hard DELETE would violate FK RESTRICT.
				const own = yield* kingdeeDraft(t, fixture);
				committed(
					'orders',
					yield* admin.act({
						'orders.update': [
							{ target: yield* t.at('orders', own.order), set: { payment_terms: net60.id } }
						]
					})
				);
				yield* confirm(t, own.order);

				// Physically remove PROBE-NET60 from Kingdee t_Settle -> next pull must soft-deactivate cleanly!
				settlements = settlements.filter(
					(row) =>
						typeof row === 'object' && row !== null && 'code' in row && row.code !== 'PROBE-NET60'
				);
				yield* t.pull('settlements');
				const after = firstRow(
					(yield* admin.query({ settlements: { where: { id: { eq: net60.id } }, limit: 1 } }))
						.settlements.rows
				);
				expect(after.active).toBe(false);
			})
	);

	it.effect(
		'operational policies can read Kingdee connection state for disconnected fallbacks and disabled sync buttons',
		() =>
			Effect.gen(function* () {
				const { t } = yield* Ledger;
				const instance = fixtureId('sys_integration', 'kingdee');
				// Simulate freshly restored private seed where Kingdee is inactive before credentials are set up.
				yield* t.db.write({
					text: `UPDATE sys_integration SET active = false, status = NULL WHERE id = $1`,
					params: [instance]
				});
				for (const role of [
					'sales',
					'finance',
					'manager',
					'procurement',
					'logistics',
					'configuration'
				] as const) {
					const member = yield* t.as(t.member([role]));
					const res = yield* member.query(kingdeeIntegrationRead);
					expect(res.sys_integration.rows).toHaveLength(1);
					expect(workspaceKingdeeSummary(res.sys_integration.rows).state).toBe('off');
				}
			})
	);
});

it('workspaceKingdeeSummary classifies not_configured, off, connection_error, attention, failing, and connected states', () => {
	expect(workspaceKingdeeSummary([])).toEqual({ state: 'not_configured' });
	expect(workspaceKingdeeSummary([{ active: false, status: null }])).toEqual({ state: 'off' });
	expect(
		workspaceKingdeeSummary([
			{ active: true, status: { state: 'connected', databaseVerified: false } }
		])
	).toEqual({ state: 'off' });
	expect(
		workspaceKingdeeSummary([
			{ active: true, status: { state: 'error', error: 'TCP connection refused' } }
		])
	).toEqual({
		state: 'connection_error',
		detail: 'TCP connection refused'
	});
	expect(
		workspaceKingdeeSummary([
			{
				active: true,
				status: { state: 'connected', databaseVerified: true },
				configuration: {
					branchNo: '01',
					baseCurrency: 'CNY',
					writeAccount: '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222',
					directWriteCreditLimit: true
				}
			}
		])
	).toEqual({
		state: 'connected',
		health: { status: 'healthy' },
		directCreditWrite: true
	});
	expect(
		workspaceKingdeeSummary([
			{
				active: true,
				status: {
					state: 'connected',
					databaseVerified: true,
					health: { state: 'attention', message: 'Sync window lag' }
				}
			}
		])
	).toEqual({
		state: 'connected',
		health: { status: 'attention', detail: 'Sync window lag' },
		directCreditWrite: false
	});
	expect(
		workspaceKingdeeSummary([
			{
				active: true,
				status: {
					state: 'connected',
					databaseVerified: true,
					failing: { 'transactions.sync.kingdee': '2026-12-03T00:00:00Z' },
					health: { state: 'attention', message: 'Sync failing' }
				}
			}
		])
	).toEqual({
		state: 'connected',
		health: { status: 'failing', detail: 'Sync failing' },
		directCreditWrite: false
	});
});
