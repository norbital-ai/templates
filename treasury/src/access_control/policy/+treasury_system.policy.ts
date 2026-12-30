import { policy } from '@norbital-ai/fuselage';

/** System access for treasury earmark allocation on active bank facilities. */
export default policy({
	audience: 'system',
	description: 'Allocate earmarked drawdowns onto active bank facilities.',
	grants: {
		facility: { read: true },
		drawdown: {
			read: true,
			update: {
				fields: [
					'facility',
					'day_count_basis',
					'product',
					'interest_rate_pct',
					'rate_source',
					'charge_rate_pct'
				]
			}
		}
	}
});
