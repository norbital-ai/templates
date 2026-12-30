import type { PageContext } from '@norbital-ai/fuselage/page';
import { idOf } from '../../../service/reads/io.js';
import { companyScope } from '../scopes/company_scope.svelte.js';

/**
 * The company an entry's form works in: its stint's, or the page's while no one is named. None while the stint's is
 * read. Call during component initialisation.
 */
type EntryCompanyCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function entryCompany(ctx: Pick<EntryCompanyCtx, 'query' | 't'>, stint: () => unknown) {
	const scope = companyScope(ctx);
	const named = $derived(stint());
	const read = $derived(
		typeof named !== 'string'
			? null
			: ctx.query.entity({
					name: 'default',
					where: { employment: { some: { id: { eq: idOf('employment', named) } } } },
					limit: 1,
					omit: ['changes', 'hr_controllers', 'pay_groups', 'shift_definition', 'employment']
				})
	);
	const company = $derived(read === null ? scope.company : read.current?.rows[0]);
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
