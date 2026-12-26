import { model } from '@norbital-ai/fuselage';

export default model('portfolio_settings', {
	description: 'models.portfolio_settings.description',
	icon: 'lucide:settings',
	record_label: "'Portfolio settings'",
	fields: {
		base_currency: { kind: 'currency' },
		benchmarks: {
			kind: 'object',
			many: true,
			optional: true,
			key: 'symbol',
			fields: { name: { kind: 'text', optional: true }, symbol: { kind: 'text' } }
		},
		report_focus: { kind: 'text', optional: true },
		report_channel: {
			kind: 'ref',
			to: 'sys_integration',
			optional: true,
			on_delete: 'set_null'
		}
	},
	queries: {
		default: 'all',
		currency: { fields: ['base_currency'] }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			if (changes.length > 1) return yield* ctx.refuse('errors.settings_singleton', { row: 1 });
			const portfolio_settings = yield* ctx.query.portfolio_settings({
				name: 'currency',
				limit: 1
			});
			if (portfolio_settings.rows.length > 0) {
				return yield* ctx.refuse('errors.settings_singleton', { row: 0 });
			}
			return changes.map(({ set }) => set);
		}
	},
	update: { fields: 'all' },
	delete: {}
});
