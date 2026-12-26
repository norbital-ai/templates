import { sync } from '@norbital-ai/fuselage';
import { columns, readSource, fromSource } from '../../../integration/kingdee/polling.js';
import { bindings } from '../../../integration/kingdee/source-bindings.js';
import { preserveSource } from '../../../integration/kingdee/reconciliation.js';

// fuselage-check:allow sync-unchanged -- Kingdee's own listing is asked first; the workspace only as a listing that moved ends
export default sync('products', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		const page = yield* readSource(
			bindings.products,
			cursor,
			ctx,
			(row) => {
				const r = columns(row);
				return {
					external_code: r.text('external_code'),
					source_number: r.text('source_number', null),
					name: r.text('name'),
					spec: r.text('spec', null),
					category: r.text('category', null),
					producing_area: r.text('producing_area', null),
					brand_code: r.text('brand', null),
					brand_en: r.text('brand_en', null),
					unit: r.text('unit', null),
					tax_rate: r.decimalText('tax_rate', null),
					active: r.bool('active', true),
					source_updated_at: r.instant('source_updated_at')
				};
			},
			preserveSource({ model: 'products', instance, projection: bindings.products, ctx })
		);
		const codes = [
			...new Set(page.rows.flatMap((row) => ('brand_code' in row ? (row.brand_code ?? []) : [])))
		];
		const brands = codes.length
			? yield* ctx.query.brands({
					name: 'row',
					where: { source: { eq: instance }, external_code: { in: codes } },
					limit: codes.length
				})
			: { rows: [] };
		const brandByCode = new Map(brands.rows.map((brand) => [brand.external_code, brand.id]));
		// Kingdee's brands are read beside its products: a page naming one not here yet waits for that read
		if (codes.some((code) => !brandByCode.has(code))) return { rows: [], cursor, more: false };
		return fromSource(
			{
				...page,
				rows: page.rows.map((row) => {
					if (!('brand_code' in row)) return row;
					const { brand_code, ...product } = row;
					return { ...product, brand: brand_code ? (brandByCode.get(brand_code) ?? null) : null };
				})
			},
			instance
		);
	}
});
