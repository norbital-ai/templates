<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		create_values,
		Field,
		Form,
		RecordShell,
		use_record_controller,
		type InsertOf,
		type RecordView,
		type Value
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		accountsOf,
		latestLeft
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import { isJsonObject, type JsonObject } from '../../foundation.js';
	import { idOf } from '../../reads.js';
	import CatalogField from '../settings/catalog_field.svelte';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import ScopedPersonField from './scoped_person_field.svelte';
	import { pageDeductionCap } from '../deduction_cap.svelte.js';

	let {
		ctx,
		view,
		gridFields,
		bodyFields
	}: {
		ctx: PageContext;
		view: RecordView<'adhoc_catalog_entry'> | RecordView<'claim_catalog_entry'>;
		gridFields: readonly string[];
		bodyFields: readonly string[];
	} = $props();
	const paid = paidPeriods(ctx);
	const given = create_values<InsertOf<'adhoc_catalog_entry' | 'claim_catalog_entry'>>();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const fixedEntity = $derived(record?.entity_id ?? given.entity_id ?? null);
	// an ad hoc deduction is held to the cap the server holds it to (`capBreach`), told before the Save
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const stint = $derived(record?.employment_id ?? liveForm?.get('employment_id'));
	const day = $derived(liveForm?.get('incurred_on') ?? record?.incurred_on);
	const deductionCap = pageDeductionCap(ctx, () => {
		const entity = fixedEntity ?? liveForm?.get('entity_id');
		return {
			entity: typeof entity === 'string' ? entity : undefined,
			employment: typeof stint === 'string' ? stint : undefined,
			days: typeof day === 'string' ? [day] : []
		};
	});
	const validateDeduction = (values: Readonly<Record<string, Value>>) => {
		const code = values['catalog_code'],
			on = values['incurred_on'],
			quantity = values['quantity'],
			employment = values['employment_id'] ?? stint;
		if (
			view.model !== 'adhoc_catalog_entry' ||
			typeof code !== 'string' ||
			typeof on !== 'string' ||
			typeof employment !== 'string' ||
			(typeof quantity !== 'string' && typeof quantity !== 'number') ||
			!deductionCap.deducts(code, on)
		)
			return [];
		const breach = deductionCap.breach(
			[{ employment_id: employment, on, code, amount: quantity }],
			record === null ? [] : [String(record.id)]
		);
		return breach === undefined
			? []
			: [{ field: 'quantity', message: ctx.t('errors.deduction_cap_exceeded', breach) }];
	};

	// a new claim is offered against what the person's balance holds for it: their stint, then their one balance
	const claiming = $derived(view.model === 'claim_catalog_entry' && record === null);
	const claimant = $derived(
		!claiming || typeof stint !== 'string'
			? null
			: ctx.query({
					employment: {
						where: { id: { eq: idOf('employment', stint) } },
						fields: ['employee_id'],
						limit: 1
					}
				})
	);
	const who = $derived(claimant?.current?.employment.rows[0]?.employee_id);
	const balance = $derived(
		who == null
			? null
			: ctx.query({
					employee_balance: { where: { employee_id: { eq: who } }, fields: ['account'], limit: 1 }
				})
	);
	const accounts = $derived(accountsOf(balance?.current?.employee_balance.rows[0]?.account ?? {}));
	/** What the person has left of a capped claim row; `null` where the law sets no cap. */
	const leftOf = (row: JsonObject) =>
		claiming && isJsonObject(row.lookup) && row.lookup.annual_limit != null
			? latestLeft(accounts, 'claim', String(row.code))
			: null;
</script>

<RecordShell
	{ctx}
	of={view.model}
	mode={view.mode}
	{...record === null ? { values: given } : { id: record.id }}
>
	<Form
		{ctx}
		of={view.model}
		mode={view.mode}
		size="content"
		{...record === null ? { values: given } : { id: record.id, record }}
		validate={validateDeduction}
		confirm={paid.confirm(['incurred_on'], 'entity_id')}
	>
		{#snippet children()}
			<Stack gap="md">
				<Grid minimum="compact">
					{#if record === null && fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
					{#if record === null}<ScopedPersonField {ctx} entityId={fixedEntity} />{/if}
					<CatalogField
						{ctx}
						of={view.model === 'claim_catalog_entry' ? 'claim_catalog' : 'adhoc_catalog'}
						dated="incurred_on"
						{leftOf}
					/>
					{#each gridFields as name (name)}<Field {ctx} {name} />{/each}
				</Grid>
				{#each bodyFields as name (name)}<Field {ctx} {name} />{/each}
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
