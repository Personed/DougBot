; The Windows installer's own words and pictures (docs/adr/doug-0104-desktop-electron.md): electron-builder's assisted
; installer (`nsis.oneClick: false`) with three pages, Welcome (Install) → Installing → Done, in the person's own
; language, with no folder to choose (`allowToChangeInstallationDirectory: false`) and an upgrade installing over the older
; version without asking. The pictures are drawn by scripts/installer-art.ts (the welcome page's side, the header, and
; `side-done.bmp` the finish page's, with the Doug done with the work). The update (`--updated`) shows only the progress.
;
; This file is only what electron-builder's template lets an app add (`nsis.include`): its macros `customHeader`,
; `customWelcomePage` and `customFinishPage`, and the LangStrings they use, one set of eleven per language the
; installer lists (`nsis.installerLanguages`).

!include nsDialogs.nsh

; The bridge from the Tauri app (docs/adr/doug-0104-desktop-electron.md, "Self-update"): an installed Tauri app updates
; itself by running this installer, signed with its own key, with the arguments of Tauri's updater
; (`/P /UPDATE /R /ARGS <the app's own arguments>`, tauri-plugin-updater's `updater_parameters`). Those arguments mean:
; no questions (only the progress page), remove the Tauri install, and open the app again, with the same arguments.
; The template's uninstaller is built from this file too, where none of this is used (an unused function is an error there).
!ifndef BUILD_UNINSTALLER
Var BridgeUpdate
Var BridgeArgs
; The new app's exe: `APP_EXECUTABLE_FILENAME` is only defined after this file is read, so `customInstall` fills it.
Var BridgeExe
!endif

; Never the "for all users / only me" page: this installer is only ever per user.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInit
  StrCpy $BridgeUpdate "0"
  StrCpy $BridgeArgs ""
  ${GetParameters} $R0
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $BridgeUpdate "1"
    ${GetOptions} $R0 "/ARGS" $BridgeArgs
    ${If} ${Errors}
      StrCpy $BridgeArgs ""
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

!ifndef BUILD_UNINSTALLER
Function BridgeSkipPage
  ${If} $BridgeUpdate == "1"
    Abort
  ${EndIf}
FunctionEnd

; What the Tauri app (identifier app.talos.desktop, per user) left: its files in its own folder, its uninstall entry
; (`Uninstall\TALOS`, with `MainBinaryName`, which only Tauri's installer writes), its install-folder key under the
; publisher, its login entry. The person's own data lives elsewhere (`%APPDATA%\app.talos.desktop`, `~\.agentes`) and
; is never touched. The shortcuts have the same names as this installer's, which has just written them over.
Function RemoveTauriInstall
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  ClearErrors
  ReadRegStr $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TALOS" "MainBinaryName"
  ReadRegStr $R3 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TALOS" "Publisher"
  ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TALOS" "InstallLocation"
  ${If} $R2 == ""
    Goto done
  ${EndIf}
  ; The location is stored in quotes.
  StrCpy $R4 $R1 1
  ${If} $R4 == '"'
    StrCpy $R1 $R1 "" 1
    StrCpy $R4 $R1 1 -1
    ${If} $R4 == '"'
      StrCpy $R1 $R1 -1
    ${EndIf}
  ${EndIf}
  ${If} $R1 == ""
    StrCpy $R1 "$LOCALAPPDATA\TALOS"
  ${EndIf}
  ; Only what is surely the Tauri app's folder, and never this installation's own.
  ${If} $R1 == $INSTDIR
    Goto done
  ${EndIf}
  ${IfNot} ${FileExists} "$R1\uninstall.exe"
    Goto done
  ${EndIf}
  ; Whatever of it still runs (the app, its runner, its browser) stops first.
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$R1', 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId -Force }"`
  Pop $R4
  Sleep 1500
  RMDir /r "$R1"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TALOS"
  ${If} $R3 != ""
    ReadRegStr $R4 HKCU "Software\$R3\TALOS" ""
    ${If} $R4 == $R1
      DeleteRegKey HKCU "Software\$R3\TALOS"
      DeleteRegKey /ifempty HKCU "Software\$R3"
    ${EndIf}
  ${EndIf}
  ; Its login entry (the autostart plugin's) names the exe just removed: it now starts this app, with the same flag.
  ReadRegStr $R4 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TALOS"
  ${If} $R4 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TALOS" '"$BridgeExe" --autostart'
  ${EndIf}
  done:
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!endif

; The app's links (`talos://`, and `agenteschat://`, which servers and phone QR codes still emit): electron-builder's
; NSIS ignores `protocols`, so the keys are written here, per user, over whatever another copy left (the Tauri app's
; named an exe its update removes). Without them a browser can't hand a connector's sign-in back to the app. The app
; writes the same keys at every start too (electron/main/protocol-client.ts).
!macro talosSchemeOn SCHEME
  DeleteRegKey HKCU "Software\Classes\${SCHEME}"
  WriteRegStr HKCU "Software\Classes\${SCHEME}" "" "URL:${SCHEME}"
  WriteRegStr HKCU "Software\Classes\${SCHEME}" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\${SCHEME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

; On uninstall, only keys that still open this copy go (another copy may have taken the scheme since).
!macro talosSchemeOff SCHEME
  Push $R0
  ReadRegStr $R0 HKCU "Software\Classes\${SCHEME}\shell\open\command" ""
  ${If} $R0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\${SCHEME}"
  ${EndIf}
  Pop $R0
!macroend

!macro customUnInstall
  ; An update uninstalls the older copy first and writes the keys again right after: left as they are.
  ${IfNot} ${isUpdated}
    !insertmacro talosSchemeOff "talos"
    !insertmacro talosSchemeOff "agenteschat"
  ${EndIf}
!macroend

!macro customInstall
  StrCpy $BridgeExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !insertmacro talosSchemeOn "talos"
  !insertmacro talosSchemeOn "agenteschat"
  ${If} $BridgeUpdate == "1"
    SetAutoClose true
  ${EndIf}
  Call RemoveTauriInstall
  ; The Tauri updater asked for a restart (`/R`, always, in the passive mode it uses): the app opens again, as the
  ; person who is signed in, with the arguments the old one had. The finish page, which does it otherwise, is skipped.
  ${If} $BridgeUpdate == "1"
    ${StdUtils.ExecShellAsUser} $0 "$BridgeExe" "open" "$BridgeArgs"
  ${EndIf}
!macroend

; The words come with the header: electron-builder inserts the installer's languages (which define `LANG_…`) just before
; it, and the pages above use the words by name, which NSIS resolves at the end.
!macro customHeader
  ; The installing page shows a line and the bar, never the list of files, and nothing is written at the window's bottom.
  ShowInstDetails nevershow
  BrandingText " "

; Our words.
LangString welcomeTitle ${LANG_ENGLISH} "Install ${PRODUCT_NAME}"
LangString welcomeText ${LANG_ENGLISH} "Your team and your AI agents, together, on this computer too.$\r$\n$\r$\nIt takes less than a minute and needs no administrator."
LangString installButton ${LANG_ENGLISH} "Install"
LangString installingTitle ${LANG_ENGLISH} "Installing"
LangString installingText ${LANG_ENGLISH} "This takes a few seconds."
LangString updatingTitle ${LANG_ENGLISH} "Updating ${PRODUCT_NAME}"
LangString updatingText ${LANG_ENGLISH} "It opens again on its own right after."
LangString copyingFiles ${LANG_ENGLISH} "Copying the files…"
LangString finishTitle ${LANG_ENGLISH} "All set"
LangString finishText ${LANG_ENGLISH} "${PRODUCT_NAME} is installed. It stays in the tray, by the clock, so your agents can use this computer."
LangString runApp ${LANG_ENGLISH} "Open ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_PORTUGUESEBR} "Instalar o ${PRODUCT_NAME}"
LangString welcomeText ${LANG_PORTUGUESEBR} "Sua equipe e seus agentes de IA, juntos, também neste computador.$\r$\n$\r$\nA instalação leva menos de um minuto e não precisa de administrador."
LangString installButton ${LANG_PORTUGUESEBR} "Instalar"
LangString installingTitle ${LANG_PORTUGUESEBR} "Instalando"
LangString installingText ${LANG_PORTUGUESEBR} "Isso leva alguns segundos."
LangString updatingTitle ${LANG_PORTUGUESEBR} "Atualizando o ${PRODUCT_NAME}"
LangString updatingText ${LANG_PORTUGUESEBR} "Ele abre de novo sozinho em seguida."
LangString copyingFiles ${LANG_PORTUGUESEBR} "Copiando os arquivos…"
LangString finishTitle ${LANG_PORTUGUESEBR} "Tudo pronto"
LangString finishText ${LANG_PORTUGUESEBR} "O ${PRODUCT_NAME} está instalado. Ele fica na bandeja, perto do relógio, para os seus agentes poderem usar este computador."
LangString runApp ${LANG_PORTUGUESEBR} "Abrir o ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_SPANISHINTERNATIONAL} "Instalar ${PRODUCT_NAME}"
LangString welcomeText ${LANG_SPANISHINTERNATIONAL} "Tu equipo y tus agentes de IA, juntos, también en esta computadora.$\r$\n$\r$\nTarda menos de un minuto y no necesita administrador."
LangString installButton ${LANG_SPANISHINTERNATIONAL} "Instalar"
LangString installingTitle ${LANG_SPANISHINTERNATIONAL} "Instalando"
LangString installingText ${LANG_SPANISHINTERNATIONAL} "Esto tarda unos segundos."
LangString updatingTitle ${LANG_SPANISHINTERNATIONAL} "Actualizando ${PRODUCT_NAME}"
LangString updatingText ${LANG_SPANISHINTERNATIONAL} "Se vuelve a abrir solo justo después."
LangString copyingFiles ${LANG_SPANISHINTERNATIONAL} "Copiando los archivos…"
LangString finishTitle ${LANG_SPANISHINTERNATIONAL} "Todo listo"
LangString finishText ${LANG_SPANISHINTERNATIONAL} "${PRODUCT_NAME} está instalado. Se queda en la bandeja, junto al reloj, para que tus agentes puedan usar esta computadora."
LangString runApp ${LANG_SPANISHINTERNATIONAL} "Abrir ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_FRENCH} "Installer ${PRODUCT_NAME}"
LangString welcomeText ${LANG_FRENCH} "Votre équipe et vos agents IA, ensemble, sur cet ordinateur aussi.$\r$\n$\r$\nCela prend moins d'une minute et ne demande pas de droits d'administrateur."
LangString installButton ${LANG_FRENCH} "Installer"
LangString installingTitle ${LANG_FRENCH} "Installation"
LangString installingText ${LANG_FRENCH} "Cela prend quelques secondes."
LangString updatingTitle ${LANG_FRENCH} "Mise à jour de ${PRODUCT_NAME}"
LangString updatingText ${LANG_FRENCH} "Il se rouvre tout seul juste après."
LangString copyingFiles ${LANG_FRENCH} "Copie des fichiers…"
LangString finishTitle ${LANG_FRENCH} "Tout est prêt"
LangString finishText ${LANG_FRENCH} "${PRODUCT_NAME} est installé. Il reste dans la zone de notification, près de l'horloge, pour que vos agents puissent utiliser cet ordinateur."
LangString runApp ${LANG_FRENCH} "Ouvrir ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_GERMAN} "${PRODUCT_NAME} installieren"
LangString welcomeText ${LANG_GERMAN} "Dein Team und deine KI-Agenten, zusammen, auch auf diesem Computer.$\r$\n$\r$\nDas dauert weniger als eine Minute und braucht keine Administratorrechte."
LangString installButton ${LANG_GERMAN} "Installieren"
LangString installingTitle ${LANG_GERMAN} "Wird installiert"
LangString installingText ${LANG_GERMAN} "Das dauert ein paar Sekunden."
LangString updatingTitle ${LANG_GERMAN} "${PRODUCT_NAME} wird aktualisiert"
LangString updatingText ${LANG_GERMAN} "Danach öffnet es sich gleich von selbst wieder."
LangString copyingFiles ${LANG_GERMAN} "Dateien werden kopiert…"
LangString finishTitle ${LANG_GERMAN} "Alles bereit"
LangString finishText ${LANG_GERMAN} "${PRODUCT_NAME} ist installiert. Es bleibt im Infobereich neben der Uhr, damit deine Agenten diesen Computer nutzen können."
LangString runApp ${LANG_GERMAN} "${PRODUCT_NAME} öffnen"

LangString welcomeTitle ${LANG_ITALIAN} "Installa ${PRODUCT_NAME}"
LangString welcomeText ${LANG_ITALIAN} "Il tuo team e i tuoi agenti IA, insieme, anche su questo computer.$\r$\n$\r$\nRichiede meno di un minuto e non servono permessi di amministratore."
LangString installButton ${LANG_ITALIAN} "Installa"
LangString installingTitle ${LANG_ITALIAN} "Installazione in corso"
LangString installingText ${LANG_ITALIAN} "Ci vuole qualche secondo."
LangString updatingTitle ${LANG_ITALIAN} "Aggiornamento di ${PRODUCT_NAME}"
LangString updatingText ${LANG_ITALIAN} "Si riapre da solo subito dopo."
LangString copyingFiles ${LANG_ITALIAN} "Copia dei file…"
LangString finishTitle ${LANG_ITALIAN} "Tutto pronto"
LangString finishText ${LANG_ITALIAN} "${PRODUCT_NAME} è installato. Resta nell'area di notifica, vicino all'orologio, così i tuoi agenti possono usare questo computer."
LangString runApp ${LANG_ITALIAN} "Apri ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_DUTCH} "${PRODUCT_NAME} installeren"
LangString welcomeText ${LANG_DUTCH} "Je team en je AI-agents, samen, ook op deze computer.$\r$\n$\r$\nHet duurt minder dan een minuut en je hebt geen beheerder nodig."
LangString installButton ${LANG_DUTCH} "Installeren"
LangString installingTitle ${LANG_DUTCH} "Bezig met installeren"
LangString installingText ${LANG_DUTCH} "Dit duurt een paar seconden."
LangString updatingTitle ${LANG_DUTCH} "${PRODUCT_NAME} wordt bijgewerkt"
LangString updatingText ${LANG_DUTCH} "Daarna opent het meteen vanzelf weer."
LangString copyingFiles ${LANG_DUTCH} "Bestanden kopiëren…"
LangString finishTitle ${LANG_DUTCH} "Klaar"
LangString finishText ${LANG_DUTCH} "${PRODUCT_NAME} is geïnstalleerd. Het blijft in het systeemvak, bij de klok, zodat je agents deze computer kunnen gebruiken."
LangString runApp ${LANG_DUTCH} "${PRODUCT_NAME} openen"

LangString welcomeTitle ${LANG_JAPANESE} "${PRODUCT_NAME}をインストール"
LangString welcomeText ${LANG_JAPANESE} "チームとAIエージェントが、このコンピューターでも一緒に。$\r$\n$\r$\n1分もかからず、管理者権限も必要ありません。"
LangString installButton ${LANG_JAPANESE} "インストール"
LangString installingTitle ${LANG_JAPANESE} "インストール中"
LangString installingText ${LANG_JAPANESE} "数秒で終わります。"
LangString updatingTitle ${LANG_JAPANESE} "${PRODUCT_NAME}を更新中"
LangString updatingText ${LANG_JAPANESE} "終わるとすぐに自動で開きます。"
LangString copyingFiles ${LANG_JAPANESE} "ファイルをコピー中…"
LangString finishTitle ${LANG_JAPANESE} "準備完了"
LangString finishText ${LANG_JAPANESE} "${PRODUCT_NAME}をインストールしました。時計の横の通知領域にとどまり、エージェントがこのコンピューターを使えるようにします。"
LangString runApp ${LANG_JAPANESE} "${PRODUCT_NAME}を開く"

LangString welcomeTitle ${LANG_KOREAN} "${PRODUCT_NAME} 설치"
LangString welcomeText ${LANG_KOREAN} "팀과 AI 에이전트가 이 컴퓨터에서도 함께해요.$\r$\n$\r$\n1분도 걸리지 않고 관리자 권한도 필요 없어요."
LangString installButton ${LANG_KOREAN} "설치"
LangString installingTitle ${LANG_KOREAN} "설치 중"
LangString installingText ${LANG_KOREAN} "몇 초면 끝나요."
LangString updatingTitle ${LANG_KOREAN} "${PRODUCT_NAME} 업데이트 중"
LangString updatingText ${LANG_KOREAN} "끝나면 바로 다시 열려요."
LangString copyingFiles ${LANG_KOREAN} "파일 복사 중…"
LangString finishTitle ${LANG_KOREAN} "모두 끝났어요"
LangString finishText ${LANG_KOREAN} "${PRODUCT_NAME}이 설치되었어요. 시계 옆 알림 영역에 머물러서 에이전트가 이 컴퓨터를 사용할 수 있어요."
LangString runApp ${LANG_KOREAN} "${PRODUCT_NAME} 열기"

LangString welcomeTitle ${LANG_SIMPCHINESE} "安装 ${PRODUCT_NAME}"
LangString welcomeText ${LANG_SIMPCHINESE} "你的团队和 AI 智能体，在这台电脑上也能一起工作。$\r$\n$\r$\n不到一分钟即可完成，无需管理员权限。"
LangString installButton ${LANG_SIMPCHINESE} "安装"
LangString installingTitle ${LANG_SIMPCHINESE} "正在安装"
LangString installingText ${LANG_SIMPCHINESE} "只需几秒钟。"
LangString updatingTitle ${LANG_SIMPCHINESE} "正在更新 ${PRODUCT_NAME}"
LangString updatingText ${LANG_SIMPCHINESE} "更新完成后会自动重新打开。"
LangString copyingFiles ${LANG_SIMPCHINESE} "正在复制文件…"
LangString finishTitle ${LANG_SIMPCHINESE} "一切就绪"
LangString finishText ${LANG_SIMPCHINESE} "${PRODUCT_NAME} 已安装。它会留在时钟旁的通知区域，让你的智能体可以使用这台电脑。"
LangString runApp ${LANG_SIMPCHINESE} "打开 ${PRODUCT_NAME}"

LangString welcomeTitle ${LANG_TURKISH} "${PRODUCT_NAME}'i yükle"
LangString welcomeText ${LANG_TURKISH} "Ekibiniz ve yapay zeka ajanlarınız, bu bilgisayarda da bir arada.$\r$\n$\r$\nBir dakikadan kısa sürer ve yönetici izni gerekmez."
LangString installButton ${LANG_TURKISH} "Yükle"
LangString installingTitle ${LANG_TURKISH} "Yükleniyor"
LangString installingText ${LANG_TURKISH} "Bu birkaç saniye sürer."
LangString updatingTitle ${LANG_TURKISH} "${PRODUCT_NAME} güncelleniyor"
LangString updatingText ${LANG_TURKISH} "Hemen ardından kendiliğinden yeniden açılır."
LangString copyingFiles ${LANG_TURKISH} "Dosyalar kopyalanıyor…"
LangString finishTitle ${LANG_TURKISH} "Her şey hazır"
LangString finishText ${LANG_TURKISH} "${PRODUCT_NAME} yüklendi. Ajanlarınız bu bilgisayarı kullanabilsin diye saatin yanındaki bildirim alanında kalır."
LangString runApp ${LANG_TURKISH} "${PRODUCT_NAME}'i aç"

LangString welcomeTitle ${LANG_RUSSIAN} "Установить ${PRODUCT_NAME}"
LangString welcomeText ${LANG_RUSSIAN} "Ваша команда и ваши ИИ-агенты вместе, теперь и на этом компьютере.$\r$\n$\r$\nУстановка займёт меньше минуты и не требует прав администратора."
LangString installButton ${LANG_RUSSIAN} "Установить"
LangString installingTitle ${LANG_RUSSIAN} "Установка"
LangString installingText ${LANG_RUSSIAN} "Это займёт несколько секунд."
LangString updatingTitle ${LANG_RUSSIAN} "Обновление ${PRODUCT_NAME}"
LangString updatingText ${LANG_RUSSIAN} "Сразу после этого приложение откроется само."
LangString copyingFiles ${LANG_RUSSIAN} "Копирование файлов…"
LangString finishTitle ${LANG_RUSSIAN} "Всё готово"
LangString finishText ${LANG_RUSSIAN} "${PRODUCT_NAME} установлен. Он остаётся в области уведомлений рядом с часами, чтобы ваши агенты могли пользоваться этим компьютером."
LangString runApp ${LANG_RUSSIAN} "Открыть ${PRODUCT_NAME}"
!macroend

!macro customWelcomePage
  ; Our words, and "Install" on the button.
  !define MUI_WELCOMEPAGE_TITLE "$(welcomeTitle)"
  !define MUI_WELCOMEPAGE_TEXT "$(welcomeText)"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW WelcomeShow
  !define MUI_PAGE_CUSTOMFUNCTION_PRE BridgeSkipPage
  !insertmacro MUI_PAGE_WELCOME
  Function WelcomeShow
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installButton)"
  FunctionEnd
!macroend

; "Installing" or, from the app's update, "Updating"; the page moves on to the finish page by itself.
!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW InstFilesShow
  Function InstFilesShow
    ${if} ${isUpdated}
    ${orIf} $BridgeUpdate == "1"
      !insertmacro MUI_HEADER_TEXT "$(updatingTitle)" "$(updatingText)"
    ${else}
      !insertmacro MUI_HEADER_TEXT "$(installingTitle)" "$(installingText)"
    ${endif}
  FunctionEnd
!macroend

!macro customFinishPage
  ; Our words, and the finish page's own side picture: the welcome's with the Doug done with the work.
  !define MUI_FINISHPAGE_TITLE "$(finishTitle)"
  !define MUI_FINISHPAGE_TEXT "$(finishText)"
  !define MUI_FINISHPAGE_RUN_TEXT "$(runApp)"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE BridgeSkipPage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  ReserveFile /plugin "${BUILD_RESOURCES_DIR}\installer\side-done.bmp"
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  !insertmacro MUI_PAGE_FINISH
  ; After the page's own macro: it is what declares the picture's variables.
  Function FinishShow
    InitPluginsDir
    File "/oname=$PLUGINSDIR\side-done.bmp" "${BUILD_RESOURCES_DIR}\installer\side-done.bmp"
    ${NSD_FreeImage} $mui.FinishPage.Image.Bitmap
    ${NSD_SetStretchedImage} $mui.FinishPage.Image "$PLUGINSDIR\side-done.bmp" $mui.FinishPage.Image.Bitmap
  FunctionEnd
!macroend
