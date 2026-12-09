import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.hr_employee.title',
	description: 'app.hr_employee.description',
	icon: 'lucide:user-round',
	banner: 'app-media/hr_employee-banner.webp',
	pages: {
		self_service: {
			title: 'app.hr_employee.title',
			icon: 'lucide:user-round',
			landmarks: {
				calendar: { label: 'guide.my_calendar', model: 'roster_entry', access: 'read' },
				tabs: { label: 'guide.my_sections', model: 'leave_catalog_entry', access: 'read' },
				face: { label: 'guide.my_face', model: 'employee_profile', access: 'update' }
			}
		}
	}
});
