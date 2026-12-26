import type { PageContext } from '@norbital-ai/fuselage/page';
import type { BadgeVariant } from '@norbital-ai/ui';

type Translate = PageContext['t'];

export const ASSET_CLASS_KEYS = {
	equity: 'models.holding.fields.asset_class.equity',
	structured: 'models.holding.fields.asset_class.structured',
	fund: 'models.holding.fields.asset_class.fund',
	bond: 'models.holding.fields.asset_class.bond',
	metal: 'models.holding.fields.asset_class.metal',
	cash: 'models.holding.fields.asset_class.cash',
	loan: 'models.holding.fields.asset_class.loan',
	other: 'models.holding.fields.asset_class.other'
} as const;

export const CALL_KEYS = {
	buy: 'models.holding.fields.call.buy',
	sell: 'models.holding.fields.call.sell',
	hold: 'models.holding.fields.call.hold',
	watch: 'models.holding.fields.call.watch'
} as const;

export const TREND_KEYS = {
	up: 'models.holding.fields.trend.up',
	sideways: 'models.holding.fields.trend.sideways',
	down: 'models.holding.fields.trend.down'
} as const;

export const PRESSURE_KEYS = {
	buying: 'models.holding.fields.pressure.buying',
	balanced: 'models.holding.fields.pressure.balanced',
	selling: 'models.holding.fields.pressure.selling'
} as const;

const isKeyOf = <T extends Record<string, string>>(obj: T, key: string): key is keyof T & string =>
	Object.hasOwn(obj, key);

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export const assetClassLabel = (t: Translate, value: string): string =>
	isKeyOf(ASSET_CLASS_KEYS, value) ? t(ASSET_CLASS_KEYS[value]) : capitalize(value);

export const callLabel = (t: Translate, value: string | null | undefined): string =>
	value == null ? '—' : isKeyOf(CALL_KEYS, value) ? t(CALL_KEYS[value]) : capitalize(value);

export const trendLabel = (t: Translate, value: string | null | undefined): string =>
	value == null ? '—' : isKeyOf(TREND_KEYS, value) ? t(TREND_KEYS[value]) : capitalize(value);

export const pressureLabel = (t: Translate, value: string | null | undefined): string =>
	value == null ? '—' : isKeyOf(PRESSURE_KEYS, value) ? t(PRESSURE_KEYS[value]) : capitalize(value);

export const callVariant = (value: string): BadgeVariant =>
	value === 'buy'
		? 'success'
		: value === 'sell'
			? 'destructive'
			: value === 'watch'
				? 'warning'
				: 'outline';

export const formatSignedPct = (value: string | null | undefined): string => {
	if (value == null) return '—';
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) return '—';
	if (numeric === 0) return '0.00%';
	return `${numeric > 0 ? '+' : ''}${value}%`;
};
