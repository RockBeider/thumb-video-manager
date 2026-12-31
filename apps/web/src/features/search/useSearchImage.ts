import { useEffect, useEffectEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { imageProblem } from '../../components/image-file.ts';
import { pickFile } from './logic.ts';

interface SearchImage {
  id: number;
  file: File;
  url: string;
}

const IMAGE_KEY = ['searchImage'];
// 영상이나 인물이 바뀌면 결과도 다시 받도록 각 목록의 키 아래에 둔다.
const VIDEOS_KEY = [...queryKeys.videos, 'image'];
const PEOPLE_KEY = [...queryKeys.people, 'image'];
/** 다른 화면에 갔다 와도 결과가 남도록 앱을 새로 열 때까지 둔다. */
const KEEP = { staleTime: Infinity, gcTime: Infinity };

/** 찾을 이미지와 결과. 이미지는 브라우저 메모리에만 둔다. */
export function useSearchImage() {
  const client = useQueryClient();
  const { data: image = null } = useQuery<SearchImage | null>({ queryKey: IMAGE_KEY, queryFn: () => null, ...KEEP });
  const [problem, setProblem] = useState<string | null>(null);

  const videos = useQuery({
    queryKey: [...VIDEOS_KEY, image?.id],
    queryFn: ({ signal }) => api.searchVideos(image!.file, signal),
    enabled: image !== null,
    ...KEEP,
  });
  const people = useQuery({
    queryKey: [...PEOPLE_KEY, image?.id],
    queryFn: ({ signal }) => api.searchPeople(image!.file, signal),
    enabled: image !== null,
    ...KEEP,
  });

  const clear = () => {
    if (image) URL.revokeObjectURL(image.url);
    client.setQueryData(IMAGE_KEY, null);
    for (const queryKey of [VIDEOS_KEY, PEOPLE_KEY]) client.removeQueries({ queryKey });
  };
  /** 쓸 수 없는 파일이면 보고 있던 결과를 그대로 두고 이유만 알린다. */
  const choose = (file: File | null) => {
    if (!file) return;
    const reason = imageProblem(file);
    setProblem(reason);
    if (reason) return;
    clear();
    client.setQueryData<SearchImage>(IMAGE_KEY, { id: Date.now(), file, url: URL.createObjectURL(file) });
  };

  return { image, videos, people, problem, choose, clear };
}

/** 화면 어디에나 붙여넣거나 끌어다 놓을 수 있게 한다. 파일을 끌고 있는 동안 true를 준다. */
export function useImageDrop(onFile: (file: File | null) => void): boolean {
  const [dragging, setDragging] = useState(false);
  const receive = useEffectEvent(onFile);
  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const onPaste = (event: ClipboardEvent) => receive(pickFile(event.clipboardData?.files));
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      // 막지 않으면 브라우저가 놓은 이미지를 열어 화면을 떠난다.
      event.preventDefault();
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      setDragging(false);
      if (!hasFiles(event)) return;
      event.preventDefault();
      receive(pickFile(event.dataTransfer?.files));
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);
  return dragging;
}
