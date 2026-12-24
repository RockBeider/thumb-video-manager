import { FACE_SHEET, type FaceRef } from '@tvm/shared';
import { faceSheetUrl } from '../api/client.ts';

/** 얼굴 시트에서 한 칸만 보여준다. 이름은 가까이에 글자로 함께 적는다. */
export function FaceTile({ face, size = FACE_SHEET.tileSize }: { face: FaceRef; size?: number }) {
  const { cols, tileSize } = FACE_SHEET;
  const [x, y] = [(face.tile % cols) * tileSize, Math.floor(face.tile / cols) * tileSize];
  return (
    <span className="face" aria-hidden="true" style={{ width: size, height: size }}>
      <span
        style={{
          width: tileSize,
          height: tileSize,
          transform: `scale(${size / tileSize})`,
          backgroundImage: `url(${faceSheetUrl(face)})`,
          backgroundPosition: `-${x}px -${y}px`,
        }}
      />
    </span>
  );
}
