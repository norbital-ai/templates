import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';

/** The entity last chosen on any HR page: moving between Payroll runs, Compliance and the rest keeps it. */
let chosen = $state<Id<'entity'> | null>(null);
export const chosenCompanyId = (): Id<'entity'> | null => chosen;

/** The most legal entities a picker lists. */
const LISTED = 1000;

/**
 * The legal entity an HR Controller page is scoped to: the workspace's entities, the chosen one (shared by every page
 * that calls this), or the first by name. `error` says why the list cannot be trusted: its read failed, or it holds more
 * entities than a picker lists. Call during component initialisation.
 */
type CompanyPageCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;
type CompanySource =
	| Pick<CompanyPageCtx, 'query' | 't'>
	| {
			readonly t: PageContext['t'];
			readonly query: () => Pick<CompanyPageCtx, 'query'>['query'] | null;
	  };

export function companyScope(ctx: CompanySource) {
	const entities = $derived.by(() => {
		const query = typeof ctx.query === 'function' ? ctx.query() : ctx.query;
		return query === null
			? null
			: query.entity({
					name: 'row',
					order_by: { name: 'asc' },
					limit: LISTED
				});
	});
	const list = $derived(entities?.current?.rows ?? []);
	const company = $derived(list.find((row) => row.id === chosen) ?? list[0] ?? null);
	return {
		get entities() {
			return list;
		},
		/** The companies have not been read yet: nothing can be said of there being none. */
		get unknown() {
			return entities !== null && entities.current === undefined;
		},
		get error(): string | null {
			if (entities?.error != null) return entities.error.message;
			return entities?.current?.next != null
				? ctx.t('component.legal_entities_cut', { count: LISTED })
				: null;
		},
		get company() {
			return company;
		},
		get id() {
			return company?.id ?? null;
		},
		select(id: Id<'entity'>) {
			chosen = id;
		}
	};
}
export type CompanyScope = ReturnType<typeof companyScope>;
