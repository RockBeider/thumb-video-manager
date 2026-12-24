/** selected: 직접 지정한 폴더, inherited: 상위 폴더가 지정되어 이미 포함된 폴더 */
export type FolderState = 'selected' | 'inherited' | 'none';

export function folderState(selected: readonly string[], path: string): FolderState {
  const target = path.toLowerCase();
  let state: FolderState = 'none';
  for (const folder of selected) {
    const base = folder.toLowerCase();
    if (target === base) return 'selected';
    if (target.startsWith(base.endsWith('\\') ? base : `${base}\\`)) state = 'inherited';
  }
  return state;
}
