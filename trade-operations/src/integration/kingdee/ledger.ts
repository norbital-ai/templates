// The workspace's Kingdee ledgers as its pages, orders and checks read them: each a `sys_integration` row.
import type { Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { kingdeeWriteTarget } from './configuration.js';

/** Every ledger. An answer too long to hold them all fails instead of leaving one out. */
export const ledgersRead = {
	name: 'default',
	where: { integration: { eq: 'kingdee' } }
} as const;

type Ledger = Pick<Row<'sys_integration'>, 'state' | 'status'>;

/** Why an order cannot go to this ledger now, in the reader's words; null while it is connected. */
export function ledgerBlocked(
	ctx: Pick<PageContext, 't'>,
	ledger: Ledger | null | undefined
): string | null {
	switch (ledger?.state) {
		case 'connected':
			return null;
		case 'error':
			return ledger?.status?.error ?? ctx.t('component.kingdee_connection_error_sync');
		case 'unpaired':
		case 'paused':
			return ctx.t('component.kingdee_off_sync');
		case undefined:
			return ctx.t('component.kingdee_not_configured_sync');
	}
}

/** Whether an approved release goes to this ledger by itself, not by a person in Kingdee. */
export const writesCredit = (
	configuration: Extract<
		Row<'sys_integration'>,
		{ readonly integration: 'kingdee' }
	>['configuration']
): boolean =>
	configuration.directWriteCreditLimit === true &&
	configuration.baseCurrency === 'CNY' &&
	kingdeeWriteTarget(configuration) !== null;

/** The Kingdee feeds whose figures a page judges for freshness. */
export const feeds = {
	stock: 'stock_snapshots.sync.kingdee',
	days: 'stock_balance_history.sync.days',
	commitments: 'source_stock_commitments.sync.kingdee',
	lotCosts: 'source_lot_costs.sync.kingdee',
	credit: 'credit_snapshots.sync.kingdee',
	orders: 'orders.sync.kingdee',
	orderLines: 'order_lines.sync.kingdee'
} as const;

/** Only a completed read confirms a feed. A connection, a clock tick or a failure cannot confirm it. */
export const confirmedAt = (
	{ state, status }: Ledger,
	feed: (typeof feeds)[keyof typeof feeds]
): string | null => (state === 'connected' ? (status?.observed?.[feed] ?? null) : null);
