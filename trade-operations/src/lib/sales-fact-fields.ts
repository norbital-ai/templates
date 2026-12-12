import { Schema } from 'effect';

/** Only standalone invoices carry source dimensions. Linked rows take their dimensions from the order.
 * The order itself may be hidden by read policy or no longer exist. */
const absent = Schema.optional(Schema.Null);
const dimension = Schema.optional(Schema.NullOr(Schema.String));
const SalesOrigin = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal('invoice_only'),
		order: absent,
		order_line: absent,
		source_dimensions: Schema.Struct({
			customer: dimension,
			customer_id: dimension,
			customer_region: dimension,
			product: dimension,
			product_code: dimension,
			product_category: dimension,
			employee: dimension,
			employee_id: dimension
		})
	}),
	Schema.Struct({
		kind: Schema.Literals(['invoice', 'shipment', 'return']),
		source_dimensions: absent
	})
]);
export const validSalesOrigin = Schema.is(SalesOrigin);
export const salesOrigin = Schema.decodeUnknownOption(SalesOrigin);

export const commercialSalesFields = [
	'order',
	'source',
	'source_dimensions',
	'currency',
	'order_line',
	'reference',
	'external_code',
	'business_on',
	'source_updated_at',
	'kind',
	'unit',
	'quantity',
	'lot_number',
	'unit_cost',
	'net_amount',
	'tax_amount',
	'freight',
	'active'
] as const;
