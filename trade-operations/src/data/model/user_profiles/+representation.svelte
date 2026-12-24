<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Field,
		RecordForm,
		Section,
		create_values,
		type InsertOf,
		type RecordView
	} from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import BrandsField from './brands-field.svelte';

	let {
		view,
		ctx
	}: {
		view: RecordView<'user_profiles'>;
		ctx: PageContext;
	} = $props();
	// a create opened for a member (their own profile) keeps that member
	const preset = create_values<InsertOf<'user_profiles'>>();
	const manageBindings = $derived(
		ctx.actor?.kind === 'member' &&
			(ctx.actor.admin ||
				ctx.policies.includes('manager') ||
				ctx.policies.includes('configuration'))
	);
</script>

<RecordForm {ctx} {view}>
	{#snippet children(form)}
		<Section first name="profile">
			<Grid gap="md" minimum="compact">
				<Field
					{ctx}
					name="user_id"
					readonly={view.mode !== 'create' || preset.user_id !== undefined}
				/>
				<Field {ctx} name="kingdee_employee_id" readonly={!manageBindings} />
				<Field {ctx} name="kingdee_department_id" readonly={!manageBindings} />
				<Field {ctx} name="kingdee_biller_id" readonly={!manageBindings} />
				<BrandsField
					{ctx}
					{form}
					profile={view.mode === 'create' ? null : view.record.id}
					readonly={!manageBindings}
				/>
				<Field {ctx} name="notes" wide />
			</Grid>
		</Section>
	{/snippet}
</RecordForm>
