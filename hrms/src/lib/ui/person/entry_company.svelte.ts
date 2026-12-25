import type { PageContext } from '@norbital-ai/fuselage/page';
import { idOf } from '../../reads.js';
import { companyScope } from '../scopes/company_scope.svelte.js';

/**
 * The company an entry's form works in: its stint's, or the page's while no one is named. None while the stint's is
 * read. Call during component initialisation.
 */
export function entryCompany(ctx: Pick<PageContext, 'query' | 't'>, stint: () => unknown) {
	const scope = companyScope(ctx);
	const named = $derived(stint());
	const read = $derived(
		typeof named !== 'string'
			? null
			: ctx.query({
					entity: {
						where: { employment: { some: { id: { eq: idOf('employment', named) } } } },
						fields: ['settings_code'],
						limit: 1
					}
				})
	);
	const company = $derived(read === null ? scope.company : read.current?.entity.rows[0]);
	return {
		get id() {
			return company?.id ?? null;
		},
		/** The code of the law it follows. */
		get law() {
			return company?.settings_code;
		}
	};
}
