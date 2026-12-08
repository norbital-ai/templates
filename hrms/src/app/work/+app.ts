import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.work.title',
	description: 'app.work.description',
	icon: 'lucide:calendar-clock',
	banner: 'app-media/scheduling-banner.webp',
	pages: {
		work: {
			title: 'app.work.title',
			icon: 'lucide:calendar-clock',
			landmarks: {
				company: {
					scope: true,
					label: 'Choose the company for attendance',
					model: 'entity',
					access: 'read'
				},
				month: {
					scope: true,
					label: 'Choose the attendance month',
					model: 'roster_entry',
					access: 'read'
				},
				day: {
					label: 'Record attendance in an available employee/day cell',
					model: 'roster_entry',
					access: 'create'
				},
				workbook: {
					label: 'Download attendance workbook',
					model: 'roster_entry',
					access: 'read',
					toolbar: 'roster-board'
				},
				import: {
					label: 'Import attendance spreadsheet',
					model: 'roster_entry',
					access: 'upsert',
					toolbar: 'roster-board'
				}
			}
		}
	}
});
