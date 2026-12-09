import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.hr_controller.entities_title',
	description: 'app.hr_controller.entities_description',
	icon: 'lucide:building-2',
	banner: 'app-media/entities-banner.webp',
	pages: {
		entities: {
			title: 'app.hr_controller.entities_title',
			icon: 'lucide:building-2',
			landmarks: {
				list: { label: 'guide.companies', model: 'entity', access: 'read' },
				'list:new': { label: 'guide.new_company', model: 'entity', access: 'create' },
				'list:actions': { label: 'guide.import_companies', model: 'entity', access: 'create' }
			}
		}
	}
});
