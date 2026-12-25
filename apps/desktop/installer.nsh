; 자동 업데이트를 쓰지 않으므로, electron-builder가 업데이트용으로 남기는 설치 파일 사본을 지운다.
!macro customInstall
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\thumb-video-manager-app-updater"
!macroend
