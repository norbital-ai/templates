import { BigDecimal } from 'effect';
import { numeric, type Terms } from '../commercial.js';
import { currencyDigits } from '../purchase-listing.js';
import { KILOGRAMS, TONNES } from '../unit-display.js';
const digits = '零壹贰叁肆伍陆柒捌玖';
const places = ['', '拾', '佰', '仟'];

/** Financial uppercase CNY, from the retained value in fen. Returns `null` when malformed or >= 1e12. */
export function cnyInWords(total: string): string | null {
	const [, sign, integer, cents = ''] = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(total) ?? [];
	if (integer === undefined) return null;
	const whole = integer.padStart(12, '0');
	const fraction = cents.padEnd(2, '0');
	let result = '';
	let zero = false;
	for (let i = 0; i < whole.length; i++) {
		const digit = Number(whole[i]);
		const position = whole.length - i - 1;
		if (digit) {
			if (zero) result += '零';
			result += digits.charAt(digit) + (places[position % 4] ?? '');
		}
		zero = digit === 0 && result !== '';
		if (position % 4 === 0 && /[1-9]/.test(whole.slice(i - 3, i + 1)))
			result += ['', '万', '亿'][position / 4];
	}
	const jiao = Number(fraction[0]);
	const fen = Number(fraction[1]);
	if (!result && !jiao && !fen) return '零元整';
	const yuan = result ? result + '元' : '';
	const jiaoText = jiao ? digits[jiao] + '角' : '';
	const fenText = fen ? (yuan && !jiao ? '零' : '') + digits[fen] + '分' : '整';
	return (sign === '-' ? '负' : '') + yuan + jiaoText + fenText;
}

/** A decimal string with its integer part grouped and its fraction kept as written. */
const grouped = (value: string) =>
	value.replace(/^(-?\d+)/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ','));
const plain = (value: BigDecimal.BigDecimal) => BigDecimal.format(BigDecimal.normalize(value));
/** Every place written: no rounding. */
const exact = new Intl.NumberFormat('en', { maximumFractionDigits: 100 });
/** Tonnes as Kingdee takes them: three places, ungrouped. */
const tonnesText = new Intl.NumberFormat('en', {
	useGrouping: false,
	minimumFractionDigits: 3,
	maximumFractionDigits: 3
});
const cents = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const centsUngrouped = new Intl.NumberFormat('en', {
	useGrouping: false,
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});
/** At least two places, and every further place written. */
const centsOrMore = new Intl.NumberFormat('en', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 100
});

