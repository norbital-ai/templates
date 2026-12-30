import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.portfolio.title',
	description: 'app.portfolio.description',
	icon: 'lucide:briefcase',
	banner: 'app-media/portfolio-banner.svg',
	policies: ['portfolio_manage', 'portfolio_read'],
	pages: {
		dashboard: {
			title: 'app.portfolio.dashboard',
			icon: 'lucide:layout-dashboard',
			landmarks: {
				latest: { label: 'app.portfolio.guide_latest', model: 'report', access: 'read' },
				run: { label: 'app.portfolio.guide_run', model: 'holding', access: 'update' }
			}
		},
		holdings: {
			title: 'app.portfolio.holdings',
			icon: 'lucide:trending-up',
			landmarks: {
				book: { label: 'app.portfolio.guide_book', model: 'holding', access: 'read' },
				'book:actions': {
					label: 'app.portfolio.guide_statement',
					model: 'holding',
					access: 'upsert'
				}
			}
		},
		reports: {
			title: 'app.portfolio.reports',
			icon: 'lucide:newspaper',
			landmarks: {
				reports: { label: 'app.portfolio.guide_reports', model: 'report', access: 'read' },
				subscribe: {
					label: 'app.portfolio.guide_subscribe',
					model: 'report_subscription',
					access: 'create'
				}
			}
		}
	}
});
