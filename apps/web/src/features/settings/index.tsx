import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FFMPEG_DOWNLOAD_URL, HOVER_AMOUNT_RANGES, type HoverMode, type HoverUnit, type Settings } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidatePeople, queryKeys } from '../../api/queries.ts';
import { formatBytes } from '../../components/format.ts';
import { missingTools } from '../../components/setup.ts';
import { ImageLocation } from './ImageLocation.tsx';
import './settings.css';

function ErrorMessage({ error }: { error: Error | null }) {
  return error && <p className="error" role="alert">{error.message}</p>;
}

function Folders() {
  const client = useQueryClient();
  const [path, setPath] = useState('');
  const folders = useQuery({ queryKey: queryKeys.folders, queryFn: api.folders });
  const change = useMutation({
    mutationFn: async (value: string | number) => {
      if (typeof value === 'number') await api.removeFolder(value);
      else await api.addFolder(value);
    },
    onSuccess: async (_, value) => {
      if (typeof value === 'string') setPath('');
      await Promise.all([queryKeys.folders, queryKeys.folderTree, queryKeys.groups, queryKeys.videos, queryKeys.duplicates, queryKeys.people, queryKeys.status]
        .map((queryKey) => client.invalidateQueries({ queryKey })));
    },
  });
  const scan = useMutation({ mutationFn: api.scan });
  const busy = change.isPending || scan.isPending;
  return (
    <section>
      <h2>영상 폴더</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); change.mutate(path.trim()); }}>
        <input aria-label="영상 폴더 경로" placeholder="폴더 전체 경로" value={path}
          disabled={busy} onChange={(e) => setPath(e.target.value)} />
        <button className="primary" disabled={busy || !path.trim()}>등록</button>
      </form>
      {folders.isPending && <p>폴더를 불러오는 중입니다.</p>}
      {folders.data?.length === 0 && <p>등록한 폴더가 없습니다. 폴더를 등록한 뒤 스캔하세요.</p>}
      {folders.data?.map((folder) => (
        <div className="stack divider" key={folder.id}>
          <strong className="path">{folder.path}</strong>
          <div className="row">
            <div>영상 {folder.videoCount.toLocaleString()}개<br />
              <small>{folder.lastScannedAt === null ? '스캔 전' :
                '마지막 스캔 ' + new Date(folder.lastScannedAt).toLocaleString('ko-KR')}</small>
            </div>
            <button disabled={busy} onClick={() => scan.mutate(folder.id)}>스캔</button>
            <button disabled={busy} className="remove" onClick={() => {
              if (window.confirm(folder.path + '\n폴더와 영상 기록을 목록에서 제거할까요?\n영상을 직접 골라 넣은 그룹 정보도 사라집니다.\n원본 파일은 지워지지 않습니다.')) {
                change.mutate(folder.id);
              }
            }}>제거</button>
          </div>
        </div>
      ))}
      <ErrorMessage error={folders.error ?? change.error ?? scan.error} />
    </section>
  );
}

function FfmpegGuide() {
  const { data } = useQuery({ queryKey: queryKeys.setup, queryFn: api.setup });
  const missing = data && missingTools(data);
  if (!missing) return null;
  return (
    <div className="stack guide">
      <strong>{missing} 설치 방법</strong>
      <ol>
        <li><a href={FFMPEG_DOWNLOAD_URL} target="_blank" rel="noreferrer">ffmpeg 내려받기 페이지</a>에서 Windows용 파일을 받습니다.</li>
        <li>압축을 풀고, <b>bin</b> 폴더에서 ffmpeg.exe와 ffprobe.exe를 찾습니다.</li>
        <li>아래 칸에 두 파일의 전체 경로를 적고 저장합니다.</li>
      </ol>
      <small>PATH에 추가했다면 경로를 적지 않아도 되지만 앱을 다시 켜야 합니다.</small>
    </div>
  );
}

function Status() {
  const status = useQuery({ queryKey: queryKeys.status, queryFn: api.status });
  const data = status.data;
  return (
    <section>
      <div className="row">
        <h2>시스템 상태</h2>
        <button disabled={status.isFetching} onClick={() => void status.refetch()}>새로고침</button>
      </div>
      {status.isPending && <p>실행 도구를 확인하고 있습니다.</p>}
      <ErrorMessage error={status.error} />
      {data && <>
        {(['ffmpeg', 'ffprobe'] as const).map((tool) => (
          <div key={tool} className="tool">
            <strong>{tool}</strong>
            {data[tool] ? <>
              <span>{data[tool].version.split(' Copyright')[0]}</span>
              <small>{data[tool].path}</small>
            </> : <p className="error">찾을 수 없습니다. 실행 파일 항목의 설치 방법을 확인하세요.</p>}
          </div>
        ))}
        <div className="tool divider">
          <strong>커버 및 스프라이트 용량</strong>
          <b className="size">{formatBytes(data.cacheBytes)}</b>
          <small>영상 목록과 설정 · {data.dataDir}</small>
        </div>
      </>}
    </section>
  );
}

