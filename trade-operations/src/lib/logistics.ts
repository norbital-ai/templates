/** The price-free fields (beside `id`) of each record logistics reads, wherever it appears (as a model or as another model's layer). */
export const logisticsOrder = [
	'number',
	'title',
	'direction',
	'party',
	'owner',
	'warehouse',
	'status',
	'archived',
	'active',
	'open_line_count',
	'unreported_line_count',
	'line_count',
	'ordered_on',
	'party_name',
	'kingdee'
] as const;
export const logisticsLine = [
	'order',
	'product',
	'product_code',
	'product_name',
	'unit',
	'packaging',
	'quantity',
	'shipped_quantity',
	'line_closed',
	'remaining_quantity'
] as const;
export const logisticsDocument = [
	'order',
	'erp_id',
	'kind',
	'reference',
	'status',
	'credit_check',
	'source_updated_at'
] as const;
export const logisticsCreditRelease = [
	'delivery_fid',
	'bill_number',
	'bill_on',
	'party',
	'order',
	'delivery',
	'settlement_name',
	'source_status',
	'approval_status',
	'status',
	'block_reasons',
	'route',
	'released_by',
	'released_at',
	'observed_at'
] as const;
export const logisticsProduct = [
	'external_code',
	'source_number',
	'source',
	'name',
	'spec',
	'category',
	'producing_area',
	'brand',
	'brand_en',
	'unit',
	'active'
] as const;
export const logisticsParty = [
	'external_code',
	'source_number',
	'source',
	'name',
	'kind',
	'currency',
	'active',
	'region',
	'address',
	'phone',
	'source_updated_at'
] as const;
