<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Combobox,
		Field,
		enum_text,
		use_form,
		type FieldEditor,
		type FieldView
	} from '@norbital-ai/ui';
	import { idOf } from '../../reads.js';
	import { pageLaws } from '../law.svelte.js';

	/** An entry's catalogue field: the codes of its company's law, as in force on the entry's date. */
	let {
		ctx,
		of,
		dated
	}: {
		ctx: PageContext;
		of:
			| 'adhoc_catalog'
			| 'claim_catalog'
			| 'leave_catalog'
			| 'loan_catalog'
			| 'work_event_catalog'
			| 'workplace_case_catalog';
		/** The form field holding the entry's date; without one the law is today's. */
		dated?: string;
	} = $props();
	const clock = ctx.clock('day');
	const form = use_form();
	const entity = $derived(form?.get('entity_id'));
	const employment = $derived(form?.get('employment_id'));
	const company = $derived(
		typeof entity === 'string'
			? ctx.query({
					entity: {
						output: 'self_service',
						where: { id: { eq: idOf('entity', entity) } },
						fields: ['settings_code'],
						limit: 1
					}
				})
			: typeof employment === 'string'
				? ctx.query({
						entity: {
							where: {
								employment: { some: { id: { eq: idOf('employment', employment) } } }
							},
							fields: ['settings_code'],
							limit: 1
						}
					})
				: null
	);
	const code = $derived(company?.current?.entity.rows[0]?.settings_code);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	const day = $derived.by(() => {
		const on = dated === undefined ? undefined : form?.get(dated);
		return typeof on === 'string' ? on : String(clock.today);
	});
	const options = $derived(
		(laws.on(code, day)?.rows[of] ?? [])
			.map((row) => ({
				value: String(row.code),
				label: enum_text(String(row.code)),
				...(typeof row.description === 'string' ? { description: row.description } : {})
			}))
			.toSorted((one, other) => one.label.localeCompare(other.label))
	);
</script>

{#snippet picker(field: FieldEditor | FieldView)}
	{@const value = typeof field.value === 'string' ? field.value : null}
	<Combobox
		id={field.id}
		{value}
		{options}
		{...value === null ? {} : { display: enum_text(value) }}
		readonly={!('on_change' in field)}
		disabled={'disabled' in field && field.disabled}
		invalid={'error' in field && field.error !== undefined}
		status={laws.loading ? 'loading' : 'idle'}
		on_change={(next) => {
			if ('on_change' in field) field.on_change(next);
		}}
	/>
{/snippet}

<Field {ctx} name="catalog_code" editor={picker} view={picker} />
