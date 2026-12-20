import { fixtureId } from './test-runtime.js';
import { Effect, Exit } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { direct } from './synced-kit.js';
import { committed, SETTINGS, shared, Trade, workspace } from './kit.js';
import { sourceFixture } from './source-fixture.js';
layer(shared(), { excludeTestServices: true })('configuration', (test) => {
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
									target: yield* t.at('commercial_settings', SETTINGS),
									set: { stock_fresh_minutes: 21 }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				committed(
					'commercial_settings',
					yield* as.act({
						'commercial_settings.update': [
							{
								target: yield* t.at('commercial_settings', SETTINGS),
								set: { floor_rule: 'refuse' }
							}
						]
					})
				);
				committed(
					'commercial_settings',
					yield* (yield* t.as(t.admin)).act({
						'commercial_settings.update': [
							{
								target: yield* t.at('commercial_settings', SETTINGS),
								set: { stock_fresh_minutes: 21 }
							}
						]
					})
				);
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
				'sys_integration',
				yield* (yield* t.as(t.admin)).act({
					'sys_integration.update': [
						{ target: { id: kingdee }, set: { configuration: { maxWindowMinutes: 20 } } }
					]
				})
			);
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
});

it.effect(
	'Kingdee pairing checks SELECT access on every configured master, contact, settlement and stock projection',
	() =>
		Effect.gen(function* () {
			const metadata = sourceFixture(() => ({}));
			const reads: string[] = [];
			let canReadStock = false;
			const t = yield* workspace({
				source: (operation) => {
					const statement = operation.op === 'call' ? operation.arguments.stmt : undefined;
					// the documents and payments are asked of a month with none
					if (typeof statement === 'string' && /kingdee-(?:documents|payments) /.test(statement))
						return Effect.succeed({ rows: [] });
					if (typeof statement !== 'string' || !statement.startsWith('SELECT TOP 0 '))
						return metadata(operation);
					reads.push(statement);
					return !canReadStock && statement.includes('[dbo].[ICInventory]')
						? Effect.fail(new FacilityFailure({ kind: 'upstream', message: 'SELECT denied' }))
						: Effect.succeed({ rows: [] });
				}
			});
			const testConnection = () => t.syncs.test('kingdee');
			expect(Exit.isFailure(yield* Effect.exit(testConnection()))).toBe(true);
			expect(reads).toHaveLength(4);
			expect(reads.at(-1)).toContain('[dbo].[ICInventory]');
			canReadStock = true;
			yield* testConnection();
			// the masters' contacts, the settlement methods and the packaging list are probed too
			expect(reads).toHaveLength(11);
			expect(reads.at(-3)).toContain('FContact');
			expect(reads.at(-2)).toContain('[dbo].[t_Settle]');
			expect(reads.at(-1)).toContain('[packagings]');
		})
);
