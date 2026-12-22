import { expect, it as test } from '@effect/vitest';
import { Effect } from 'effect';
import { confirm, draft, workspace } from './kit.js';
import { setKingdeeOrder, sourceOrder } from './synced-kit.js';

const statement = (op: { readonly arguments?: Readonly<Record<string, unknown>> }) =>
	/kingdee-order-amendments(?:-(\w+))? \*\//.exec(String(op.arguments?.['stmt']))?.[1] ?? 'log';

/** An entry of Kingdee's change log of SOs. */
const entry = (id: number, order: string) => ({
	__key: String(id).padStart(20, '0'),
	alter_id: String(id),
	order_fid: order,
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
});
const checkpoint = (last: number) => ({
	__key: 'alter',
	database_guid: 'db',
	recovery_fork_guid: 'fork',
	max_fid: String(last),
	total_rows: String(last),
	observed_at: '2026-10-10T00:00:00.000Z'
});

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
							name === 'checkpoint' ? [checkpoint(log)] : name === 'log' ? [entry(log, '9001')] : []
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

test.live('an order linked after the change log was read asks for its own entries alone', () =>
	Effect.gen(function* () {
		const log = [entry(1, '9001'), entry(2, '9002'), entry(3, '9001')];
		/** What each read of the log asked for: the entries after one, and every entry of some orders. */
		const asked: { readonly since: number; readonly orders: readonly string[] }[] = [];
		const t = yield* workspace({
			source: (op) => {
				if (op.op !== 'call') return Effect.succeed({ rows: [] });
				if (statement(op) === 'checkpoint') return Effect.succeed({ rows: [checkpoint(3)] });
				const [, after, since] =
					/a\.FID>(\d+) AND \(a\.FID>(\d+)/.exec(String(op.arguments.stmt)) ?? [];
				const orders = Object.entries(op.arguments).flatMap(([name, value]) =>
					/^k\d+$/.test(name) ? [String(value)] : []
				);
				asked.push({ since: Number(since), orders });
				return Effect.succeed({
					rows: log.filter(
						(row) =>
							Number(row.alter_id) > Number(after) &&
							(Number(row.alter_id) > Number(since) || orders.includes(row.order_fid))
					)
				});
			}
		});
		const as = yield* t.as(t.admin);
		const held = Effect.gen(function* () {
			yield* t.pull('order_amendments');
			const { order_amendments } = yield* as.query({
				order_amendments: { fields: ['external_code'], order_by: { external_code: 'asc' } }
			});
			return order_amendments.rows.map((row) => row.external_code);
		});
		const first = yield* draft(t);
		yield* confirm(t, first.order);
		yield* sourceOrder(t, first.order);
		expect(yield* held).toEqual(['alter:1', 'alter:3']);
		const second = yield* draft(t);
		yield* confirm(t, second.order);
		const { orders } = yield* as.query({
			orders: { where: { id: { eq: second.order } }, fields: ['source_order_key'] }
		});
		yield* setKingdeeOrder(t, orders.rows[0]?.source_order_key ?? '', 'issued', '1', true, {
			fid: '9002',
			version: '001'
		});
		expect(yield* held).toEqual(['alter:1', 'alter:2', 'alter:3']);
		yield* held;
		expect(asked).toEqual([
			{ since: 0, orders: [] },
			{ since: 3, orders: ['9002'] }
		]);
	})
);
