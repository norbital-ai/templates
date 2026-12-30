import { app } from '@norbital-ai/fuselage';
/** One relationship directory and one work queue, led by the calendar. */
export default app({
	banner: 'app-media/crm.webp',
	title: 'app.crm.title',
	description: 'app.crm.description',
	icon: 'lucide:contact-round',
	policies: ['sales'],
	pages: {
		dashboard: {
			title: 'dashboard.title',
			icon: 'lucide:calendar-days',
			landmarks: {
				calendar: { label: 'app.crm.guide_calendar', model: 'calendar_entries', access: 'read' }
			}
		},
		companies: {
			title: 'companies.title',
			icon: 'lucide:building-2',
			landmarks: {
				companies: { label: 'app.crm.guide_companies', model: 'companies', access: 'read' },
				'companies:new': {
					label: 'app.crm.guide_new_company',
					model: 'companies',
					access: 'create'
				},
				'companies:actions': {
					label: 'app.crm.guide_company_actions',
					model: 'companies',
					access: 'update',
					toolbar: 'companies'
				}
			}
		},
		tasks: {
			title: 'tasks.title',
			icon: 'lucide:list-checks',
			landmarks: {
				tasks: { label: 'app.crm.guide_tasks', model: 'tasks', access: 'read' },
				'tasks:new': { label: 'app.crm.guide_new_task', model: 'tasks', access: 'create' }
			}
		}
	}
});
