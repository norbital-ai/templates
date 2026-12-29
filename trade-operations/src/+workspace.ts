import { workspace } from '@norbital-ai/fuselage';
import { documentLanguages, workspaceCurrency } from './service/period/+service.js';
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: documentLanguages,
	currency: workspaceCurrency,
	convert: { to: ['pdf'] }
});
