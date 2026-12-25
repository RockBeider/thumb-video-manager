import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ModelFile {
  name: string;
  /** 고정된 버전의 주소. 내용이 바뀌면 sha256이 맞지 않아 쓰지 않는다. */
  url: string;
  sha256: string;
}

export const DETECTOR: ModelFile = {
  name: 'face_detection_yunet_2023mar.onnx',
  url: 'https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx',
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
};

export const RECOGNIZER: ModelFile = {
  name: 'face_recognition_sface_2021dec.onnx',
  url: 'https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec.onnx',
  sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
};

export const MASK_CLASSIFIER: ModelFile = {
  name: 'mask_detector.onnx',
  url: 'https://huggingface.co/Dao-Dung/face-mask-detector-onnx/resolve/7f17625a18e809737e4ac44d39fc949994c4c1d1/mask_detector.onnx',
  sha256: 'fcc9e8d5a19b8000e11fbae4e2cb40315c477c32c5dbf533d3a00f84fd258c00',
};

export const NOTICE = `얼굴 인식 모델의 출처와 라이선스

${DETECTOR.name}
  YuNet, Copyright (c) 2020 Shiqi Yu. MIT License
  https://huggingface.co/opencv/face_detection_yunet

${RECOGNIZER.name}
  SFace, Yaoyao Zhong 외. Apache License 2.0
  https://huggingface.co/opencv/face_recognition_sface

${MASK_CLASSIFIER.name}
  Face Mask Detection, Copyright (c) 2021 chandrikadeb7. MIT License
  https://github.com/chandrikadeb7/Face-Mask-Detection
  https://huggingface.co/Dao-Dung/face-mask-detector-onnx
`;

const TIMEOUT_MS = 10 * 60_000;
const matches = (data: Buffer, { sha256 }: ModelFile) => createHash('sha256').update(data).digest('hex') === sha256;

/** 모델 파일을 읽는다. 없거나 내용이 다르면 null */
export async function readModel(dir: string, model: ModelFile): Promise<Buffer | null> {
  const data = await readFile(join(dir, model.name)).catch(() => null);
  return data && matches(data, model) ? data : null;
}

/** 받아 둔 모델을 읽는다. 없거나 손상되었으면 내려받는다. 영상이나 얼굴 정보는 보내지 않는다. */
export async function loadModel(dir: string, model: ModelFile, signal: AbortSignal, request: typeof fetch = fetch): Promise<Buffer> {
  const path = join(dir, model.name);
  const saved = await readModel(dir, model);
  if (saved) return saved;

  let data: Buffer;
  try {
    const response = await request(model.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (!response.ok) throw new Error(`서버 응답 ${response.status}`);
    data = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    signal.throwIfAborted();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`얼굴 인식 모델을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요. (${reason})`);
  }
  if (!matches(data, model)) throw new Error('내려받은 얼굴 인식 모델이 원본과 달라 사용하지 않았습니다. 잠시 뒤 다시 시도하세요.');

  await mkdir(dir, { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data);
    await rename(temp, path);
    await writeFile(join(dir, 'NOTICE.txt'), NOTICE);
  } finally {
    await rm(temp, { force: true });
  }
  return data;
}
