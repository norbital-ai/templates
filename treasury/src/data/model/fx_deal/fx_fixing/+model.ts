import { model } from '@norbital-ai/fuselage';
import { FX_OUTCOMES } from '../../../../service/fx/+service.ts';
export default model('fx_fixing', {
	description: 'models.fx_fixing.description',
	icon: 'lucide:calendar-clock',
	record_label: 'string(record.fixing_date)',
	fields: {
		deal: { kind: 'ref', to: 'fx_deal', inverse: 'fixings', on_delete: 'cascade' },
		fixing_date: { kind: 'date' },
		settlement_date: { kind: 'date', optional: true },
		side: { kind: 'enum', values: ['sell', 'buy'], optional: true },
		notional: { kind: 'decimal', scale: 2, optional: true },
		leveraged_notional: { kind: 'decimal', scale: 2, optional: true },
		strike: { kind: 'decimal', scale: 8, optional: true },
		firm: { kind: 'bool', default: true },
		condition: { kind: 'text', optional: true },
		condition_side: { kind: 'enum', values: ['above', 'below'], optional: true },
		condition_level: { kind: 'decimal', scale: 8, optional: true },
		fixing_rate: { kind: 'decimal', scale: 8, optional: true },
		outcome: { kind: 'enum', values: FX_OUTCOMES, optional: true },
		settled_amount: { kind: 'decimal', scale: 2, optional: true },
		note: { kind: 'text', optional: true }
	},
	indexes: { by_date: { on: ['fixing_date'] } },
	queries: {
		default: {
			fields: 'all',
			deal: {
				fields: ['pair', 'side', 'structure', 'status', 'bank_reference'],
				bank: { fields: ['code'] }
			}
		}
	}
});
