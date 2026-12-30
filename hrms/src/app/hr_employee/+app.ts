import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.hr_employee.title',
	description: 'app.hr_employee.description',
	icon: 'lucide:user-round',
	banner: 'app-media/hr_employee-banner.webp',
	policies: [
		'employee',
		'requester',
		'supervisor',
		'team_leader',
		'manager',
		'entity_hr_controller',
		'hr_controller',
		'hr_manager'
	],
	pages: {
		self_service: {
			title: 'app.hr_employee.title',
			icon: 'lucide:user-round',
			landmarks: {
				face: { label: 'guide.my_face', model: 'employee_profile', access: 'update' }
			}
		}
	}
});
