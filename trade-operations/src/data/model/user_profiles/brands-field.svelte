<script lang="ts">
	// The brands a member handles, chosen from Kingdee's list and saved with their profile
	import { Schema } from 'effect';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, FieldControl, type FormState } from '@norbital-ai/ui';

	let {
		ctx,
		form,
		profile,
		readonly
	}: {
		ctx: PageContext;
		form: FormState;
		profile: Id<'user_profiles'> | null;
		readonly: boolean;
	} = $props();
	const isBrand = Schema.is(id_of('brands'));
	const listed = ctx.query({
		// fuselage-check:allow page-read-limit -- Kingdee's whole brand list, a short master list a person picks from
		brands: { fields: ['name', 'active'], order_by: { name: 'asc' }, limit: 1000 }
	});
	const stored = $derived(
		profile
			? ctx.query({
					brand_assignments: {
						where: { profile: { eq: profile } },
						fields: ['brand', 'revision'],
						// fuselage-check:allow page-read-limit -- one member's brands: at most every brand there is
						limit: 1000
					}
				})
			: null
	);
	const kept = $derived(stored?.current?.brand_assignments.rows ?? []);
	const queued = $derived(form.children['brands'] ?? []);
	const chosen = $derived.by(() => {
		const removed = new Set(
			queued.flatMap((operation) => (operation.action === 'delete' ? [operation.id] : []))
		);
		const added = queued.flatMap((operation) =>
			operation.action === 'create' && isBrand(operation.values['brand'])
				? [operation.values['brand']]
				: []
		);
		return [...kept.filter(({ id }) => !removed.has(id)).map(({ brand }) => brand), ...added];
	});
	const options = $derived(
		(listed.current?.brands.rows ?? [])
			.filter(({ id, active }) => active || chosen.includes(id))
			.map(({ id, name }) => ({ value: id, label: name }))
	);
	const choose = (next: readonly Id<'brands'>[]) =>
		form.queue_children('brands', [
			...kept
				.filter(({ brand }) => !next.includes(brand))
				.map(({ id, revision }) => ({ action: 'delete' as const, id, revision })),
			...next
				.filter((brand) => !kept.some((row) => row.brand === brand))
				.map((brand) => ({ action: 'create' as const, values: { brand } }))
		]);
	const failure = $derived(listed.error ?? stored?.error);
</script>

<FieldControl
	id="profile-brands"
	label={ctx.t('component.profile_brands')}
	help={ctx.t('component.profile_brands_help')}
	{...failure ? { error: failure.message } : {}}
	dirty={queued.length > 0}
	{readonly}
	wide
>
	<Combobox
		id="profile-brands"
		multiple
		{options}
		value={chosen}
		disabled={readonly || !listed.current || (profile !== null && !stored?.current)}
		placeholder={ctx.t('component.profile_brands_none')}
		on_change={choose}
	/>
</FieldControl>
