import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.dashboard.title',
	description: 'app.dashboard.description',
	icon: 'lucide:layout-dashboard',
	banner: 'app-media/entities-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		dashboard: {
			title: 'app.dashboard.title',
			icon: 'lucide:layout-dashboard',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				tabs: { label: 'guide.waiting', model: 'payroll_run', access: 'read' },
				list: { label: 'guide.waiting_list', model: 'payroll_run', access: 'read' }
			}
		}
	}
});
