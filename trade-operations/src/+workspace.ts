import { workspace } from '@norbital-ai/fuselage';
import { documentLanguages, workspaceCurrency } from './service/period/+service.js';
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: documentLanguages,
	currency: workspaceCurrency,
	apps: [
		'dashboard',
		'sales',
		'purchasing',
		'logistics/warehouse',
		'logistics/delivery_orders',
		'finance/invoices',
		'finance/commission',
		'finance/credit',
		'partners',
		'reports',
		'trade_configuration'
	],
	landing: { app: 'dashboard' },
	convert: { to: ['pdf'] }
});
