import { FACE_SHEET, type FaceRef } from '@tvm/shared';
import { faceSheetUrl, faceTileUrl } from '../api/client.ts';

interface Props {
  face: FaceRef;
  /** 화면에 보여줄 한 변(px) */
  size?: number;
  /** 한 영상에서 얼굴 하나만 보여줄 때 켠다. 시트 전체 대신 그 칸만 받는다. */
  single?: boolean;
}

/** 얼굴 시트에서 한 칸만 보여준다. 이름은 가까이에 글자로 함께 적는다. */
export function FaceTile({ face, size = 96, single = false }: Props) {
  const { tile, tileSize } = face;
  const { cols } = FACE_SHEET;
  const [x, y] = [(tile % cols) * tileSize, Math.floor(tile / cols) * tileSize];
  return (
    <span className="face" aria-hidden="true" style={{ width: size, height: size }}>
      {single ? <img src={faceTileUrl(face)} alt="" width={size} height={size} loading="lazy" /> : (
        <span
          style={{
            width: tileSize,
            height: tileSize,
            transform: `scale(${size / tileSize})`,
            backgroundImage: `url(${faceSheetUrl(face)})`,
            backgroundPosition: `-${x}px -${y}px`,
          }}
        />
      )}
    </span>
  );
}
