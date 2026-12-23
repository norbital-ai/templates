<script lang="ts">
	import type { UiContext } from '@norbital-ai/ui';
	let { paid, ctx }: { paid: boolean; ctx?: UiContext } = $props();
	const t = (key: string) => ctx?.ui.fuselage?.t(key) ?? key;
</script>

{#if paid}<span
		class="inline-flex items-center rounded-full border border-tone-success-border bg-tone-success-bg px-2 py-0.5 text-overline text-tone-success-text"
	>
		{t('component.paid')}
	</span>{:else}<span class="text-xs text-muted-foreground">{t('component.open')}</span>{/if}
