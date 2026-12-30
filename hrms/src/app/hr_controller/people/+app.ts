import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.people.title',
	description: 'app.people.description',
	icon: 'lucide:users',
	banner: 'app-media/people-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		people: {
			title: 'app.people.title',
			icon: 'lucide:users',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				tabs: { label: 'guide.people_views', model: 'employee_profile', access: 'read' },
				list: { label: 'guide.people', model: 'employee_profile', access: 'read' },
				'list:new': { label: 'guide.new_person', model: 'employee_profile', access: 'create' }
			}
		}
	}
});
