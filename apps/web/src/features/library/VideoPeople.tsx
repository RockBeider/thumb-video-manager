import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { FaceScanState, PersonTag, VideoItem, VideoPeople as VideoPeopleResult } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidatePeople, queryKeys } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { personLabel } from '../../components/person.ts';
import { PersonPicker } from '../people/PersonPicker.tsx';
import { appearanceLabel, toAppearances } from './appearances.ts';

/** 접었을 때 보여주는 등장 시각 수 */
const FOLDED_TIMES = 8;

const NOTES: Partial<Record<FaceScanState, string>> = {
  none: '아직 인물을 분석하지 않은 영상입니다.',
  stale: '분석한 뒤 원본이 바뀌었습니다. 다음 인물 분석에서 다시 찾습니다.',
  excluded: '인물 분석에서 제외한 영상입니다.',
};

export const EXCLUDE_NOTE = '저장된 얼굴 데이터를 바로 지우고 다음 분석부터 건너뜁니다.\n직접 지정한 인물은 유지됩니다.';

interface Props {
  video: VideoItem;
  /** 미리보기로 보고 있는 시각 */
  timeSec: number | null;
  onTime: (timeSec: number | null) => void;
}

/** 상세 화면에서 영상에 나온 인물과 등장 시각을 보여준다. */
export function VideoPeople({ video, timeSec, onTime }: Props) {
  const client = useQueryClient();
  const result = useQuery({ queryKey: [...queryKeys.videos, 'people', video.id], queryFn: () => api.videoPeople(video.id) });
  const exclude = useMutation({
    mutationFn: (excluded: boolean) => api.setPeopleExclusions([video.id], excluded),
    onSuccess: () => invalidatePeople(client),
  });
  const [picking, setPicking] = useState(false);
  const tag = useMutation({
    mutationFn: async (action: PersonTag | { remove: number }) => {
      if ('remove' in action) await api.untagPerson(video.id, action.remove);
      else await api.tagPerson(video.id, action);
    },
    onMutate: () => setPicking(false),
    onSuccess: () => invalidatePeople(client),
  });
  const busy = tag.isPending || exclude.isPending;
  const { state, people = [] } = result.data ?? {};
  const excluded = state === 'excluded';
  const note = state && (NOTES[state] ?? (people.length ? null : '찾은 인물이 없습니다.'));
  const error = tag.error ?? exclude.error ?? result.error;
  return (
    <section className="video-people">
      <div className="section-head">
        <h3>인물</h3>
        {state && (
          <button
            disabled={busy}
            onClick={() => {
              const question = excluded ? '분석 제외를 풀까요?\n다음 인물 분석에서 이 영상의 얼굴을 찾아 저장합니다.' : `이 영상을 인물 분석에서 제외할까요?\n${EXCLUDE_NOTE}`;
              if (window.confirm(question)) exclude.mutate(!excluded);
            }}
          >
            {excluded ? '제외 풀기' : '분석에서 제외'}
          </button>
        )}
      </div>
      {result.isPending && <p className="hint">인물을 불러오는 중입니다.</p>}
      {state && <button disabled={busy} onClick={() => setPicking(true)}>인물 직접 지정</button>}
      {picking && (
        <div className="people tag-picker">
          <PersonPicker
            title="인물 직접 지정"
            taggedIds={people.filter((entry) => entry.manual).map(({ person }) => person.id)}
            onPick={({ id }) => tag.mutate({ personId: id })}
            onCreate={(name) => tag.mutate({ name })}
            onClose={() => setPicking(false)}
          />
        </div>
      )}
      {note && <p className="hint">{note}</p>}
      {people.map((entry) => (
        <PersonTimes
          key={entry.person.id}
          entry={entry}
          busy={busy}
          onRemove={() => tag.mutate({ remove: entry.person.id })}
          video={video}
          timeSec={timeSec}
          onTime={onTime}
        />
      ))}
      {people.some(({ faces }) => faces.length) && !video.assets?.sprite && <p className="hint">장면 미리보기를 만들면 시각을 눌러 장면을 볼 수 있습니다.</p>}
      {error && <p className="error" role="alert">{error.message}</p>}
    </section>
  );
}

interface PersonTimesProps extends Props {
  entry: VideoPeopleResult['people'][number];
  busy: boolean;
  onRemove: () => void;
}

function PersonTimes({ entry: { person, faces, manual }, busy, onRemove, video, timeSec, onTime }: PersonTimesProps) {
  const [open, setOpen] = useState(false);
  const times = toAppearances(faces, video.durationSec);
  const label = personLabel(person);
  const remove = () => {
    if (!person.faceCount && person.videoCount === 1 && !window.confirm(`마지막 지정을 해제하면 인물 목록에서도 ‘${label}’이 사라집니다. 해제할까요?`)) return;
    onRemove();
  };
  return (
    <div className="person-times" role="group" aria-label={label}>
      {person.cover && <FaceTile face={person.cover} size={56} />}
      <div>
        <Link to={`/people/${person.id}`}>{label}</Link>
        {manual && (
          <div className="tag-actions">
            <span className="hint">직접 지정</span>
            <button disabled={busy} onClick={remove}>지정 해제</button>
          </div>
        )}
        <div className="times">
          {(open ? times : times.slice(0, FOLDED_TIMES)).map((time) => {
            const pressed = timeSec === time.startSec;
            return (
              <button key={time.startSec} aria-pressed={pressed} disabled={!video.assets?.sprite} onClick={() => onTime(pressed ? null : time.startSec)}>
                {appearanceLabel(time)}
              </button>
            );
          })}
          {times.length > FOLDED_TIMES && <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '접기' : `${times.length}곳 모두 보기`}</button>}
        </div>
      </div>
    </div>
  );
}
