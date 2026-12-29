// Direct-import formal verification of `./+service.ts` (SI conversions, display/storage round-trips, exact shownPrice formatting, open qty, per-warehouse regions).
import { DECIMAL_ZERO, cmpDecimal, parseDecimalUnsafe } from '@norbital-ai/fuselage/pure';
import {
	computeOpenQty,
	currencyDigits,
	displayUnit,
	fixedQty3,
	floorDefaultUnit,
	formatQty,
	isKgUnit,
	isTonneUnit,
	normalizeUnit,
	plainDecimal,
	priceToDisplay,
	priceToStorage,
	qtyToDisplay,
	qtyToStorage,
	regionKeyOf,
	regionLabelOf,
	shownPrice,
	toBaseQty,
	unitRatio
} from './+service.ts';

type UnitCase = 'kg' | 't' | 'pcs';
type CurrencyCase = 'SGD' | 'JPY' | 'KWD';
type ShippedCase = '0' | '5' | '10' | '12';
type WarehouseCase = 'w1' | 'w2' | 'w3' | 'none';

let unitCase: UnitCase = 'kg';
let currencyCase: CurrencyCase = 'SGD';
let shipped: ShippedCase = '0';
let closed = false;
let whCase: WarehouseCase = 'w1';

export function setUnitAndCurrency(u: UnitCase, c: CurrencyCase) {
	unitCase = u;
	currencyCase = c;
	shipped = '0';
	closed = false;
	whCase = 'w1';
}

export function setLineFulfilment(s: ShippedCase, isClosed: boolean) {
	unitCase = 'kg';
	currencyCase = 'SGD';
	shipped = s;
	closed = isClosed;
	whCase = 'w1';
}

export function setWarehouseCase(w: WarehouseCase) {
	unitCase = 'kg';
	currencyCase = 'SGD';
	shipped = '0';
	closed = false;
	whCase = w;
}

/** Unit conversions between kg/t are exact reciprocals in both directions, display/storage round-trip cleanly, and shownPrice digits are exact. */
export function unitsAndPricingRoundTripExact() {
	const digits = currencyDigits(currencyCase);
	if (currencyCase === 'SGD' && digits !== 2) return false;
	if (currencyCase === 'JPY' && digits !== 0) return false;
	if (currencyCase === 'KWD' && digits !== 3) return false;

	if (isKgUnit(unitCase) !== (unitCase === 'kg')) return false;
	if (isTonneUnit(unitCase) !== (unitCase === 't')) return false;
	if (normalizeUnit(`  ${unitCase.toUpperCase()} `) !== unitCase) return false;

	const dispUnitEn = displayUnit(unitCase, 'en');
	const dispUnitZh = displayUnit(unitCase, 'zh-CN');
	if (unitCase === 'pcs') {
		if (dispUnitEn !== 'pcs' || dispUnitZh !== 'pcs' || floorDefaultUnit(unitCase) !== 'pcs')
			return false;
	} else {
		if (dispUnitEn !== 'MT' || dispUnitZh !== '吨') return false;
		if (unitCase === 'kg' && floorDefaultUnit(unitCase) !== '吨') return false;
	}

	const qDisp = qtyToDisplay('2500', unitCase);
	const qBack = qtyToStorage(qDisp, unitCase);
	if (qBack !== '2500') return false;

	const pDisp = priceToDisplay('1.25', unitCase);
	const pBack = priceToStorage(pDisp, unitCase);
	if (pBack !== '1.25') return false;

	const shown = shownPrice('1.25', unitCase, currencyCase);
	const expectedShown =
		unitCase === 'kg'
			? currencyCase === 'SGD'
				? '1250.00'
				: currencyCase === 'JPY'
					? '1250'
					: '1250.000'
			: currencyCase === 'SGD'
				? '1.25'
				: currencyCase === 'JPY'
					? '1'
					: '1.250';
	if (shown !== expectedShown) return false;
	if (plainDecimal('12.500') !== '12.5') return false;

	const toT = unitRatio(unitCase, 't');
	const fromT = unitRatio('t', unitCase);
	const sameRatio = unitRatio(unitCase, unitCase);
	const converted = toBaseQty('2000', unitCase, 't');
	if (sameRatio === null || cmpDecimal(sameRatio, parseDecimalUnsafe('1')) !== 0) return false;
	if (unitCase === 'pcs') return toT === null && fromT === null && converted === null;
	if (toT === null || fromT === null || converted === null) return false;
	if (unitCase === 'kg') {
		if (cmpDecimal(toT, parseDecimalUnsafe('0.001')) !== 0) return false;
		if (cmpDecimal(fromT, parseDecimalUnsafe('1000')) !== 0) return false;
		return formatQty(converted) === '2' && fixedQty3(converted) === '2.000';
	}
	if (cmpDecimal(toT, parseDecimalUnsafe('1')) !== 0) return false;
	if (cmpDecimal(fromT, parseDecimalUnsafe('1')) !== 0) return false;
	return formatQty(converted) === '2000';
}

/** Open quantity is always non-negative, zero when closed or over-shipped, and per-warehouse region keys/labels stay isolated. */
export function openQtyNonNegativeAndRegionsConsistent() {
	const open = computeOpenQty({
		quantity: '10',
		shipped_quantity: shipped,
		line_closed: closed
	});
	if (cmpDecimal(open, DECIMAL_ZERO) < 0) return false;
	if (closed && cmpDecimal(open, DECIMAL_ZERO) !== 0) return false;
	if (!closed) {
		const expected = Math.max(0, 10 - Number(shipped));
		if (cmpDecimal(open, parseDecimalUnsafe(String(expected))) !== 0) return false;
	}
	const warehouses = [
		{ id: 'w1', name: 'East Hub', group_code: 'EAST', group_name: 'East Region' },
		{ id: 'w2', name: 'East Annex', group_code: 'EAST', group_name: 'East Region' },
		{ id: 'w3', name: 'Solo Hub', group_code: null, group_name: null }
	];
	// Sibling warehouses in the same pricing group MUST keep distinct stock pool keys.
	if (regionKeyOf(warehouses[0]) === regionKeyOf(warehouses[1])) return false;

	const selected = whCase === 'none' ? null : (warehouses.find((w) => w.id === whCase) ?? null);
	const key = regionKeyOf(selected);
	const label = regionLabelOf(key, warehouses);
	if (whCase === 'none') return key === null && label === null;
	const expectedLabel = whCase === 'w1' ? 'East Hub' : whCase === 'w2' ? 'East Annex' : 'Solo Hub';
	return key === `warehouse:${whCase}` && label === expectedLabel;
}
