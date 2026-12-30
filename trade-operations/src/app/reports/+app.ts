import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.reports',
	description: 'app.reports.description',
	icon: 'lucide:chart-column',
	banner: 'app-media/analysis-resin-banner.webp',
	policies: ['manager', 'finance'],
	pages: { overview: { title: 'component.reports', icon: 'lucide:chart-column' } }
});
