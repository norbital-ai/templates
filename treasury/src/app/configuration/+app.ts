import { app } from '@norbital-ai/fuselage';
/** Reusable bank, partner, facility and exchange-rate configuration, separate from daily work. */
export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:settings',
	banner: 'app-media/configuration.webp',
	policies: ['treasury', 'finance', 'viewer'],
	pages: {
		banks: { title: 'app.configuration.banks', icon: 'lucide:landmark' },
		facilities: {
			title: 'app.configuration.facilities',
			icon: 'lucide:gauge',
			landmarks: {
				limits: { label: 'app.configuration.guide_limits', model: 'facility', access: 'read' },
				'limits:new': {
					label: 'app.configuration.guide_limit_new',
					model: 'facility',
					access: 'create'
				}
			}
		},
		partners: { title: 'app.configuration.partners', icon: 'lucide:contact-round' },
		fx_rates: {
			title: 'app.configuration.fx_rates',
			icon: 'lucide:arrow-left-right',
			landmarks: {
				rates: { label: 'app.configuration.guide_rates', model: 'fx_rate', access: 'read' },
				'rates:actions': {
					label: 'app.configuration.guide_rate_new',
					model: 'fx_rate',
					access: 'create'
				}
			}
		}
	}
});
