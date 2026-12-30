// Pure zero-runtime-dep uncompressed (STORE) ZIP archive builder with UTF-8 filenames and IEEE CRC-32.

export type ZipEntry = {
	readonly name: string;
	readonly bytes: Uint8Array;
};

const CRC32_TABLE: readonly number[] = (() => {
	const table: number[] = [];
	for (let i = 0; i < 256; i++) {
		let crc = i;
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
		}
		table.push(crc >>> 0);
	}
	return table;
})();

/** Standard IEEE 802.3 CRC-32 checksum over raw bytes. */
export function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		const byte = bytes[i] ?? 0;
		const lookup = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
		crc = lookup ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Sanitizes and deduplicates archive entry names deterministically without path traversal. */
export function uniqueZipNames(names: readonly string[]): readonly string[] {
	const seen = new Map<string, number>();
	return names.map((raw, index) => {
		const cleaned = raw
			.replaceAll('\\', '/')
			.split('/')
			.filter((part) => part !== '' && part !== '.' && part !== '..')
			.join('_');
		const base = cleaned || `document-${index + 1}.pdf`;
		const count = seen.get(base) ?? 0;
		seen.set(base, count + 1);
		if (count === 0) return base;
		const dot = base.lastIndexOf('.');
		return dot > 0
			? `${base.slice(0, dot)}-${count + 1}${base.slice(dot)}`
			: `${base}-${count + 1}`;
	});
}

const encoder = new TextEncoder();

/** Builds a valid standard STORE (method 0) ZIP archive with UTF-8 flag (`0x0800`) for one or more files. */
export function buildZipArchive(entries: readonly ZipEntry[]): Uint8Array {
	const safeNames = uniqueZipNames(entries.map((entry) => entry.name));
	const prepared = entries.map((entry, index) => {
		const nameBytes = encoder.encode(safeNames[index] ?? `file-${index + 1}`);
		return {
			nameBytes,
			data: entry.bytes,
			crc: crc32(entry.bytes)
		};
	});

	let localLength = 0;
	let centralLength = 0;
	for (const item of prepared) {
		localLength += 30 + item.nameBytes.length + item.data.length;
		centralLength += 46 + item.nameBytes.length;
	}
	const totalLength = localLength + centralLength + 22;
	const out = new Uint8Array(totalLength);
	const view = new DataView(out.buffer);

	let offset = 0;
	const localOffsets: number[] = [];
	for (const item of prepared) {
		localOffsets.push(offset);
		view.setUint32(offset, 0x04034b50, true); // Local file header signature
		view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
		view.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
		view.setUint16(offset + 8, 0, true); // STORE (no compression)
		view.setUint16(offset + 10, 0, true); // Mod time
		view.setUint16(offset + 12, 0x5421, true); // Deterministic DOS date (2022-01-01)
		view.setUint32(offset + 14, item.crc, true);
		view.setUint32(offset + 18, item.data.length, true);
		view.setUint32(offset + 22, item.data.length, true);
		view.setUint16(offset + 26, item.nameBytes.length, true);
		view.setUint16(offset + 28, 0, true); // Extra field length
		out.set(item.nameBytes, offset + 30);
		out.set(item.data, offset + 30 + item.nameBytes.length);
		offset += 30 + item.nameBytes.length + item.data.length;
	}

	const centralStart = offset;
	for (let i = 0; i < prepared.length; i++) {
		const item = prepared[i];
		const localOffset = localOffsets[i];
		if (!item || localOffset === undefined) continue;
		view.setUint32(offset, 0x02014b50, true); // Central directory header signature
		view.setUint16(offset + 4, 20, true); // Version made by
		view.setUint16(offset + 6, 20, true); // Version needed
		view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
		view.setUint16(offset + 10, 0, true); // STORE
		view.setUint16(offset + 12, 0, true);
		view.setUint16(offset + 14, 0x5421, true);
		view.setUint32(offset + 16, item.crc, true);
		view.setUint32(offset + 20, item.data.length, true);
		view.setUint32(offset + 24, item.data.length, true);
		view.setUint16(offset + 28, item.nameBytes.length, true);
		view.setUint16(offset + 30, 0, true); // Extra length
		view.setUint16(offset + 32, 0, true); // Comment length
		view.setUint16(offset + 34, 0, true); // Disk number start
		view.setUint16(offset + 36, 0, true); // Internal attrs
		view.setUint32(offset + 38, 0, true); // External attrs
		view.setUint32(offset + 42, localOffset, true);
		out.set(item.nameBytes, offset + 46);
		offset += 46 + item.nameBytes.length;
	}

	// End of central directory record
	view.setUint32(offset, 0x06054b50, true);
	view.setUint16(offset + 4, 0, true);
	view.setUint16(offset + 6, 0, true);
	view.setUint16(offset + 8, prepared.length, true);
	view.setUint16(offset + 10, prepared.length, true);
	view.setUint32(offset + 12, centralLength, true);
	view.setUint32(offset + 16, centralStart, true);
	view.setUint16(offset + 20, 0, true);

	return out;
}
