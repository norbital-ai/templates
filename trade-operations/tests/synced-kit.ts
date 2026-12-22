import { Array, Effect, Schema } from 'effect';
import type { Authority, Json } from '@norbital-ai/fuselage/engine';
import { randomUUID } from 'node:crypto';
import { confirm as linkToKingdee, type T } from './kit.js';
import { fixtureId } from './test-runtime.js';
import type { Id } from '@norbital-ai/fuselage';
/** A committed sync page's record of `model`, by the remote identity its first row named. */
export function writtenId<C extends string>(
	model: C,
	outcome: Effect.Success<ReturnType<typeof sync>>
) {
	if (outcome.kind !== 'committed') throw new Error(JSON.stringify(outcome));
	const [id] = outcome.ids;
	if (id === undefined) throw new Error(`The sync committed no ${model} record`);
	return fixtureId(model, id);
}
/** Invalid and forbidden wire requests cannot be expressed by the typed caller catalogue: an untyped map, its outcome or failure. */
export const direct = Effect.fnUntraced(function* (
	t: T,
	authority: Authority,
	request: { readonly model: string; readonly verb: string; readonly input: Json }
) {
	const acts: Record<string, Json> = { [`${request.model}.${request.verb}`]: request.input };
	return yield* (yield* t.as(authority)).act(acts).pipe(Effect.catch(Effect.succeed));
});
/** The remote identity of each model these helpers write as the `kingdee` sync (with `source`, its import key). */
const remote = {
	parties: 'external_code',
	products: 'external_code',
	warehouses: 'external_code',
	stock_snapshots: 'external_code',
	credit_snapshots: 'external_code',
	trade_lines: 'external_code',
	transactions: 'erp_id',
	source_payments: 'external_code'
} as const;
/**
 * Commits rows as one `kingdee` sync read page (`t.syncs.write`), without the read body: the model's write callbacks
 * judge them, and the import key reuses the record an earlier page wrote for the same remote identity. Answers the
 * page's records in row order, or the act's failure.
 */
export const sync = Effect.fnUntraced(function* <C extends keyof typeof remote>(
	t: T,
	model: C,
	row: Record<string, Json> | Record<string, Json>[]
) {
	const rows = (Array.isArray(row) ? row : [row]).map((value) => ({ ...value, source: 'kingdee' }));
	const key = (value: Record<string, Json>) => String(value[remote[model]]);
	const refused = yield* t.syncs.write(`${model}.sync.kingdee`, rows).pipe(
		Effect.as(null),
		Effect.catchTags({
			ActRefused: Effect.succeed,
			ActConflict: Effect.succeed,
			ActUnknown: Effect.succeed
		})
	);
	if (refused !== null) return { kind: 'refused', failure: refused } as const;
	const stored = yield* t.db.rows(Schema.Struct({ id: Schema.String, remote: Schema.String }), {
		text: `SELECT id, "${remote[model]}" AS remote FROM "${model}" WHERE source = 'kingdee' AND "${remote[model]}" IN (SELECT jsonb_array_elements_text($1::jsonb))`,
		params: [rows.map(key)]
	});
	return {
		kind: 'committed',
		ids: rows.flatMap((value) =>
			stored.filter((row) => row.remote === key(value)).map((row) => row.id)
		)
	} as const;
});
/** The order's issued counterpart: its Kingdee SO or PO, written on the order as its sync reads it. */
export const sourceOrder = Effect.fnUntraced(function* (t: T, order: Id<'orders'>) {
	const confirmed = (yield* (yield* t.as(t.admin)).query({
		orders: { where: { id: { eq: order } }, limit: 1 }
	})).orders.rows[0];
	if (!confirmed?.linked) throw new Error('A linked order is required');
	const input = { order, currency: confirmed.currency };
	yield* setKingdeeOrder(t, confirmed.source_order_key ?? '', 'issued');
	return { input };
});
/** The Kingdee SO or PO state its order sync's read writes on the order. */
export const setKingdeeOrder = (
	t: T,
	key: string,
	status: 'draft' | 'issued' | 'void',
	exchange_rate = '1',
	owner_verified: boolean | null = true,
	bill: { readonly fid: string; readonly version: string } = { fid: '9001', version: '000' }
) =>
	t.syncs.write('orders.sync.kingdee', [
		{
			source_order_key: key,
			kingdee: {
				...bill,
				reference: 'CONFIRMED',
				status,
				closed: false,
				...(owner_verified === null ? {} : { owner_verified }),
				exchange_rate
			}
		}
	]);
