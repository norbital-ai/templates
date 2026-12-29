// The workspace's Kingdee ledgers as its pages, orders and checks read them: each a `sys_integration` row.
import type { Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { confirmedAt, feeds, ledgersRead } from '../../service/stock_availability/+service.js';
import { kingdeeWriteTarget } from './configuration.js';

export { confirmedAt, feeds, ledgersRead };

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
