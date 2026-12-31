import { useEffect, useState, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, type VideoItem } from '@tvm/shared';
import { api, coverUrl, spriteUrl } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { formatDuration } from './format.ts';
import { hoverTiles, tileAt, tileBackground } from './sprite.ts';

interface Props {
  video: VideoItem;
  /** 마우스를 올리지 않았을 때 커버 대신 보여줄 장면 번호 */
  pinnedTile?: number | null;
}

/** 커버를 보여주고, 마우스를 올리면 설정에 따라 마우스 위치나 시간에 맞춰 스프라이트의 장면을 넘긴다. */
export function VideoThumb({ video, pinnedTile = null }: Props) {
  // 카드가 많으므로 다시 읽지 않는다. 설정을 저장하면 캐시가 바뀌어 바로 반영된다.
  const { data: settings = DEFAULT_SETTINGS } = useQuery({ queryKey: queryKeys.settings, queryFn: api.settings, staleTime: Infinity });
  /** 마우스를 올린 동안 보여주는 장면의 순번. tiles의 위치다. */
  const [step, setStep] = useState<number | null>(null);
  const sprite = video.assets?.sprite ?? null;
  const tiles = sprite ? hoverTiles(sprite.count, settings) : [];
  const hovered = step === null ? null : (tiles[step] ?? null);
  const tile = hovered ?? pinnedTile;
  const progress = hovered !== null ? (step! + 1) / tiles.length : sprite && tile !== null ? (tile + 1) / sprite.count : 0;
  const cover = coverUrl(video);
  const spriteImage = spriteUrl(video);

  const auto = settings.hoverMode === 'auto';
  const playing = auto && step !== null;
  useEffect(() => {
    if (!playing || tiles.length < 2) return;
    const timer = setInterval(() => setStep((now) => (now === null ? null : (now + 1) % tiles.length)), settings.hoverIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [playing, tiles.length, settings.hoverIntervalSec]);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!tiles.length) return;
    if (auto) return setStep((now) => now ?? 0);
    const box = event.currentTarget.getBoundingClientRect();
    setStep(tileAt({ count: tiles.length }, (event.clientX - box.left) / box.width));
  };

  return (
    <div className="thumb" onPointerEnter={onMove} onPointerMove={onMove} onPointerLeave={() => setStep(null)}>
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
          <div className="thumb-progress" style={{ width: `${progress * 100}%` }} />
        </div>
      )}
      <span className="thumb-time">
        {formatDuration(tile !== null && sprite ? (sprite.timesSec[tile] ?? null) : video.durationSec)}
      </span>
    </div>
  );
}
