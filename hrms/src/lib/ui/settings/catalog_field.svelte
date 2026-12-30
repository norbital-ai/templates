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
	import type { JsonObject } from '../../../service/foundation/+service.js';
	import { idOf } from '../../../service/reads/io.js';
	import { pageLaws } from '../law.svelte.js';

	/** An entry's catalogue field: the codes of its company's law, as in force on the entry's date. */
	let {
		ctx,
		of,
		dated,
		law,
		leftOf = () => null
	}: {
		ctx: PageContext<
			'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
		>;
		of:
			| 'adhoc_catalog'
			| 'claim_catalog'
			| 'leave_catalog'
			| 'loan_catalog'
			| 'work_event_catalog'
			| 'workplace_case_catalog';
		/** The form field holding the entry's date; without one the law is today's. */
		dated?: string;
		/** The code of the law it is offered from; without one, that of the company the form names. */
		law?: string | undefined;
		/** What is left of a row, shown beside it (`null`: no cap); a row with nothing left is not offered. */
		leftOf?: (row: JsonObject) => number | null;
	} = $props();
	const amounts = $derived(new Intl.NumberFormat(ctx.locale));
	const clock = ctx.clock('day');
	const form = use_form();
	const entity = $derived(form?.get('entity_id'));
	const company = $derived(
		typeof entity === 'string'
			? ctx.query.entity({
					name: 'self_service',
					where: { id: { eq: idOf('entity', entity) } },
					limit: 1
				})
			: null
	);
	const code = $derived(law ?? company?.current?.rows[0]?.settings_code);
	// fuselage-check:allow page-read-waterfall -- the law is the one the chosen company's row names
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	const day = $derived.by(() => {
		const on = dated === undefined ? undefined : form?.get(dated);
		return typeof on === 'string' ? on : String(clock.today);
	});
	const options = $derived(
		(laws.on(code, day)?.rows[of] ?? [])
			.flatMap((row) => {
				const left = leftOf(row);
				if (left !== null && left <= 0) return [];
				return [
					{
						value: String(row.code),
						label: enum_text(String(row.code)),
						...(typeof row.description === 'string' ? { description: row.description } : {}),
						...(left === null
							? {}
							: { suffix: ctx.t('claim.left', { amount: amounts.format(left) }) })
					}
				];
			})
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
