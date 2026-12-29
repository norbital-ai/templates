/**
 * Pure zero-dep message import constants, instant parsing, and batch selection
 * shared across message sync and intake.
 */
import { Instant } from '@norbital-ai/fuselage/pure';

/**
 * What a `sys_message` holds beside its text, mail, sender and times: no read here needs it, and a reply, a receipt or an
 * edit moves it while a run files the message.
 */
export const MESSAGE_PARTS = [
	'preview',
	'content',
	'message',
	'meta',
	'as',
	'about',
	'delivery',
	'role',
	'author',
	'mode',
	'state',
	'turn',
	'read_by',
	'delivered_turn',
	'provider_id',
	'version',
	'invocation',
	'refused',
	'deleted_at',
	'edited_at',
	'status',
	'attempts',
	'next_attempt_at',
	'claimed_at',
	'error',
	'epoch',
	'presume_at'
] as const;

export type MessageLane = {
	readonly id: string;
	readonly seq: number;
	readonly source_at: string | null;
	readonly created_at: string;
};

/** Parses a canonical UTC ISO-8601 instant into epoch milliseconds, or `null` when invalid. */
export function parseInstantMillis(raw: string): number | null {
	const canonical = Instant.parse(raw);
	if (canonical === undefined) return null;
	const ms = Date.parse(canonical);
	return Number.isFinite(ms) ? ms : null;
}

export type SelectNewestResult<R> =
	{ readonly ok: true; readonly rows: readonly R[] } | { readonly ok: false; readonly raw: string };

/** Selects the `take` newest rows ordered by `source_at ?? created_at` descending, then `seq` descending. */
export function selectNewestRows<R extends MessageLane>(
	rows: readonly R[],
	take: number
): SelectNewestResult<R> {
	const keyed: { readonly row: R; readonly epoch: number }[] = [];
	for (const row of rows) {
		const raw = row.source_at ?? row.created_at;
		const epoch = parseInstantMillis(raw);
		if (epoch === null) return { ok: false, raw };
		keyed.push({ row, epoch });
	}
	keyed.sort((a, b) => b.epoch - a.epoch || b.row.seq - a.row.seq);
	return { ok: true, rows: keyed.slice(0, Math.max(0, take)).map((entry) => entry.row) };
}

/**
 * Selects up to `batch` unfiled messages, interleaving up to `floor((batch - 1) / 2)` recent rows
 * across provider lanes before backfilling from `oldest`, returned in ascending `seq` order.
 */
export function selectBatch<R extends MessageLane>(
	oldest: readonly R[],
	recent: readonly (readonly R[])[],
	taken: ReadonlySet<string | null>,
	batch: number
): R[] {
	const unfiled = (rows: readonly R[]) => rows.filter((row) => !taken.has(row.id));
	const selected = new Map<string, R>();
	const fresh = Math.floor((batch - 1) / 2);
	const lanes = recent.map(unfiled);
	const depth = Math.max(0, ...lanes.map((lane) => lane.length));
	for (let i = 0; i < depth && selected.size < fresh; i++) {
		for (const lane of lanes) {
			const row = lane[i];
			if (row !== undefined) selected.set(row.id, row);
			if (selected.size >= fresh) break;
		}
	}
	for (const row of unfiled(oldest)) {
		if (selected.size >= batch) break;
		selected.set(row.id, row);
	}
	return [...selected.values()].sort((a, b) => a.seq - b.seq);
}
