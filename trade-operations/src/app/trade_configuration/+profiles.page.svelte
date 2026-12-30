<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';
	import { Schema } from 'effect';

	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'profiles'> } = $props();
	const Handled = Schema.Array(Schema.Struct({ brand: Schema.Struct({ name: Schema.String }) }));
	const namesOf = (value: unknown) =>
		value === undefined
			? []
			: Schema.decodeUnknownSync(Handled)(value).map(({ brand }) => brand.name);
</script>

{#snippet brandsCell({ value }: { value: unknown })}
	{namesOf(value).join(', ')}
{/snippet}

<AppShell
	icon="lucide:id-card"
	title={ctx.t('section.profiles')}
	description={ctx.t('settings.profiles.description')}
>
	<Table
		{ctx}
		of="user_profiles"
		toolbar={{ title: ctx.t('section.profiles') }}
		order_by="user_id"
		include={{ brands: { fields: ['brand'] }, 'brands.brand': { fields: ['name'] } }}
		columns={[
			'user_id',
			{ field: 'brands', label: ctx.t('component.profile_brands'), width: 280, cell: brandsCell },
			'kingdee_employee_id',
			'kingdee_department_id',
			'kingdee_biller_id',
			'notes'
		]}
	/>
</AppShell>
