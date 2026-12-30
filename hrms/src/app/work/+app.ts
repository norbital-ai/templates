import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.work.title',
	description: 'app.work.description',
	icon: 'lucide:calendar-clock',
	banner: 'app-media/scheduling-banner.webp',
	policies: [
		'supervisor',
		'team_leader',
		'manager',
		'entity_hr_controller',
		'hr_controller',
		'hr_manager'
	],
	pages: {
		work: {
			title: 'app.work.title',
			icon: 'lucide:calendar-clock',
			landmarks: {
				company: {
					scope: true,
					label: 'guide.work_company',
					model: 'entity',
					access: 'read'
				},
				month: {
					scope: true,
					label: 'guide.work_month',
					model: 'roster_entry',
					access: 'read'
				},
				day: {
					label: 'guide.work_day',
					model: 'roster_entry',
					access: 'create'
				},
				workbook: {
					label: 'guide.work_workbook',
					model: 'roster_entry',
					access: 'read',
					toolbar: 'roster-board'
				},
				'roster-board:actions': {
					label: 'guide.work_import',
					model: 'roster_entry',
					access: 'upsert'
				}
			}
		}
	}
});
