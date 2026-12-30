<script lang="ts">
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext, PageContextFor } from '@norbital-ai/fuselage/page';
	import { Button, Dialog, FieldControl, SteadyLabel, TimeInput, use_act } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';

	let {
		ctx,
		provider,
		on_close
	}: {
		ctx: PageContextFor<{ run: ['providers_deactivate'] }>;
		provider: { readonly id: Id<'providers'>; readonly name: string };
		on_close: () => void;
	} = $props();

	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const clock = $derived(ctx.clock('day'));
	let lastDayOverride = $state<PlainDate | null>(null);
	const lastDay = $derived(lastDayOverride ?? clock.today);
	const save = use_act(ctx);

	function submit() {
		if (save.pending) return;
		save.run(ctx.run('providers_deactivate', { targets: [provider.id], last_day: lastDay }), {
			saved: t('app.providers.deactivated'),
			then: () => on_close()
		});
	}
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open && !save.pending) on_close();
	}}
>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{t('app.providers.deactivate_title', { name: provider.name })}</Dialog.Title>
			<Dialog.Description>{t('app.providers.deactivate_description')}</Dialog.Description>
		</Dialog.Header>
		<Stack gap="md">
			<FieldControl id={`${uid}-last-day`} label={t('app.providers.last_day')}>
				<TimeInput
					{ctx}
					id={`${uid}-last-day`}
					value={lastDay}
					on_change={(day: string | null) => {
						lastDayOverride = day === null ? null : (PlainDate.parse(day) ?? null);
					}}
				/>
			</FieldControl>
		</Stack>
		<Dialog.Footer>
			<Button variant="outline" disabled={save.pending} onclick={on_close}>
				{t('app.providers.cancel')}
			</Button>
			<Button variant="destructive" disabled={save.pending} onclick={submit}>
				<SteadyLabel
					text={save.pending ? t('component.loading') : t('app.providers.deactivate')}
					other={t('app.providers.deactivate')}
				/>
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
