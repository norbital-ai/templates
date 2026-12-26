import { integration } from '@norbital-ai/fuselage';
import { Schema } from 'effect';

const PATH =
	'monthly_statistical_bulletin_non610ora/exchange_rates_end_of_period_daily/views/exchange_rates_end_of_period_daily';
const ProbeAnswer = Schema.Struct({ elements: Schema.Array(Schema.Unknown) });

export default integration('mas_rates', {
	description: 'integrations.mas_rates.description',
	driver: 'http',
	every: '8h',
	credential: { api_key: { kind: 'text' } },
	http: {
		base_url: 'https://eservices.mas.gov.sg/apimg-gw/server/',
		auth: { header: { name: 'keyid', value: 'api_key' } }
	},
	test: function* (ctx) {
		const raw = yield* ctx.request({
			method: 'GET',
			path: PATH,
			query: { limit: '1' },
			output: { kind: 'json' }
		});
		yield* Schema.decodeUnknownEffect(ProbeAnswer)(raw);
	}
});
