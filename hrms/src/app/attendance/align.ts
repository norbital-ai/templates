/**
 * Canonical 5-point Umeyama similarity alignment (112x112 ArcFace template), photometric
 * normalization (gray-world white balance + specular sweat/glare rolloff + local CLAHE contrast),
 * and strict capture-time face quality & 3D-parallax assessment.
 *
 * Pure TypeScript over RGBA pixel buffers so the exact same preprocessing executes in browsers
 * (laptop webcam, iOS Safari, Android Chrome, wall tablets) and deterministic Node/Vitest tests.
 */
import {
	ARCFACE_INPUT_SIZE,
	QUALITY_MAX_CENTER_OFFSET,
	QUALITY_MAX_CLIPPED_RATIO,
	QUALITY_MAX_FACE_SHARE,
	QUALITY_MAX_LR_LUMA_DELTA,
	QUALITY_MAX_LUMA,
	QUALITY_MAX_ROLL_DEG,
	QUALITY_MIN_3D_DEPTH_RATIO,
	QUALITY_MIN_CONFIDENCE,
	QUALITY_MIN_EYE_OPENNESS,
	QUALITY_MIN_FACE_SHARE,
	QUALITY_MIN_IOD_PX,
	QUALITY_MIN_LUMA,
	QUALITY_MIN_SHARPNESS
} from './config.js';

export type Point2D = readonly [number, number];
export type Point3D = readonly [number, number, number?];
export type FivePoints = readonly [Point2D, Point2D, Point2D, Point2D, Point2D];

/** Standard InsightFace / ArcFace 112x112 reference coordinates: L-eye, R-eye, nose, L-mouth, R-mouth. */
export const ARCFACE_DST_112: FivePoints = [
	[38.2946, 51.6963],
	[73.5318, 51.5014],
	[56.0252, 71.7366],
	[41.5493, 92.3655],
	[70.7299, 92.2041]
];

/** 2D similarity transform mapping source (x, y) -> target (a*x - b*y + tx, b*x + a*y + ty). */
export type SimilarityTransform = Readonly<{
	a: number;
	b: number;
	tx: number;
	ty: number;
	scale: number;
}>;

/**
 * Closed-form 2D Umeyama similarity transform (rotation + uniform scale + translation, zero shear).
 * Minimizes sum ||T(src_i) - dst_i||^2 over the 5 canonical facial landmarks.
 */
export const estimateSimilarityTransform = (
	src: FivePoints,
	dst: FivePoints = ARCFACE_DST_112
): SimilarityTransform | null => {
	const n = 5;
	let sx = 0,
		sy = 0,
		dx = 0,
		dy = 0;
	for (let i = 0; i < n; i += 1) {
		const s = src[i];
		const d = dst[i];
		if (s === undefined || d === undefined) return null;
		sx += s[0];
		sy += s[1];
		dx += d[0];
		dy += d[1];
	}
	sx /= n;
	sy /= n;
	dx /= n;
	dy /= n;

	let varSrc = 0;
	let c1 = 0;
	let c2 = 0;
	for (let i = 0; i < n; i += 1) {
		const s = src[i];
		const d = dst[i];
		if (s === undefined || d === undefined) return null;
		const ux = s[0] - sx;
		const uy = s[1] - sy;
		const vx = d[0] - dx;
		const vy = d[1] - dy;
		varSrc += ux * ux + uy * uy;
		c1 += ux * vx + uy * vy;
		c2 += ux * vy - uy * vx;
	}
	if (!Number.isFinite(varSrc) || varSrc < 1e-6) return null;
	const a = c1 / varSrc;
	const b = c2 / varSrc;
	const tx = dx - (a * sx - b * sy);
	const ty = dy - (b * sx + a * sy);
	const scale = Math.hypot(a, b);
	if (!Number.isFinite(scale) || scale < 1e-6) return null;
	return { a, b, tx, ty, scale };
};

export const applySimilarityTransform = (t: SimilarityTransform, p: Point2D): Point2D => [
	t.a * p[0] - t.b * p[1] + t.tx,
	t.b * p[0] + t.a * p[1] + t.ty
];

