<script lang="ts">
	/**
	 * Files captured messages (or calendar activities) under a customer and job via `activities_file`: from the Tasks
	 * page's Messages, or one message again from its conversation. Mounted while it is open.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, Form, Picker, Sheet } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';

	let {
		ctx,
		title,
		activities,
		filed = { company: null, project_id: null, contact_id: null },
		on_close
	}: {
		ctx: PageContext<'sales'>;
		title: string;
		activities: readonly Id<'activities'>[];
		/** Where the one message is filed now. */
		filed?: {
			readonly company: Id<'companies'> | null;
			readonly project_id: Id<'projects'> | null;
			readonly contact_id: Id<'contacts'> | null;
		};
		on_close: () => void;
	} = $props();

	let pickedCompany = $state<Id<'companies'> | null | undefined>(undefined);
	const company = $derived(pickedCompany === undefined ? filed.company : pickedCompany);
	const narrowed = $derived(company === null ? {} : { where: { company_id: { eq: company } } });
</script>

<Sheet open on_open_change={(open) => !open && on_close()} {title}>
	<Form
		{ctx}
		of={{ automation: 'activities_file' }}
		values={{
			activities: [...activities],
			...(filed.company === null ? {} : { company: filed.company }),
			...(filed.project_id === null ? {} : { project: filed.project_id }),
			...(filed.contact_id === null ? {} : { contact: filed.contact_id })
		}}
		on_outcome={(outcome) => outcome.kind === 'committed' && on_close()}
	>
		{#snippet children(form)}
			<Grid minimum="compact">
				<Field {ctx} name="company">
					{#snippet editor(field)}
						<Picker
							{ctx}
							of="companies"
							id={field.id}
							value={company}
							on_change={(next) => {
								pickedCompany = next;
								field.on_change(next);
								form.set('project', null);
								form.set('contact', null);
							}}
							disabled={field.disabled}
						/>
					{/snippet}
				</Field>
				<Field {ctx} name="project">
					{#snippet editor(field)}
						<Picker
							{ctx}
							of="projects"
							id={field.id}
							value={typeof field.value === 'string' ? field.value : null}
							on_change={field.on_change}
							{...narrowed}
							disabled={field.disabled || company === null}
						/>
					{/snippet}
				</Field>
				<Field {ctx} name="contact">
					{#snippet editor(field)}
						<Picker
							{ctx}
							of="contacts"
							id={field.id}
							value={typeof field.value === 'string' ? field.value : null}
							on_change={field.on_change}
							{...narrowed}
							disabled={field.disabled || company === null}
						/>
					{/snippet}
				</Field>
			</Grid>
		{/snippet}
	</Form>
</Sheet>
