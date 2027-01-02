<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { create_stick_to_bottom } from '@norbital-ai/ui/behaviors';
	import type { Id } from '@norbital-ai/fuselage';
	import { Button, EmptyState, Image, Surface } from '@norbital-ai/ui';
	import { Bound, Frame, Grid, Imposter, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { DateTime, Duration, Option } from 'effect';
	import { senderName } from '../service/dispatch/+service.js';

	type Photo = {
		id: string;
		name: string;
		url: string;
		original_url: string;
		flags: string[];
		sender: string;
		sentAt: string;
		messageId: string | null;
		system: boolean;
	};

	let {
		ctx,
		job,
		on_open
	}: {
		ctx: PageContext<'field_ops_controller' | 'field_ops_contractor' | '$approval'>;
		job: Id<'job_assignments'>;
		on_open: (photo: { name: string; url: string; original_url?: string }) => void;
	} = $props();

	const t = ctx.t;
	const dayFormatter = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			timeZone: ctx.tz,
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		})
	);
	const timeFormatter = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			timeZone: ctx.tz,
			hour: 'numeric',
			minute: '2-digit'
		})
	);

	/** Controllers read `default`/`evidence`; contractors read `contractor` without provenance or forensic flags. */
	const fullCtx = $derived(
		ctx.with({ query: { communication_logs: 'default', photo_evidence: 'evidence' } })
	);

	const traceable = $derived(
		fullCtx === null
			? null
			: fullCtx.query.communication_logs({
					name: 'default',
					where: { job_assignment_id: { eq: job } },
					omit: ['job_assignment_id'],
					order_by: 'sent_at',
					limit: 200
				})
	);
	const untraceable = $derived(
		fullCtx !== null
			? null
			: ctx.query.communication_logs({
					name: 'contractor',
					where: { job_assignment_id: { eq: job } },
					order_by: 'sent_at',
					limit: 200
				})
	);
	const flagged = $derived(
		fullCtx === null
			? null
			: fullCtx.query.photo_evidence({
					name: 'evidence',
					where: { job_assignment_id: { eq: job } },
					order_by: 'created_at',
					limit: 200
				})
	);
	const unflagged = $derived(
		fullCtx !== null
			? null
			: ctx.query.photo_evidence({
					name: 'contractor',
					where: { job_assignment_id: { eq: job } },
					order_by: 'created_at',
					limit: 200
				})
	);

	const feedError = $derived(
		traceable?.error ?? untraceable?.error ?? flagged?.error ?? unflagged?.error
	);
	const logRows = $derived([
		...(traceable?.current?.rows ?? []),
		...(untraceable?.current?.rows ?? []).map((m) => ({
			...m,
			source_message_id: null
		}))
	]);

	const resolveSender = (
		linked: { readonly name: string } | null | undefined,
		raw: string
	): string => linked?.name ?? senderName(raw, []) ?? '—';

	const zonedOf = (instant: string) =>
		Option.getOrUndefined(DateTime.makeZoned(instant, { timeZone: ctx.tz }));

	const emptyFlags: string[] = [];
	const photos = $derived<Photo[]>(
		[
			...(flagged?.current?.rows ?? []).map((row) => ({
				row,
				flags: [...row.flags]
			})),
			...(unflagged?.current?.rows ?? []).map((row) => ({
				row,
				flags: emptyFlags
			}))
		].flatMap(({ row, flags }) => {
			const file = row.photo;
			if (file == null) return [];
			const message = row.source?.kind === 'message' ? row.source : null;
			const sentAt = message?.sent_at ?? (row.created_at == null ? null : String(row.created_at));
			if (sentAt === null || zonedOf(sentAt) === undefined) return [];
			return [
				{
					id: String(row.id),
					name: file.name,
					url: ctx.file_url(file, { preview: 1024 }),
					original_url: ctx.file_url(file),
					flags,
					sender: message
						? resolveSender(row.sender_user_id, message.sender_id)
						: t('component.workspace_upload'),
					sentAt,
					messageId: message?.message_id ?? null,
					system: message == null
				}
			];
		})
	);

	type Item = {
		id: string;
		sender: string;
		text: string | null;
		sentAt: string;
		day: string;
		photos: Photo[];
		system: boolean;
	};

	const timeline = $derived.by(() => {
		const byMessage = Map.groupBy(
			photos.flatMap((p) => (p.messageId == null ? [] : [{ ...p, messageId: p.messageId }])),
			(p) => p.messageId
		);
		const items: Item[] = [
			...logRows.flatMap((m) => {
				const sentAt = String(m.sent_at);
				const zoned = zonedOf(sentAt);
				if (zoned === undefined) return [];
				return [
					{
						id: `message:${m.source_message_id ?? m.id}`,
						sender: resolveSender(m.sender_user_id, m.sender),
						text: m.message,
						sentAt,
						day: DateTime.formatIsoDate(zoned),
						photos:
							(m.source_message_id == null ? undefined : byMessage.get(m.source_message_id)) ?? [],
						system: false
					}
				];
			}),
			...photos
				.filter(
					(p) => p.messageId == null || !logRows.some((m) => m.source_message_id === p.messageId)
				)
				.flatMap((p) => {
					const zoned = zonedOf(p.sentAt);
					if (zoned === undefined) return [];
					return [
						{
							id: `photo:${p.id}`,
							sender: p.sender,
							text: null,
							sentAt: p.sentAt,
							day: DateTime.formatIsoDate(zoned),
							photos: [p],
							system: p.system
						}
					];
				})
		].sort((l, r) => Date.parse(l.sentAt) - Date.parse(r.sentAt));
		const grouped: Item[] = [];
		for (const item of items) {
			const last = grouped.at(-1);
			if (
				last &&
				item.text == null &&
				last.text == null &&
				!item.system &&
				!last.system &&
				last.sender === item.sender &&
				last.day === item.day &&
				Math.abs(Date.parse(item.sentAt) - Date.parse(last.sentAt)) <=
					Duration.toMillis(Duration.minutes(2))
			)
				last.photos.push(...item.photos);
			else grouped.push({ ...item, photos: [...item.photos] });
		}
		return Map.groupBy(grouped, (item) => item.day);
	});

	const tail = create_stick_to_bottom({ threshold: 24 });
