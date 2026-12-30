import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';

/**
 * A company's stints by their employee number and the person's name, for a list that names a stint: a reference
 * shows what it points at, never its id. Call during component initialisation.
 */
type StintNamesCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function stintNames(
	ctx: Pick<StintNamesCtx, 'query'>,
	/** The company whose stints are named; `'all'` for a list across companies; `null` reads nothing. */
	company: () => Id<'entity'> | 'all' | null
) {
	const read = $derived.by(() => {
		const id = company();
		return id === null
			? null
			: ctx.query.employment({
					name: 'names',
					...(id === 'all' ? {} : { where: { entity_id: { eq: id } } }),
					limit: 10000,
					omit: ['terms', 'entity_id']
				});
	});
	const names = $derived(
		new Map(
			(read?.current?.rows ?? []).map((row) => [
				String(row.id),
				[row.employee_number, row.employee_id?.name].filter((part) => part).join(' · ')
			])
		)
	);
	return {
		/** A stint's label, from the stint or its id; empty while the names load. */
		of: (stint: unknown): string =>
			names.get(
				stint !== null && typeof stint === 'object' && 'id' in stint
					? String(stint.id)
					: String(stint)
			) ?? ''
	};
}
