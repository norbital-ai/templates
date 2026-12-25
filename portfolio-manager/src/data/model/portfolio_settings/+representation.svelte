<script lang="ts">
	/**
	 * The settings in one Save: the book's currency, what the daily report leads with and dwells on, and the account its
	 * PDF goes out through. Only an account an envoy is deployed on can deliver, so the choice is made among those.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Field, RecordForm, Section, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { isConnected } from '../../../lib/portfolio/channel.ts';

	let { ctx, view }: { ctx: PageContext; view: RecordView<'portfolio_settings'> } = $props();
	const t = ctx.t;

	const CHAT_DRIVERS = new Set(['whatsapp', 'telegram', 'slack', 'discord']);
	const AUTO = '__auto__';

	const envoyRead = ctx.query.sys_envoy({
		name: 'default',
		where: { active: { eq: true } },
		limit: 100,
		omit: ['task', 'policies']
	});
	const deploymentRead = ctx.query.sys_envoy_channel({
		name: 'default',
		where: { active: { eq: true } },
		limit: 100
	});
	const accountRead = ctx.query.sys_integration({
		name: 'default',
		where: { active: { eq: true }, owner: { is_null: true } },
		limit: 100
	});
	const failure = $derived(envoyRead.error ?? deploymentRead.error ?? accountRead.error);
	const channels = $derived.by(() => {
		const sys_envoy = envoyRead.current;
		const sys_envoy_channel = deploymentRead.current;
		const sys_integration = accountRead.current;
		if (sys_envoy === undefined || sys_envoy_channel === undefined || sys_integration === undefined)
			return [];
		const envoys = new Map(sys_envoy.rows.map((envoy) => [envoy.id, envoy.name]));
		return sys_integration.rows
			.filter((account) => CHAT_DRIVERS.has(account.integration))
			.map((account) => ({
				id: account.id,
				name: `${account.name} (${account.integration})`,
				connected: isConnected(account.status),
				envoys: sys_envoy_channel.rows.flatMap((one) =>
					one.integration === account.id ? (envoys.get(one.envoy) ?? []) : []
				)
			}));
	});
	/** Where tomorrow's report goes with this choice, as the daily agent decides it, and whether someone must act first. */
	const delivery = (chosen: string | null) => {
		const deployed = channels.filter((one) => one.envoys.length > 0);
		const connected = deployed.filter((one) => one.connected);
		const [sole] = connected;
		const picked = channels.find((one) => one.id === chosen);
		if (picked !== undefined)
			return picked.connected
				? { ready: true, text: t('component.subscribers.sent_through', { accounts: picked.name }) }
				: {
						ready: false,
						text: t('component.subscribers.selected_unpaired', { channel: picked.name })
					};
		if (sole !== undefined)
			return connected.length === 1
				? { ready: true, text: t('component.subscribers.auto_single', { channel: sole.name }) }
				: {
						ready: false,
						text: t('component.subscribers.multiple_envoys', { count: connected.length })
					};
		return deployed.length > 0
			? { ready: false, text: t('component.subscribers.unpaired_envoy') }
			: { ready: true, text: t('component.subscribers.no_envoy') };
	};
</script>

<RecordForm {ctx} {view}>
	{#snippet children(form)}
		{@const value = form.get('report_channel')}
		{@const chosen = typeof value === 'string' && value !== '' ? value : null}
		<Section first name="book" icon="lucide:coins" title={t('component.settings.section_book')}>
			<Grid minimum="compact">
				<Field {ctx} name="base_currency" />
				<Field {ctx} name="benchmarks" wide />
				<Field {ctx} name="report_focus" wide />
			</Grid>
		</Section>
		<Section name="delivery" icon="lucide:send" title={t('component.subscribers.delivery_channel')}>
			{#if failure}
				<p role="alert" class="text-sm text-destructive">{failure.message}</p>
			{:else}
				<Field {ctx} name="report_channel">
					{#snippet editor({ id, disabled, on_change })}
						<Combobox
							{id}
							{disabled}
							options={[
								{ value: AUTO, label: t('component.subscribers.channel_auto') },
								...channels
									.filter((one) => one.envoys.length > 0 || one.id === chosen)
									.map((one) => ({
										value: one.id,
										label: one.name,
										description: [
											t(
												one.connected
													? 'component.subscribers.connected'
													: 'component.subscribers.not_connected'
											),
											...one.envoys
										].join(' · ')
									}))
							]}
							value={chosen ?? AUTO}
							on_change={(next) => on_change(next === AUTO ? null : next)}
						/>
					{/snippet}
				</Field>
				{@const goes = delivery(chosen)}
				<p class={goes.ready ? 'text-meta' : 'text-xs text-warning'}>{goes.text}</p>
			{/if}
		</Section>
	{/snippet}
</RecordForm>
