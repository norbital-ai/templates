// Direct-import formal verification of monotonic mail delivery progression (`./+service.ts`).
import { moves, stripRegressingDelivery, type Delivery } from './+service.ts';

type State = 'none' | Delivery;

let current: State = 'none';
let reachedFinal = false;

export function reportDelivery(next: Delivery) {
	const before = current === 'none' ? null : current;
	const out = stripRegressingDelivery(before, { delivery: next, delivery_reason: 'event' });
	if ('delivery' in out && out.delivery != null) {
		current = out.delivery;
		if (current === 'bounced' || current === 'failed') reachedFinal = true;
	}
}

/** Delivery status never regresses, and bounced/failed cannot revert except on an explicit customer reply. */
export function deliveryProgressionMonotonic() {
	if (reachedFinal && current !== 'bounced' && current !== 'failed' && current !== 'replied') {
		return false;
	}
	if (current === 'delivered' && moves('delivered', 'queued')) return false;
	return moves(current === 'none' ? null : current, 'replied');
}
