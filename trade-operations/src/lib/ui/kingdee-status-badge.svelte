<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type BadgeVariant } from '@norbital-ai/ui';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary,
		type KingdeeInstance
	} from '../../integration/kingdee/connection-status.js';

	let {
		ctx,
		instances
	}: {
		ctx: PageContext;
		/** Optional pre-queried Kingdee instances; when omitted, queries `sys_integration` if permitted. */
		instances?: readonly KingdeeInstance[] | null;
	} = $props();

	const ownQuery = $derived(
		instances === undefined && ctx.catalog?.sys_integration
			? ctx.query(kingdeeIntegrationRead)
			: null
	);
	const rows = $derived(
		instances !== undefined ? instances : (ownQuery?.current?.sys_integration.rows ?? null)
	);
	const summary = $derived(rows === null ? null : workspaceKingdeeSummary(rows));
	const unhealthy = $derived(
		summary !== null &&
			(summary.state === 'connection_error' ||
				(summary.state === 'connected' && summary.health.status === 'failing'))
	);
	const needsReview = $derived(
		summary?.state === 'connected' && summary.health.status === 'attention'
	);
	const variant = $derived<BadgeVariant>(
		ownQuery?.error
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
		ownQuery?.error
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
</script>

{#if ownQuery?.error || summary !== null}
	<Badge {variant} class="gap-1.5" role={ownQuery?.error ? 'alert' : 'status'}>
		<span class="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
		<span>{label}</span>
	</Badge>
{/if}
