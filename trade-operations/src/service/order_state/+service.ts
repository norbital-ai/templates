// Pure zero-runtime-dep order state machine and allowed-moves service.
import type { PlainMessageKey, Row } from '@norbital-ai/fuselage';

export const orderStates = [
	/** Written here only. */
	'draft',
	/** On its way to Kingdee, or a change of it is. */
	'sending',
	/** Kingdee refused it, or a change of it. */
	'refused',
	/** Saved in Kingdee and not audited there: no DO can ship it. */
	'unaudited',
	/** Audited, and its Kingdee salesperson is nobody this workspace knows. */
	'unverified',
	'audited',
	/** Kingdee will ship no more of it. */
	'closed',
	'void',
	/** Put away here. Kingdee is not told. */
	'archived'
] as const;
export type OrderState = (typeof orderStates)[number];

/** What the state is worked out from. `sync` is where the latest change of the order, or of a line, stands. */
export type OrderFacts = Pick<Row<'orders'>, 'linked' | 'archived'> & {
	readonly kingdee: Pick<
		NonNullable<Row<'orders'>['kingdee']>,
		'status' | 'closed' | 'owner_verified'
	> | null;
	readonly kingdee_action?: 'void' | 'close' | null | undefined;
	readonly sync?: 'pending' | 'ok' | 'failed' | undefined;
};

/** Kingdee voided or closed the order: it takes no more changes. */
export const kingdeeEnded = ({
	kingdee
}: {
	readonly kingdee: Pick<NonNullable<OrderFacts['kingdee']>, 'status' | 'closed'> | null;
}) => kingdee?.status === 'void' || kingdee?.closed === true;

export const orderState = ({
	linked,
	archived,
	kingdee,
	kingdee_action,
	sync
}: OrderFacts): OrderState => {
	if (archived) return 'archived';
	if (!linked) return 'draft';
	if (kingdeeEnded({ kingdee })) return kingdee?.status === 'void' ? 'void' : 'closed';
	if (sync === 'failed') return 'refused';
	if (sync === 'pending' || !kingdee || kingdee_action != null) return 'sending';
	if (kingdee.status === 'draft') return 'unaudited';
	return kingdee.owner_verified === false ? 'unverified' : 'audited';
};

/** What a person may do to an order. `send` links it to Kingdee; `void` and `close` end it there. */
export type OrderMove = 'edit' | 'send' | 'approve' | 'void' | 'close' | 'archive' | 'restore';

/** Every move each state allows. What is not listed is refused. */
export const orderMoves: Readonly<Record<OrderState, readonly OrderMove[]>> = {
	draft: ['edit', 'send', 'archive'],
	sending: ['edit', 'archive'],
	refused: ['edit', 'archive'],
	unaudited: ['edit', 'approve', 'void', 'archive'],
	unverified: ['edit', 'close', 'archive'],
	audited: ['edit', 'close', 'archive'],
	closed: ['archive'],
	void: ['archive'],
	archived: ['restore']
};

export const orderAllows = (order: OrderFacts, move: OrderMove) =>
	orderMoves[orderState(order)].includes(move);

/** Why an order's form takes no changes, as a message key; `null` where it does. */
export const orderFormLock = (order: OrderFacts) =>
	orderAllows(order, 'edit')
		? null
		: orderState(order) === 'archived'
			? ('component.order_archived' as const)
			: ('errors.kingdee_ended' as const);

/** A line can be deleted while its order can be edited and none of it has shipped. */
export const canDeleteOrderLine = (order: OrderFacts, shippedQuantity: unknown) =>
	orderAllows(order, 'edit') && !(Number(shippedQuantity ?? 0) > 0);

/** How a state reads and looks, wherever it is shown. */
export const orderStateLook = {
	draft: { label: 'component.order_unlinked', variant: 'outline' },
	sending: { label: 'component.kingdee_sending', variant: 'warning' },
	refused: { label: 'component.confirmation_error', variant: 'destructive' },
	unaudited: { label: 'component.contract_pending', variant: 'warning' },
	unverified: { label: 'component.kingdee_owner_review', variant: 'warning' },
	audited: { label: 'component.confirmation_confirmed', variant: 'success' },
	closed: { label: 'component.kingdee_status_closed', variant: 'outline' },
	void: { label: 'component.kingdee_status_void', variant: 'destructive' },
	archived: { label: 'component.order_archived', variant: 'outline' }
} as const satisfies Readonly<
	Record<OrderState, { readonly label: PlainMessageKey; readonly variant: string }>
>;

/** The worst of several writes: one refused is refused, else one on its way is on its way. */
export const worstSync = (all: readonly OrderFacts['sync'][]): OrderFacts['sync'] =>
	all.find((one) => one === 'failed') ?? all.find((one) => one === 'pending');

const linkedActive = { linked: { eq: true }, archived: { eq: false } } as const;
const kingdeeFailed = { $sync: { kingdee: { status: { eq: 'failed' } } } } as const;
/** Linked orders whose latest change failed to reach Kingdee. */
export const failedOrders = { ...linkedActive, ...kingdeeFailed } as const;
/** Show open orders waiting for a unique employee binding even after Kingdee audited them. */
export const followUpOrders = {
	...linkedActive,
	or: [
		{ kingdee: { is_null: true } },
		{ kingdee: { contains: { status: 'draft', closed: false } } },
		{ kingdee: { contains: { status: 'issued', closed: false, owner_verified: false } } },
		kingdeeFailed
	]
} as const;
