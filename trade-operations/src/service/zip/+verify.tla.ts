// Direct-import formal verification of `./+service.ts` (`crc32`, `uniqueZipNames`, `buildZipArchive`).
import { buildZipArchive, crc32, uniqueZipNames } from './+service.ts';

type ZipCase = 'empty' | 'single' | 'duplicate_names' | 'traversal_and_utf8';

let activeCase: ZipCase = 'single';

export function setZipCase(next: ZipCase) {
	activeCase = next;
}

const enc = new TextEncoder();

/** `crc32`, `uniqueZipNames`, and `buildZipArchive` preserve exact signatures, entry counts, offsets, UTF-8 names, and path-traversal safety. */
export function zipArchiveInvariantsHold(): boolean {
	// Known IEEE CRC-32 test vector: CRC32("123456789") === 0xcbf43926.
	if (crc32(enc.encode('123456789')) !== 0xcbf43926) return false;
	if (crc32(new Uint8Array(0)) !== 0) return false;

	const entries =
		activeCase === 'empty'
			? []
			: activeCase === 'single'
				? [{ name: 'TR-2026-0001-contract.pdf', bytes: enc.encode('%PDF-1.4\nhello') }]
				: activeCase === 'duplicate_names'
					? [
							{ name: 'TR-2026-0001-contract.pdf', bytes: enc.encode('pdf-1') },
							{ name: 'TR-2026-0001-contract.pdf', bytes: enc.encode('pdf-2') }
						]
					: [
							{ name: '../../evil/合同-1.pdf', bytes: enc.encode('zh-pdf') },
							{ name: '', bytes: enc.encode('fallback') }
						];

	const names = uniqueZipNames(entries.map((e) => e.name));
	if (names.length !== entries.length) return false;
	if (new Set(names).size !== names.length) return false;
	for (const name of names) {
		if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
	}

	const zip = buildZipArchive(entries);
	if (zip.length < 22) return false;
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const eocd = zip.length - 22;
	if (view.getUint32(eocd, true) !== 0x06054b50) return false;
	if (view.getUint16(eocd + 8, true) !== entries.length) return false;
	if (view.getUint16(eocd + 10, true) !== entries.length) return false;

	const cdSize = view.getUint32(eocd + 12, true);
	const cdStart = view.getUint32(eocd + 16, true);
	if (cdStart + cdSize !== eocd) return false;

	// Walk every central directory entry and verify its corresponding local header + CRC + payload.
	let pos = cdStart;
	for (let i = 0; i < entries.length; i++) {
		const expected = entries[i];
		if (!expected) return false;
		if (view.getUint32(pos, true) !== 0x02014b50) return false;
		const flags = view.getUint16(pos + 8, true);
		const crc = view.getUint32(pos + 16, true);
		const size = view.getUint32(pos + 20, true);
		const nameLen = view.getUint16(pos + 28, true);
		const localOffset = view.getUint32(pos + 42, true);
		if (flags !== 0x0800) return false;
		if (crc !== crc32(expected.bytes)) return false;
		if (size !== expected.bytes.length) return false;
		if (view.getUint32(localOffset, true) !== 0x04034b50) return false;
		if (view.getUint32(localOffset + 14, true) !== crc) return false;
		const payloadStart = localOffset + 30 + nameLen;
		for (let b = 0; b < expected.bytes.length; b++) {
			if (zip[payloadStart + b] !== expected.bytes[b]) return false;
		}
		pos += 46 + nameLen;
	}
	return pos === eocd;
}
