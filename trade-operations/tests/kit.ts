import { PlainDate, type Id, type Row, type ModelName } from '@norbital-ai/fuselage';
import {
	type NativeActAnswer,
	type TestOptions,
	type TestPorts
} from '@norbital-ai/fuselage-cli/test';
import { workspace as acquireWorkspace, fixtureId } from './test-runtime.js';
import { Context, Effect, Layer, Schema } from 'effect';
import {
	DatabaseRequest,
	type DatabaseResult,
	type FuselageError
} from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { unlisted } from './kingdee-tables.js';
export const CUSTOMER = fixtureId('parties', '019b76dc-51c8-7000-a2d1-819d9cbbbf03');
export const SUPPLIER = fixtureId('parties', '019b76dc-55b0-7000-843e-8a138a0a4dae');
export const PRODUCT = fixtureId('products', '019b76dc-5d80-7000-b01f-e12b4af40d08');
export const SETTINGS = fixtureId('commercial_settings', '019b76dc-3670-7000-9684-acb01c0f3440');
/** The test pack's Kingdee settlement methods (`seed/test/settlements.json`), by code. */
export const NET30 = fixtureId('settlements', '019b76dc-6550-7000-971b-c5428655757b');
export const NET60 = fixtureId('settlements', '019b76dc-6938-7000-96b3-d968c091792a');
export const PROBE_NET30 = fixtureId('settlements', '019b76dc-3a58-7000-91cb-3a64f6ffefe1');
export const PROBE_NET60 = fixtureId('settlements', '019b76dc-3e40-7000-afcf-e8e30e8de6e5');
export function committed<C extends ModelName>(model: C, outcome: NativeActAnswer) {
	if (outcome.kind !== 'committed') throw new Error(JSON.stringify(outcome));
	const record = outcome.records.find((record) => record.model === model);
	if (record === undefined) throw new Error('The act committed no record');
	return fixtureId(model, record.id);
}
/** The models the `kingdee` sync reads. */
export type Synced =
	| 'orders'
	| 'order_groups'
	| 'order_lines'
	| 'order_amendments'
	| 'parties'
	| 'products'
	| 'warehouses'
	| 'settlements'
	| 'packagings'
	| 'contacts'
	| 'stock_snapshots'
	| 'source_stock_commitments'
	| 'source_lot_costs'
	| 'credit_controls'
	| 'credit_snapshots'
	| 'credit_releases'
	| 'transactions'
	| 'source_payments'
	| 'trade_lines'
	| 'account_entries'
	| 'source_purchase_orders';
export const workspace = Effect.fnUntraced(function* <P extends TestPorts = never>(
	over: Omit<Extract<TestOptions<P>, { root: string }>, 'root'> & {
		source?: (
			op: DatabaseRequest
		) => Effect.Effect<DatabaseResult, FacilityFailure | FuselageError>;
	} = {}
) {
	const { source, ...options } = over;
	const t = yield* acquireWorkspace({
		root: process.cwd(),
		now: '2026-10-10T00:00:00Z',
		...options
	});
	// the host marks a ledger connected once its SQL test passes; a seed carries no status, so the kit does
	yield* t.db.write({
		text: `UPDATE sys_integration SET status = '{"state":"connected","databaseVerified":true}'::jsonb WHERE integration = 'kingdee'`,
		params: []
	});
	/** The feed being read: what it asks of Kingdee is held to the tables the connection's check watches for it. */
	let feed: string | null = null;
	if (source !== undefined)
		t.fakes.links.answer = (_instance, op) =>
			Schema.decodeUnknownEffect(DatabaseRequest)(op).pipe(
				Effect.mapError(
					(cause) => new FacilityFailure({ kind: 'invalid', message: String(cause) })
				),
				Effect.tap((request) => {
					const missed = feed === null ? [] : unlisted(feed, request);
					return missed.length === 0
						? Effect.void
						: Effect.fail(
								new FacilityFailure({
									kind: 'invalid',
									message: `check.ts does not list ${missed.join(', ')} for ${feed}`
								})
							);
				}),
				Effect.flatMap((request) =>
					source(request).pipe(
						Effect.mapError((cause) =>
							cause instanceof FacilityFailure
								? cause
								: new FacilityFailure({ kind: 'upstream', message: String(cause) })
						)
					)
				)
			);
	const read: typeof t.syncs.read = (sync, options) =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				feed = sync.replace('.sync.', '.');
			}),
			() => t.syncs.read(sync, options),
			() =>
				Effect.sync(() => {
					feed = null;
				})
		);
	return {
		...t,
		syncs: { ...t.syncs, read },
		/** One run of the model's `kingdee` sync read for an instance: every page while `more`, failures surfaced. */
		pull: (model: Synced, instance: string = 'kingdee') =>
			read(`${model}.sync.kingdee`, { instance }),
		/** One pass over the due sync writes (the `orders` submissions). */
		deliver: () => t.syncs.deliver()
	};
});
export type T = Effect.Success<ReturnType<typeof workspace>>;
/**
 * Puts the administrator, who owns the kit's orders, in the Sales team: a manager reads the sales orders of their own
 * team and of every team under it, and Sales is under Commercial Managers.
 */
