import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.events.title',
	description: 'app.events.description',
	icon: 'lucide:inbox',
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
		},
		leave: { title: 'app.leave.title', icon: 'lucide:calendar-check-2' },
		claims: { title: 'app.claims.title', icon: 'lucide:receipt-text' },
		adhoc: { title: 'app.adhoc.title', icon: 'lucide:hand-coins' },
		loans: { title: 'app.loans.title', icon: 'lucide:landmark' },
		cases: { title: 'app.cases.title', icon: 'lucide:folder-open' },
		work_events: { title: 'app.work_events.title', icon: 'lucide:cloud-sun' }
	}
});
