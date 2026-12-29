import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.invoices.title',
	description: 'app.invoices.description',
	icon: 'lucide:receipt-text',
	banner: 'app-media/analysis-resin-banner.webp',
	pages: { invoices: { title: 'app.invoices.title', icon: 'lucide:receipt-text' } }
});
