import type { KeyboardEvent, PointerEvent } from 'react';
import type { VideoItem } from '@tvm/shared';
import { coverUrl, spriteUrl } from '../../api/client.ts';
import { formatDuration } from '../../components/format.ts';
import { tileAt, tileBackground } from '../../components/sprite.ts';
import { stepScrubRatio } from './logic.ts';

interface SyncVideoThumbProps {
  video: VideoItem;
  scrubRatio: number | null;
  onScrub: (ratio: number | null) => void;
}

/** 묶음 내 모든 영상이 같은 비율(scrubRatio)의 스프라이트 장면을 함께 보여준다. */
export function SyncVideoThumb({ video, scrubRatio, onScrub }: SyncVideoThumbProps) {
  const sprite = video.assets?.sprite ?? null;
  const cover = coverUrl(video);
  const spriteImage = spriteUrl(video);
  const canScrubSprite = sprite !== null && sprite.count > 0 && spriteImage !== null;
  const tile = canScrubSprite && scrubRatio !== null ? tileAt(sprite, scrubRatio) : null;
  const displayTime = tile !== null && sprite ? (sprite.timesSec[tile] ?? null) : video.durationSec;

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onScrub(ratio);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = sprite?.count ?? 10;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onScrub(stepScrubRatio(scrubRatio, 1, count));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onScrub(stepScrubRatio(scrubRatio, -1, count));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onScrub(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onScrub(1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onScrub(null);
    }
  };

  const valueNow = scrubRatio !== null ? Math.round(scrubRatio * 100) : 0;
  const valueText =
    scrubRatio !== null ? `${valueNow}% 위치 (${formatDuration(displayTime)})` : `전체 길이 ${formatDuration(video.durationSec)}`;

  return (
    <div
      className="thumb dup-thumb"
      role="slider"
      tabIndex={0}
      aria-label={`${video.fileName} 장면 비교 탐색`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={valueNow}
      aria-valuetext={valueText}
      onPointerMove={onPointerMove}
      onPointerLeave={() => onScrub(null)}
      onKeyDown={onKeyDown}
      onBlur={() => onScrub(null)}
    >
      {cover ? <img src={cover} alt="" loading="lazy" /> : <span className="thumb-empty">커버 없음</span>}
      {canScrubSprite && tile !== null && (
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
      {!canScrubSprite && scrubRatio !== null && <span className="dup-thumb-note">스프라이트 없음</span>}
      <span className="thumb-time">{formatDuration(displayTime)}</span>
    </div>
  );
}