/** Extract 5 canonical ArcFace points from Human/MediaPipe's 468-point FaceMesh. */
export const fivePointsFromMesh = (mesh: readonly Point3D[]): FivePoints | null => {
	if (mesh.length < 468) return null;
	const p = (idx: number): Point3D | undefined => mesh[idx];
	const lOut = p(33),
		lIn = p(133),
		rIn = p(362),
		rOut = p(263),
		nose = p(1),
		lMouth = p(61),
		rMouth = p(291);
	if (
		lOut === undefined ||
		lIn === undefined ||
		rIn === undefined ||
		rOut === undefined ||
		nose === undefined ||
		lMouth === undefined ||
		rMouth === undefined
	)
		return null;
	const leftEye: Point2D = [(lOut[0] + lIn[0]) / 2, (lOut[1] + lIn[1]) / 2];
	const rightEye: Point2D = [(rIn[0] + rOut[0]) / 2, (rIn[1] + rOut[1]) / 2];
	// Ensure leftEye is image-left (smaller x) matching ArcFace target convention.
	const orderedEyes: readonly [Point2D, Point2D] =
		leftEye[0] <= rightEye[0] ? [leftEye, rightEye] : [rightEye, leftEye];
	const lm: Point2D = [lMouth[0], lMouth[1]];
	const rm: Point2D = [rMouth[0], rMouth[1]];
	const orderedMouth: readonly [Point2D, Point2D] = lm[0] <= rm[0] ? [lm, rm] : [rm, lm];
	return [orderedEyes[0], orderedEyes[1], [nose[0], nose[1]], orderedMouth[0], orderedMouth[1]];
};

const dist2 = (a: Point3D, b: Point3D): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Minimum Eye Aspect Ratio (EAR) across both eyes; low values indicate blinks or occlusion. */
export const eyeOpennessFromMesh = (mesh: readonly Point3D[]): number => {
	if (mesh.length < 468) return 0;
	const ear = (outIdx: number, inIdx: number, topIdx: number, botIdx: number): number => {
		const o = mesh[outIdx],
			i = mesh[inIdx],
			t = mesh[topIdx],
			b = mesh[botIdx];
		if (!o || !i || !t || !b) return 0;
		const w = dist2(o, i);
		return w > 1 ? dist2(t, b) / w : 0;
	};
	return Math.min(ear(33, 133, 159, 145), ear(362, 263, 386, 374));
};

/**
 * 3D nose-prominence ratio from MediaPipe FaceMesh z-coordinates: real 3D faces have a nose tip
 * measurably forward of the cheekbones (`mesh[234]`, `mesh[454]`), whereas flat prints/screens compress z.
 */
export const faceDepthRatioFromMesh = (mesh: readonly Point3D[]): number => {
	const nose = mesh[1],
		leftCheek = mesh[234],
		rightCheek = mesh[454];
	if (!nose || !leftCheek || !rightCheek) return 0;
	const cheekSpan = Math.hypot(rightCheek[0] - leftCheek[0], rightCheek[1] - leftCheek[1]);
	if (cheekSpan < 1) return 0;
	const cheekZ = ((leftCheek[2] ?? 0) + (rightCheek[2] ?? 0)) / 2;
	return Math.abs(cheekZ - (nose[2] ?? 0)) / cheekSpan;
};

