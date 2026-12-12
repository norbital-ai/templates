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
	<Section first name="profile" icon="lucide:id-card" title={ctx.t('section.profile')}>
		<Grid gap="md" minimum="compact">
			<Field
				{ctx}
				name="user_id"
				readonly={view.mode !== 'create' || preset.user_id !== undefined}
			/>
			<Field {ctx} name="name" />
			<Field {ctx} name="phone" />
			<Field {ctx} name="notes" wide />
		</Grid>
	</Section>
	<Section name="kingdee_bindings" icon="lucide:link" title={ctx.t('section.kingdee_profile')}>
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="kingdee_employee_id" readonly={!manageBindings} />
			<Field {ctx} name="kingdee_department_id" readonly={!manageBindings} />
			<Field {ctx} name="kingdee_biller_id" readonly={!manageBindings} />
			<Field {ctx} name="kingdee_customer_id" readonly={!manageBindings} />
		</Grid>
	</Section>
</RecordForm>
