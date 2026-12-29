// Pure zero-runtime-dep project-to-customer ownership derivation service.

export type CustomerFiling<C extends string = string, P extends string = string> = {
	readonly company?: C | null | undefined;
	readonly project_id?: P | null | undefined;
};

/** Project-owned records follow their project customer; customer-only records retain their explicit filing. */
export function customerForProject<C extends string = string, P extends string = string>(
	after: CustomerFiling<C, P>,
	projects: readonly { readonly id: P; readonly company_id: C | null }[]
): C | null {
	return after.project_id != null
		? (projects.find((row) => row.id === after.project_id)?.company_id ?? null)
		: (after.company ?? null);
}
