<script lang="ts" module>
	export const configuration_tab = 'section.data_freshness';
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Popover, Form, Icon, RecordShell } from '@norbital-ai/ui';
	import { Stack, Surface } from '@norbital-ai/ui/layout';
	import { directApprovalEnabled, kingdeeDirectCreditWrite } from './connection-status.js';
	import { orderSetup, orderSetupMessage, kingdeeCreditAccount } from './configuration.js';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary,
		kingdeeConnectionStatus
	} from './connection-status.js';

	let { ctx }: { ctx: PageContext } = $props();

	const integrationQuery = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const summary = $derived.by(() => {
		const rows = integrationQuery?.current?.sys_integration.rows;
		return rows ? workspaceKingdeeSummary(rows) : null;
	});
	const isAdmin = $derived(ctx.actor?.kind === 'member' && ctx.actor.admin);

	type BannerState = {
		readonly tone: 'danger' | 'review' | 'muted';
		readonly icon: string;
		readonly title: string;
		readonly detail: string;
	} | null;

	const banner = $derived.by<BannerState>(() => {
		if (integrationQuery?.error) {
			return {
				tone: 'danger',
				icon: 'lucide:triangle-alert',
				title: ctx.t('component.kingdee_connection_error'),
				detail: integrationQuery.error.message || ctx.t('dashboard.unavailable')
			};
		}
		if (!summary) return null;
		switch (summary.state) {
			case 'not_configured':
				return {
					tone: 'muted',
					icon: 'lucide:plug-zap',
					title: ctx.t('component.kingdee_not_configured'),
					detail: ctx.t(
						isAdmin
							? 'component.kingdee_not_configured_admin_hint'
							: 'component.kingdee_not_configured_hint'
					)
				};
			case 'off':
				return {
					tone: 'muted',
					icon: 'lucide:unplug',
					title: ctx.t('component.kingdee_off'),
					detail: ctx.t('component.kingdee_off_hint')
				};
			case 'connection_error':
				return {
					tone: 'danger',
					icon: 'lucide:triangle-alert',
					title: ctx.t('component.kingdee_connection_error'),
					detail: summary.detail ?? ctx.t('component.kingdee_attention_hint')
				};
			case 'connected':
				if (summary.health.status === 'healthy') return null;
				if (summary.health.status === 'failing') {
					return {
						tone: 'danger',
						icon: 'lucide:triangle-alert',
						title: ctx.t('component.kingdee_connection_error'),
						detail: summary.health.detail ?? ctx.t('component.kingdee_attention_hint')
					};
				}
				return {
					tone: 'review',
					icon: 'lucide:triangle-alert',
					title: ctx.t('component.kingdee_review_needed'),
					detail: summary.health.detail ?? ctx.t('component.kingdee_attention_hint')
				};
		}
	});

	const settings = ctx.query({
		commercial_settings: { where: { code: { eq: 'default' } }, limit: 1 }
	});
	const settingsRow = $derived(settings.current?.commercial_settings.rows[0]);
</script>

<Stack gap="md">
	<div
		role={banner?.tone === 'danger' ? 'alert' : 'status'}
		class="flex h-8 pointer-coarse:h-11 min-w-0 items-center"
	>
		{#if banner}
			<Popover.Root>
				<Popover.Trigger class="inline-flex min-w-0 items-center gap-2 text-sm font-medium">
					<Icon
						name={banner.icon}
						class={banner.tone === 'danger'
							? 'size-4 shrink-0 text-destructive'
							: banner.tone === 'review'
								? 'size-4 shrink-0 text-tone-warning-text'
								: 'size-4 shrink-0 text-muted-foreground'}
					/>
					<span class="truncate">{banner.title}</span>
					<Icon name="lucide:chevron-down" class="size-3 shrink-0" />
				</Popover.Trigger>
				<Popover.Content align="start" max_width={384} class="text-sm wrap-anywhere">
					{banner.detail}
				</Popover.Content>
			</Popover.Root>
		{:else}
			<span class="text-sm text-muted-foreground">
				{ctx.t(summary ? 'component.kingdee_badge_healthy' : 'component.settings_loading')}
			</span>
		{/if}
	</div>

	{#if isAdmin}
		{#each integrationQuery?.current?.sys_integration.rows ?? [] as row (row.id)}
			{@const setup = orderSetup(row.configuration)}
			{@const connected = kingdeeConnectionStatus(row) === 'connected'}
			{@const credit = kingdeeCreditAccount(row.configuration)}
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="sm">
					<h3 class="text-sm font-medium wrap-anywhere">{row.name}</h3>
					<p class="text-xs text-muted-foreground">{ctx.t('component.setup_scope')}</p>
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
						<dt>{ctx.t('component.setup_read')}</dt>
						<dd>{ctx.t(connected ? 'component.setup_connected' : 'dashboard.unavailable')}</dd>
						<dt>{ctx.t('component.sales_orders')}</dt>
						<dd>
							{setup.kind === 'ready'
								? ctx.t('component.setup_configured')
								: ctx.t(orderSetupMessage(setup.field))}
						</dd>
						<dt>{ctx.t('component.setup_auto_approve')}</dt>
						<dd>
							{ctx.t(
								directApprovalEnabled(row.configuration)
									? 'component.setup_enabled'
									: 'component.setup_off'
							)}
						</dd>
						<dt>{ctx.t('component.purchase_orders')}</dt>
						<dd>
							{setup.kind === 'ready' && setup.purchasing
								? ctx.t('component.setup_configured')
								: ctx.t(
										orderSetupMessage(setup.kind === 'incomplete' ? setup.field : 'purchaseAccount')
									)}
						</dd>
						<dt>{ctx.t('component.setup_po_approve')}</dt>
						<dd>
							{ctx.t(
								setup.kind === 'ready' &&
									setup.purchasing &&
									setup.config.directApprovePurchaseOrders
									? 'component.setup_enabled'
									: 'component.setup_off'
							)}
						</dd>
						<dt>{ctx.t('component.setup_credit')}</dt>
						<dd>{ctx.t(credit ? 'component.setup_configured' : 'component.setup_off')}</dd>
						<dt>{ctx.t('component.setup_credit_write')}</dt>
						<dd>
							{ctx.t(
								kingdeeDirectCreditWrite(row) ? 'component.setup_configured' : 'component.setup_off'
							)}
						</dd>
					</dl>
				</Stack>
			</Surface>
		{/each}
	{/if}

	{#if settingsRow}
		<RecordShell {ctx} of="commercial_settings" id={settingsRow.id}>
			<Form
				{ctx}
				of="commercial_settings"
				mode="update"
				id={settingsRow.id}
				record={settingsRow}
				fields={['stock_fresh_minutes']}
			/>
		</RecordShell>
	{:else if settings.error}
		<p role="alert" class="text-sm text-destructive">{settings.error.message}</p>
	{:else if settings.loading}
		<p role="status" class="text-sm text-muted-foreground">
			{ctx.t('component.settings_loading')}
		</p>
	{:else}
		<p role="alert" class="text-sm text-destructive">{ctx.t('dashboard.unavailable')}</p>
	{/if}
</Stack>
