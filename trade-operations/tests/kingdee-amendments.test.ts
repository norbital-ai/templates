import { expect, it as test } from '@effect/vitest';
import { Effect } from 'effect';
import { confirm, draft, workspace } from './kit.js';
import { sourceOrder } from './synced-kit.js';

const statement = (op: { readonly arguments?: Readonly<Record<string, unknown>> }) =>
	/kingdee-order-amendments(?:-(\w+))? \*\//.exec(String(op.arguments?.['stmt']))?.[1] ?? 'log';

test.live(
	"Kingdee's change log is read again only when it or the orders linked here have changed",
	() =>
		Effect.gen(function* () {
			const asked: string[] = [];
			let log = 1;
			const t = yield* workspace({
				source: (op) => {
					const name = op.op === 'call' ? statement(op) : 'other';
					asked.push(name);
					return Effect.succeed({
						rows:
							name === 'checkpoint'
								? [
										{
											__key: 'alter',
											database_guid: 'db',
											recovery_fork_guid: 'fork',
											max_fid: String(log),
											total_rows: String(log),
											observed_at: '2026-10-10T00:00:00.000Z'
										}
									]
								: name === 'log'
									? [
											{
												__key: `0000000000000000000${log}`,
												alter_id: String(log),
												order_fid: '9001',
												bill_type: '81',
												table_name: 'SEOrderEntry',
												version: '001',
												changed_on: '2026-10-09',
												changed_by: 'clerk',
												change_type: '修改',
												field_name: '数量',
												item_code: null,
												item_name: null,
												line_no: '1',
												before_value: '5',
												after_value: '6',
												reason: null
											}
										]
									: []
					});
				}
			});
			const as = yield* t.as(t.admin);
			const read = Effect.fnUntraced(function* () {
				asked.length = 0;
				yield* t.pull('order_amendments');
				const { order_amendments } = yield* as.query({
					order_amendments: { aggregate: { count: true } }
				});
				return [asked.join(' '), order_amendments.count];
			});
			const { order } = yield* draft(t);
			yield* confirm(t, order);
			yield* sourceOrder(t, order);
			expect(yield* read()).toEqual(['checkpoint log', 1]);
			expect(yield* read()).toEqual(['checkpoint', 1]);
			// a busy workspace writes between any two reads: only what the log is read by counts
			yield* draft(t);
			expect(yield* read()).toEqual(['checkpoint', 1]);
			log = 2;
			expect(yield* read()).toEqual(['checkpoint log', 2]);
		})
);
