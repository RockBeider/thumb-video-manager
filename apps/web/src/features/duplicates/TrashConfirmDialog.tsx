import { useEffect, useRef } from 'react';
import { formatBytes } from '../../components/format.ts';
import type { ValidTrashPlan } from './logic.ts';

interface TrashConfirmDialogProps {
  plan: ValidTrashPlan | null;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** 실행 전 대상 파일 이름, 개수, 용량을 보여주고 "휴지통으로 이동"을 확인받는 대화상자. */
export function TrashConfirmDialog({ plan, isPending, onCancel, onConfirm }: TrashConfirmDialogProps) {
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
      aria-labelledby="dup-trash-dialog-title"
      aria-describedby="dup-trash-dialog-desc"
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
          <h2 id="dup-trash-dialog-title">휴지통으로 이동 확인</h2>
          <p id="dup-trash-dialog-desc" className="dup-dialog-summary">
            선택한 영상 <strong>{plan.videos.length.toLocaleString()}개</strong> (
            <strong>{formatBytes(plan.totalBytes)}</strong>)를 휴지통으로 이동합니다.
          </p>
          <p className="dup-dialog-note">원본 파일은 영구 삭제되지 않고 휴지통으로 이동됩니다.</p>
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
              {isPending ? '휴지통으로 이동 중...' : '휴지통으로 이동'}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
