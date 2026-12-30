import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.settings.header_title',
	description: 'app.settings.header_description',
	icon: 'lucide:settings-2',
	banner: 'app-media/settings-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		settings: {
			title: 'app.settings.header_title',
			icon: 'lucide:settings-2',
			landmarks: {
				jurisdiction: {
					scope: true,
					label: 'guide.jurisdiction',
					model: 'jurisdiction',
					access: 'read'
				},
				day: { scope: true, label: 'guide.law_day', model: 'jurisdiction', access: 'read' },
				tabs: { label: 'guide.law_sections', model: 'jurisdiction', access: 'read' }
			}
		}
	}
});
