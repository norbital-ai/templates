import { fixtureId } from './test-runtime.js';
import { Effect, Exit } from 'effect';
import { expect, layer } from '@effect/vitest';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { direct } from './synced-kit.js';
import { SETTINGS, shared, Trade, workspace } from './kit.js';
import { sourceFixture } from './source-fixture.js';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { kingdeeFixture } from './kingdee-fixture.js';
const metadata = sourceFixture(() => ({}));
/** The `SELECT TOP 0` probes the ledger was asked, and whether it lets them read the stock. */
const probes: { readonly reads: string[]; canReadStock: boolean } = {
	reads: [],
	canReadStock: false
};
// the pairing test reads the ledger as the kit configures it, so it runs before the connection is changed
layer(
	shared({
		source: (operation) => {
			const statement = operation.op === 'call' ? operation.arguments.stmt : undefined;
			// the documents and payments are asked of a month with none
			if (typeof statement === 'string' && /kingdee-(?:documents|payments) /.test(statement))
				return Effect.succeed({ rows: [] });
			if (typeof statement !== 'string' || !statement.startsWith('SELECT TOP 0 '))
				return metadata(operation);
			probes.reads.push(statement);
			return !probes.canReadStock && statement.includes('[dbo].[ICInventory]')
				? Effect.fail(new FacilityFailure({ kind: 'upstream', message: 'SELECT denied' }))
				: Effect.succeed({ rows: [] });
		}
	}),
	{ excludeTestServices: true }
)('configuration', (test) => {
	test.effect(
		'Kingdee pairing checks SELECT access on every configured master, contact, settlement and stock projection',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const probed = probes.reads.length;
				const reads = () => probes.reads.slice(probed);
				const testConnection = () => t.syncs.test('kingdee');
				expect(Exit.isFailure(yield* Effect.exit(testConnection()))).toBe(true);
				expect(reads()).toHaveLength(4);
				expect(reads().at(-1)).toContain('[dbo].[ICInventory]');
				probes.canReadStock = true;
				yield* testConnection();
				// the masters' contacts, the settlement methods, the packaging list and the brands are probed too
				expect(reads()).toHaveLength(12);
				expect(reads().at(-4)).toContain('FContact');
				expect(reads().at(-3)).toContain('[dbo].[t_Settle]');
				expect(reads().at(-1)).toContain('[packagings]');
				expect(reads().at(-2)).toContain('[brands]');
			})
	);
	test.effect(
		'configuration edits the authoritative settings without creating ignored alternatives',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.member(['configuration']));
				expect(
					yield* direct(t, as.authority, {
						model: 'commercial_settings',
						verb: 'create',
						input: [{ code: 'unused' }]
					})
				).not.toMatchObject({ kind: 'committed' });
				expect(
					yield* Effect.flip(
						as.act({
							'commercial_settings.update': [
								{
									target: yield* t.target('commercial_settings', SETTINGS),
									set: { stock_fresh_minutes: 21 }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				committed(
					yield* as.act({
						'commercial_settings.update': [
							{
								target: yield* t.target('commercial_settings', SETTINGS),
								set: { floor_rule: 'refuse' }
							}
						]
					})
				).of('commercial_settings');
				committed(
					yield* (yield* t.as(t.admin)).act({
						'commercial_settings.update': [
							{
								target: yield* t.target('commercial_settings', SETTINGS),
								set: { stock_fresh_minutes: 21 }
							}
						]
					})
				).of('commercial_settings');
				expect(
					(yield* as.query({ commercial_settings: {} })).commercial_settings.rows
				).toMatchObject([
					{ id: SETTINGS, code: 'default', stock_fresh_minutes: 21, floor_rule: 'refuse' }
				]);
			})
	);
	test.effect('only workspace administrators can change the accounting connection', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const kingdee = fixtureId('sys_integration', 'kingdee');
			committed(
				yield* (yield* t.as(t.admin)).act({
					'sys_integration.update': [
						{ target: { id: kingdee }, set: { configuration: { maxWindowMinutes: 20 } } }
					]
				})
			).of('sys_integration');
			for (const team of ['configuration', 'sales'] as const)
				expect(
					yield* Effect.flip(
						(yield* t.as(t.member([team]))).act({
							'sys_integration.update': [{ target: { id: kingdee }, set: { active: false } }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
		})
	);
	test.effect('full Kingdee connection test stays within the guest crossing budget', () =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			let crossings = 0;
			const t = yield* workspace({
				source: (op) => {
					crossings += 1;
					if (op.op !== 'call') return fixture.request(op);
					const stmt = String(op.arguments.stmt);
					if (stmt.includes('kingdee-org-credit'))
						return Effect.succeed({
							rows: [
								{
									fingerprint: '0'.repeat(64),
									oversized: false,
									entries: JSON.stringify({
										credit_enabled: '1',
										options: [{ mask: '83271', control_range: '1', control: 3, credit_object: 1 }],
										fields: [],
										customers: []
									}),
									observed_at: '2026-10-10T00:00:00.000Z'
								}
							]
						});
					if (stmt.includes('kingdee-credit-write'))
						return Effect.succeed({ rows: [{ outcome: 'granted' }] });
					if (stmt.includes('kingdee-purchase-listing-checkpoint'))
						return Effect.succeed({
							rows: [
								{
									__key: 'pl',
									observed_at: '2026-10-10T00:00:00.000Z',
									shared: 's1',
									months: '[]'
								}
							]
						});
					if (stmt.includes('kingdee-accounts-checkpoint'))
						return Effect.succeed({ rows: [{ __key: 'ac', months: '[]' }] });
					if (
						stmt.includes('kingdee-documents') ||
						stmt.includes('kingdee-payments') ||
						stmt.includes('kingdee-trade-lines') ||
						stmt.includes('kingdee-purchase-listing-') ||
						stmt.includes('kingdee-accounts-entries')
					)
						return Effect.succeed({ rows: [] });
					if (
						stmt.includes('kingdee-stock-commitments') ||
						stmt.includes('kingdee-stock-days') ||
						stmt.includes('kingdee-stock-lot-costs')
					)
						return Effect.succeed({
							rows: [
								{
									fingerprint: '0'.repeat(64),
									oversized: false,
									entries: '[]',
									observed_at: '2026-10-10T00:00:00.000Z'
								}
							]
						});
					return fixture.request(op);
				}
			});
			const base = fixture.configuration();
			const account = base.writeAccount;
			const kingdee = fixtureId('sys_integration', 'kingdee');
			committed(
				yield* (yield* t.as(t.admin)).act({
					'sys_integration.update': [
						{
							target: { id: kingdee },
							set: {
								configuration: {
									...base,
									creditPolicy: 'kis-org-credit-v1',
									creditAccount: account,
									directWriteCreditLimit: true,
									purchaseAccount: account,
									invoiceAnalysisAccount: account,
									purchaseListingAccount: account,
									receivablesAccount: account,
									payablesAccount: account,
									stockAvailabilityAccount: account,
									stockLotCostAccount: account
								}
							}
						}
					]
				})
			).of('sys_integration');
			crossings = 0;
			yield* t.syncs.test('kingdee');
			expect(crossings).toBeGreaterThan(15);
			expect(crossings).toBeLessThanOrEqual(30);
		})
	);
});
