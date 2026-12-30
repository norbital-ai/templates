import { policy } from '@norbital-ai/fuselage';
/** Only closing automations hold ledger-writing authority; people use native run permission. */
export default policy({
	audience: 'system',
	description: 'Calculate, close and reopen month-end ledgers.',
	grants: {
		bank: { read: true },
		business_partner: { read: true },
		facility: { read: true },
		drawdown: { read: true },
		drawdown_charge: { read: true },
		fx_rate: { read: true },
		month_end: { read: true, create: {}, update: {} },
		month_end_line: { read: true }
	}
});