/** Bilinear warp from a source RGBA buffer into a canonical 112x112 RGBA aligned face crop. */
export const warpFace112 = (
	srcRgba: Uint8ClampedArray,
	srcWidth: number,
	srcHeight: number,
	transform: SimilarityTransform
): Uint8ClampedArray => {
	const size = ARCFACE_INPUT_SIZE;
	const out = new Uint8ClampedArray(size * size * 4);
	// Invert similarity transform: T^-1(u, v)
	const det = transform.a * transform.a + transform.b * transform.b;
	const ia = transform.a / det;
	const ib = -transform.b / det;
	const maxX = srcWidth - 1;
	const maxY = srcHeight - 1;

	for (let y = 0; y < size; y += 1) {
		const dy = y - transform.ty;
		for (let x = 0; x < size; x += 1) {
			const dx = x - transform.tx;
			const sx = ia * dx - ib * dy;
			const sy = ib * dx + ia * dy;
			const dstIdx = (y * size + x) * 4;
			const cx = Math.max(0, Math.min(maxX, sx));
			const cy = Math.max(0, Math.min(maxY, sy));
			const x0 = Math.floor(cx);
			const y0 = Math.floor(cy);
			const x1 = Math.min(maxX, x0 + 1);
			const y1 = Math.min(maxY, y0 + 1);
			const fx = cx - x0;
			const fy = cy - y0;
			const w00 = (1 - fx) * (1 - fy);
			const w10 = fx * (1 - fy);
			const w01 = (1 - fx) * fy;
			const w11 = fx * fy;
			const i00 = (y0 * srcWidth + x0) * 4;
			const i10 = (y0 * srcWidth + x1) * 4;
			const i01 = (y1 * srcWidth + x0) * 4;
			const i11 = (y1 * srcWidth + x1) * 4;

			out[dstIdx] = Math.round(
				(srcRgba[i00] ?? 0) * w00 +
					(srcRgba[i10] ?? 0) * w10 +
					(srcRgba[i01] ?? 0) * w01 +
					(srcRgba[i11] ?? 0) * w11
			);
			out[dstIdx + 1] = Math.round(
				(srcRgba[i00 + 1] ?? 0) * w00 +
					(srcRgba[i10 + 1] ?? 0) * w10 +
					(srcRgba[i01 + 1] ?? 0) * w01 +
					(srcRgba[i11 + 1] ?? 0) * w11
			);
			out[dstIdx + 2] = Math.round(
				(srcRgba[i00 + 2] ?? 0) * w00 +
					(srcRgba[i10 + 2] ?? 0) * w10 +
					(srcRgba[i01 + 2] ?? 0) * w01 +
					(srcRgba[i11 + 2] ?? 0) * w11
			);
			out[dstIdx + 3] = 255;
		}
	}
	return out;
};

const clamp255 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/**
 * Photometric normalization for cross-device, cross-lighting, and sweat/specular robustness:
 * 1. Clamped gray-world white balance (neutralizes laptop vs mobile ISP and warm/fluorescent tint).
 * 2. Soft-knee specular highlight compression (tames sweaty forehead / spectacle lens glare).
 * 3. Mild gamma + 4x4 tiled CLAHE luminance equalization (normalizes backlight and dim rooms).
 */
