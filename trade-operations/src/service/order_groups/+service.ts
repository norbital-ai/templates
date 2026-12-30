// Pure zero-runtime-dep order_groups create/update guard, Kingdee source-key backfill, and expired-batch revival service.
import type { Id, PlainDate, StoredRow } from '@norbital-ai/fuselage';
import { kingdeeEnded } from '../order_state/+service.js';

export type OrderGroupOrderRow = Pick<
	StoredRow<'orders'>,
	'id' | 'archived' | 'linked' | 'source_order_key' | 'kingdee'
>;

export type OrderGroupRefusalKey =
	'errors.order_archived' | 'errors.evidence_sealed' | 'errors.kingdee_ended';

export type OrderGroupRefusal = {
	readonly ok: false;
	readonly row: number;
	readonly key: OrderGroupRefusalKey;
	readonly field?: 'estimated_delivery_date';
};

/** Validates an `order_groups.create` batch against parent order state and assigns each new batch a fresh `source_key`. */
export function planOrderGroupCreates<
	TSet extends { readonly source_key?: string | null | undefined }
>(
	changes: readonly {
		readonly after: Pick<StoredRow<'order_groups'>, 'order'>;
		readonly set: TSet;
	}[],
	orders: readonly OrderGroupOrderRow[],
	isSystemActor: boolean,
	newSourceKey: () => string
):
	| { readonly ok: true; readonly sets: readonly (TSet & { readonly source_key: string })[] }
	| OrderGroupRefusal {
	const orderById = new Map(orders.map((o) => [o.id, o]));
	for (const [row, { after }] of changes.entries()) {
		const order = orderById.get(after.order);
		if (!order || order.archived) return { ok: false, row, key: 'errors.order_archived' };
		if (!order.linked && order.source_order_key?.startsWith('kingdee:') && !isSystemActor)
			return { ok: false, row, key: 'errors.evidence_sealed' };
		if (!isSystemActor && kingdeeEnded(order))
			return { ok: false, row, key: 'errors.kingdee_ended' };
	}
	return {
		ok: true,
		sets: changes.map(({ set }) => ({ ...set, source_key: newSourceKey() }))
	};
}

export type OrderGroupUpdateSetShape = {
	readonly estimated_delivery_date?: PlainDate | undefined;
};

/** Validates an `order_groups.update` batch, preserves the original Kingdee date as `source_key` on first move, and flags past batches revived to a new date. */
export function planOrderGroupUpdates<TSet extends OrderGroupUpdateSetShape>(
	changes: readonly {
		readonly before: Pick<
			StoredRow<'order_groups'>,
			'id' | 'order' | 'estimated_delivery_date' | 'source_key'
		>;
		readonly set: TSet;
	}[],
	orders: readonly OrderGroupOrderRow[],
	isSystemActor: boolean,
	today: PlainDate
):
	| {
			readonly ok: true;
			readonly sets: readonly (TSet & { readonly source_key?: string | null | undefined })[];
			readonly revived: readonly Id<'order_groups'>[];
	  }
	| OrderGroupRefusal {
	const orderById = new Map(orders.map((o) => [o.id, o]));
	const revived: Id<'order_groups'>[] = [];
	const sets: (TSet & { readonly source_key?: string | null | undefined })[] = [];
	for (const [row, { before, set }] of changes.entries()) {
		const order = orderById.get(before.order);
		if (!order || order.archived) return { ok: false, row, key: 'errors.order_archived' };
		if (!order.linked && order.source_order_key?.startsWith('kingdee:') && !isSystemActor)
			return { ok: false, row, key: 'errors.evidence_sealed' };
		const dateChanged =
			set.estimated_delivery_date !== undefined &&
			set.estimated_delivery_date !== before.estimated_delivery_date;
		if (!isSystemActor && dateChanged && kingdeeEnded(order))
			return {
				ok: false,
				row,
				key: 'errors.kingdee_ended',
				field: 'estimated_delivery_date'
			};
		if (dateChanged && before.estimated_delivery_date < today) revived.push(before.id);
		sets.push(
			dateChanged && before.source_key === null
				? { ...set, source_key: before.estimated_delivery_date }
				: set
		);
	}
	return { ok: true, sets, revived };
}

/** Attaches the carried `order_lines` unreserve updates for expired reservations on revived batches. */
export function orderGroupUpdateResult<TSet>(
	sets: readonly TSet[],
	expired: readonly Pick<StoredRow<'order_lines'>, 'id' | 'revision'>[]
) {
	return expired.length === 0
		? sets
		: {
				sets,
				with: {
					order_lines: {
						update: expired.map(({ id, revision }) => ({
							target: { id, revision },
							set: { reserved: '0.000' }
						}))
					}
				}
			};
}
