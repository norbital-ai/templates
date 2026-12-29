// Direct-import formal verification of prompt text capping.
import { cap, PROMPT_MAX } from './+service.ts';

type CapCase = 'short' | 'exact' | 'overflow';

let capCase: CapCase = 'short';

export function setCapCase(next: CapCase) {
	capCase = next;
}

/** `cap` leaves short strings untouched and bounds overflowing strings with the cut marker. */
export function capRespectsMaxBound() {
	const raw = capCase === 'short' ? 'hello' : capCase === 'exact' ? 'a'.repeat(20) : 'a'.repeat(40);
	const out = cap(raw, 20);
	if (capCase !== 'overflow') return out === raw && PROMPT_MAX > 0;
	return out.length <= 20 && out.endsWith('…[cut]');
}
