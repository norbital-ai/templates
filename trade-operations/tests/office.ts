import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect } from '@effect/vitest';
import { Context, Effect, Layer, Schema } from 'effect';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { businessRows } from './business-source.js';
import {
	CUSTOMER,
	NET30,
	PRODUCT,
	SUPPLIER,
	committed,
	confirm,
	workspace,
	type T
} from './kit.js';
import { fixtureId } from './test-runtime.js';

// The host binds no Kingdee link in these workspaces (`links: null`): what Kingdee says is written as its reads would
// write it, and no read of a ledger that is not there runs and fails each time the clock passes one.
export const WEST = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
const staff = (t: T) => {
	const member = (policy: string, team: string, name: string) =>
		t.member([policy], { teams: [team], email: `${name}@test.example` });
	return {
		anna: member('sales', 'sales', 'anna'),
		ben: member('sales', 'sales', 'ben'),
		mia: member('manager', 'commercial_managers', 'mia'),
		leo: member('logistics', 'logistics', 'leo'),
		pat: member('procurement', 'procurement', 'pat'),
		fay: member('finance', 'finance', 'fay')
	};
};
type People = ReturnType<typeof staff>;
const Notice = Schema.Struct({
	id: Schema.String,
	member: Schema.String,
	title: Schema.String,
	body: Schema.NullOr(Schema.String),
	key: Schema.NullOr(Schema.String),
	email: Schema.Boolean,
	order: Schema.NullOr(Schema.String)
});
/**
 * What was said since it last looked, from when it starts listening: `<who>: <title>` in order, with each notice's text
 * by the same name. It hears one kind of notice: what people did to orders, or everything else.
 */
export const listener = Effect.fnUntraced(function* (
	t: T,
	people: Partial<People>,
	about: 'orders' | 'alerts' = 'alerts'
) {
	const names = new Map(Object.entries(people).map(([name, { id }]) => [String(id), name]));
	const heard = new Set(
		(yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
			text: 'SELECT id FROM sys_notification',
			params: []
		})).map(({ id }) => id)
	);
	return Effect.gen(function* () {
		const { failed } = yield* t.run_due();
		// the ledger's own reads have nothing to read from here
		expect(
			failed.filter(({ automation }) =>
				/^(warnings|order_notices|note_order_changes)$/.test(automation)
			)
		).toEqual([]);
		const rows = (yield* t.db.rows(Notice, {
			text: `SELECT id, member, title, body, recipient #>> '{i18n,title,key}' AS key,
				coalesce((recipient ->> 'email')::boolean, false) AS email, link ->> 'id' AS "order"
				FROM sys_notification WHERE member IS NOT NULL ORDER BY at, member`,
			params: []
		})).filter((row) => !heard.has(row.id));
		for (const row of rows) heard.add(row.id);
		const said = rows
			.filter(
				({ title, key }) =>
					!title.startsWith('Integration failed') &&
					(key?.startsWith('notifications.orders.') === true) === (about === 'orders')
			)
			.map((row) => ({ ...row, who: `${names.get(row.member) ?? 'admin'}: ${row.title}` }));
		return {
			who: said.map(({ who }) => who).sort(),
			body: (who: string) => said.find((one) => one.who === who)?.body ?? '',
			said
		};
	});
});
/** What was noted is on the list, and half a minute has passed since. */
export const settle = Effect.fnUntraced(function* (t: T) {
	yield* t.run_due();
	t.clock.advance('31s');
});
/** A workspace on its own, with these people in it under their names. */
export const open = Effect.fnUntraced(function* (now: string) {
	const t = yield* workspace({ now, links: null });
	const people = staff(t);
	for (const [name, { id }] of Object.entries(people))
		yield* t.db.write({ text: 'UPDATE sys_user SET name = $1 WHERE id = $2', params: [name, id] });
	return { t, people };
});
/** A workspace whose tests run one after another, the clock only forward, with the same people. */
export class Office extends Context.Service<Office, { readonly t: T; readonly people: People }>()(
	'trade-operations/Office'
) {}
export const office = (now: string) => Layer.effect(Office, open(now));
export const stock = (t: T, tonnes: string, received_on: string | null = null) =>
	Effect.gen(function* () {
		yield* businessRows(t, 'stock_snapshots', [
			{
				external_code: 'lot-1',
				product_code: 'RESIN-A',
				warehouse_code: 'WEST',
				lot_number: 'LOT-1',
				unit: 'kg',
				on_hand: `${tonnes}000`,
				received_on,
				as_of: t.clock.now()
			}
		]);
		yield* t.db.write({
			text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
			params: [JSON.stringify({ [feeds.stock]: t.clock.now(), [feeds.commitments]: t.clock.now() })]
		});
	});
/** One order of so many tonnes due on one day, saved by the administrator. */
const order = (
	t: T,
	direction: 'sales' | 'purchasing',
	owner: { readonly id: string },
	tonnes: string,
	due: string,
	reserved?: string
) =>
	Effect.gen(function* () {
		const admin = yield* t.as(t.admin);
		const on = PlainDate.unsafe(due);
		return committed(
			'orders',
			yield* admin.act({
				'orders.create': [
					{
						direction,
						party: direction === 'sales' ? CUSTOMER : SUPPLIER,
						...(direction === 'sales' ? { warehouse: WEST } : {}),
						owner: fixtureId('sys_user', owner.id),
						currency: 'SGD',
						payment_terms: NET30,
						estimated_delivery_date: on,
						groups: [{ sequence: 1, estimated_delivery_date: on }],
						lines: [
							{
								batch_sequence: 1,
								product: PRODUCT,
								quantity: `${tonnes}000`,
								unit_price: '4',
								tax_rate: '9',
								...(reserved === undefined ? {} : { reserved: `${reserved}000` })
							}
						]
					}
				]
			})
		);
	});
export const sell = (
	t: T,
	owner: { readonly id: string },
	tonnes: string,
	due: string,
	reserved?: string
) => order(t, 'sales', owner, tonnes, due, reserved);
export const buy = (t: T, owner: { readonly id: string }, tonnes: string, due: string) =>
	Effect.tap(order(t, 'purchasing', owner, tonnes, due), (id) => confirm(t, id));
export const move = (t: T, id: Id<'orders'>, due: string) =>
	Effect.gen(function* () {
		const admin = yield* t.as(t.admin);
		const { order_groups } = yield* admin.query({
			order_groups: { where: { order: { eq: id } }, fields: ['revision'] }
		});
		yield* admin.act({
			'order_groups.update': order_groups.rows.map(({ id: group, revision }) => ({
				target: { id: group, revision },
				set: { estimated_delivery_date: PlainDate.unsafe(due) }
			}))
		});
	});
/** How the notices name an order, as `orderTitle` writes it, by its number. */
export const numbers = (t: T, ids: readonly Id<'orders'>[]) =>
	Effect.gen(function* () {
		const { orders } = yield* (yield* t.as(t.admin)).query({
			orders: { where: { id: { in: [...ids] } }, fields: ['number'], limit: ids.length }
		});
		return (id: Id<'orders'>) => orders.rows.find((row) => row.id === id)?.number ?? 'none';
	});
