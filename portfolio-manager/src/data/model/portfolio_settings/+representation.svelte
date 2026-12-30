<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Combobox, Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { CHAT_DRIVERS, resolveDeliveryChannel } from '../../../service/channel/+service.ts';

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'portfolio_settings'>;
		view: ModelRecordView<'portfolio_settings'>;
	} = $props();
	const t = ctx.t;
	const AUTO = '__auto__';

	const manageCtx = $derived(ctx.for('portfolio_manage'));
	const envoyRead = $derived(
		manageCtx?.query.sys_envoy({
			name: 'default',
			where: { active: { eq: true } },
			limit: 100,
			omit: ['task', 'policies']
		})
	);
	const deploymentRead = $derived(
		manageCtx?.query.sys_envoy_channel({
			name: 'default',
			where: { active: { eq: true } },
			limit: 100
		})
	);
	const accountRead = $derived(
		manageCtx?.query.sys_integration({
			name: 'default',
			where: {
				active: { eq: true },
				owner: { is_null: true },
				integration: { in: [...CHAT_DRIVERS] }
			},
			limit: 100
		})
	);
	const failure = $derived(envoyRead?.error ?? deploymentRead?.error ?? accountRead?.error);
	const incomplete = $derived(
		[envoyRead, deploymentRead, accountRead].some(
			(one) => one?.current !== undefined && one.current.next !== null
		)
	);

	const deliveryFor = (chosen: string | null) => {
		if (
			envoyRead?.current === undefined ||
			deploymentRead?.current === undefined ||
			accountRead?.current === undefined
		)
			return null;
		const { channels, resolution } = resolveDeliveryChannel({
			envoys: envoyRead.current.rows,
			bindings: deploymentRead.current.rows,
			integrations: accountRead.current.rows,
			selectedId: chosen
		});
		let status: { readonly ready: boolean; readonly text: string };
		switch (resolution.kind) {
			case 'selected_ready':
				status = {
					ready: true,
					text: t('component.subscribers.sent_through', { accounts: resolution.channel.label })
				};
				break;
			case 'selected_not_deployed':
				status = {
					ready: false,
					text: t('component.subscribers.selected_not_deployed', {
						channel: resolution.channel.label
					})
				};
				break;
			case 'selected_unpaired':
				status = {
					ready: false,
					text: t('component.subscribers.selected_unpaired', {
						channel:
							resolution.channel?.label ?? t('models.portfolio_settings.fields.report_channel')
					})
				};
				break;
			case 'auto_single':
				status = {
					ready: true,
					text: t('component.subscribers.auto_single', { channel: resolution.channel.label })
				};
				break;
			case 'multiple_connected':
				status = {
					ready: false,
					text: t('component.subscribers.multiple_envoys', { count: resolution.count })
				};
				break;
			case 'unpaired_envoy':
				status = { ready: false, text: t('component.subscribers.unpaired_envoy') };
				break;
			case 'no_envoy':
				status = { ready: true, text: t('component.subscribers.no_envoy') };
				break;
		}
		return { channels, status };
	};
</script>

<RecordForm {ctx} {view}>
	{#snippet children(form)}
		{@const value = form.get('report_channel')}
		{@const chosen = typeof value === 'string' && value !== '' ? value : null}
		{@const resolved = deliveryFor(chosen)}
		<Section first name="book" icon="lucide:coins" title={t('component.settings.section_book')}>
			<Stack gap="md">
				<Grid minimum="compact">
					<Field {ctx} name="base_currency" />
					<Field {ctx} name="report_channel">
						{#snippet editor({ id, disabled, on_change })}
							<Combobox
								{id}
								disabled={disabled || resolved === null}
								options={[
									{ value: AUTO, label: t('component.subscribers.channel_auto') },
									...(resolved?.channels ?? [])
										.filter((one) => one.deployed || one.id === chosen)
										.map((one) => ({
											value: one.id,
											label: one.label,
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
					<Field {ctx} name="benchmarks" wide />
					<Field {ctx} name="report_focus" wide />
				</Grid>
				{#if failure}
					<p role="alert" class="text-sm text-destructive">{failure.message}</p>
				{:else if incomplete}
					<p class="text-meta">{t('component.subscribers.channels_incomplete')}</p>
				{:else if resolved !== null}
					<p class={resolved.status.ready ? 'text-meta' : 'text-xs text-tone-warning-text'}>
						{resolved.status.text}
					</p>
				{/if}
			</Stack>
		</Section>
	{/snippet}
</RecordForm>