export const normalizePhotometric112 = (rgba: Uint8ClampedArray): Uint8ClampedArray => {
	const size = ARCFACE_INPUT_SIZE;
	const pixels = size * size;
	// 1. Gray-world white balance estimated on central face region [16..96]
	let sumR = 0,
		sumG = 0,
		sumB = 0,
		count = 0;
	for (let y = 16; y < 96; y += 1) {
		for (let x = 16; x < 96; x += 1) {
			const i = (y * size + x) * 4;
			const r = rgba[i] ?? 0;
			const g = rgba[i + 1] ?? 0;
			const b = rgba[i + 2] ?? 0;
			// Exclude saturated specular pixels from white-balance estimate
			if (r > 245 && g > 245 && b > 245) continue;
			sumR += r;
			sumG += g;
			sumB += b;
			count += 1;
		}
	}
	const avgR = count > 0 ? sumR / count : 128;
	const avgG = count > 0 ? sumG / count : 128;
	const avgB = count > 0 ? sumB / count : 128;
	const gray = (avgR + avgG + avgB) / 3;
	const clampGain = (g: number) => Math.max(0.78, Math.min(1.32, g));
	const gainR = avgR > 8 ? clampGain(gray / avgR) : 1;
	const gainG = avgG > 8 ? clampGain(gray / avgG) : 1;
	const gainB = avgB > 8 ? clampGain(gray / avgB) : 1;

	// Build white-balanced + specular-compressed RGB and luminance plane
	const balR = new Float32Array(pixels);
	const balG = new Float32Array(pixels);
	const balB = new Float32Array(pixels);
	const luma = new Uint8Array(pixels);
	const softKnee = (v: number): number => (v <= 220 ? v : 220 + (v - 220) * 0.45);
	for (let p = 0; p < pixels; p += 1) {
		const i = p * 4;
		const r = softKnee(Math.min(255, (rgba[i] ?? 0) * gainR));
		const g = softKnee(Math.min(255, (rgba[i + 1] ?? 0) * gainG));
		const b = softKnee(Math.min(255, (rgba[i + 2] ?? 0) * gainB));
		balR[p] = r;
		balG[p] = g;
		balB[p] = b;
		luma[p] = clamp255(0.299 * r + 0.587 * g + 0.114 * b);
	}

	// 2. Mild 4x4 tiled CLAHE (28x28 tiles, 64 bins, clip limit 2.2) blended 35% with original luma
	// so identity shading is preserved while shadows/backlight lift cleanly.
	const grid = 4;
	const tile = size / grid; // 28
	const bins = 64;
	const binScale = bins / 256;
	const clipLimit = Math.max(2, Math.round((tile * tile * 2.2) / bins));
	const cdfs: Float32Array[] = [];
	for (let ty = 0; ty < grid; ty += 1) {
		for (let tx = 0; tx < grid; tx += 1) {
			const hist = new Int32Array(bins);
			for (let y = ty * tile; y < (ty + 1) * tile; y += 1) {
				for (let x = tx * tile; x < (tx + 1) * tile; x += 1) {
					const b = Math.min(bins - 1, Math.floor((luma[y * size + x] ?? 0) * binScale));
					hist[b] = (hist[b] ?? 0) + 1;
				}
			}
			let excess = 0;
			for (let b = 0; b < bins; b += 1) {
				const h = hist[b] ?? 0;
				if (h > clipLimit) {
					excess += h - clipLimit;
					hist[b] = clipLimit;
				}
			}
			const redist = excess / bins;
			const cdf = new Float32Array(bins);
			let acc = 0;
			const total = tile * tile;
			for (let b = 0; b < bins; b += 1) {
				acc += (hist[b] ?? 0) + redist;
				cdf[b] = (acc / total) * 255;
			}
			cdfs.push(cdf);
		}
	}

	const out = new Uint8ClampedArray(pixels * 4);
	for (let y = 0; y < size; y += 1) {
		const gy = (y + 0.5) / tile - 0.5;
		const ty0 = Math.max(0, Math.min(grid - 1, Math.floor(gy)));
		const ty1 = Math.min(grid - 1, ty0 + 1);
		const wy = Math.max(0, Math.min(1, gy - ty0));
		for (let x = 0; x < size; x += 1) {
			const gx = (x + 0.5) / tile - 0.5;
			const tx0 = Math.max(0, Math.min(grid - 1, Math.floor(gx)));
			const tx1 = Math.min(grid - 1, tx0 + 1);
			const wx = Math.max(0, Math.min(1, gx - tx0));
			const p = y * size + x;
			const yOrig = luma[p] ?? 0;
			const bin = Math.min(bins - 1, Math.floor(yOrig * binScale));
			const c00 = cdfs[ty0 * grid + tx0]?.[bin] ?? yOrig;
			const c10 = cdfs[ty0 * grid + tx1]?.[bin] ?? yOrig;
			const c01 = cdfs[ty1 * grid + tx0]?.[bin] ?? yOrig;
			const c11 = cdfs[ty1 * grid + tx1]?.[bin] ?? yOrig;
			const yEq = (c00 * (1 - wx) + c10 * wx) * (1 - wy) + (c01 * (1 - wx) + c11 * wx) * wy;
			const yTarget = yOrig * 0.65 + yEq * 0.35;
			const ratio = yOrig > 4 ? Math.max(0.65, Math.min(1.6, yTarget / yOrig)) : 1;
			const i = p * 4;
			out[i] = clamp255((balR[p] ?? 0) * ratio);
			out[i + 1] = clamp255((balG[p] ?? 0) * ratio);
			out[i + 2] = clamp255((balB[p] ?? 0) * ratio);
			out[i + 3] = 255;
		}
	}
	return out;
};

