import { useEffect, useRef } from 'react';
import { formatBytes } from '../../components/format.ts';
import type { ValidDeletePlan } from './logic.ts';

interface DeleteConfirmDialogProps {
  plan: ValidDeletePlan | null;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** 실행 전 대상 파일의 전체 경로, 개수, 용량을 보여주고 영구 삭제를 확인받는 대화상자. */
export function DeleteConfirmDialog({ plan, isPending, onCancel, onConfirm }: DeleteConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (plan) {
      if (!dialog.open) dialog.showModal();
      cancelBtnRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [plan]);

  return (
    <dialog
      ref={dialogRef}
      className="dup-dialog"
      aria-labelledby="dup-delete-dialog-title"
      aria-describedby="dup-delete-dialog-desc dup-delete-dialog-note"
      onCancel={(event) => {
        if (isPending) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (!isPending && event.target === event.currentTarget) onCancel();
      }}
    >
      {plan && (
        <div className="dup-dialog-body">
          <h2 id="dup-delete-dialog-title">영구 삭제 확인</h2>
          <p id="dup-delete-dialog-desc" className="dup-dialog-summary">
            선택한 영상 <strong>{plan.videos.length.toLocaleString()}개</strong> (
            <strong>{formatBytes(plan.totalBytes)}</strong>)를 디스크에서 바로 삭제합니다.
          </p>
          <p id="dup-delete-dialog-note" className="dup-alert">
            휴지통을 거치지 않으며 앱에서 복구할 수 없습니다.
          </p>
          <ul className="dup-dialog-list">
            {plan.videos.map((video) => (
              <li key={video.id}>
                <div className="dup-dialog-file">
                  <strong>{video.fileName}</strong>
                  <span className="dup-dialog-path">{video.path}</span>
                </div>
                <span className="dup-dialog-size">{formatBytes(video.sizeBytes)}</span>
              </li>
            ))}
          </ul>
          <div className="dup-dialog-actions">
            <button ref={cancelBtnRef} type="button" disabled={isPending} onClick={onCancel}>
              취소
            </button>
            <button type="button" className="dup-btn-danger" disabled={isPending} onClick={onConfirm}>
              {isPending ? '삭제하는 중...' : '영구 삭제'}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
