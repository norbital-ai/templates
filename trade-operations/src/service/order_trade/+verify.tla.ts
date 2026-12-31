// Direct-import formal verification of `./+service.ts` (trade defaults, currency/locale, self-pickup address routing).
import {
	defaultDeliveryAddress,
	isSelfPickupTerms,
	orderLocale,
	partyCurrency,
	tradeStart,
	warehousePlace
} from './+service.ts';

type TradeKind = 'domestic' | 'foreign';
type Direction = 'sales' | 'purchasing';
type TermsKind = 'pickup_zh' | 'pickup_exw' | 'delivery';

let tradeKind: TradeKind = 'domestic';
let direction: Direction = 'sales';
let typed = false;
let termsKind: TermsKind = 'delivery';

export function setTradeCase(k: TradeKind, d: Direction, isTyped: boolean, t: TermsKind) {
	tradeKind = k;
	direction = d;
	typed = isTyped;
	termsKind = t;
}

/** Domestic orders default to tax-inclusive + zh locale; foreign orders default to tax-exclusive + en locale and ignore party currency. */
export function tradeDefaultsAndLocaleSound() {
	const start = tradeStart(tradeKind, {});
	if (start.tax_inclusive !== (tradeKind === 'domestic')) return false;
	if (start.trade.kind !== tradeKind) return false;
	if (orderLocale(start.trade) !== (tradeKind === 'foreign' ? 'en' : 'zh')) return false;

	const curr = partyCurrency({ trade: tradeKind, currency: 'USD', typed }, 'CNY', 'CNY');
	if (tradeKind === 'foreign') return curr === null;
	if (typed) return curr === null;
	return curr === 'CNY';
}

/** Delivery address routes purchases and self-pickup sales strictly to warehouse; standard sales prefer party address. */
export function addressAndPickupRoutingSound() {
	const term =
		termsKind === 'pickup_zh'
			? '款到自提'
			: termsKind === 'pickup_exw'
				? 'EXW Shanghai'
				: '货到30天';
	const selfPickup = isSelfPickupTerms(term);
	if (selfPickup !== (termsKind !== 'delivery')) return false;
	const wh = warehousePlace({ name: 'Hub A', address: ' 123 Port Rd ' });
	if (wh !== '123 Port Rd' || warehousePlace({ name: 'Hub B', address: ' ' }) !== 'Hub B')
		return false;
	if (
		warehousePlace({
			name: 'Hub C',
			address: '123 Port Rd',
			address_override: ' 456 Custom Park '
		}) !== '456 Custom Park'
	)
		return false;
	if (
		warehousePlace({ name: 'Hub D', address: null, address_override: '789 Depot' }) !== '789 Depot'
	)
		return false;
	const addr = defaultDeliveryAddress(direction, {
		warehouse: wh,
		partyAddress: '99 Buyer St',
		selfPickup
	});
	return direction === 'purchasing' || selfPickup ? addr === '123 Port Rd' : addr === '99 Buyer St';
}