/** InsightFace ArcFace NCHW float32 RGB input normalized to [-1, 1]: `(pixel - 127.5) / 127.5`. */
export const toArcFaceTensorData = (rgba112: Uint8ClampedArray): Float32Array => {
	const pixels = ARCFACE_INPUT_SIZE * ARCFACE_INPUT_SIZE;
	const data = new Float32Array(pixels * 3);
	for (let p = 0; p < pixels; p += 1) {
		const i = p * 4;
		data[p] = ((rgba112[i] ?? 0) - 127.5) / 127.5;
		data[pixels + p] = ((rgba112[i + 1] ?? 0) - 127.5) / 127.5;
		data[2 * pixels + p] = ((rgba112[i + 2] ?? 0) - 127.5) / 127.5;
	}
	return data;
};

export type QualityFailureReason =
	| 'no_face'
	| 'multiple_faces'
	| 'low_confidence'
	| 'too_far'
	| 'too_close'
	| 'off_center'
	| 'tilted_head'
	| 'blurry'
	| 'too_dark'
	| 'too_bright'
	| 'uneven_lighting'
	| 'eyes_occluded'
	| 'flat_surface';

export type FaceQualityMetrics = Readonly<{
	iodPx: number;
	sharpness: number;
	meanLuma: number;
	clippedRatio: number;
	lrLumaDelta: number;
	eyeOpenness: number;
	depthRatio: number;
	faceShare: number;
	centerOffset: number;
}>;

export type FaceQualityAssessment =
	| Readonly<{ ok: true; qualityScore: number; metrics: FaceQualityMetrics }>
	| Readonly<{ ok: false; reason: QualityFailureReason; metrics: FaceQualityMetrics }>;

/** Laplacian variance on central [16..96] facial ROI of the aligned 112x112 crop. */
export const measureCropMetrics = (
	rawRgba112: Uint8ClampedArray
): Readonly<{
	sharpness: number;
	meanLuma: number;
	clippedRatio: number;
	lrLumaDelta: number;
}> => {
	const size = ARCFACE_INPUT_SIZE;
	const gray = new Float32Array(size * size);
	let sumLuma = 0;
	let clipped = 0;
	let leftLuma = 0,
		leftCount = 0;
	let rightLuma = 0,
		rightCount = 0;
	let roiCount = 0;

	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const i = (y * size + x) * 4;
			const l =
				0.299 * (rawRgba112[i] ?? 0) +
				0.587 * (rawRgba112[i + 1] ?? 0) +
				0.114 * (rawRgba112[i + 2] ?? 0);
			gray[y * size + x] = l;
			if (x >= 16 && x < 96 && y >= 16 && y < 96) {
				sumLuma += l;
				roiCount += 1;
				if (l < 12 || l > 245) clipped += 1;
				if (x < 56) {
					leftLuma += l;
					leftCount += 1;
				} else {
					rightLuma += l;
					rightCount += 1;
				}
			}
		}
	}

	let lapSum = 0;
	let lapSqSum = 0;
	let lapCount = 0;
	for (let y = 18; y < 94; y += 1) {
		for (let x = 18; x < 94; x += 1) {
			const c = gray[y * size + x] ?? 0;
			const lap =
				(gray[(y - 1) * size + x] ?? c) +
				(gray[(y + 1) * size + x] ?? c) +
				(gray[y * size + (x - 1)] ?? c) +
				(gray[y * size + (x + 1)] ?? c) -
				4 * c;
			lapSum += lap;
			lapSqSum += lap * lap;
			lapCount += 1;
		}
	}
	const meanLap = lapCount > 0 ? lapSum / lapCount : 0;
	const sharpness = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - meanLap * meanLap) : 0;
	const meanLuma = roiCount > 0 ? sumLuma / roiCount : 0;
	const clippedRatio = roiCount > 0 ? clipped / roiCount : 1;
	const lrLumaDelta =
		leftCount > 0 && rightCount > 0 ? Math.abs(leftLuma / leftCount - rightLuma / rightCount) : 0;
	return { sharpness, meanLuma, clippedRatio, lrLumaDelta };
};

/**
 * Full strict frame-quality assessment used by both circular enrollment and kiosk capture.
 * Returns a single actionable blocker if any quality invariant fails.
 */
