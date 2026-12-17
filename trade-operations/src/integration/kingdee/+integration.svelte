<script lang="ts" module>
	export const configuration_tab = 'section.data_freshness';
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Popover, Form, Icon, RecordShell, format } from '@norbital-ai/ui';
	import { Stack, Surface } from '@norbital-ai/ui/layout';
	import { kingdeeDirectCreditWrite } from './connection-status.js';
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
	const creditControlsQuery = $derived(
		ctx.catalog?.credit_controls
			? ctx.query({
					credit_controls: {
						fields: ['source', 'enforcement', 'control_scope', 'customer_targeted', 'observed_at'],
						limit: 20
					}
				})
			: null
	);
	const creditControlRows = $derived(creditControlsQuery?.current?.credit_controls.rows ?? []);
	const creditControlBySource = $derived(
		new Map<string, (typeof creditControlRows)[number]>(
			creditControlRows.map((row) => [row.source, row])
		)
	);
	const enforcementBadgeVariant = (enforcement: string, scope: string) =>
		(enforcement === 'block' || enforcement === 'password') && scope !== 'none'
			? ('success' as const)
			: enforcement === 'warn'
				? ('warning' as const)
				: ('outline' as const);
	const fmtInstant = (value: string) =>
		format({ kind: 'instant' }, value, {
			locale: ctx.locale,
			...(ctx.tz == null ? {} : { zone: ctx.tz })
		});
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
			{@const control = creditControlBySource.get(row.id) ?? null}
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
						<dt>{ctx.t('component.purchase_orders')}</dt>
						<dd>
							{setup.kind === 'ready' && setup.purchasing
								? ctx.t('component.setup_configured')
								: ctx.t(
										orderSetupMessage(setup.kind === 'incomplete' ? setup.field : 'purchaseAccount')
									)}
						</dd>
						<dt>{ctx.t('component.setup_credit')}</dt>
						<dd>{ctx.t(credit ? 'component.setup_configured' : 'component.setup_off')}</dd>
						<dt>{ctx.t('component.setup_credit_control')}</dt>
						<dd class="flex flex-wrap items-center gap-2">
							{#if !credit}
								<span>{ctx.t('component.setup_off')}</span>
							{:else if !control}
								<span class="text-muted-foreground">
									{ctx.t('component.credit_control_pending')}
								</span>
							{:else}
								<Badge
									variant={enforcementBadgeVariant(control.enforcement, control.control_scope)}
								>
									{ctx.t(
										(control.enforcement === 'block' || control.enforcement === 'password') &&
											control.control_scope !== 'none'
											? 'component.credit_control_active'
											: 'component.credit_control_inactive'
									)}
								</Badge>
								<span>
									{ctx.t(`models.credit_controls.fields.enforcement.${control.enforcement}`)}
								</span>
							{/if}
						</dd>
						{#if credit && control}
							<dt>{ctx.t('component.setup_credit_scope')}</dt>
							<dd>
								{ctx.t(`models.credit_controls.fields.control_scope.${control.control_scope}`)}
								{#if !control.customer_targeted && control.enforcement !== 'disabled'}
									<span class="text-muted-foreground">
										{' '}· {ctx.t('component.credit_control_customer_unchecked')}
									</span>
								{/if}
							</dd>
							<dt>{ctx.t('component.setup_credit_checked_at')}</dt>
							<dd class="text-muted-foreground">{fmtInstant(control.observed_at)}</dd>
						{/if}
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
	{:else if creditControlRows.length > 0}
		{#each creditControlRows as control (control.id)}
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="sm">
					<h3 class="text-sm font-medium">{ctx.t('component.setup_credit_control')}</h3>
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
						<dt>{ctx.t('models.credit_controls.fields.enforcement')}</dt>
						<dd class="flex flex-wrap items-center gap-2">
							<Badge variant={enforcementBadgeVariant(control.enforcement, control.control_scope)}>
								{ctx.t(
									(control.enforcement === 'block' || control.enforcement === 'password') &&
										control.control_scope !== 'none'
										? 'component.credit_control_active'
										: 'component.credit_control_inactive'
								)}
							</Badge>
							<span>
								{ctx.t(`models.credit_controls.fields.enforcement.${control.enforcement}`)}
							</span>
						</dd>
						<dt>{ctx.t('component.setup_credit_scope')}</dt>
						<dd>
							{ctx.t(`models.credit_controls.fields.control_scope.${control.control_scope}`)}
						</dd>
						<dt>{ctx.t('component.setup_credit_checked_at')}</dt>
						<dd class="text-muted-foreground">{fmtInstant(control.observed_at)}</dd>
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
				fields={['stock_fresh_minutes', 'reservation_window_days', 'overdue_stale_days']}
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