function FaceData() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: queryKeys.status, queryFn: api.status });
  const remove = useMutation({
    mutationFn: api.deletePeopleData,
    onSuccess: () => {
      // 인물 탭을 다시 열 때 삭제된 얼굴 이미지를 요청하지 않도록 이전 목록과 상세를 비운다.
      client.removeQueries({ queryKey: queryKeys.people, type: 'inactive' });
      return invalidatePeople(client);
    },
  });
  const bytes = status.data?.faceBytes;
  return (
    <section>
      <h2>얼굴 데이터</h2>
      <p>영상에서 찾은 얼굴 이미지와 특징값, 직접 지정한 인물 정보입니다. 인터넷으로 보내지 않습니다.</p>
      <div className="row">
        <b className="size">{bytes === undefined ? '-' : formatBytes(bytes)}</b>
        {!!status.data?.manualTagCount && <span>직접 지정 {status.data.manualTagCount.toLocaleString()}건</span>}
        <button className="remove" disabled={(!bytes && !status.data?.manualTagCount) || remove.isPending} onClick={() => {
          if (window.confirm('얼굴 데이터를 모두 지울까요?\n인물, 지은 이름, 직접 지정한 기록, 얼굴 이미지와 얼굴이 든 이전 DB 백업까지 사라지며 되돌릴 수 없습니다.\n원본 영상과 커버, 그룹, 분석 제외 목록은 그대로 남습니다.')) {
            remove.mutate();
          }
        }}>{remove.isPending ? '지우는 중' : '전체 삭제'}</button>
      </div>
      {remove.isSuccess && <p role="status">얼굴 데이터를 모두 지웠습니다.</p>}
      <ErrorMessage error={remove.error} />
    </section>
  );
}

const fields = [
  ['frameCount', '장면 수', 10, 400],
  ['tileSize', '타일 크기(px)', 80, 480],
  ['ffmpegConcurrency', '동시 실행 수', 1, 16],
  ['similarityThreshold', '유사도 기준', 0.5, 1],
] as const;

