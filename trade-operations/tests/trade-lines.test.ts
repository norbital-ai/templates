import { expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { PRODUCT, confirm, draft, workspace } from './kit.js';
import { setKingdeeOrder } from './synced-kit.js';
import { fixtureId, firstRow } from './test-runtime.js';

type Month = { direction: string; kind: string; month: string; n: number; q: number };
/** A Kingdee that answers with its months' sums and with the lines of the months asked for. */
const ledger = () => {
	const fixture = kingdeeFixture();
	const state: { months: Month[]; lines: SqlRow[]; asked: string[] } = {
		months: [],
		lines: [],
		asked: []
	};
	const move = (lines: SqlRow[]) => {
		state.lines = lines;
		const months = Map.groupBy(
			lines,
			(line) => `${line.direction}:${line.kind}:${String(line.dated_on).slice(0, 7)}`
		);
		state.months = [...months].map(([key, held]) => {
			const [direction = '', kind = '', month = ''] = key.split(':');
			return {
				direction,
				kind,
				month,
				n: held.length,
				q: held.reduce((sum, line) => sum + Number(line.quantity), 0)
			};
		});
	};
	return {
		fixture,
		state,
		move,
		request: (op: Parameters<typeof fixture.request>[0]) => {
			const stmt = op.op === 'call' ? String(op.arguments.stmt) : '';
			const after = op.op === 'call' ? String(op.arguments.after ?? '') : '';
			if (stmt.includes('kingdee-trade-lines-checkpoint'))
				return Effect.succeed({
					rows: [{ __key: 'lines', months: JSON.stringify(state.months) }]
				});
			if (!stmt.includes('/* kingdee-trade-lines */')) return fixture.request(op);
			// the statement names its tables by what it reads
			const sales = stmt.includes('dbo.SEOrder') || stmt.includes('dbo.ICSale h');
			const kind = stmt.includes('FROM dbo.ICStockBill h') ? 'delivery' : 'invoice';
			const months = [...stmt.matchAll(/'(\d{4}-\d{2})'/g)].map(([, month]) => month);
			state.asked.push(`${sales ? 'sales' : 'purchasing'}:${kind}:${months.join('+')}`);
			return Effect.succeed({
				rows: state.lines.filter(
					(line) =>
						line.direction === (sales ? 'sales' : 'purchasing') &&
						line.kind === kind &&
						months.includes(String(line.dated_on).slice(0, 7)) &&
						String(line.__key) > after
				)
			});
		}
	};
};
const line = (detail: string, over: SqlRow = {}): SqlRow => ({
	__key: detail.padStart(20, '0'),
	direction: 'sales',
	kind: 'invoice',
	document: '70',
	detail,
	reference: 'INV-70',
	dated_on: '2026-09-10',
	order: '9001',
	order_entry: '1',
	party: 'C-101',
	product: 'RESIN-A',
	lot: 'L-1',
	unit: 'kg',
	currency: 'RMB',
	quantity: '10.0000000000',
	net: '100.000000',
	tax: '13.000000',
	rate: '1.0000000000',
	cost: '80.004',
	...over
});

it.live('a month is read when its sums move, and no other; a line taken off it leaves', () =>
	Effect.gen(function* () {
		const kingdee = ledger();
		const t = yield* workspace({ source: kingdee.request });
		const as = yield* t.as(t.admin);
		const sale = yield* draft(t, 'sales', undefined, '2026-09-01');
		yield* confirm(t, sale.order);
		const config = kingdee.fixture.configuration();
		yield* as.act({
			'sys_integration.update': [
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: {
						configuration: {
							...config,
							invoiceAnalysisAccount: config.writeAccount,
							deliveryCostAccount: config.writeAccount
						}
					}
				}
			]
		});
		const held = () =>
			as
				.query({
					trade_lines: {
						fields: ['external_code', 'order', 'order_line', 'product', 'net', 'cost', 'margin'],
						party: { fields: ['name'] },
						order_by: 'external_code'
					}
				})
				.pipe(Effect.map(({ trade_lines }) => trade_lines.rows));

		kingdee.move([
			line('701'),
			line('702', { net: '50.000000', quantity: '5.0000000000', cost: null }),
			line('801', { document: '80', dated_on: '2026-10-02' })
		]);
		yield* t.pull('trade_lines');
		// the newest month first
		expect(kingdee.state.asked).toEqual(['sales:invoice:2026-10+2026-09']);
		// the order is not linked to Kingdee's 9001 yet: the line is told without it, and its month is read again
		expect(firstRow(yield* held())).toMatchObject({ order: null, product: PRODUCT, net: '100.00' });
		const key = firstRow(
			(yield* as.query({
				orders: { where: { id: { eq: sale.order } }, fields: ['source_order_key'], limit: 1 }
			})).orders.rows
		).source_order_key;
		yield* setKingdeeOrder(t, key ?? '', 'issued');
		yield* t.db.write({
			text: `UPDATE orders SET kingdee = kingdee || '{"fid":"9001"}'::jsonb WHERE id = $1`,
			params: [sale.order]
		});
		yield* t.db.write({
			text: `UPDATE order_lines SET source_entry_id = '1' WHERE id = $1`,
			params: [sale.line]
		});
		yield* t.pull('trade_lines');
		expect(yield* held()).toMatchObject([
			{
				external_code: 'invoice:70:701',
				order: sale.order,
				order_line: sale.line,
				cost: '80.00',
				margin: '20.00'
			},
			// goods Kingdee has not costed have no margin
			{ external_code: 'invoice:70:702', cost: null, margin: null },
			{ external_code: 'invoice:80:801' }
		]);

		kingdee.state.asked = [];
		yield* t.pull('trade_lines');
		expect(kingdee.state.asked).toEqual([]);

		kingdee.move([line('701'), line('801', { document: '80', dated_on: '2026-10-02' })]);
		yield* t.pull('trade_lines');
		expect(kingdee.state.asked).toEqual(['sales:invoice:2026-09']);
		expect((yield* held()).map(({ external_code }) => external_code)).toEqual([
			'invoice:70:701',
			'invoice:80:801'
		]);
		// a document re-dated into another month is one line still
		kingdee.move([
			line('701', { dated_on: '2026-10-10' }),
			line('801', { document: '80', dated_on: '2026-10-02' })
		]);
		yield* t.pull('trade_lines');
		expect((yield* held()).map(({ external_code }) => external_code)).toEqual([
			'invoice:70:701',
			'invoice:80:801'
		]);
	})
);
