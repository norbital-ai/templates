import { policy } from '@norbital-ai/fuselage';

/** Document automation can extract freely; every financing change requires Treasury's native approval. */
export default policy({
	audience: 'system',
	description: 'Read bank advices and submit financing changes for Treasury approval.',
	grants: {
		bank: { read: true },
		facility: { read: true },
		business_partner: { read: true },
		drawdown_charge: { read: true },
		drawdown: {
			read: true,
			update: {
				verdict: function* (_changes, ctx) {
					return ctx.approve({
						steps: [
							{
								name: 'Treasury review',
								policy: 'treasury',
								no_approver: 'errors.no_treasury_team'
							}
						]
					});
				}
			}
		},
		bank_document: {
			read: true,
			update: {
				fields: [
					'extracted',
					'printed',
					'read_status',
					'read_note',
					'advice_reference',
					'advice_date',
					'doc_type',
					'drawdown',
					'bank'
				]
			}
		}
	}
});