/** 제목 줄의 저장 버튼과 설정 양식. 폴더 등록 양식과 겹치지 않도록 버튼은 form 속성으로 연결한다. */
function Editor({ saved }: { saved: Settings }) {
  const client = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const [hoverUnit, setHoverUnit] = useState(saved.hoverUnit);
  const [hoverMin, hoverMax] = HOVER_AMOUNT_RANGES[hoverUnit];
  const save = useMutation({
    mutationFn: api.updateSettings,
    onSuccess: (settings) => {
      client.setQueryData(queryKeys.settings, settings);
      for (const queryKey of [queryKeys.status, queryKeys.setup]) void client.invalidateQueries({ queryKey });
      setDirty(false);
    },
  });
  const generate = useMutation({ mutationFn: () => api.generate({ force: true }) });
  const busy = save.isPending || generate.isPending;
  return (
    <>
      <header className="page-head">
        <h1>설정</h1>
        <div className="end">
          <span role="status">{dirty ? '저장하지 않은 변경 사항이 있습니다.' : '현재 저장된 설정입니다.'}</span>
          <button form="settings-form" className="primary" disabled={!dirty || busy}>{save.isPending ? '저장 중' : '설정 저장'}</button>
        </div>
        {save.error && <p className="error" role="alert">{save.error.message}</p>}
      </header>
      <form id="settings-form" className="stack" onChange={() => { setDirty(true); save.reset(); generate.reset(); }}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const patch: Partial<Settings> = {};
          for (const [key] of fields) patch[key] = Number(data.get(key));
          patch.videoExtensions = String(data.get('videoExtensions')).split(/[,\s]+/).filter(Boolean);
          patch.ffmpegPath = String(data.get('ffmpegPath'));
          patch.ffprobePath = String(data.get('ffprobePath'));
          patch.autoAnalyzePeople = data.has('autoAnalyzePeople');
          patch.hoverMode = data.get('hoverMode') as HoverMode;
          patch.hoverUnit = data.get('hoverUnit') as HoverUnit;
          patch.hoverAmount = Number(data.get('hoverAmount'));
          patch.hoverIntervalSec = Number(data.get('hoverIntervalSec'));
          save.mutate(patch);
        }}>
        <section>
          <h2>썸네일과 중복 검사</h2>
          <div className="fields">
            {fields.map(([key, label, min, max]) => (
              <label key={key}>{label}
                <input type="number" required name={key} min={min} max={max} disabled={busy}
                  step={key === 'similarityThreshold' ? 'any' : 1} defaultValue={saved[key]} />
                <small>{min} ~ {max}</small>
              </label>
            ))}
          </div>
          <label>영상 확장자
            <input required name="videoExtensions" disabled={busy} defaultValue={saved.videoExtensions.join(', ')} />
            <small>쉼표 또는 공백으로 구분하세요.</small>
          </label>
          <div className="stack divider">
            <p>장면 수와 타일 크기는 새로 만드는 썸네일부터 적용됩니다. 기존 영상에도 적용하려면 설정을 저장한 뒤 전체 다시 만들기를 실행하세요.</p>
            <button type="button" disabled={dirty || busy} onClick={() => generate.mutate()}>전체 다시 만들기</button>
            {generate.isSuccess && <p role="status">작업 대기열에 추가했습니다.</p>}
            <ErrorMessage error={generate.error} />
          </div>
        </section>
        <section>
          <h2>미리보기</h2>
          <p>영상 커버에 마우스를 올렸을 때 장면을 보여주는 방식입니다. 저장하면 바로 적용됩니다.</p>
          <div className="fields">
            <label>넘기는 방식
              <select name="hoverMode" disabled={busy} defaultValue={saved.hoverMode}>
                <option value="scrub">마우스 이동</option>
                <option value="auto">자동 넘김</option>
              </select>
            </label>
            <label>자동 넘김 속도(초)
              <input type="number" required name="hoverIntervalSec" min={0.2} max={5} step="any" disabled={busy} defaultValue={saved.hoverIntervalSec} />
              <small>한 장면을 보여주는 시간, 0.2 ~ 5</small>
            </label>
            <label>보여줄 장면 수
              <input type="number" required name="hoverAmount" min={hoverMin} max={hoverMax} disabled={busy} defaultValue={saved.hoverAmount} />
              <small>{hoverMin} ~ {hoverMax}</small>
            </label>
            <label>장면 수 단위
              <select name="hoverUnit" disabled={busy} value={hoverUnit} onChange={(e) => setHoverUnit(e.target.value as HoverUnit)}>
                <option value="count">개수</option>
                <option value="percent">%</option>
              </select>
            </label>
          </div>
          <small>
            영상 전체에서 고르게 골라 보여줍니다. %는 영상마다 저장된 장면 수를 기준으로 하며, 개수보다 장면이 적은 영상은 있는 장면을 모두 보여줍니다.
            중복 비교 화면은 정확히 비교할 수 있도록 항상 모든 장면을 보여줍니다.
          </small>
        </section>
        <section>
          <h2>인물 분석</h2>
          <div className="checkbox-field">
            <label className="checkbox">
              <input type="checkbox" name="autoAnalyzePeople" disabled={busy} defaultChecked={saved.autoAnalyzePeople} />
              스캔 후 인물 자동 분석
            </label>
            <small>
              스캔으로 새 영상이나 바뀐 영상을 찾으면 썸네일 생성 뒤에 인물 분석을 자동으로 실행합니다.
              영상 하나에 10여 초가 걸립니다. 얼굴 인식 모델이 없으면 처음 실행할 때 약 49MB를 내려받습니다.
            </small>
          </div>
        </section>
        <section>
          <h2>실행 파일</h2>
          <FfmpegGuide />
          <p>경로를 비워 두면 자동으로 찾습니다.</p>
          {(['ffmpegPath', 'ffprobePath'] as const).map((key) => (
            <label key={key}>{key.slice(0, -4)} 경로
              <input name={key} placeholder="자동 탐색" disabled={busy} defaultValue={saved[key]} />
            </label>
          ))}
        </section>
      </form>
    </>
  );
}

export function SettingsPage() {
  const settings = useQuery({ queryKey: queryKeys.settings, queryFn: api.settings });
  return (
    <div className="settings">
      {settings.data ? <Editor key={JSON.stringify({ ...settings.data, imageDir: '' })} saved={settings.data} /> : (
        <>
          <header className="page-head"><h1>설정</h1></header>
          {settings.isPending ? <p>설정을 불러오는 중입니다.</p> : <ErrorMessage error={settings.error} />}
        </>
      )}
      <div className="stack"><Folders /><Status /><ImageLocation /><FaceData /></div>
    </div>
  );
}
