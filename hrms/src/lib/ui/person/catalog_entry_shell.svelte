<script lang="ts">
	import type { PageContext, RecordView } from '@norbital-ai/fuselage/page';
	import {
		create_values,
		Field,
		Form,
		RecordShell,
		use_record_controller,
		type InsertOf,
		type Value
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import {
		accountsOf,
		latestLeft
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import { isJsonObject, type JsonObject } from '../../../service/foundation/+service.js';
	import { idOf } from '../../../service/reads/io.js';
	import CatalogField from '../settings/catalog_field.svelte';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import { entryCompany } from './entry_company.svelte.js';
	import ScopedPersonField from './scoped_person_field.svelte';
	import { pageDeductionCap } from '../deduction_cap.svelte.js';

	type EntryPolicies =
		'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval';
	let {
		ctx,
		view,
		gridFields,
		bodyFields
	}: {
		ctx: PageContext<EntryPolicies>;
		view:
			| RecordView<'adhoc_catalog_entry', EntryPolicies>
			| RecordView<'claim_catalog_entry', EntryPolicies>;
		gridFields: readonly string[];
		bodyFields: readonly string[];
	} = $props();
	const paid = paidPeriods(ctx);
	const given = create_values<InsertOf<'adhoc_catalog_entry' | 'claim_catalog_entry'>>();
	const record = $derived(view.mode === 'create' ? null : view.record);
	// an ad hoc deduction is held to the cap the server holds it to (`capBreach`), told before the Save
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const stint = $derived(record?.employment_id ?? liveForm?.get('employment_id'));
	const day = $derived(liveForm?.get('incurred_on') ?? record?.incurred_on);
	const company = entryCompany(ctx, () => stint);
	const deductionCap = pageDeductionCap(ctx, () => ({
		law: company.law,
		employment: typeof stint === 'string' ? stint : undefined,
		days: typeof day === 'string' ? [day] : []
	}));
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
			: ctx.query.employment({
					name: 'kiosk',
					where: { id: { eq: idOf('employment', stint) } },
					limit: 1
				})
	);
	const who = $derived(claimant?.current?.rows[0]?.employee_id);
	const balance = $derived.by(() => {
		if (who == null) return null;
		// fuselage-check:allow page-read-waterfall -- a balance is the person's and the form names a stint: only its row tells whose
		return ctx.query.employee_balance({
			name: 'row',
			where: { employee_id: { eq: who } },
			limit: 1
		});
	});
	const accounts = $derived(accountsOf(balance?.current?.rows[0]?.account ?? {}));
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
		confirm={paid.confirm(['incurred_on'], () => company.id)}
	>
		{#snippet children()}
			<Stack gap="md">
				<Grid minimum="compact">
					{#if record === null}<ScopedPersonField {ctx} entityId={company.id} />{/if}
					<CatalogField
						{ctx}
						of={view.model === 'claim_catalog_entry' ? 'claim_catalog' : 'adhoc_catalog'}
						dated="incurred_on"
						law={company.law}
						{leftOf}
					/>
					{#each gridFields as name (name)}<Field {ctx} {name} />{/each}
				</Grid>
				{#each bodyFields as name (name)}<Field {ctx} {name} />{/each}
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
