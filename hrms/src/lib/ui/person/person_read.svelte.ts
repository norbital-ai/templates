import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';

/**
 * A person's stints with their dated rows, and their dependants, live: what the profile's tabs show. Call during
 * component initialisation.
 */
type PersonReadCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function personRead(
	ctx: Pick<PersonReadCtx, 'query'>,
	person: () => Id<'employee_profile'> | null
) {
	const id = $derived(person());
	const employment = $derived(
		id === null
			? null
			: ctx.query.employment({
					name: 'person',
					where: { employee_id: { eq: id } },
					limit: 1000
				})
	);
	const dependant = $derived(
		id === null
			? null
			: ctx.query.dependant({ name: 'row', where: { employee_id: { eq: id } }, limit: 1000 })
	);
	// a company as everyone may read it: an employee opens their own profile too
	const entity = $derived(
		id === null
			? null
			: ctx.query.entity({ name: 'self_service', order_by: { name: 'asc' }, limit: 1000 })
	);
	const companies = $derived(entity?.current?.rows ?? []);
	/** Newest first. */
	const stints = $derived(
		(employment?.current?.rows ?? []).toSorted((left, right) =>
			right.effective_range.from.localeCompare(left.effective_range.from)
		)
	);
	return {
		get loading() {
			return [employment, dependant, entity].some((read) => read?.loading === true);
		},
		get stints() {
			return stints;
		},
		get dependants() {
			return dependant?.current?.rows ?? [];
		},
		/** Every company, by name: a stint's own, and where a person may be hired or moved. */
		get companies() {
			return companies;
		},
		company: (id: unknown) => companies.find((row) => row.id === id)
	};
}
export type PersonRead = ReturnType<typeof personRead>;
export type StintRow = PersonRead['stints'][number];
