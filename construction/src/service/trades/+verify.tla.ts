// Direct-import formal verification of canonical trade specialty membership.
import { isTradeSpecialty, TRADE_SPECIALTIES } from './+service.ts';

type TradeProbe = 'general' | 'hvac' | 'unknown_trade' | 'HVAC';

let probe: TradeProbe = 'general';

export function setTradeProbe(next: TradeProbe) {
	probe = next;
}

/** `isTradeSpecialty` accepts every canonical specialty and rejects unknown or unnormalized values. */
export function tradeSpecialtyMembershipSound() {
	for (const t of TRADE_SPECIALTIES) {
		if (!isTradeSpecialty(t)) return false;
	}
	const expected = probe === 'general' || probe === 'hvac';
	return isTradeSpecialty(probe) === expected;
}
