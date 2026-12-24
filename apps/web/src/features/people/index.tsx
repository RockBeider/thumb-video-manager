import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../api/client.ts';
import { queryKeys, suggestionsKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { isMaskedSingle, personLabel } from '../../components/person.ts';
import { SUGGESTION_COUNT, visiblePeople, type NameFilter } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';

const FILTERS: [NameFilter, string][] = [['all', '전체'], ['named', '이름 있음'], ['unnamed', '이름 없음']];

export function PeoplePage() {
  const [params, setParams] = useSearchParams();
  const people = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  const suggestions = useQuery({
    queryKey: suggestionsKey('bare', SUGGESTION_COUNT),
    queryFn: () => api.suggestions('bare', SUGGESTION_COUNT),
    placeholderData: keepPreviousData,
  });
  const name = FILTERS.find(([value]) => value === params.get('name'))?.[0] ?? 'all';
  const withMasked = params.get('masked') === '1';
  const change = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const maskedCount = people.data?.filter(isMaskedSingle).length ?? 0;
  const shown = visiblePeople(people.data ?? [], name, withMasked);
  const totals = suggestions.data?.totals;
  const suggested = totals ? totals.bare + totals.masked : 0;
  return (
    <div className="people">
      <div className="row">
        <h1>인물</h1>
        {!!people.data?.length && (
          <Link className="button" to="/people/suggestions">합치기 제안{totals && ` ${suggested.toLocaleString()}쌍`}</Link>
        )}
      </div>
      <p className="hint">얼굴이 닮은 영상을 자동으로 묶은 결과입니다. 인물을 눌러 이름을 짓거나 잘못 묶인 영상을 옮기세요.</p>
      <ErrorMessage error={people.error ?? suggestions.error} />
      {people.isPending && <p className="hint">인물을 불러오는 중입니다.</p>}
      {people.data?.length === 0 && <p className="empty hint">아직 찾은 인물이 없습니다.</p>}
      {!!people.data?.length && (
        <>
          <div className="row filters">
            <div className="row" role="group" aria-label="이름으로 거르기">
              {FILTERS.map(([value, label]) => (
                <button key={value} aria-pressed={name === value} onClick={() => change('name', value === 'all' ? null : value)}>{label}</button>
              ))}
            </div>
            {maskedCount > 0 && name !== 'named' && (
              <label>
                <input type="checkbox" checked={withMasked} onChange={(event) => change('masked', event.target.checked ? '1' : null)} />
                마스크 인물 {maskedCount.toLocaleString()}명 보기
              </label>
            )}
            <span className="count" role="status">{shown.length.toLocaleString()}명</span>
          </div>
          {shown.length === 0 && <p className="empty hint">{name === 'named' ? '이름을 지은 인물이 없습니다.' : '조건에 맞는 인물이 없습니다.'}</p>}
          <ul className="cards">
            {shown.map((person) => (
              <li key={person.id}>
                <Link to={`/people/${person.id}`}>
                  {person.cover && <FaceTile face={person.cover} />}
                  <strong className={person.name === null ? 'unnamed' : undefined} title={personLabel(person)}>{personLabel(person)}</strong>
                  <span className="count">영상 {person.videoCount.toLocaleString()}개</span>
                  <MaskedBadge person={person} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
