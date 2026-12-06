!define DOCPILOT_SETUP_DIR "${__FILEDIR__}"

Var DocPilotSkipped

; nsExec creates the PowerShell process without a console. The helper applies
; the same rule to descendants and streams their output back to this log.
!macro DocPilotOptionalSection TITLE COMPONENT ID
Section /o "${TITLE}" ${ID}
  SetDetailsView show
  DetailPrint "Checking ${TITLE}..."
  retry_${COMPONENT}:
    nsExec::ExecToLog /TIMEOUT=960000 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\dependencies.ps1" -Component ${COMPONENT}'
    Pop $0
    ${If} $0 != 0
      ${If} ${Silent}
      ${OrIf} $PassiveMode = 1
        SetErrorLevel 1
        Abort "${TITLE} installation failed. See the setup details."
      ${EndIf}
      MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "${TITLE} installation failed. See the details above.$\r$\n$\r$\nRetry tries again. Ignore skips this optional tool. Abort stops setup; DocPilot may already be installed." IDRETRY retry_${COMPONENT} IDIGNORE skip_${COMPONENT}
      SetErrorLevel 1
      Abort "Setup stopped after ${TITLE} failed."
      skip_${COMPONENT}:
        StrCpy $DocPilotSkipped "$DocPilotSkipped ${TITLE};"
        DetailPrint "SKIPPED: ${TITLE}. Run DocPilot Setup again to add it later."
    ${Else}
      DetailPrint "Verified ${TITLE}."
    ${EndIf}
SectionEnd
!macroend
