import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.trade_configuration.title',
	description: 'app.trade_configuration.description',
	icon: 'lucide:settings',
	banner: 'app-media/configuration-resin-banner.webp',
	policies: ['configuration'],
	pages: {
		templates: { title: 'section.documents', icon: 'lucide:file-text' },
		pricing_floors: {
			title: 'section.pricing',
			icon: 'lucide:package',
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
		profiles: { title: 'section.profiles', icon: 'lucide:id-card' },
		settlements: { title: 'section.settlements', icon: 'lucide:landmark' },
		carriers: { title: 'section.carriers', icon: 'lucide:truck' },
		reminders: { title: 'section.reminders', icon: 'lucide:bell-ring' }
	}
});
