<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { Field, Form, Input, type FieldEditor } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import ListState from '../../lib/ui/list-state.svelte';

	const settings = ctx.query({
		commercial_settings: { where: { code: { eq: 'default' } }, limit: 1 }
	});
	const rules = $derived(settings.current?.commercial_settings.rows[0]);
	/** The numbers as typed, held while they are: `30, ` is not yet a number. */
	let typed = $state<Record<string, string>>({});
	const listed = (text: string) =>
		[
			...new Set(
				text
					.split(/[,，\s]+/)
					.filter((part) => /^\d{1,4}$/.test(part))
					.map(Number)
			)
		].toSorted((a, b) => a - b);
</script>

{#snippet numbers(field: FieldEditor)}
	<Input
		id={field.id}
		inputmode="numeric"
		disabled={field.disabled}
		value={typed[field.id] ?? (Array.isArray(field.value) ? field.value.join(', ') : '')}
		oninput={(event) => {
			typed = { ...typed, [field.id]: event.currentTarget.value };
			field.on_change(listed(event.currentTarget.value));
		}}
		onblur={() => {
			typed = {};
		}}
	/>
{/snippet}

<AppShell
	description={ctx.t('settings.reminders.description')}
	icon="lucide:bell-ring"
	title={ctx.t('section.reminders')}
	variant="page"
>
	{#if rules}
		<Form {ctx} of="commercial_settings" mode="update" id={rules.id} record={rules}>
			<Stack gap="lg" class="max-w-xl pt-2">
				<Field {ctx} name="remind_days" />
				<Field {ctx} name="delivery_order_days" />
				<Field {ctx} name="stock_fresh_minutes" />
				<Field {ctx} name="overdue_days" editor={numbers} />
				<Field {ctx} name="old_stock_days" editor={numbers} />
				<Field {ctx} name="validity_months" />
			</Stack>
		</Form>
	{:else}
		<ListState
			{ctx}
			failure={settings.error?.message ?? null}
			loading={settings.loading}
			title={ctx.t('dashboard.unavailable')}
		/>
	{/if}
</AppShell>
