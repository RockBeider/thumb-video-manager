import sharp from 'sharp';
import type { DetectedFace, Frame } from '../../core/contracts.ts';

/** 얼굴 둘레를 조금 남기고 정사각형으로 잘라 한 변이 size인 RGB 픽셀로 만든다. face는 장면 픽셀 좌표다. */
export async function cropFace(frame: Frame, face: DetectedFace['box'], size: number): Promise<Buffer> {
  const side = Math.max(face.width, face.height) * 1.25;
  const left = Math.min(frame.width - 1, Math.max(0, Math.round(face.x + face.width / 2 - side / 2)));
  const top = Math.min(frame.height - 1, Math.max(0, Math.round(face.y + face.height / 2 - side / 2)));
  const width = Math.min(frame.width - left, Math.max(1, Math.round(side)));
  const height = Math.min(frame.height - top, Math.max(1, Math.round(side)));
  return sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 3 } })
    .extract({ left, top, width, height })
    .resize(size, size, { fit: 'cover' })
    .raw()
    .toBuffer();
}
