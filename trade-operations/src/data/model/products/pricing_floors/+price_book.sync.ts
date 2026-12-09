import { sync, type Finding, type StoredRow } from '@norbital-ai/fuselage';
import { unitRatio } from '../../../../lib/commercial.js';

const priceBook = {
	ledger: { kind: 'text' },
	product_code: { kind: 'text' },
	item_id: { kind: 'text', optional: true },
	import_revision: { kind: 'int', min: 0, optional: true },
	group_code: { kind: 'text' },
	effective_on: { kind: 'date' },
	currency: { kind: 'currency' },
	unit: { kind: 'text' },
	floor_price: { kind: 'decimal', scale: 4, min: 0 },
	tax_inclusive: { kind: 'bool' },
	tax_rate: { kind: 'decimal', scale: 2, min: 0, max: 100 }
} as const;

export default sync('pricing_floors', 'price_book', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: priceBook,
	read: function* ({ records }, ctx) {
		const codes = [...new Set(records.map((r) => r.product_code))];
		const ids = [...new Set([...codes, ...records.flatMap((r) => (r.item_id ? [r.item_id] : []))])];
		// a code may match a product in every ledger: scanned in batches rather than capped
		const products: Pick<
			StoredRow<'products'>,
			'id' | 'source' | 'external_code' | 'source_number' | 'unit'
		>[] = [];
		yield* ctx.query(
			{
				products: {
					where: {
						active: { eq: true },
						or: [{ source_number: { in: codes } }, { external_code: { in: ids } }]
					},
					fields: ['source', 'external_code', 'source_number', 'unit'],
					limit: 1000
				}
			},
			function* (batch) {
				products.push(...batch);
			}
		);
		const key = (ledger: string, code: string) => JSON.stringify([ledger, code]);
		const byId = new Map(products.map((p) => [key(p.source, p.external_code), p]));
		const byNumber = new Map<string, (typeof products)[number] | null>();
		for (const product of products) {
			if (!product.source_number) continue;
			const numberKey = key(product.source, product.source_number);
			byNumber.set(numberKey, byNumber.has(numberKey) ? null : product);
		}
		const findings: Finding[] = [];
		const rows = records.flatMap(({ ledger, product_code, item_id, $at, ...floor }) => {
			const lookup = key(ledger, product_code);
			const numberMatch = byNumber.get(lookup);
			const idMatch = byId.get(key(ledger, item_id || product_code));
			const ambiguous =
				!item_id &&
				(numberMatch === null || (numberMatch && idMatch && numberMatch.id !== idMatch.id));
			const product = item_id ? idMatch : (numberMatch ?? idMatch);
			const codeMatches =
				product &&
				(product.source_number === product_code || product.external_code === product_code);
			const message = ambiguous
				? 'More than one product matches this code in this ledger. Add its Kingdee item ID.'
				: !codeMatches
					? 'No active product matches this code and item ID in this ledger.'
					: !product.unit || unitRatio(floor.unit, product.unit) === null
						? 'Use a unit compatible with the product’s base unit.'
						: null;
			if (!message && product)
				return [
					{ ...floor, import_revision: floor.import_revision ?? 0, product: product.id, $at }
				];
			findings.push({
				at: $at,
				field: codeMatches && !ambiguous ? 'Unit' : 'Product code',
				severity: 'refuse',
				message: message ?? 'No active product matches this code in this ledger.'
			});
			return [];
		});
		return { rows, findings };
	},
	// the whole book, streamed a batch at a time: it grows daily per product, region and currency
	write: function* ({ emit }, ctx) {
		yield* ctx.query(
			{
				pricing_floors: {
					fields: [
						'revision',
						'group_code',
						'effective_on',
						'currency',
						'unit',
						'floor_price',
						'tax_inclusive',
						'tax_rate'
					],
					product: { fields: ['source', 'external_code', 'source_number'] },
					limit: 1000
				}
			},
			function* (batch) {
				yield* emit(
					batch.flatMap(
						({
							product,
							revision,
							group_code,
							effective_on,
							currency,
							unit,
							floor_price,
							tax_inclusive,
							tax_rate
						}) =>
							product
								? [
										{
											ledger: product.source,
											product_code: product.source_number || product.external_code,
											item_id: product.external_code,
											import_revision: revision,
											group_code,
											effective_on,
											currency,
											unit,
											floor_price,
											tax_inclusive,
											tax_rate
										}
									]
								: []
					)
				);
			}
		);
	}
});
