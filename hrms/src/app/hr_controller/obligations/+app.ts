import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.obligations.title',
	description: 'app.obligations.description',
	icon: 'lucide:clipboard-check',
	banner: 'app-media/entities-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		obligations: {
			title: 'app.obligations.title',
			icon: 'lucide:clipboard-check',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				list: { label: 'guide.tasks', model: 'obligation', access: 'read' },
				'list:new': { label: 'guide.new_task', model: 'obligation', access: 'create' }
			}
		}
	}
});
