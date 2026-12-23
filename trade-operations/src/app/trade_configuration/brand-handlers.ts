import type { Id, Row } from '@norbital-ai/fuselage';
import { logisticsStaff, logisticsTeams, normalizeBrandKey } from '../../lib/logistics.js';

/** Every brand the active products carry, who looks after each, and who in logistics may: one trip. */
export const brandHandlersRead = {
	products: { where: { active: { eq: true } }, aggregate: { by: ['brand', 'brand_en'] } },
	brand_logistics: { fields: ['brand', 'logistics_handler', 'revision'], limit: 1000 },
	sys_user: { where: { active: { eq: true } }, fields: ['name', 'team', 'active'], limit: 1000 },
	sys_team: logisticsTeams
} as const;
/** What that answer holds, as far as the list needs it. */
type Answer = {
	readonly products: {
		readonly rows: readonly {
			readonly key: Pick<Row<'products'>, 'brand' | 'brand_en'>;
			readonly count: number;
		}[];
	};
	readonly brand_logistics: {
		readonly rows: readonly Pick<
			Row<'brand_logistics'>,
			'id' | 'brand' | 'logistics_handler' | 'revision'
		>[];
	};
	readonly sys_user: {
		readonly rows: readonly Pick<Row<'sys_user'>, 'id' | 'name' | 'team' | 'active'>[];
	};
	readonly sys_team: { readonly rows: readonly Pick<Row<'sys_team'>, 'id'>[] };
};

/** One brand as an order's products are matched to it (`matchProductLogistics`): by its name, whatever the case. */
export type BrandRow = {
	readonly id: string;
	readonly brand: string;
	/** What else its products call it: the English name beside the Chinese one. */
	readonly other_names: string;
	readonly products: number;
	/** The handler's record, to change or remove it; none while the brand has no handler. */
	readonly entry: { readonly id: Id<'brand_logistics'>; readonly revision: number } | null;
	readonly handler: Id<'sys_user'> | null;
	readonly handler_name: string;
};

/**
 * The brands, the largest first. A product is listed under its brand, or under its English brand when it has no other;
 * a handler kept for a brand no product carries any more stays listed, so it can be taken off.
 */
export function brandHandlerRows(answer: Answer): readonly BrandRow[] {
	const entries = new Map(
		answer.brand_logistics.rows.flatMap((row) => {
			const key = normalizeBrandKey(row.brand);
			return key ? [[key, row] as const] : [];
		})
	);
	const brands = new Map<string, { brand: string; names: Set<string>; products: number }>();
	for (const { key: named, count } of answer.products.rows) {
		const brand = named.brand?.trim() || named.brand_en?.trim();
		const key = normalizeBrandKey(brand);
		if (!brand || !key) continue;
		const found = brands.get(key) ?? { brand, names: new Set<string>(), products: 0 };
		const other = named.brand_en?.trim();
		if (other && normalizeBrandKey(other) !== key) found.names.add(other);
		found.products += count;
		brands.set(key, found);
	}
	for (const [key, row] of entries)
		if (!brands.has(key)) brands.set(key, { brand: row.brand, names: new Set(), products: 0 });
	const names = new Map(answer.sys_user.rows.map((user) => [user.id, user.name]));
	return [...brands]
		.map(([key, { brand, names: others, products }]) => {
			const entry = entries.get(key);
			return {
				id: key,
				brand,
				other_names: [...others].join(' · '),
				products,
				entry: entry ? { id: entry.id, revision: entry.revision } : null,
				handler: entry?.logistics_handler ?? null,
				handler_name: entry ? (names.get(entry.logistics_handler) ?? '') : ''
			};
		})
		.sort((a, b) => b.products - a.products || a.brand.localeCompare(b.brand));
}

/** Whom a brand may be given to: the active members of the teams that hold `logistics`. */
export const logisticsPeople = (answer: Answer) =>
	answer.sys_user.rows
		.filter((user) => logisticsStaff(answer.sys_user.rows, answer.sys_team.rows, user.id))
		.map((user) => ({ value: user.id, label: user.name }))
		.sort((a, b) => a.label.localeCompare(b.label));
