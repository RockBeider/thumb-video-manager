import { NavLink, Route, Routes } from 'react-router';
import { DuplicatesPage } from '../features/duplicates/index.tsx';
import { GroupsPage } from '../features/groups/index.tsx';
import { LibraryPage } from '../features/library/index.tsx';
import { PeoplePage } from '../features/people/index.tsx';
import { PersonPage } from '../features/people/PersonPage.tsx';
import { SuggestionsPage } from '../features/people/SuggestionsPage.tsx';
import { SearchPage } from '../features/search/index.tsx';
import { SettingsPage } from '../features/settings/index.tsx';
import { JobBar, JobError } from './JobBar.tsx';
import { SetupNotice } from './SetupNotice.tsx';
import { useJobEvents } from './useJobs.ts';

export function App() {
  useJobEvents();
  return (
    <>
      <header className="topbar">
        <strong>영상 썸네일 관리</strong>
        <nav>
          <NavLink to="/" end>
            영상
          </NavLink>
          <NavLink to="/groups">그룹</NavLink>
          <NavLink to="/people">인물</NavLink>
          <NavLink to="/duplicates">중복</NavLink>
          <NavLink to="/search">이미지 찾기</NavLink>
          <NavLink to="/settings">설정</NavLink>
        </nav>
        <JobBar />
      </header>
      <SetupNotice />
      <JobError />
      <main>
        <Routes>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/groups" element={<GroupsPage />} />
          <Route path="/people" element={<PeoplePage />} />
          <Route path="/people/suggestions" element={<SuggestionsPage />} />
          <Route path="/people/:id" element={<PersonPage />} />
          <Route path="/duplicates" element={<DuplicatesPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<p>페이지를 찾을 수 없습니다.</p>} />
        </Routes>
      </main>
    </>
  );
}
