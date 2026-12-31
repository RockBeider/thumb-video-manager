import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { PersonSuggestion, SuggestionKind } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidatePeople, suggestionsKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { personLabel } from '../../components/person.ts';
import { mergeOrder, mergeQuestion, SUGGESTION_COUNT } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';
import { PersonVideos } from './PersonVideos.tsx';

const KINDS: [SuggestionKind, string, string][] = [
  ['bare', '얼굴이 보이는 쌍', '한쪽이라도 마스크를 벗은 쌍입니다.'],
  ['masked', '마스크끼리', '마스크를 쓰면 다른 사람도 닮게 나옵니다. 눈매와 머리, 배경까지 보고 고르세요.'],
];

const keyOf = ({ pair: [a, b] }: PersonSuggestion) => `${a.person.id}:${b.person.id}`;

export function SuggestionsPage() {
  const client = useQueryClient();
  const [kind, setKind] = useState<SuggestionKind>('bare');
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  // 건너뛴 쌍도 서버의 목록에는 남아 있으므로 그만큼 더 받는다.
  const limit = SUGGESTION_COUNT + skipped.size;
  const list = useQuery({
    queryKey: suggestionsKey(kind, limit),
    queryFn: () => api.suggestions(kind, limit),
    placeholderData: keepPreviousData,
  });
  const answer = useMutation({
    mutationFn: async ({ pair, same }: { pair: PersonSuggestion['pair']; same: boolean }) => {
      const [target, other] = mergeOrder([pair[0].person, pair[1].person]);
      if (same) await api.mergePeople(target.id, [other.id]);
      else await api.markDistinct(target.id, other.id);
    },
    // 새 목록이 올 때까지 버튼을 막아, 이미 답한 쌍이나 바뀐 자리를 누르지 않게 한다.
    onSettled: () => invalidatePeople(client),
  });
  const items = list.data?.items.filter((item) => !skipped.has(keyOf(item))).slice(0, SUGGESTION_COUNT);
  const busy = answer.isPending || list.isPlaceholderData;

  const confirmSame = (pair: PersonSuggestion['pair']) => {
    const [target, other] = mergeOrder([pair[0].person, pair[1].person]);
    // 이름이 하나 사라질 때만 다시 묻는다.
    if (target.name !== null && other.name !== null && !window.confirm(mergeQuestion(target, other))) return;
    answer.mutate({ pair, same: true });
  };

  return (
    <div className="people suggestions">
      <header className="page-head">
        <h1>합치기 제안</h1>
        <Link to="/people">인물 목록으로</Link>
      </header>
      <p className="hint">많이 닮은 쌍부터 {SUGGESTION_COUNT}쌍씩 보여줍니다. 합치기는 되돌릴 수 없지만, 인물을 열어 영상 단위로 다시 나눌 수 있습니다.</p>
      <div className="row" role="group" aria-label="제안 종류">
        {KINDS.map(([value, label]) => (
          <button key={value} aria-pressed={kind === value} disabled={answer.isPending} onClick={() => setKind(value)}>
            {label}{list.data && ` ${list.data.totals[value].toLocaleString()}`}
          </button>
        ))}
      </div>
      <p className="hint">{KINDS.find(([value]) => value === kind)![2]}</p>
      <ErrorMessage error={answer.error ?? list.error} />
      {list.isPending && <p className="hint">닮은 인물을 찾는 중입니다.</p>}
      {items?.length === 0 && !list.isPlaceholderData && (
        <div className="empty">
          <p className="hint">{list.data!.totals[kind] ? '남은 제안을 모두 건너뛰었습니다.' : '합칠 만한 인물이 없습니다.'}</p>
          {list.data!.totals[kind] > 0 && <button onClick={() => setSkipped(new Set())}>건너뛴 제안 다시 보기</button>}
        </div>
      )}
      <ol aria-busy={busy}>
        {items?.map((item) => {
          const [a, b] = item.pair;
          const label = `${personLabel(a.person)}, ${personLabel(b.person)}`;
          return (
            <li key={keyOf(item)} className="suggestion" aria-label={label}>
              {item.pair.map(({ person, faces }) => (
                <div key={person.id} className="side">
                  <div className="row">
                    <Link to={`/people/${person.id}`}>{personLabel(person)}</Link>
                    <span className="count">영상 {person.videoCount.toLocaleString()}개</span>
                    <MaskedBadge person={person} />
                  </div>
                  <div className="faces">{faces.map((face) => <FaceTile key={face.id} face={face} size={88} />)}</div>
                  <PersonVideos person={person} />
                </div>
              ))}
              <div className="row answers">
                <button className="primary" disabled={busy} onClick={() => confirmSame(item.pair)}>같은 사람</button>
                <button disabled={busy} onClick={() => answer.mutate({ pair: item.pair, same: false })}>다른 사람</button>
                <button disabled={busy} onClick={() => setSkipped((prev) => new Set(prev).add(keyOf(item)))}>건너뛰기</button>
                <span className="count">닮은 정도 {item.similarity.toFixed(2)}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
