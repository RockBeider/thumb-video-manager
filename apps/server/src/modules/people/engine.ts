import type { InferenceSession } from 'onnxruntime-node';
import sharp from 'sharp';
import { FACE_SHEET } from '@tvm/shared';
import type { CoreDeps, DetectedFace, FaceEngine, Frame } from '../../core/contracts.ts';
import { alignFace, FACE_SIZE, type Point } from './align.ts';
import { DETECTOR, loadModel, MASK_CLASSIFIER, readModel, RECOGNIZER } from './models.ts';

const INPUT = 640;
const MASK_INPUT = 224;
const STRIDES = [8, 16, 32] as const;
/** 묶기에 쓸 얼굴의 조건. 흐리거나 작거나 옆으로 돌아간 얼굴은 다른 사람과 잘 섞인다. */
const MIN_SCORE = 0.8;
const MIN_SIZE = 60;
const MAX_YAW = 0.35;
const MAX_OVERLAP = 0.3;

export interface Candidate {
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 화면 왼쪽 눈, 오른쪽 눈, 코, 왼쪽 입꼬리, 오른쪽 입꼬리 */
  landmarks: Point[];
}

type Outputs = Record<string, { data: ArrayLike<number> }>;

/** YuNet의 출력을 장면 좌표의 얼굴로 바꾼다. scale은 장면을 입력 크기로 줄인 비율이다. */
export function decode(outputs: Outputs, scale: number): Candidate[] {
  const found: Candidate[] = [];
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  for (const stride of STRIDES) {
    const [cls, obj, box, points] = ['cls', 'obj', 'bbox', 'kps'].map((name) => outputs[`${name}_${stride}`]!.data) as [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];
    const cols = INPUT / stride;
    const unit = stride / scale;
    for (let i = 0; i < cols * cols; i++) {
      const score = Math.sqrt(clamp(cls[i]!) * clamp(obj[i]!));
      if (score < MIN_SCORE) continue;
      const [col, row] = [i % cols, Math.floor(i / cols)];
      const width = Math.exp(box[i * 4 + 2]!) * unit;
      const height = Math.exp(box[i * 4 + 3]!) * unit;
      found.push({
        score,
        x: (box[i * 4]! + col) * unit - width / 2,
        y: (box[i * 4 + 1]! + row) * unit - height / 2,
        width,
        height,
        landmarks: Array.from({ length: 5 }, (_, j): Point => [(points[i * 10 + j * 2]! + col) * unit, (points[i * 10 + j * 2 + 1]! + row) * unit]),
      });
    }
  }
  return suppress(found);
}

/** 겹치는 후보는 점수가 가장 높은 것만 남긴다. */
function suppress(found: Candidate[]): Candidate[] {
  const kept: Candidate[] = [];
  for (const a of found.toSorted((x, y) => y.score - x.score)) {
    const overlaps = kept.some((b) => {
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      const shared = Math.max(0, w) * Math.max(0, h);
      return shared / (a.width * a.height + b.width * b.height - shared) >= MAX_OVERLAP;
    });
    if (!overlaps) kept.push(a);
  }
  return kept;
}

export function isUsable({ width, height, landmarks }: Candidate): boolean {
  const [left, right, nose] = landmarks as [Point, Point, Point, ...Point[]];
  const eyes = Math.hypot(right[0] - left[0], right[1] - left[1]);
  const yaw = Math.abs(nose[0] - (left[0] + right[0]) / 2) / (eyes || 1);
  return Math.max(width, height) >= MIN_SIZE && yaw <= MAX_YAW;
}

const raw = ({ width, height }: Frame) => ({ raw: { width, height, channels: 3 as const } });

/** 장면을 비율대로 줄여 왼쪽 위에 놓고 나머지를 검게 채운 BGR 평면 */
async function detectorInput(frame: Frame): Promise<{ input: Float32Array; scale: number }> {
  const scale = Math.min(INPUT / frame.width, INPUT / frame.height);
  const [width, height] = [Math.max(1, Math.round(frame.width * scale)), Math.max(1, Math.round(frame.height * scale))];
  const pixels = await sharp(frame.data, raw(frame))
    .resize(width, height, { fit: 'fill' })
    .extend({ right: INPUT - width, bottom: INPUT - height, background: '#000' })
    .raw()
    .toBuffer();
  const count = INPUT * INPUT;
  const input = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    input[i] = pixels[i * 3 + 2]!;
    input[count + i] = pixels[i * 3 + 1]!;
    input[count * 2 + i] = pixels[i * 3]!;
  }
  return { input, scale };
}

