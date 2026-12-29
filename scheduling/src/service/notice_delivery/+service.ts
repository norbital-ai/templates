// Pure zero-runtime-dep monotonic mail delivery status progression service.
export const DELIVERY = [
	'queued',
	'sent',
	'deferred',
	'delivered',
	'opened',
	'replied',
	'bounced',
	'failed'
] as const;

export type Delivery = (typeof DELIVERY)[number];

/** queued < sent < deferred < delivered < opened < replied; bounced and failed are final. */
const RANK: { readonly [D in Delivery]: number } = {
	queued: 0,
	sent: 1,
	deferred: 2,
	delivered: 3,
	opened: 4,
	replied: 5,
	bounced: 6,
	failed: 6
};

/** Whether a report of `next` moves a mail standing at `current`: only forward, never past a bounce or failure; a reply always lands. */
export const moves = (current: Delivery | null, next: Delivery): boolean =>
	current === null || next === 'replied' || RANK[next] > RANK[current];

export function stripRegressingDelivery<
	S extends { readonly delivery?: Delivery | null; readonly delivery_reason?: string | null }
>(beforeDelivery: Delivery | null, set: S): Omit<S, 'delivery' | 'delivery_reason'> | S {
	if (set.delivery == null || moves(beforeDelivery, set.delivery)) return set;
	const { delivery: _delivery, delivery_reason: _reason, ...rest } = set;
	return rest;
}
