import type { PageContext } from '@norbital-ai/fuselage/page';
import { changeOf, lawWrites, standingChanges } from '../../../service/law_fold/+service.js';

type LawChainCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

/** One law's changes, live: every row, whether or not its finding stands. */
export const lawChain = (ctx: LawChainCtx, code: string) =>
	ctx.query.jurisdiction_change({
		name: 'default',
		where: { jurisdiction_code: { eq: code } },
		limit: 10000
	});
export type LawChange = NonNullable<ReturnType<typeof lawChain>['current']>['rows'][number];

export { changeOf, lawWrites, standingChanges };
