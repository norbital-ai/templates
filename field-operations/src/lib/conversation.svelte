<script lang="ts">
	/**
	 * A job's conversation as received: the retained messages and the photos filed with them, grouped by the workspace's day,
	 * a burst of photos from one sender within two minutes as one bubble. Read-only; it follows the latest message until
	 * the reader scrolls away.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { create_stick_to_bottom } from '@norbital-ai/ui/behaviors';
	import type { Id } from '@norbital-ai/fuselage';
	import { Button, EmptyState, Image, Surface } from '@norbital-ai/ui';
	import { Frame, Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { DateTime, Duration, Option } from 'effect';
	import { memberKeys, senderName } from './dispatch.js';
	type Photo = {
		id: string;
		name: string;
		url: string;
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
		ctx: PageContext;
		job: Id<'job_assignments'>;
		on_open: (photo: { name: string; url: string }) => void;
	} = $props();
	const t = ctx.t;
	/** A contractor reads the `contractor` outputs: messages without their provenance, members by name only. */
	const contractor = ctx.catalog?.['communication_logs']?.output === 'contractor';
	const traceable = $derived(
		contractor
			? null
			: ctx.query({
					communication_logs: {
						where: { job_assignment_id: { eq: job } },
						fields: ['message', 'sent_at', 'sender', 'source_message_id'],
						order_by: 'sent_at',
						limit: 250
					}
				})
	);
	const untraceable = $derived(
		contractor
			? ctx.query({
					communication_logs: {
						output: 'contractor',
						where: { job_assignment_id: { eq: job } },
						fields: ['message', 'sent_at', 'sender'],
						order_by: 'sent_at',
						limit: 250
					}
				})
			: null
	);
	const logs = $derived({
		error: traceable?.error ?? untraceable?.error,
		rows: [
			...(traceable?.current?.communication_logs.rows ?? []),
			...(untraceable?.current?.communication_logs.rows ?? []).map((m) => ({
				...m,
				source_message_id: null
			}))
		]
	});
	/** A contractor's output omits forensic flags; query their named output explicitly. */
	const locale = ctx.locale;
	const photoContractor = ctx.catalog?.['photo_evidence']?.output === 'contractor';
	const traced = $derived(
		photoContractor
			? null
			: ctx.query({
					photo_evidence: {
						where: { job_assignment_id: { eq: job } },
						fields: ['photo', 'created_at', 'source', 'flags'],
						order_by: 'created_at',
						limit: 250
					}
				})
	);
	const untraced = $derived(
		photoContractor
			? ctx.query({
					photo_evidence: {
						output: 'contractor',
						where: { job_assignment_id: { eq: job } },
						fields: ['photo', 'created_at', 'source'],
						order_by: 'created_at',
						limit: 250
					}
				})
			: null
	);
	/** Only the members this conversation's senders name; a contractor reads them by id, by name only. */
	const senders = $derived(
		memberKeys([
			...logs.rows.map((m) => m.sender),
			...(traced?.current?.photo_evidence.rows ?? []).flatMap((row) =>
				row.source.kind === 'message' ? [row.source.sender_id] : []
			),
			...(untraced?.current?.photo_evidence.rows ?? []).flatMap((row) =>
				row.source.kind === 'message' ? [row.source.sender_id] : []
			)
		])
	);
	/** Who sent each message, by name; a reader without members sees none. */
	const staff = $derived(
		contractor || senders === null
			? null
			: ctx.query({
					sys_user: { where: senders.where, fields: ['name', 'email', 'phone'], limit: 1000 }
				})
	);
	const directory = $derived(
		!contractor || senders === null
			? null
			: ctx.query({
					sys_user: {
						output: 'directory',
						where: { id: { in: senders.ids } },
						fields: ['name'],
						limit: 1000
					}
				})
	);
	const members = $derived([
		...(staff?.current?.sys_user.rows ?? []),
		...(directory?.current?.sys_user.rows ?? []).map((m) => ({ ...m, email: null, phone: null }))
	]);
	const nameOf = (sender: string) => senderName(sender, members) ?? '—';
	const zonedOf = (instant: string) =>
		Option.getOrUndefined(DateTime.makeZoned(instant, { timeZone: ctx.tz }));
	const photos = $derived<Photo[]>(
		[
			...(traced?.current?.photo_evidence.rows ?? []).map((row) => ({
				row,
				source: row.source,
				flags: [...row.flags]
			})),
			...(untraced?.current?.photo_evidence.rows ?? []).map((row) => ({
				row,
				source: row.source,
				flags: []
			}))
		].flatMap(({ row, source, flags }) => {
			const file = row.photo;
			if (file == null) return [];
			const message = source?.kind === 'message' ? source : null;
			const sentAt = message?.sent_at ?? (row.created_at == null ? null : String(row.created_at));
			if (sentAt === null || zonedOf(sentAt) === undefined) return [];
			return [
				{
					id: String(row.id),
					name: file.name,
					url: ctx.file_url(file, { preview: 1024 }),
					flags,
					sender: message ? nameOf(message.sender_id) : t('component.workspace_upload'),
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
			...logs.rows.flatMap((m) => {
				const sentAt = String(m.sent_at);
				const zoned = zonedOf(sentAt);
				if (zoned === undefined) return [];
				return [
					{
						id: `message:${m.source_message_id ?? m.id}`,
						sender: nameOf(m.sender),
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
					(p) => p.messageId == null || !logs.rows.some((m) => m.source_message_id === p.messageId)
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

<Stack gap="sm">
	<p class="text-meta">
		{t('component.conversation_description')} · {t('component.conversation_read_only')}
	</p>
	{#if logs.error}<p class="text-sm text-destructive" role="alert">
			{t('component.communication_logs_failed')}
		</p>{/if}
	{#if traced?.error ?? untraced?.error}<p class="text-sm text-destructive" role="alert">
			{t('component.evidence_load_failed')}
		</p>{/if}
	<Surface tone="subtle" padding="sm" radius="control">
		<Scroll name={t('component.conversation')} max="tall" class="min-h-80" {@attach tail.viewport}>
			{#if timeline.size === 0}
				<EmptyState variant="inset" title={t('component.conversation_empty')} />
			{/if}
			<Stack as="ol" gap="sm">
				{#each timeline as [day, items] (day)}
					{@const first = items[0]}
					{#if first}
						<li class="text-center text-meta">
							{new Intl.DateTimeFormat(locale, {
								timeZone: ctx.tz,
								weekday: 'short',
								day: 'numeric',
								month: 'short',
								year: 'numeric'
							}).format(new Date(first.sentAt))}
						</li>
					{/if}
					{#each items as item (item.id)}
						<Surface as="li" tone="card" padding="xs" radius="control" data-conversation-item>
							<p class="text-meta">
								{item.sender} · {new Intl.DateTimeFormat(locale, {
									timeZone: ctx.tz,
									hour: 'numeric',
									minute: '2-digit'
								}).format(new Date(item.sentAt))}
							</p>
							{#if item.text}<p class="text-sm whitespace-pre-wrap">{item.text}</p>{/if}
							{#if item.photos.length > 0}
								<Grid minimum="compact" gap="xs">
									{#each item.photos as photo (photo.id)}
										<button
											type="button"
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
						</Surface>
					{/each}
				{/each}
			</Stack>
		</Scroll>
	</Surface>
	{#if !tail.stuck}
		<Button variant="secondary" onclick={() => tail.scroll_to_bottom()}>
			{t('component.conversation_to_latest')}
		</Button>
	{/if}
</Stack>