export const sourceTransaction = Effect.fnUntraced(function* (
	t: T,
	own: {
		order: Id<'orders'>;
		line: Id<'order_lines'>;
	},
	parent: Effect.Success<ReturnType<typeof sourceOrder>>,
	kind: 'invoice' | 'delivery' = 'invoice',
	quantity: string = '4',
	overrides: Record<string, Json> = {}
) {
	const input = {
		erp_id: randomUUID(),
		order: own.order,
		kind,
		reference: kind === 'invoice' ? 'INV-1' : 'DO-1',
		currency: parent.input.currency,
		status: 'issued',
		issued_on: '2026-08-01',
		due_on: '2026-08-10',
		total: '21.80',
		items: [{ order_line_id: own.line, product_name: 'Resin A', unit: 'kg', quantity }],
		...overrides
	};
	return {
		id: writtenId('transactions', yield* sync(t, 'transactions', [input])),
		input
	};
});
export const sourcePayment = Effect.fnUntraced(function* (
	t: T,
	parent: Effect.Success<ReturnType<typeof sourceOrder>>,
	invoice: Id<'transactions'> | null,
	amount: string,
	reference: string = randomUUID(),
	overrides: Record<string, Json> = {}
) {
	const input = {
		order: parent.input.order,
		invoice,
		external_code: reference,
		reference,
		kind: amount.startsWith('-') ? 'refund' : 'receipt',
		amount,
		currency: parent.input.currency,
		settled_on: '2026-10-09',
		active: true,
		...overrides
	};
	return {
		id: writtenId('source_payments', yield* sync(t, 'source_payments', [input])),
		input
	};
});
/** One line of an order as Kingdee's read writes it: the whole row, with what differs. */
export const fromKingdee = (
	t: T,
	order: Id<'orders'>,
	over: Readonly<Record<string, string | boolean>>
) =>
	Effect.gen(function* () {
		const { order_lines } = yield* (yield* t.as(t.admin)).query({
			order_lines: { where: { order: { eq: order } }, limit: 1 }
		});
		const [line] = order_lines.rows;
		if (!line) throw new Error('Expected one line');
		yield* t.syncs.write('order_lines.sync.kingdee', [
			{
				order,
				line_key: line.line_key,
				source_entry_id: '1',
				shipped_quantity: line.shipped_quantity,
				quantity: line.quantity,
				unit_price: line.unit_price,
				discount_pct: line.discount_pct,
				tax_rate: line.tax_rate,
				product_code: line.product_code,
				product_name: line.product_name,
				product_spec: line.product_spec,
				unit: line.unit,
				currency: line.currency,
				net: line.net,
				tax: line.tax,
				total: line.total,
				floor_net: line.floor_net,
				floor_on: line.floor_on,
				...over
			}
		]);
	});
/** The order as Kingdee's read finds it there. */
export const inKingdee = (
	t: T,
	order: Id<'orders'>,
	over: Parameters<typeof kingdeeOrder>[2] = {}
) =>
	Effect.gen(function* () {
		const { orders } = yield* (yield* t.as(t.admin)).query({
			orders: { where: { id: { eq: order } }, fields: ['linked', 'source_order_key'], limit: 1 }
		});
		if (!orders.rows[0]?.linked) yield* linkToKingdee(t, order);
		const { orders: linked } = yield* (yield* t.as(t.admin)).query({
			orders: { where: { id: { eq: order } }, fields: ['source_order_key'], limit: 1 }
		});
		yield* kingdeeOrder(t, linked.rows[0]?.source_order_key ?? '', over);
	});
const kingdeeOrder = (
	t: T,
	source_order_key: string,
	over: {
		readonly fid?: string;
		readonly status?: 'draft' | 'issued' | 'void';
		readonly closed?: boolean;
		readonly owner?: string;
	}
) => {
	const { fid = '9001', status = 'issued', closed = false, owner } = over;
	return t.syncs.write('orders.sync.kingdee', [
		{
			source_order_key,
			...(owner === undefined ? {} : { owner }),
			kingdee: {
				fid,
				reference: `SO-${fid}`,
				version: '000',
				status,
				closed,
				owner_verified: true,
				exchange_rate: '1'
			}
		}
	]);
};
