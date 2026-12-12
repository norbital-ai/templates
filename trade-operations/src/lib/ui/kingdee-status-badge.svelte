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
		read
	}: {
		ctx: PageContext;
		read?: {
			readonly current:
				{ readonly sys_integration: { readonly rows: readonly KingdeeInstance[] } } | undefined;
			readonly error: unknown;
		} | null;
	} = $props();

	const query = $derived(
		read === undefined && ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : read
	);
	const rows = $derived(query?.current?.sys_integration.rows ?? null);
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
</script>

{#if query?.error || summary !== null}
	<Badge {variant} class="gap-1.5" role={query?.error ? 'alert' : 'status'}>
		<span class="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
		<span>
			{label}{#if detail && !query?.error}
				· {detail}{/if}
		</span>
	</Badge>
{/if}