export const ownedBySales = (t: T) =>
	t.db.write({ text: `UPDATE sys_user SET team = 'sales' WHERE admin`, params: [] });
/** The workspace a file's tests share: `layer(shared(...), { excludeTestServices: true })`, then `yield* Trade`. */
export class Trade extends Context.Service<Trade, T>()('trade-operations/Trade') {}
export const shared = <P extends TestPorts = never>(
	options: Parameters<typeof workspace<P>>[0] = {}
) => Layer.effect(Trade, workspace(options));
export const draft = Effect.fnUntraced(function* (
	t: T,
	direction: Row<'orders'>['direction'] = 'sales',
	owner?: Id<'sys_user'>,
	ordered_on?: string,
	warehouse?: Id<'warehouses'>
) {
	const as = yield* t.as(t.admin);
	const order = committed(
		'orders',
		yield* as.act({
			'orders.create': [
				{
					direction,
					party: direction === 'sales' ? CUSTOMER : SUPPLIER,
					currency: 'SGD',
					payment_terms: NET30,
					...(owner ? { owner } : {}),
					...(warehouse ? { warehouse } : {}),
					...(ordered_on ? { ordered_on: PlainDate.unsafe(ordered_on) } : {})
				}
			]
		})
	);
	const line = committed(
		'order_lines',
		yield* as.act({
			'order_lines.create': [
				{
					order,
					product: PRODUCT,
					quantity: '10',
					unit_price: '2',
					discount_pct: '0',
					tax_rate: '9'
				}
			]
		})
	);
	return { order, line };
});
/** Binds a member to a Kingdee employee and department through their profile, once. */
export const bindKingdeeOwner = Effect.fnUntraced(function* (
	t: T,
	user: Id<'sys_user'>,
	employee = '701',
	department = '601'
) {
	const as = yield* t.as(t.admin);
	const { user_profiles } = yield* as.query({
		user_profiles: { where: { user_id: { eq: user } }, fields: ['id'], limit: 1 }
	});
	if (user_profiles.rows.length === 0)
		committed(
			'user_profiles',
			yield* as.act({
				'user_profiles.create': [
					{
						user_id: user,
						name: 'Kingdee owner',
						kingdee_employee_id: employee,
						kingdee_department_id: department
					}
				]
			})
		);
});
export const confirm = Effect.fnUntraced(function* (t: T, order: Id<'orders'>) {
	const as = yield* t.as(t.admin);
	return committed(
		'orders',
		yield* as.act({
			'orders.update': [{ target: yield* t.at('orders', order), set: { linked: true } }]
		})
	);
});
