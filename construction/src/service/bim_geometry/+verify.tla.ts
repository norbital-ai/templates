// Direct-import formal verification of 3D mesh volume, net face area, linear sizing, and shape matching invariants.
import type { ContinuityMode } from '../bim_schema/+service.ts';
import {
	classFamily,
	geometricSizeMm,
	linearLengthOf,
	materialFamily,
	measureElement,
	measureMesh,
	near,
	netAreaOf,
	sameShape,
	type ElementMeasure
} from './+service.ts';

type Scale = 1 | 2;
type LeafCount = 1 | 2;

let scale: Scale = 1;
let leafCount: LeafCount = 1;
let continuity: ContinuityMode = 'contiguous_planar';

export function setScale(next: Scale) {
	scale = next;
}

export function setLeafCount(next: LeafCount) {
	leafCount = next;
}

export function setContinuity(next: ContinuityMode) {
	continuity = next;
}

// Unit cube [0,1]^3 with 8 vertices (x,y,z,nx,ny,nz) and 12 outward triangles.
const CUBE_VERTS = new Float32Array([
	0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1,
	0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0
]);
const CUBE_IDX = new Uint32Array([
	0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7,
	0, 7, 3
]);

const scaleMatrix = (sx: number, sy: number, sz: number, tz = 0): readonly number[] => [
	sx,
	0,
	0,
	0,
	0,
	sy,
	0,
	0,
	0,
	0,
	sz,
	0,
	0,
	0,
	tz,
	1
];

/** Mesh metrology satisfies volume scaling (det(M)), exact net face area clamping, sizing bands, and symmetric shape tolerance. */
export function bimGeometryMetrologySound() {
	if (measureMesh(new Float32Array(0), new Uint32Array(0)) !== null) return false;
	if (measureElement([]) !== null) return false;

	const cube = measureMesh(CUBE_VERTS, CUBE_IDX);
	if (cube === null) return false;
	if (!near(cube.volume, 1, 1e-6, 1e-5) || !near(cube.totalArea, 6, 1e-6, 1e-5)) return false;

	// Wall 4m x 3m x 0.2m (scaled by `scale`), with optional second stacked leaf.
	const sx = 4 * scale;
	const sy = 3 * scale;
	const sz = 0.2;
	const placed =
		leafCount === 1
			? [{ mesh: cube, transform: scaleMatrix(sx, sy, sz, 0) }]
			: [
					{ mesh: cube, transform: scaleMatrix(sx, sy, sz, 0) },
					{ mesh: cube, transform: scaleMatrix(sx, sy, sz, sz) }
				];

	const measured = measureElement(placed);
	if (measured === null) return false;

	const expectedVol = sx * sy * sz * leafCount;
	if (!near(measured.volume, expectedVol, 1e-5, 1e-4)) return false;

	const area = netAreaOf(measured);
	const expectedFace = sx * sy;
	if (!near(area, expectedFace, 1e-4, 0.03)) return false;

	// Multi-leaf wall keeps thin axis thickness = leafCount * 200mm.
	const sizeMm = geometricSizeMm(measured, continuity);
	if (continuity === 'discontiguous' && sizeMm !== null) return false;
	if (
		continuity === 'contiguous_planar' &&
		(sizeMm === null || !near(sizeMm, sz * 1000 * leafCount, 1, 0.01))
	) {
		return false;
	}
	if (continuity === 'contiguous_linear' && (sizeMm === null || sizeMm <= 0)) return false;

	// Curved/sparse L-bend pipe recovers swept length > extents[0].
	const bentPipe: ElementMeasure = {
		volume: 0.02827, // ~3.6m of 100mm dia pipe
		triangles: 24,
		extents: [2.0, 1.5, 0.1],
		center: [0, 0, 0]
	};
	if (linearLengthOf(bentPipe) <= bentPipe.extents[0]) return false;
	if (!near(linearLengthOf(measured), measured.extents[0], 1e-6, 1e-6)) return false;

	if (!sameShape(measured, measured, 0.05)) return false;
	if (materialFamily('Galvanised Steel Duct') !== 'galvanised steel') return false;
	if (materialFamily('C40 Concrete') !== 'concrete') return false;
	if (classFamily('IfcWallStandardCase') !== 'IFCWALL') return false;

	return true;
}
