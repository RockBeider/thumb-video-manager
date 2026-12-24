import { useMemo, useRef, useState } from 'react';
import type { DuplicateGroup } from '@tvm/shared';
import { formatBytes, formatDuration } from '../../components/format.ts';
import {
  analyzeGroupComparison,
  formatBitRate,
  formatCodec,
  formatResolution,
  formatSimilarity,
  validateGroupSelection,
  validateTrashPlan,
  type HighlightKind,
  type ValidTrashPlan,
} from './logic.ts';
import { SyncVideoThumb } from './SyncVideoThumb.tsx';

interface DuplicateGroupCardProps {
  group: DuplicateGroup;
  selectedIds: ReadonlySet<number>;
  busy: boolean;
  onToggleVideo: (videoId: number) => void;
  onSelectNonReps: (group: DuplicateGroup) => void;
  onClearGroup: (group: DuplicateGroup) => void;
  onRequestTrash: (plan: ValidTrashPlan) => void;
  onIgnoreGroup: (groupId: number) => void;
  onOpenVideo: (videoId: number) => void;
  onRevealVideo: (videoId: number) => void;
}

function MetricRow({
  label,
  value,
  highlight,
  title,
}: {
  label: string;
  value: string;
  highlight: HighlightKind;
  title?: string;
}) {
  return (
    <div className={`dup-metric dup-cell-${highlight}`}>
      <dt>{label}</dt>
      <dd title={title}>
        <span>{value}</span>
        {highlight === 'best' && <span className="dup-pill dup-pill-best">최고</span>}
        {highlight === 'diff' && <span className="dup-pill dup-pill-diff">다름</span>}
      </dd>
    </div>
  );
}

