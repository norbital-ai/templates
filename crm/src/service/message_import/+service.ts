// Pure zero-runtime-dep message import lane ordering and round-robin batch selection service.

/** How a `sys_message` is sent and read, and its stored forms beside its text: they move while a run works on the message. */
export const DELIVERY = [
	'content',
	'preview',
	'message',
	'meta',
	'state',
	'status',
	'delivery',
	'attempts',
	'next_attempt_at',
	'claimed_at',
	'presume_at',
	'error',
	'read_by',
	'delivered_turn',
	'provider_id',
	'refused'
] as const;

/** What a `sys_message` read leaves out when it asks where a message came from and when, not what it says. */
export const BEYOND_SOURCE = ['text', 'email', 'addressed', ...DELIVERY] as const;

export type ImportLaneRow = {
	readonly id: string;
	readonly seq: number;
	readonly source_at: string | null;
	readonly created_at: string;
};

/** Newest messages first, by source time when known, then arrival. */
export const newestOf = <R extends ImportLaneRow>(rows: readonly R[], take: number): R[] => {
	const at = (row: R) => Date.parse(row.source_at ?? row.created_at);
	return [...rows].sort((a, b) => at(b) - at(a) || b.seq - a.seq).slice(0, take);
};

/**
 * One run's batch: fresh messages get a bounded share, round-robin across providers' newest lanes; the larger half
 * advances old history in sequence order. Messages in `taken` are already filed. Returned in sequence order.
 */
export const selectBatch = <R extends ImportLaneRow>(
	oldest: readonly R[],
	recent: readonly (readonly R[])[],
	taken: ReadonlySet<string | null>,
	batch: number
): R[] => {
	const unfiled = (rows: readonly R[]) => rows.filter((row) => !taken.has(row.id));
	const selected = new Map<string, R>();
	const fresh = Math.floor((batch - 1) / 2);
	const lanes = recent.map(unfiled);
	const depth = Math.max(0, ...lanes.map((lane) => lane.length));
	for (let i = 0; i < depth && selected.size < fresh; i++)
		for (const lane of lanes) {
			const row = lane[i];
			if (row !== undefined) selected.set(row.id, row);
			if (selected.size >= fresh) break;
		}
	for (const row of unfiled(oldest)) {
		if (selected.size >= batch) break;
		selected.set(row.id, row);
	}
	return [...selected.values()].sort((a, b) => a.seq - b.seq);
};
