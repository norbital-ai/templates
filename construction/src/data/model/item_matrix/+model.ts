import { model, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { TRADE_SPECIALTIES } from '../../../service/trades/+service.js';

const validateDerivedItemRefs = Effect.fnUntraced(function* (
	rows: readonly {
		readonly row: number;
		readonly code: string;
		readonly derived_from: string | null | undefined;
		readonly stands_in_for: string | null | undefined;
	}[],
	ctx: Pick<WriteCtx<'item_matrix'>, 'query' | 'refuse'>
) {
	const batchCodes = new Set(rows.map((r) => r.code.trim()).filter(Boolean));
	const neededCodes = new Set<string>();
	for (const r of rows) {
		const self = r.code.trim();
		const df = r.derived_from?.trim();
		if (df) {
			if (df === self) {
				return yield* ctx.refuse('errors.invalid_derived_item_ref', {
					field: 'derived_from',
					row: r.row,
					values: { code: df }
				});
			}
			if (!batchCodes.has(df)) neededCodes.add(df);
		}
		const sif = r.stands_in_for?.trim();
		if (sif) {
			if (sif === self) {
				return yield* ctx.refuse('errors.invalid_derived_item_ref', {
					field: 'stands_in_for',
					row: r.row,
					values: { code: sif }
				});
			}
			if (!batchCodes.has(sif)) neededCodes.add(sif);
		}
	}
	if (neededCodes.size === 0) return;
	const existing = (yield* ctx.query.item_matrix({
		name: 'codes',
		where: { code: { in: [...neededCodes] } },
		limit: neededCodes.size + 10,
		as_of: 'write'
	})).rows;
	const found = new Set([...batchCodes, ...existing.map((e) => e.code)]);
	for (const r of rows) {
		const df = r.derived_from?.trim();
		if (df && !found.has(df)) {
			return yield* ctx.refuse('errors.invalid_derived_item_ref', {
				field: 'derived_from',
				row: r.row,
				values: { code: df }
			});
		}
		const sif = r.stands_in_for?.trim();
		if (sif && !found.has(sif)) {
			return yield* ctx.refuse('errors.invalid_derived_item_ref', {
				field: 'stands_in_for',
				row: r.row,
				values: { code: sif }
			});
		}
	}
});

export default model('item_matrix', {
	description: 'models.item_matrix.description',
	icon: 'lucide:table-2',
	record_label: "record.code + ' · ' + record.name",
	fields: {
		code: { kind: 'text' },
		name: { kind: 'text' },
		category: {
			kind: 'enum',
			values: ['bim_asset', 'additional_cost'],
			default: 'bim_asset'
		},
		discipline: {
			kind: 'enum',
			values: ['architecture', 'structural', 'mep', 'civil', 'preliminaries', 'general'],
			default: 'mep'
		},
		trade_specialty: {
			kind: 'enum',
			values: [...TRADE_SPECIALTIES],
			default: 'general'
		},
		ifc_classes: { kind: 'text', many: true, optional: true },
		match_keywords: { kind: 'text', many: true, optional: true },
		system_services: { kind: 'text', many: true, optional: true },
		min_size_mm: { kind: 'decimal', scale: 1, optional: true },
		max_size_mm: { kind: 'decimal', scale: 1, optional: true },
		insulated: { kind: 'enum', values: ['any', 'insulated', 'uninsulated'], default: 'any' },
		topology_mode: {
			kind: 'enum',
			values: ['auto', 'discontiguous', 'contiguous_linear', 'contiguous_planar'],
			default: 'auto'
		},
		unit: {
			kind: 'enum',
			values: ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct'],
			default: 'ea'
		},
		quantity_basis: {
			kind: 'enum',
			values: ['count', 'length', 'area', 'volume', 'weight', 'lump_sum', 'pct_of_bim', 'derived'],
			default: 'count'
		},
		derived_from: { kind: 'text', optional: true },
		ratio: { kind: 'decimal', scale: 4, optional: true },
		stands_in_for: { kind: 'text', optional: true },
		currency: { kind: 'currency', default: 'SGD' },
		unit_rate: { kind: 'money', currency: 'currency', default: 0 },
		waste_factor_pct: { kind: 'decimal', scale: 1, default: 0 },
		carbon_factor: { kind: 'decimal', scale: 3, default: 0 },
		carbon_stage: { kind: 'enum', values: ['a1_a3', 'a1_a5', 'a4_a5'], default: 'a1_a3' },
		epd_reference: { kind: 'text', optional: true },
		recycled_content_pct: { kind: 'decimal', scale: 1, optional: true },
		rate_basis: {
			kind: 'enum',
			values: ['tender', 'benchmark', 'subcon_quote', 'assumption'],
			default: 'benchmark'
		},
		validity: { kind: 'period', of: 'date', optional: true },
		active: { kind: 'bool', default: true },
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		code: { unique: ['code'], import_key: true },
		valid_rate: { check: { unit_rate: { gte: 0 } } },
		valid_carbon: { check: { carbon_factor: { gte: 0 } } },
		valid_recycled: {
			check: {
				or: [
					{ recycled_content_pct: { is_null: true } },
					{ recycled_content_pct: { gte: 0, lte: 100 } }
				]
			}
		},
		valid_waste: { check: { waste_factor_pct: { gte: 0, lte: 100 } } },
		valid_size_range: {
			check: {
				or: [
					{ min_size_mm: { is_null: true } },
					{ max_size_mm: { is_null: true } },
					{ min_size_mm: { lte: { field: 'max_size_mm' } } }
				]
			}
		},
		derived_needs_source: {
			check: {
				or: [
					{ quantity_basis: { ne: 'derived' } },
					{ derived_from: { is_null: false }, ratio: { gt: 0 } }
				]
			}
		}
	},
	indexes: {
		by_category_active: { on: ['category', 'active'] },
		find: { text: ['code', 'name', 'notes'] }
	},
	queries: {
		default: 'all',
		/** What a BIM analysis matches and prices assets by, without the rest of an item's carbon record. */
		analysis: {
			fields: {
				exclude: [
					'carbon_stage',
					'epd_reference',
					'recycled_content_pct',
					'rate_basis',
					'updated_at',
					'updated_by'
				]
			}
		},
		/** Whether an item is in use, as a remembered asset asks. */
		codes: { fields: ['code', 'active'] },
		/** What an item is priced at, copied onto the lines and costs that name it. */
		price_list: {
			fields: ['code', 'name', 'category', 'unit', 'currency', 'unit_rate', 'active']
		},
		/** An item's embodied carbon, as the sustainability figures and report count it. */
		carbon: {
			fields: [
				'code',
				'name',
				'discipline',
				'unit',
				'carbon_factor',
				'carbon_stage',
				'epd_reference',
				'recycled_content_pct'
			]
		}
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			yield* validateDerivedItemRefs(
				changes.map(({ after }, row) => ({
					row,
					code: after.code,
					derived_from: after.derived_from,
					stands_in_for: after.stands_in_for
				})),
				ctx
			);
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const relevant = changes.flatMap((c, row) =>
				c.changed('code', 'derived_from', 'stands_in_for')
					? [
							{
								row,
								code: c.after.code,
								derived_from: c.after.derived_from,
								stands_in_for: c.after.stands_in_for
							}
						]
					: []
			);
			if (relevant.length > 0) yield* validateDerivedItemRefs(relevant, ctx);
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
