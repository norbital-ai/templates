<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'reminders'> } = $props();
	import { Combobox, Field, Form, type FieldEditor } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import ListState from '../../lib/ui/list-state.svelte';
	import SettingRow from '../../lib/ui/setting-row.svelte';
	import { choiceLabel } from '../../lib/reminder-labels.js';
	import {
		choiceKey,
		choiceOf,
		isReminderField,
		reminderChoice,
		reminderChoices,
		type ReminderField
	} from '../../service/reminders/+service.js';

	const settings = ctx.query.commercial_settings({
		name: 'default',
		where: { code: { eq: 'default' } },
		limit: 1
	});
	const rules = $derived(settings.current?.rows[0]);
</script>

<!-- every setting is a list to pick from: nothing here is typed -->
{#snippet choice(field: FieldEditor)}
	{#if isReminderField(field.name)}
		{@const name = field.name}
		{@const current = reminderChoice(name, field.value)}
		<Combobox
			id={field.id}
			searchable={false}
			disabled={field.disabled}
			invalid={field.error !== undefined}
			options={reminderChoices(name, current).map((option) => ({
				value: choiceKey(option),
				label: choiceLabel(name, option, ctx.locale, ctx.t)
			}))}
			value={current === undefined ? null : choiceKey(current)}
			on_change={(next) => {
				if (next !== null) field.on_change(choiceOf(name, next));
			}}
		/>
	{/if}
{/snippet}
{#snippet rows(names: readonly ReminderField[])}
	<div class="divide-y divide-border/60">
		{#each names as name (name)}
			{@const title = ctx.t(`models.commercial_settings.fields.${name}`)}
			<SettingRow {title} hint={ctx.t(`models.commercial_settings.help.${name}`)} wide>
				<Field {ctx} {name} label={title} dense editor={choice} />
			</SettingRow>
		{/each}
	</div>
{/snippet}

<AppShell
	description={ctx.t('settings.reminders.description')}
	icon="lucide:bell-ring"
	title={ctx.t('section.reminders')}
	variant="page"
>
	{#if rules}
		<Form {ctx} of="commercial_settings" mode="update" id={rules.id} record={rules}>
			<Stack gap="lg" class="@container pt-2">
				<section>
					<h4 class="text-overline">{ctx.t('settings.reminders.morning')}</h4>
					<p class="text-meta">{ctx.t('settings.reminders.morning.hint')}</p>
					{@render rows([
						'remind_days',
						'delivery_order_days',
						'unfulfilled_so_days',
						'unfulfilled_po_days',
						'reservation_release_days',
						'prepayment_days',
						'overdue_days',
						'old_stock_days'
					])}
				</section>
				<section>
					<h4 class="text-overline">{ctx.t('settings.reminders.figures')}</h4>
					{@render rows(['stock_fresh_minutes', 'validity_months'])}
					<div class="border-t border-border/60">
						<SettingRow
							title={ctx.t('models.commercial_settings.fields.financing_interest_rate_pct')}
							hint={ctx.t('models.commercial_settings.help.financing_interest_rate_pct')}
							wide
						>
							<Field
								{ctx}
								name="financing_interest_rate_pct"
								label={ctx.t('models.commercial_settings.fields.financing_interest_rate_pct')}
								dense
							/>
						</SettingRow>
					</div>
				</section>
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