export const assessFaceQuality = (input: {
	readonly faceCount: number;
	readonly score: number;
	readonly box: readonly [number, number, number, number];
	readonly imageWidth: number;
	readonly imageHeight: number;
	readonly fivePoints: FivePoints;
	readonly mesh: readonly Point3D[];
	readonly rollDeg: number;
	readonly rawRgba112: Uint8ClampedArray;
	/** Relax eye-openness & L/R symmetry slightly during strong head turns in Phase 2 sweep. */
	readonly angled?: boolean;
}): FaceQualityAssessment => {
	const crop = measureCropMetrics(input.rawRgba112);
	const iodPx = Math.hypot(
		input.fivePoints[1][0] - input.fivePoints[0][0],
		input.fivePoints[1][1] - input.fivePoints[0][1]
	);
	const eyeOpenness = eyeOpennessFromMesh(input.mesh);
	const depthRatio = faceDepthRatioFromMesh(input.mesh);
	const [bx, by, bw, bh] = input.box;
	const minDim = Math.max(1, Math.min(input.imageWidth, input.imageHeight));
	const faceShare = bh / minDim;
	const cx = (bx + bw / 2) / Math.max(1, input.imageWidth) - 0.5;
	const cy = (by + bh / 2) / Math.max(1, input.imageHeight) - 0.5;
	const centerOffset = Math.hypot(cx, cy);

	const metrics: FaceQualityMetrics = {
		iodPx,
		sharpness: crop.sharpness,
		meanLuma: crop.meanLuma,
		clippedRatio: crop.clippedRatio,
		lrLumaDelta: crop.lrLumaDelta,
		eyeOpenness,
		depthRatio,
		faceShare,
		centerOffset
	};

	if (input.faceCount === 0) return { ok: false, reason: 'no_face', metrics };
	if (input.faceCount > 1) return { ok: false, reason: 'multiple_faces', metrics };
	if (input.score < QUALITY_MIN_CONFIDENCE) return { ok: false, reason: 'low_confidence', metrics };
	if (iodPx < QUALITY_MIN_IOD_PX || faceShare < QUALITY_MIN_FACE_SHARE)
		return { ok: false, reason: 'too_far', metrics };
	if (faceShare > QUALITY_MAX_FACE_SHARE) return { ok: false, reason: 'too_close', metrics };
	if (centerOffset > QUALITY_MAX_CENTER_OFFSET) return { ok: false, reason: 'off_center', metrics };
	if (Math.abs(input.rollDeg) > QUALITY_MAX_ROLL_DEG)
		return { ok: false, reason: 'tilted_head', metrics };
	if (crop.sharpness < QUALITY_MIN_SHARPNESS) return { ok: false, reason: 'blurry', metrics };
	if (crop.meanLuma < QUALITY_MIN_LUMA) return { ok: false, reason: 'too_dark', metrics };
	if (crop.meanLuma > QUALITY_MAX_LUMA || crop.clippedRatio > QUALITY_MAX_CLIPPED_RATIO)
		return { ok: false, reason: 'too_bright', metrics };
	const maxDelta = input.angled ? QUALITY_MAX_LR_LUMA_DELTA * 1.25 : QUALITY_MAX_LR_LUMA_DELTA;
	if (crop.lrLumaDelta > maxDelta) return { ok: false, reason: 'uneven_lighting', metrics };
	const minEar = input.angled ? QUALITY_MIN_EYE_OPENNESS * 0.75 : QUALITY_MIN_EYE_OPENNESS;
	if (eyeOpenness < minEar) return { ok: false, reason: 'eyes_occluded', metrics };
	if (depthRatio < QUALITY_MIN_3D_DEPTH_RATIO)
		return { ok: false, reason: 'flat_surface', metrics };

	// Composite [0..1] quality score weighting sharpness, resolution, balanced exposure, and centering.
	const sharpScore = Math.min(1, crop.sharpness / 180);
	const sizeScore = Math.min(1, iodPx / 95);
	const lumaScore = 1 - Math.min(1, Math.abs(crop.meanLuma - 132) / 90);
	const centerScore = 1 - Math.min(1, centerOffset / QUALITY_MAX_CENTER_OFFSET);
	const qualityScore =
		Math.round(
			(sharpScore * 0.4 + sizeScore * 0.25 + lumaScore * 0.2 + centerScore * 0.15) * 1000
		) / 1000;
	return { ok: true, qualityScore, metrics };
};