/** 묶음 안의 영상을 나란히 비교하고 남길 영상과 휴지통으로 보낼 영상을 고르는 카드. */
export function DuplicateGroupCard({
  group,
  selectedIds,
  busy,
  onToggleVideo,
  onSelectNonReps,
  onClearGroup,
  onRequestTrash,
  onIgnoreGroup,
  onOpenVideo,
  onRevealVideo,
}: DuplicateGroupCardProps) {
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);

  const comparison = useMemo(() => analyzeGroupComparison(group.members), [group.members]);
  const selection = useMemo(
    () => validateGroupSelection(group, selectedIds),
    [group, selectedIds],
  );
  const useHorizontalRail = group.members.length >= 4;

  const scrollRail = (direction: -1 | 1) => {
    const rail = railRef.current;
    if (!rail) return;
    const distance = Math.max(300, Math.round(rail.clientWidth * 0.75));
    rail.scrollBy({ left: direction * distance, behavior: 'smooth' });
  };

  const handleTrashGroup = () => {
    const plan = validateTrashPlan([group], selectedIds);
    if (plan.ok) onRequestTrash(plan);
  };

  return (
    <section
      className={`dup-group${selection.allSelected ? ' dup-group-blocked' : ''}`}
      aria-label={`${group.kind === 'exact' ? '완전 일치' : '유사 영상'} 묶음 ${group.id}`}
    >
      <header className="dup-group-header">
        <div className="dup-group-title">
          <span className={`dup-kind dup-kind-${group.kind}`}>
            {group.kind === 'exact' ? '완전 일치' : '유사 영상'}
          </span>
          <strong>{group.members.length}개 영상</strong>
          <span className="dup-muted">확보 가능 {formatBytes(group.reclaimableBytes)}</span>
          <span className="dup-group-sel">
            {selection.selectedCount > 0
              ? `${selection.selectedCount}개 선택 (${formatBytes(selection.selectedBytes)}) · 남김 ${selection.remainingCount}개`
              : `모두 남김 (${selection.totalCount}개)`}
          </span>
        </div>
        <div className="dup-group-actions">
          <button type="button" disabled={busy} onClick={() => onSelectNonReps(group)}>
            대표 외 모두 선택
          </button>
          <button
            type="button"
            disabled={busy || selection.selectedCount === 0}
            onClick={() => onClearGroup(group)}
          >
            선택 해제
          </button>
          <button
            type="button"
            className="dup-btn-danger"
            disabled={busy || !selection.canTrash}
            onClick={handleTrashGroup}
          >
            선택 항목 휴지통으로 이동
          </button>
          <button type="button" disabled={busy} onClick={() => onIgnoreGroup(group.id)}>
            중복이 아님
          </button>
        </div>
      </header>

      {selection.allSelected && selection.message && (
        <p className="dup-alert" role="alert">
          {selection.message}
        </p>
      )}

      {useHorizontalRail && (
        <div className="dup-rail-bar">
          <span className="dup-muted">영상 {group.members.length}개 · 좌우로 스크롤해 비교하세요</span>
          <div className="dup-rail-buttons">
            <button type="button" aria-label={`묶음 ${group.id} 왼쪽으로 스크롤`} onClick={() => scrollRail(-1)}>
              이전
            </button>
            <button type="button" aria-label={`묶음 ${group.id} 오른쪽으로 스크롤`} onClick={() => scrollRail(1)}>
              다음
            </button>
          </div>
        </div>
      )}

      <div
        ref={railRef}
        className={`dup-rail${useHorizontalRail ? ' dup-rail-scroll' : ''}`}
      >
        {group.members.map((member) => {
          const { video } = member;
          const isSelected = selectedIds.has(video.id);
          const highlights = comparison.byVideoId.get(video.id) ?? {
            resolution: 'normal',
            sizeBytes: 'normal',
            duration: 'normal',
            codec: 'normal',
            bitRate: 'normal',
            similarity: 'normal',
          };

          return (
            <article
              key={video.id}
              className={`dup-card${isSelected ? ' dup-card-selected' : ''}${member.isRepresentative ? ' dup-card-rep' : ''}`}
            >
              <div className="dup-card-top">
                <label className="dup-check">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={busy}
                    onChange={() => onToggleVideo(video.id)}
                  />
                  <span>{isSelected ? '휴지통 이동 예정' : '남김'}</span>
                </label>
                {member.inGroup === false && <span className="dup-pill dup-pill-outside">그룹 밖</span>}
                {member.isRepresentative && <span className="dup-pill dup-pill-rep">대표</span>}
              </div>

              <SyncVideoThumb video={video} scrubRatio={scrubRatio} onScrub={setScrubRatio} />

              <div className="dup-file">
                <h3 className="dup-filename" title={video.fileName}>
                  {video.fileName}
                </h3>
                <p className="dup-path" title={video.path}>
                  {video.path}
                </p>
              </div>

              <dl className="dup-meta">
                <MetricRow
                  label="해상도"
                  value={formatResolution(video.width, video.height)}
                  highlight={highlights.resolution}
                />
                <MetricRow
                  label="용량"
                  value={formatBytes(video.sizeBytes)}
                  highlight={highlights.sizeBytes}
                  title={`${video.sizeBytes.toLocaleString()} bytes`}
                />
                <MetricRow
                  label="길이"
                  value={formatDuration(video.durationSec)}
                  highlight={highlights.duration}
                />
                <MetricRow
                  label="코덱"
                  value={formatCodec(video.videoCodec, video.audioCodec)}
                  highlight={highlights.codec}
                />
                <MetricRow
                  label="비트레이트"
                  value={formatBitRate(video.bitRate)}
                  highlight={highlights.bitRate}
                />
                <MetricRow
                  label="유사도"
                  value={formatSimilarity(member.similarity)}
                  highlight={highlights.similarity}
                />
              </dl>

              <div className="dup-card-actions">
                <button type="button" onClick={() => onOpenVideo(video.id)}>
                  재생
                </button>
                <button type="button" onClick={() => onRevealVideo(video.id)}>
                  폴더 열기
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
