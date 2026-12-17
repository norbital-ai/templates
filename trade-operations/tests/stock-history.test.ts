import { PlainDate, type Json } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { Effect } from 'effect';
import { businessRows } from './business-source.js';
import { workspace } from './kit.js';
import { fixtureId } from './test-runtime.js';

const ACCOUNT = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';
const LEDGER = fixtureId('sys_integration', 'kingdee');
type Entry = { product: string; warehouse: string; quantity: string; on?: string; other?: number };

/** A ledger whose stock and documents a test sets, answering as SQL Server does: an unchanged payload is not sent. */
const ledger = () => {
	let held: readonly Entry[] = [];
	let version = 0;
	let sent = 0;
	return {
		holds: (entries: readonly Entry[]) => {
			held = entries;
			version += 1;
		},
		sent: () => sent,
		answer: (prior: Json | undefined) => {
			const fingerprint = String(version).padStart(64, '0');
			if (prior !== fingerprint) sent += 1;
			return {
				fingerprint,
				oversized: false,
				observed_at: '2026-10-10T01:00:00.000Z',
				entries:
					prior === fingerprint
						? null
						: JSON.stringify(
								held.map(({ product, warehouse, quantity, on, other }) => ({
									product_code: product,
									warehouse_code: warehouse,
									unit: 'kg',
									quantity,
									...(on ? { moved_on: on } : {}),
									...(other ? { other_type: other } : {})
								}))
							)
			};
		}
	};
};

test.live(
	'past stock is rebuilt from documents, and one dated in the past corrects the days after it',
	() =>
		Effect.gen(function* () {
			const kingdee = ledger();
			const t = yield* workspace({
				now: '2026-10-10T08:00:00Z',
				source: (op) => {
					if (op.op !== 'call') throw new Error('Expected a procedure call');
					return Effect.succeed({ rows: [kingdee.answer(op.arguments['prior'])] });
				}
			});
			const admin = yield* t.as(t.admin);
			yield* t.db.write({
				text: `UPDATE sys_integration SET configuration = configuration || jsonb_build_object('stockAvailabilityAccount', $1::text) WHERE id = $2`,
				params: [ACCOUNT, LEDGER]
			});
			const masters = {
				group_code: 'EAST',
				active: true,
				source_updated_at: '2026-10-01T00:00:00Z'
			};
			yield* businessRows(t, 'warehouses', [
				{ ...masters, external_code: '71', source_number: 'E1', name: 'East 1' },
				{ ...masters, external_code: '72', source_number: 'E2', name: 'East 2' },
				{
					...masters,
					external_code: '73',
					source_number: 'N1',
					name: 'North 1',
					group_code: 'NORTH'
				}
			]);
			yield* businessRows(t, 'products', [
				{
					external_code: '501',
					source_number: 'H-501',
					name: 'Resin H',
					unit: 'kg',
					currency: 'SGD',
					active: true,
					source_updated_at: '2026-10-01T00:00:00Z'
				}
			]);
			const history = Effect.gen(function* () {
				const { stock_balance_history } = yield* admin.query({
					stock_balance_history: {
						fields: ['region_key', 'on_date', 'closing_on_hand'],
						order_by: [{ region_key: 'asc' }, { on_date: 'asc' }]
					}
				});
				return stock_balance_history.rows.map(
					(row) =>
						`${row.region_key.replace('group:', '')} ${row.on_date} ${Number(row.closing_on_hand)}`
				);
			});
			const at = (warehouse: string, quantity: string, on?: string): Entry => ({
				product: '501',
				warehouse,
				quantity: Number(quantity).toFixed(3),
				...(on ? { on } : {})
			});

			// 60 in the east today, after 40 came in on the 5th, 30 left on the 8th and 10 moved north on the 9th
			const documents = [
				at('71', '50'),
				at('72', '10'),
				at('73', '10'),
				at('71', '40', '2026-10-05'),
				at('72', '-30', '2026-10-08'),
				at('71', '-10', '2026-10-09'),
				at('73', '10', '2026-10-09')
			];
			kingdee.holds(documents);
			yield* t.pull('stock_balance_history');
			expect(yield* history).toEqual([
				'EAST 2026-09-09 60',
				'EAST 2026-10-05 100',
				'EAST 2026-10-08 70',
				'EAST 2026-10-09 60',
				'NORTH 2026-09-09 0',
				'NORTH 2026-10-09 10'
			]);

			// nothing new in Kingdee: nothing is sent or written
			yield* t.pull('stock_balance_history');
			expect(kingdee.sent()).toBe(1);

			// a delivery of 5 entered today but dated the 6th leaves 55, and lowers every day from the 6th
			kingdee.holds([at('71', '45'), ...documents.slice(1), at('71', '-5', '2026-10-06')]);
			yield* t.pull('stock_balance_history');
			expect((yield* history).filter((row) => row.startsWith('EAST'))).toEqual([
				'EAST 2026-09-09 60',
				'EAST 2026-10-05 100',
				'EAST 2026-10-06 95',
				'EAST 2026-10-08 65',
				'EAST 2026-10-09 55'
			]);

			// a document type whose direction nobody has verified stops the read instead of skewing the past
			kingdee.holds([...documents, { ...at('71', '3', '2026-10-07'), other: 40 }]);
			expect((yield* Effect.exit(t.pull('stock_balance_history')))._tag).toBe('Failure');
		})
);