export function printAmounts(seal: Terms, locale: 'en' | 'zh' = 'en') {
	// fuselage-check:allow intl-per-call -- once per printed document: its places follow its currency
	const money = new Intl.NumberFormat('en', {
		minimumFractionDigits: currencyDigits(seal.currency),
		maximumFractionDigits: 100
	});
	const lines = seal.lines.map((line, index) => {
		const unit = line.unit.trim().toLowerCase();
		// a quotation prints a kilogram line in tonnes: its quantity in tonnes and its price per tonne
		const kilogram = KILOGRAMS.has(unit);
		const price = BigDecimal.fromStringUnsafe(line.unit_price);
		const perTonne = kilogram ? 1000 : TONNES.has(unit) ? 1 : null;
		const exportUnit = kilogram && unit !== 'kgs' ? 'KGS' : unit === '吨' ? 'MT' : line.unit;
		const quantity =
			perTonne === null
				? null
				: BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.divideUnsafe(
								BigDecimal.fromStringUnsafe(line.quantity),
								BigDecimal.fromNumberUnsafe(perTonne)
							),
							{ scale: 3 }
						),
						3
					);
		const gross = seal.tax_inclusive
			? price
			: BigDecimal.multiply(
					price,
					BigDecimal.sum(
						BigDecimal.scale(
							BigDecimal.round(
								BigDecimal.divideUnsafe(
									BigDecimal.fromStringUnsafe(line.tax_rate),
									BigDecimal.fromBigInt(100n)
								),
								{ scale: 4 }
							),
							4
						),
						BigDecimal.fromBigInt(1n)
					)
				);
		return {
			line,
			index,
			kilogram,
			shownPrice: BigDecimal.scale(
				BigDecimal.round(
					kilogram ? BigDecimal.multiply(price, BigDecimal.fromBigInt(1000n)) : price,
					{ scale: 2, mode: 'half-from-zero' }
				),
				2
			),
			quantity,
			exportUnit,
			gross,
			grossPerTonne:
				perTonne === null ? null : BigDecimal.multiply(gross, BigDecimal.fromNumberUnsafe(perTonne))
		};
	});
	// fuselage-check:allow intl-per-call -- once per printed document, in its currency
	const symbol = new Intl.NumberFormat('en', {
		style: 'currency',
		currency: seal.currency,
		currencyDisplay: 'narrowSymbol'
	});
	return {
		fields: {
			currency_symbol:
				symbol.formatToParts(0).find((part) => part.type === 'currency')?.value ?? seal.currency,
			quantity_grouped:
				lines.length && new Set(lines.map(({ exportUnit }) => exportUnit)).size === 1
					? exact.format(
							numeric(
								BigDecimal.format(
									BigDecimal.sumAll(
										seal.lines.map((line) => BigDecimal.fromStringUnsafe(line.quantity))
									)
								)
							)
						)
					: '',
			quantity_tonnes: lines.every(({ quantity }) => quantity !== null)
				? tonnesText.format(
						numeric(
							BigDecimal.format(
								BigDecimal.scale(
									BigDecimal.round(
										BigDecimal.sumAll(lines.flatMap(({ quantity }) => quantity ?? [])),
										{
											scale: 3
										}
									),
									3
								)
							)
						)
					)
				: '',
			total_cny_words: seal.currency === 'CNY' ? (cnyInWords(seal.total) ?? '') : '',
			total_grouped: money.format(numeric(seal.total)),
			net_grouped: money.format(numeric(seal.net)),
			tax_grouped: money.format(numeric(seal.tax))
		},
		lines: lines.map(
			({ line, index, kilogram, shownPrice, quantity, exportUnit, gross, grossPerTonne }) => ({
				line,
				line_number: String(index + 1),
				quantity_display: grouped(
					kilogram
						? plain(
								BigDecimal.divideUnsafe(
									BigDecimal.fromStringUnsafe(line.quantity),
									BigDecimal.fromBigInt(1000n)
								)
							)
						: line.quantity
				),
				unit_display:
					kilogram || line.unit.trim() === '吨' ? (locale === 'zh' ? '吨' : 'MT') : line.unit,
				unit_price_display: cents.format(numeric(BigDecimal.format(shownPrice))),
				// as Salesbridge printed its numeric(5,2) rate: 13.00
				tax_rate_display: centsUngrouped.format(numeric(line.tax_rate)),
				quantity_grouped: exact.format(numeric(line.quantity)),
				unit_export: exportUnit,
				unit_price_grouped: centsOrMore.format(numeric(line.unit_price)),
				quantity_tonnes: quantity ? tonnesText.format(numeric(BigDecimal.format(quantity))) : '',
				gross_unit_price: centsUngrouped.format(
					numeric(BigDecimal.format(BigDecimal.scale(BigDecimal.round(gross, { scale: 2 }), 2)))
				),
				gross_unit_price_per_tonne: grossPerTonne
					? cents.format(
							numeric(
								BigDecimal.format(
									BigDecimal.scale(BigDecimal.round(grossPerTonne, { scale: 2 }), 2)
								)
							)
						)
					: '',
				total_grouped: money.format(numeric(line.total)),
				net_grouped: money.format(numeric(line.net)),
				tax_grouped: money.format(numeric(line.tax))
			})
		)
	};
}
