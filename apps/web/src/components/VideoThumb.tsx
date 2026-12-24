import { useState, type PointerEvent } from 'react';
import type { VideoItem } from '@tvm/shared';
import { coverUrl, spriteUrl } from '../api/client.ts';
import { formatDuration } from './format.ts';
import { tileAt, tileBackground } from './sprite.ts';

interface Props {
  video: VideoItem;
  /** 마우스를 올리지 않았을 때 커버 대신 보여줄 장면 번호 */
  pinnedTile?: number | null;
}

/** 커버를 보여주고, 마우스를 좌우로 움직이면 스프라이트에서 해당 시점의 장면을 보여준다. */
export function VideoThumb({ video, pinnedTile = null }: Props) {
  const [hovered, setHovered] = useState<number | null>(null);
  const tile = hovered ?? pinnedTile;
  const sprite = video.assets?.sprite ?? null;
  const cover = coverUrl(video);
  const spriteImage = spriteUrl(video);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!sprite) return;
    const box = event.currentTarget.getBoundingClientRect();
    setHovered(tileAt(sprite, (event.clientX - box.left) / box.width));
  };

  return (
    <div className="thumb" onPointerMove={onMove} onPointerLeave={() => setHovered(null)}>
      {cover ? <img src={cover} alt="" loading="lazy" /> : <span className="thumb-empty">커버 없음</span>}
      {sprite && spriteImage && tile !== null && (
        <div className="thumb-stage">
          <div
            className="thumb-tile"
            style={{
              aspectRatio: `${sprite.tileWidth} / ${sprite.tileHeight}`,
              [sprite.tileWidth * 9 >= sprite.tileHeight * 16 ? 'width' : 'height']: '100%',
              backgroundImage: `url(${spriteImage})`,
              ...tileBackground(sprite, tile),
            }}
          />
          <div className="thumb-progress" style={{ width: `${((tile + 1) / sprite.count) * 100}%` }} />
        </div>
      )}
      <span className="thumb-time">
        {formatDuration(tile !== null && sprite ? (sprite.timesSec[tile] ?? null) : video.durationSec)}
      </span>
    </div>
  );
}
