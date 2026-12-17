import { Effect } from 'effect';
import { model, type Id, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import { logisticsProduct } from '../../../lib/logistics.js';

const logisticsTeams = { where: { policies: { has: 'logistics' } }, fields: ['id'] } as const;

const validateLogisticsHandlers = Effect.fnUntraced(function* (
	ctx: WriteCtx<'products'>,
	changes: readonly {
		readonly set: { readonly logistics_handler?: Id<'sys_user'> | null | undefined };
	}[]
) {
	const handlers = [
		...new Set(changes.flatMap(({ set }) => (set.logistics_handler ? [set.logistics_handler] : [])))
	];
	if (!handlers.length) return;
	const { sys_user, sys_team } = yield* ctx.query({
		sys_user: {
			where: { id: { in: handlers } },
			fields: ['team', 'active'],
			limit: handlers.length
		},
		sys_team: logisticsTeams
	});
	const isLogistics = (id: Id<'sys_user'>) =>
		sys_user.rows.some(
			(u: Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>) =>
				u.id === id && u.active && sys_team.rows.some((team) => team.id === u.team)
		);
	for (const [i, { set }] of changes.entries()) {
		if (set.logistics_handler && !isLogistics(set.logistics_handler))
			return yield* ctx.refuse('errors.logistics_handler', { row: i, field: 'logistics_handler' });
	}
});

export default model('products', {
	description: 'models.products.description',
	record_label: 'record.name',
	fields: {
		external_code: {
			kind: 'text'
		},
		source_number: { kind: 'text', optional: true },
		name: {
			kind: 'text'
		},
		spec: {
			kind: 'text',
			optional: true
		},
		category: { kind: 'text', optional: true },
		producing_area: { kind: 'text', optional: true },
		brand: { kind: 'text', optional: true },
		brand_en: { kind: 'text', optional: true },
		logistics_handler: {
			kind: 'ref',
			to: 'sys_user',
			optional: true,
			where: { active: { eq: true } }
		},
		unit: {
			kind: 'text',
			optional: true
		},
		currency: {
			kind: 'currency'
		},
		unit_price: {
			kind: 'money',
			currency: 'currency',
			scale: 4,
			optional: true
		},
		tax_rate: {
			kind: 'decimal',
			scale: 2,
			optional: true,
			min: 0,
			max: 100
		},
		active: {
			kind: 'bool',
			default: true
		},
		source_updated_at: {
			kind: 'instant'
		},
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	// each completed feed dates what Kingdee last confirmed of this product’s stock and costs
	outputs: {
		default: {
			fields: 'all',
			source: { fields: ['active', 'status'] },
			// the price book names each priced product once, by its floors
			pricing_floors: {
				fields: ['product', 'group_code', 'currency', 'effective_on', 'floor_net', 'unit']
			}
		},
		logistics: { fields: logisticsProduct, source: { fields: ['active', 'status'] } }
	},
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true },
		unit_price_nonnegative: {
			check: {
				or: [
					{
						unit_price: {
							is_null: true
						}
					},
					{
						unit_price: {
							gte: '0'
						}
					}
				]
			}
		}
	},
	indexes: { search: { text: ['name', 'external_code', 'source_number'] } },
	create: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'spec',
			'category',
			'producing_area',
			'brand',
			'brand_en',
			'unit',
			'currency',
			'unit_price',
			'tax_rate',
			'active',
			'source_updated_at',
			'source'
		]
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			if (ctx.actor.kind !== 'system') yield* validateLogisticsHandlers(ctx, changes);
			return changes.map(({ set }) => set);
		}
	}
});
