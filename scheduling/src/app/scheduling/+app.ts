import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.scheduling.title',
	description: 'app.scheduling.description',
	icon: 'lucide:calendar-range',
	banner: 'app-media/scheduling-banner.webp',
	policies: ['operations'],
	pages: {
		schedule: {
			title: 'app.scheduling.tab_schedule',
			icon: 'lucide:kanban',
			landmarks: {
				day: {
					scope: true,
					label: 'app.scheduling.guide_day',
					model: 'appointments',
					access: 'read'
				},
				views: { label: 'app.scheduling.guide_views', model: 'appointments', access: 'read' },
				board: { label: 'app.scheduling.guide_board', model: 'appointments', access: 'update' },
				new_booking: {
					label: 'app.scheduling.guide_new_booking',
					model: 'bookings',
					access: 'create'
				}
			}
		},
		bookings: {
			title: 'app.scheduling.tab_bookings',
			icon: 'lucide:calendar-plus',
			landmarks: {
				bookings: { label: 'app.scheduling.guide_bookings', model: 'bookings', access: 'read' }
			}
		},
		customers: {
			title: 'app.scheduling.tab_customers',
			icon: 'lucide:contact',
			landmarks: {
				customers: { label: 'app.scheduling.guide_customers', model: 'customers', access: 'read' },
				'customers:new': {
					label: 'app.scheduling.guide_new_customer',
					model: 'customers',
					access: 'create'
				}
			}
		}
	}
});
