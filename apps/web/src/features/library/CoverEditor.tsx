import { useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SpriteInfo, VideoItem } from '@tvm/shared';
import { api, spriteUrl } from '../../api/client.ts';
import { tileBackground } from '../../components/sprite.ts';
import { formatSceneTime, moveIndex, nearestTile } from './layout.ts';
import { applyAssets, candidatesKey } from './useVideoPages.ts';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

interface SceneGridProps {
  label: string;
  sprite: SpriteInfo;
  image: string;
  tiles: number[];
  currentTile: number;
  disabled: boolean;
  onPick: (tile: number) => void;
}

function SceneGrid({ label, sprite, image, tiles, currentTile, disabled, onPick }: SceneGridProps) {
  const root = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const tabbable = Math.min(focused ?? Math.max(0, tiles.indexOf(currentTile)), tiles.length - 1);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const buttons = [...root.current!.querySelectorAll('button')];
    const top = buttons[0]?.offsetTop;
    const columns = Math.max(1, buttons.filter((button) => button.offsetTop === top).length);
    const next = moveIndex(event.key, tabbable, { columns, count: tiles.length, pageRows: 3 });
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <div ref={root} className="scenes" role="group" aria-label={label} onKeyDown={onKeyDown}>
      {tiles.map((tile, i) => {
        const time = formatSceneTime(sprite.timesSec[tile] ?? 0, sprite.timesSec);
        return (
          <button
            key={tile}
            className="scene"
            tabIndex={i === tabbable ? 0 : -1}
            // disabled를 쓰면 처리하는 동안 초점을 잃는다.
            aria-disabled={disabled}
            aria-pressed={tile === currentTile}
            aria-label={`${time} 장면을 커버로 지정`}
            onFocus={() => setFocused(i)}
            onClick={() => !disabled && onPick(tile)}
          >
            <span
              className="scene-image"
              style={{ aspectRatio: `${sprite.tileWidth} / ${sprite.tileHeight}`, backgroundImage: `url(${image})`, ...tileBackground(sprite, tile) }}
            />
            <span className="scene-time">{time}</span>
          </button>
        );
      })}
    </div>
  );
}

/** blocked: 장면을 커버로 지정할 수 없는 이유 */
export function CoverEditor({ video, blocked }: { video: VideoItem; blocked: string | null }) {
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const sprite = video.assets?.sprite ?? null;
  const image = spriteUrl(video);

  const candidates = useQuery({
    queryKey: candidatesKey(video.id),
    queryFn: () => api.coverCandidates(video.id),
    enabled: sprite !== null,
  });
  const change = useMutation({
    mutationFn: (cover: number | File) => {
      if (typeof cover === 'number') return api.setCoverTime(video.id, cover);
      if (!IMAGE_TYPES.includes(cover.type)) throw new Error('JPEG, PNG, WebP 이미지만 올릴 수 있습니다.');
      if (cover.size > MAX_UPLOAD_BYTES) throw new Error('이미지는 20MB까지 올릴 수 있습니다.');
      return api.uploadCover(video.id, cover);
    },
    onSuccess: (assets) => applyAssets(client, video.id, assets),
  });

  const coverTime = video.assets?.coverSource === 'upload' ? null : (video.assets?.coverTimeSec ?? null);
  const pick = (tile: number) => {
    const time = sprite?.timesSec[tile];
    if (time !== undefined) change.mutate(time);
  };
  const scenes = sprite && image && {
    sprite,
    image,
    currentTile: coverTime === null ? -1 : sprite.timesSec.indexOf(coverTime),
    disabled: blocked !== null || change.isPending,
    onPick: pick,
  };
  const candidateTiles = sprite
    ? [...new Set(candidates.data?.map(({ timeSec }) => nearestTile(sprite.timesSec, timeSec)))].filter((tile) => tile >= 0)
    : [];

  return (
    <section>
      <div className="section-head">
        <h3>커버 변경</h3>
        <button disabled={change.isPending} onClick={() => fileInput.current!.click()}>
          이미지 올리기
        </button>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept={IMAGE_TYPES.join()}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // 같은 파일을 다시 골라도 이벤트가 발생하도록 비운다.
            event.target.value = '';
            if (file) change.mutate(file);
          }}
        />
      </div>
      <p className="hint" role="status">
        {change.isPending ? '커버를 바꾸는 중입니다.' : change.isSuccess ? '커버를 바꿨습니다.' : (blocked ?? '장면을 누르면 커버로 지정합니다.')}
      </p>
      {change.error && (
        <p className="error" role="alert">
          {change.error.message}
        </p>
      )}
      {scenes ? (
        <>
          <h4>추천 후보</h4>
          {candidates.error && (
            <p className="error" role="alert">
              {candidates.error.message}
            </p>
          )}
          {candidateTiles.length > 0 && <SceneGrid label="추천 후보" tiles={candidateTiles} {...scenes} />}
          {candidates.data?.length === 0 && <p className="hint">추천 후보가 없습니다.</p>}
          <h4>전체 장면 {scenes.sprite.count}개</h4>
          <SceneGrid label="전체 장면" tiles={Array.from({ length: scenes.sprite.count }, (_, i) => i)} {...scenes} />
        </>
      ) : (
        <p className="hint">아직 만든 장면이 없습니다.</p>
      )}
    </section>
  );
}
