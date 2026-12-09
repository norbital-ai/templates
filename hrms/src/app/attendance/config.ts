/**
 * Kiosk & biometric constants.
 *
 * Large ML weights never ship inside workspace releases: Human's detector/mesh weights come from
 * jsDelivr at the pinned `@vladmandic/human` version, MiniFASNet from jsDelivr at a commit of the
 * public templates repository, and ArcFace ResNet-50 (`w600k_r50`) from Hugging Face at an immutable
 * commit SHA, cached permanently in the browser Cache API.
 */

/** The workspace's own kiosk assets (narration clips), under its workspace base. */
export const KIOSK_ASSET_BASE = `${typeof document === 'undefined' ? '' : (document.querySelector('meta[name="fuselage-base"]')?.getAttribute('content') ?? '')}/assets`;

/** Human detector + 468-point 3D FaceMesh models (jsDelivr, pinned to package.json version). */
export const KIOSK_MODEL_BASE = 'https://cdn.jsdelivr.net/npm/@vladmandic/human@3.3.6/models/';

/** MiniFASNet anti-spoof ensemble (`assets/models/SOURCE.md`): jsDelivr's immutable copy at a commit of the public templates repository. */
export const ANTI_SPOOF_MODEL_URL =
	'https://cdn.jsdelivr.net/gh/norbital-ai/templates@914350d79f4f7c579fc817e4cd882c62171bf063/hrms/assets/models/minifasnet.onnx';

/** InsightFace buffalo_l ArcFace ResNet-50 (w600k_r50, 512-d L2-normalized), pinned immutable commit. */
export const ARCFACE_MODEL_ID = 'arcface-w600k-r50-v1';
export const ARCFACE_MODEL_URL =
	'https://huggingface.co/immich-app/buffalo_l/resolve/d09715916a0778919a770c343533641e250b8699/recognition/model.onnx';
export const ARCFACE_MODEL_CACHE = 'norbital-face-models-v1';
export const ARCFACE_EMBEDDING_DIM = 512;
export const ARCFACE_INPUT_SIZE = 112;

/** The narration clips: `assets/kiosk-voice/<language>/<key>.mp3`. */
export const KIOSK_VOICE_BASE = `${KIOSK_ASSET_BASE}/kiosk-voice/`;

/** Human model keys required for 3D face tracking, canonical 5-pt alignment, and pose estimation. */
export const KIOSK_REQUIRED_MODELS: readonly string[] = ['blazeface', 'facemesh'];

/** MiniFASNet real-class probability thresholds (high confidence vs borderline micro-motion check). */
export const KIOSK_LIVE_MIN = 0.8;
export const KIOSK_LIVE_BORDERLINE_MIN = 0.62;

/** ArcFace ResNet-50 1:N matching operating points (cosine similarity in [-1, 1]). */
export const KIOSK_MATCH_MIN_SIMILARITY = 0.48;
export const KIOSK_IMPOSTOR_MARGIN = 0.08;
/** Minimum similarity between an enrollment rotation shot and the frontal anchor (prevents person swap). */
export const ENROLL_COHERENCE_MIN_SIMILARITY = 0.44;
/** Minimum similarity to consider consecutive kiosk frames the same person. */
export const KIOSK_SAME_PERSON_MIN_SIMILARITY = 0.52;

/** Number of sharp, live frames fused for a kiosk identification probe when no earlier frame settles it. */
export const KIOSK_PROBE_FRAMES = 4;
/**
 * A clear match settles on its first live frame: well above the match floor, well clear of the runner-up, and
 * live at the full threshold. Anything less waits for the fused probe of `KIOSK_PROBE_FRAMES`.
 */
export const KIOSK_CONFIDENT_SIMILARITY = 0.6;
export const KIOSK_CONFIDENT_MARGIN = 0.15;

/** Capture quality gate thresholds (calibrated for 640x480 analysis canvas & 112x112 aligned crop). */
export const QUALITY_MIN_CONFIDENCE = 0.72;
export const QUALITY_MIN_IOD_PX = 42;
export const QUALITY_MIN_SHARPNESS = 35;
export const QUALITY_MIN_LUMA = 48;
export const QUALITY_MAX_LUMA = 218;
export const QUALITY_MAX_CLIPPED_RATIO = 0.16;
export const QUALITY_MAX_LR_LUMA_DELTA = 62;
export const QUALITY_MIN_EYE_OPENNESS = 0.14;
export const QUALITY_MIN_FACE_SHARE = 0.3;
export const QUALITY_MAX_FACE_SHARE = 0.82;
export const QUALITY_MAX_CENTER_OFFSET = 0.32;
export const QUALITY_MAX_ROLL_DEG = 18;
export const QUALITY_MIN_3D_DEPTH_RATIO = 0.08;

/** The pause between analysed frames: about one camera frame. Inference never overlaps; a frame already analysed is skipped. */
export const KIOSK_LOOP_MS = 16;

/** Faces smaller than this are background, not the person at the kiosk. */
export const KIOSK_MIN_FACE_PX = 80;

/** Human's returned boxes retain this recognition padding, including when mesh is enabled. */
export const KIOSK_DETECTOR_SCALE = 1.4;

/** Capture resolution: 720p camera stream analysed at 640x480. */
export const KIOSK_CAPTURE_WIDTH = 1280;
export const KIOSK_CAPTURE_HEIGHT = 720;
export const KIOSK_ANALYSE_WIDTH = 640;
export const KIOSK_ANALYSE_HEIGHT = 480;
