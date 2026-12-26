<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Icon, Popover, Badge, type BadgeVariant } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary,
		type KingdeeInstance
	} from '../../integration/kingdee/connection-status.js';

	let {
		ctx,
		orders = false,
		read
	}: {
		ctx: PageContext;
		orders?: boolean;
		read?: {
			readonly current: { readonly rows: readonly KingdeeInstance[] } | undefined;
			readonly error: unknown;
		} | null;
	} = $props();

	const query = $derived(
		read === undefined && ctx.catalog?.sys_integration
			? ctx.query.sys_integration(kingdeeIntegrationRead)
			: read
	);
	const rows = $derived(query?.current?.rows ?? null);
	const summary = $derived(rows === null ? null : workspaceKingdeeSummary(rows));
	const unhealthy = $derived(
		summary !== null &&
			(summary.state === 'connection_error' ||
				(summary.state === 'connected' && summary.health.status === 'failing'))
	);
	const needsReview = $derived(
		summary?.state === 'connected' && summary.health.status === 'attention'
	);
	const detail = $derived(
		summary?.state === 'connection_error'
			? summary.detail
			: summary?.state === 'connected' && summary.health.status !== 'healthy'
				? summary.health.detail
				: null
	);
	const variant = $derived<BadgeVariant>(
		query?.error
			? 'destructive'
			: !summary || summary.state === 'not_configured' || summary.state === 'off'
				? 'outline'
				: unhealthy
					? 'destructive'
					: needsReview
						? 'warning'
						: 'success'
	);
	const label = $derived(
		query?.error
			? ctx.t('dashboard.unavailable')
			: !summary
				? ''
				: summary.state === 'not_configured'
					? ctx.t('component.kingdee_badge_not_configured')
					: summary.state === 'off'
						? ctx.t('component.kingdee_badge_off')
						: unhealthy
							? ctx.t('component.kingdee_badge_unhealthy')
							: needsReview
								? ctx.t('component.kingdee_badge_attention')
								: ctx.t('component.kingdee_badge_healthy')
	);
	const snapshot = $derived(
		orders && (query?.error || summary?.state === 'off' || unhealthy || needsReview)
	);
	const more = $derived(snapshot || (detail && !query?.error));
</script>

<div
	class="flex w-48 max-w-full items-center justify-end pointer-coarse:h-9 h-8"
	role={query?.error ? 'alert' : 'status'}
>
	{#if more}
		<Popover.Root>
			<Popover.Trigger class="flex w-full items-center justify-end" aria-label={label}>
				{@render badge()}
			</Popover.Trigger>
			<Popover.Content align="end" max_width={384} class="text-sm wrap-anywhere">
				<Stack gap="sm">
					{#if detail && !query?.error}<p>{detail}</p>{/if}
					{#if snapshot}<p>{ctx.t('component.kingdee_snapshot')}</p>{/if}
				</Stack>
			</Popover.Content>
		</Popover.Root>
	{:else if label}
		{@render badge()}
	{/if}
</div>

{#snippet badge()}
	<Badge {variant} class="max-w-full gap-1.5">
		<span class="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
		<span class="truncate">{label}</span>
		{#if more}<Icon name="lucide:chevron-down" class="size-3 shrink-0" />{/if}
	</Badge>
{/snippet}
