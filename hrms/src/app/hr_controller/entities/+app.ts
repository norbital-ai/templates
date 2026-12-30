import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.hr_controller.entities_title',
	description: 'app.hr_controller.entities_description',
	icon: 'lucide:building-2',
	banner: 'app-media/entities-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		entities: {
			title: 'app.hr_controller.entities_title',
			icon: 'lucide:building-2',
			landmarks: {
				list: { label: 'guide.companies', model: 'entity', access: 'read' },
				'list:new': { label: 'guide.new_company', model: 'entity', access: 'create' }
			}
		}
	}
});
