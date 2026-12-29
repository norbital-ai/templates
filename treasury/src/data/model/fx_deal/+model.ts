import { model } from '@norbital-ai/fuselage';
import { FX_STRUCTURES } from '../../../service/fx/+service.ts';

const FIXING_FIELDS = [
	'fixing_date',
	'settlement_date',
	'side',
	'notional',
	'leveraged_notional',
	'strike',
	'firm',
	'condition',
	'condition_side',
	'condition_level',
	'fixing_rate',
	'outcome',
	'settled_amount',
	'note'
] as const;

export default model('fx_deal', {
	description: 'models.fx_deal.description',
	icon: 'lucide:arrow-left-right',
	record_label:
		"(record.bank_reference != null ? record.bank_reference : record.pair) + ' · ' + string(record.structure)",
	fields: {
		bank: { kind: 'ref', to: 'bank', inverse: 'fx_deals', optional: true, on_delete: 'set_null' },
		proposal: {
			kind: 'ref',
			to: 'fx_proposal',
			inverse: 'alternatives',
			optional: true,
			on_delete: 'set_null'
		},
		bank_reference: { kind: 'text', max: 100, optional: true },
		structure: { kind: 'enum', values: FX_STRUCTURES, default: 'fwd' },
		structure_as_written: { kind: 'text', optional: true },
		pair: { kind: 'text', max: 6 },
		side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
		trade_date: { kind: 'date', optional: true },
		notional_currency: { kind: 'currency', optional: true },
		notional: { kind: 'decimal', scale: 2, optional: true },
		leveraged_notional: { kind: 'decimal', scale: 2, optional: true },
		strike: { kind: 'decimal', scale: 8, optional: true },
		knock_out: { kind: 'decimal', scale: 8, optional: true },
		knock_out_type: { kind: 'enum', values: ['at_expiry', 'continuous'], optional: true },
		knock_in: { kind: 'decimal', scale: 8, optional: true },
		spot_reference: { kind: 'decimal', scale: 8, optional: true },
		forward_reference: { kind: 'decimal', scale: 8, optional: true },
		forward_reference_date: { kind: 'date', optional: true },
		target: { kind: 'decimal', scale: 8, optional: true },
		target_rule: { kind: 'enum', values: ['prorata', 'full', 'none'], default: 'prorata' },
		dci_deposit_currency: { kind: 'currency', optional: true },
		dci_deposit_amount: { kind: 'decimal', scale: 2, optional: true },
		dci_yield_pct: { kind: 'decimal', scale: 4, optional: true },
		terms: { kind: 'text', optional: true },
		status: {
			kind: 'enum',
			values: ['proposal', 'draft', 'live'],
			default: 'draft',
			transitions: { proposal: ['draft'], draft: ['live'], live: [] }
		},
		ended_on: { kind: 'date', optional: true },
		view_direction: { kind: 'enum', values: ['up', 'down', 'flat'], optional: true },
		view_rate: { kind: 'decimal', scale: 8, optional: true },
		view_date: { kind: 'date', optional: true },
		notes: { kind: 'text', optional: true }
	},
	indexes: { by_reference: { text: ['bank_reference', 'pair', 'structure_as_written'] } },
	queries: {
		default: {
			fields: 'all',
			bank: { fields: ['code', 'name'] },
			proposal: { fields: ['title'] },
			fixings: { fields: [...FIXING_FIELDS] },
			documents: { fields: ['kind', 'bank_reference', 'trade_date', 'read_status', 'file'] }
		},
		row: { fields: 'all' },
		/** A proposal's alternatives side by side. */
		alternative: {
			fields: [
				'proposal',
				'pair',
				'structure',
				'side',
				'strike',
				'knock_out',
				'target',
				'status',
				'notes'
			]
		},
		/** What every hedging page works a deal out from: its terms, its fixings and its bank. */
		position: {
			fields: [
				'status',
				'bank_reference',
				'structure',
				'pair',
				'side',
				'trade_date',
				'notional_currency',
				'notional',
				'leveraged_notional',
				'strike',
				'knock_out',
				'knock_out_type',
				'knock_in',
				'spot_reference',
				'forward_reference',
				'forward_reference_date',
				'target',
				'target_rule',
				'dci_deposit_currency',
				'dci_deposit_amount',
				'dci_yield_pct',
				'ended_on'
			],
			bank: { fields: ['code'] },
			fixings: { fields: [...FIXING_FIELDS] }
		}
	},
	create: {
		fields: { exclude: ['view_direction', 'view_rate', 'view_date'] },
		fixings: { fields: [...FIXING_FIELDS] },
		transform: function* (changes, ctx) {
			const row = changes.findIndex((c) => pairOf(c.after.pair) === null);
			if (row >= 0) return yield* ctx.refuse('errors.fx_pair', { row });
			return changes.map((c) => ({ ...c.set, pair: pairOf(c.after.pair) ?? c.after.pair }));
		}
	},
	update: {
		fields: { exclude: ['proposal', 'view_direction', 'view_rate', 'view_date'] },
		fixings: { fields: [...FIXING_FIELDS] },
		transform: function* (changes, ctx) {
			const row = changes.findIndex((c) => c.changed('pair') && pairOf(c.after.pair) === null);
			if (row >= 0) return yield* ctx.refuse('errors.fx_pair', { row });
			return changes.map((c) =>
				c.changed('pair') ? { ...c.set, pair: pairOf(c.after.pair) ?? c.after.pair } : c.set
			);
		}
	},
	delete: {}
});

const pairOf = (pair: string) => {
	const letters = pair.toUpperCase().replace(/[^A-Z]/g, '');
	return letters.length === 6 ? letters : null;
};
