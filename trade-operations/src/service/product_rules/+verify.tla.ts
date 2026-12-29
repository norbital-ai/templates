// Direct-import formal verification of `./+service.ts` (whole-month recency, listedProducts facts, rule defaults).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	DEFAULT_HIDDEN_WHEN,
	DEFAULT_NEW_WHEN,
	NEVER,
	listedProducts,
	monthsBetween,
	productRulesOf
} from './+service.ts';

type OrderDate = 'none' | '2026-05-10' | '2025-01-10';
type CustomRule = 'default' | 'custom';

const TODAY = PlainDate.make('2026-06-15');

let lastSale: OrderDate = '2026-05-10';
let ruleMode: CustomRule = 'default';

export function setProductCase(ls: OrderDate, rm: CustomRule) {
	lastSale = ls;
	ruleMode = rm;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** `monthsBetween` is non-negative, respects day-of-month boundary, and `listedProducts` derives exact activity facts. */
export function productActivityFactsAndRuleDefaultsSound() {
	if (monthsBetween('2026-05-16', TODAY) !== 0) return false;
	if (monthsBetween('2026-05-15', TODAY) !== 1) return false;
	if (monthsBetween('2026-07-01', TODAY) !== 0) return false;

	const p1 = testId<'products'>('p1');
	const saleDay =
		lastSale === '2026-05-10'
			? PlainDate.make('2026-05-10')
			: lastSale === '2025-01-10'
				? PlainDate.make('2025-01-10')
				: null;
	const rows = listedProducts(
		{
			products: {
				rows: [
					{
						id: p1,
						name: 'Resin A',
						source_number: 'RA-1',
						external_code: 'EXT-1',
						spec: null,
						created_at: '2026-06-01T00:00:00.000Z'
					}
				]
			},
			order_lines: {
				rows:
					saleDay === null
						? []
						: [
								{
									key: { product: p1, 'order.direction': 'sales' },
									min: { 'order.ordered_on': saleDay },
									max: { 'order.ordered_on': saleDay }
								}
							]
			}
		},
		TODAY
	);
	const item = rows[0];
	if (!item || item.facts.months_since_last_purchase !== NEVER) return false;
	if (lastSale === 'none' && item.facts.months_since_last_order !== NEVER) return false;
	if (lastSale === '2026-05-10' && item.facts.months_since_last_sale !== 1) return false;
	if (lastSale === '2025-01-10' && item.facts.months_since_last_sale !== 17) return false;

	const rules = productRulesOf({
		commercial_settings: {
			rows:
				ruleMode === 'default'
					? []
					: [{ product_hidden_when: 'false', product_new_when: 'months_since_added < 3' }]
		}
	});
	return ruleMode === 'default'
		? rules.hidden_when === DEFAULT_HIDDEN_WHEN && rules.new_when === DEFAULT_NEW_WHEN
		: rules.hidden_when === 'false' && rules.new_when === 'months_since_added < 3';
}