/** 얼굴 둘레를 조금 남기고 정사각형으로 자른다. */
async function cropTile(frame: Frame, face: Candidate): Promise<Buffer> {
  const side = Math.max(face.width, face.height) * 1.25;
  const left = Math.min(frame.width - 1, Math.max(0, Math.round(face.x + face.width / 2 - side / 2)));
  const top = Math.min(frame.height - 1, Math.max(0, Math.round(face.y + face.height / 2 - side / 2)));
  const width = Math.min(frame.width - left, Math.max(1, Math.round(side)));
  const height = Math.min(frame.height - top, Math.max(1, Math.round(side)));
  return sharp(frame.data, raw(frame)).extract({ left, top, width, height }).resize(FACE_SHEET.tileSize, FACE_SHEET.tileSize, { fit: 'cover' }).raw().toBuffer();
}

/** 색 순서 RGB, 픽셀마다 채널을 이어 놓은 -1~1 값 */
async function maskInput(tile: Buffer): Promise<Float32Array> {
  const { tileSize } = FACE_SHEET;
  const pixels = await sharp(tile, { raw: { width: tileSize, height: tileSize, channels: 3 } }).resize(MASK_INPUT, MASK_INPUT).raw().toBuffer();
  return Float32Array.from(pixels, (value) => value / 127.5 - 1);
}

export function normalize(vector: ArrayLike<number>): Float32Array {
  const result = Float32Array.from(vector);
  const length = Math.hypot(...result);
  return length ? result.map((value) => value / length) : result;
}

interface Models {
  ort: typeof import('onnxruntime-node');
  detector: InferenceSession;
  recognizer: InferenceSession;
  maskClassifier: InferenceSession;
}

export function createFaceEngine({ paths }: Pick<CoreDeps, 'paths'>, bundledModelsDir?: string): FaceEngine {
  let models: Models | null = null;

  const infer = async (session: InferenceSession, input: Float32Array, shape: number[]): Promise<Outputs> => {
    const tensor = new models!.ort.Tensor('float32', input, shape);
    return (await session.run({ [session.inputNames[0]!]: tensor })) as unknown as Outputs;
  };

  return {
    algo: 'yunet2023mar+sface2021dec/1',

    async prepare({ signal, onMessage }) {
      if (models) return;
      onMessage(`얼굴 인식 모델을 준비하는 중${bundledModelsDir ? '' : ' (처음에는 약 49MB를 내려받습니다)'}`);
      const files: Buffer[] = [];
      for (const model of [DETECTOR, RECOGNIZER, MASK_CLASSIFIER]) {
        files.push((bundledModelsDir && (await readModel(bundledModelsDir, model))) || (await loadModel(paths.modelsDir, model, signal)));
      }
      // 네이티브 모듈을 불러오지 못해도 다른 기능은 쓸 수 있게 필요할 때 불러온다.
      const ort = await import('onnxruntime-node');
      const [detector, recognizer, maskClassifier] = await Promise.all(files.map((file) => ort.InferenceSession.create(file, { logSeverityLevel: 3 })));
      models = { ort, detector: detector!, recognizer: recognizer!, maskClassifier: maskClassifier! };
    },

    async detect(frame): Promise<DetectedFace[]> {
      if (!models) throw new Error('얼굴 인식 모델이 준비되지 않았습니다.');
      const { input, scale } = await detectorInput(frame);
      const faces = decode(await infer(models.detector, input, [1, 3, INPUT, INPUT]), scale).filter(isUsable);
      const result: DetectedFace[] = [];
      for (const face of faces) {
        const output = await infer(models.recognizer, alignFace(frame, face.landmarks), [1, 3, FACE_SIZE, FACE_SIZE]);
        const tile = await cropTile(frame, face);
        const mask = await infer(models.maskClassifier, await maskInput(tile), [1, MASK_INPUT, MASK_INPUT, 3]);
        result.push({
          box: { x: face.x / frame.width, y: face.y / frame.height, width: face.width / frame.width, height: face.height / frame.height },
          score: face.score,
          mask: mask[models.maskClassifier.outputNames[0]!]!.data[0]!,
          embedding: normalize(output[models.recognizer.outputNames[0]!]!.data),
          tile,
        });
      }
      return result;
    },
  };
}