</script>

<Bound size="fill" class="relative">
	<Scroll name={t('component.conversation')} size="fill" inset {@attach tail.viewport}>
		<Stack gap="sm">
			<p class="text-meta">
				{t('component.conversation_description')} · {t('component.conversation_read_only')}
			</p>
			{#if feedError}
				<p class="text-sm text-destructive" role="alert">
					{t('component.communication_logs_failed')}
				</p>
			{/if}
			{#if timeline.size === 0}
				<EmptyState variant="inset" title={t('component.conversation_empty')} />
			{:else}
				<Stack as="ol" gap="sm">
					{#each timeline as [day, items] (day)}
						{@const first = items[0]}
						{#if first}
							<li class="text-center text-meta">
								{dayFormatter.format(new Date(first.sentAt))}
							</li>
						{/if}
						{#each items as item (item.id)}
							<Surface as="li" tone="card" padding="sm" radius="control" data-conversation-item>
								<Stack gap="xs">
									<Inline gap="xs" align="center" justify="between">
										<p class="min-w-0 truncate text-label">{item.sender}</p>
										<p class="shrink-0 text-meta tabular-nums">
											{timeFormatter.format(new Date(item.sentAt))}
										</p>
									</Inline>
									{#if item.text}
										<p class="text-sm whitespace-pre-wrap break-words">{item.text}</p>
									{/if}
									{#if item.photos.length > 0}
										<Grid tracks="repeat(auto-fill, minmax(6.5rem, 1fr))" gap="xs">
											{#each item.photos as photo (photo.id)}
												<button
													type="button"
													class="rounded-md transition-transform active:scale-[0.98]"
													aria-label={t('component.open_photo', { name: photo.name })}
													onclick={() => on_open(photo)}
												>
													<Frame ratio="square" class="rounded-md">
														<Image
															src={photo.url}
															alt={photo.name}
															loading="lazy"
															class="size-full"
															image_class="size-full object-cover"
														/>
													</Frame>
												</button>
											{/each}
										</Grid>
									{/if}
								</Stack>
							</Surface>
						{/each}
					{/each}
				</Stack>
			{/if}
		</Stack>
	</Scroll>
	{#if !tail.stuck}
		<Imposter placement="bottom" offset="sm" layer="raised">
			<Button variant="secondary" onclick={() => tail.scroll_to_bottom()}>
				{t('component.conversation_to_latest')}
			</Button>
		</Imposter>
	{/if}
</Bound>
