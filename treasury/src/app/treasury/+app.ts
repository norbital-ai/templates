import { app } from '@norbital-ai/fuselage';
/** Financing, evidence, decisions and reporting. */
export default app({
	title: 'app.treasury.title',
	description: 'app.treasury.description',
	icon: 'lucide:landmark',
	banner: 'app-media/treasury.webp',
	policies: ['treasury', 'finance', 'viewer'],
	pages: {
		dashboard: {
			title: 'app.treasury.dashboard',
			icon: 'lucide:layout-dashboard',
			landmarks: {
				attention: { label: 'app.treasury.guide_attention', model: 'drawdown', access: 'read' }
			}
		},
		drawdowns: {
			title: 'app.treasury.drawdowns',
			icon: 'lucide:hand-coins',
			landmarks: {
				lines: { label: 'app.treasury.guide_lines', model: 'drawdown', access: 'read' },
				'lines:new': { label: 'app.treasury.guide_line_new', model: 'drawdown', access: 'create' },
				tabs: { label: 'app.treasury.guide_advices', model: 'bank_document', access: 'read' }
			}
		},
		costs: {
			title: 'app.treasury.costs',
			icon: 'lucide:percent',
			landmarks: {
				invoice: {
					scope: true,
					label: 'app.treasury.guide_invoice',
					model: 'drawdown',
					access: 'read'
				},
				allocate: { label: 'app.treasury.guide_allocate', model: 'drawdown', access: 'update' }
			}
		},
		month_end: {
			title: 'app.treasury.month_end',
			icon: 'lucide:calendar-check',
			landmarks: {
				month: {
					scope: true,
					label: 'app.treasury.guide_month',
					model: 'month_end',
					access: 'read'
				},
				lock: { label: 'app.treasury.guide_lock', model: 'month_end', access: 'update' }
			}
		}
	}
});
