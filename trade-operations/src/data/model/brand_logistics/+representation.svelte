<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Field,
		Form,
		Picker,
		RecordShell,
		Section,
		type FieldEditor,
		type FormState,
		type RecordView
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';

	let {
		view,
		ctx
	}: {
		view: RecordView<'brand_logistics'>;
		ctx: PageContext;
	} = $props();

	const teamsRead = ctx.query({
		sys_team: { where: { policies: { has: 'logistics' } }, fields: ['id'], limit: 100 }
	});
	const logisticsTeamIds = $derived(teamsRead.current?.sys_team.rows.map((team) => team.id) ?? []);
</script>

{#snippet logisticsPicker(form: FormState, field: FieldEditor)}
	<Picker
		{ctx}
		of="sys_user"
		id={field.id}
		value={form.id<'sys_user'>('logistics_handler')}
		where={logisticsTeamIds.length > 0
			? { active: { eq: true }, team: { in: logisticsTeamIds } }
			: { active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={field.on_change}
	/>
{/snippet}

<RecordShell
	{ctx}
	of="brand_logistics"
	mode={view.mode}
	{...view.mode === 'create' ? { values: view.values } : { id: view.record.id }}
>
	<Form
		{ctx}
		of="brand_logistics"
		mode={view.mode}
		{...view.mode === 'create'
			? { values: view.values }
			: { id: view.record.id, record: view.record }}
	>
		{#snippet children(form)}
			<Section first name="brand_logistics">
				<Grid gap="md" minimum="compact">
					<Field {ctx} name="brand" />
					<Field {ctx} name="logistics_handler">
						{#snippet editor(field)}{@render logisticsPicker(form, field)}{/snippet}
					</Field>
					<Field {ctx} name="notes" wide />
				</Grid>
			</Section>
		{/snippet}
	</Form>
</RecordShell>
