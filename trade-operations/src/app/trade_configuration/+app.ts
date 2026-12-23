import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.trade_configuration.title',
	description: 'app.trade_configuration.description',
	icon: 'lucide:settings',
	banner: 'app-media/configuration-resin-banner.webp',
	pages: {
		templates: { title: 'section.documents', icon: 'lucide:file-text' },
		pricing_floors: {
			title: 'section.pricing',
			icon: 'lucide:chart-no-axes-combined',
			landmarks: {
				scope: {
					scope: true,
					label: 'app.trade_configuration.guide_scope',
					model: 'pricing_floors',
					access: 'read'
				},
				book: {
					label: 'app.trade_configuration.guide_book',
					model: 'pricing_floors',
					access: 'upsert'
				},
				upload: {
					label: 'app.trade_configuration.guide_upload',
					model: 'pricing_floors',
					access: 'create',
					toolbar: 'monthly_price_book'
				}
			}
		},
		selling_limits: { title: 'section.selling_limits', icon: 'lucide:gauge' },
		commission: { title: 'section.commission', icon: 'lucide:percent' },
		logistics: { title: 'section.brand_logistics', icon: 'lucide:truck' },
		profiles: { title: 'section.profiles', icon: 'lucide:id-card' },
		reminders: { title: 'section.reminders', icon: 'lucide:bell-ring' }
	}
});
